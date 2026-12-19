import test from "node:test";
import assert from "node:assert/strict";
import { liveWorker } from "./helpers/live-worker.mjs";
import { planGoal } from "../live/agent.js";
import { registrySnapshot, validateToolInput, getTool } from "../live/registry.js";

const account = "operator@example.test";
const latest = { id: "msg_1", subject: "Cedar renewal", from: "Cedar <client@example.test>", body: "Does training remain included?", reply: { address: "client@example.test", subject: "Re: Cedar renewal" } };
const nextMonday = () => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + ((8 - d.getUTCDay()) % 7 || 7));
  d.setUTCHours(9, 0, 0, 0);
  return d.toISOString();
};
const ok = (structuredContent) => ({ status: "success", result: { structuredContent } });

function binding(state) {
  return {
    async invoke(_id, method, args) {
      if (method === "search_emails") return ok({ account, emails: state.threads });
      if (method === "drive_search") return ok({ account, files: state.files });
      if (method === "get_thread") return ok({ id: args.id, account, messages: [{ ...latest, id: state.latestId }] });
      if (method === "docs_read") return ok({ id: args.id, account, title: "Cedar renewal proposal", revision: state.revision, tabs: [{ title: "Meeting notes", tabId: "tab_1", text: "Confirm training scope.\n" }] });
      if (method === "list_calendars") return ok({ calendars: [{ primary: true, access_role: "owner", id: account }] });
      if (method === "get_availability") return ok({ calendars: [{ busy: state.busy ? [{ start: args.time_min, end: args.time_max }] : [] }] });
      if (method === "get_profile" || method === "drive_identity") return ok({ email: account });
      if (method === "create_draft") { state.writes++; return ok({ id: "fixture_draft" }); }
      if (method === "docs_append") { state.writes++; return ok({ revision: "rev_2", result: "fixture note saved" }); }
      if (method === "send_email") { state.sends++; return ok({ id: "unexpected_send" }); }
      throw Error("Unexpected provider method " + method);
    },
  };
}

test("deterministic planner bounds steps, asks for missing details and never invents actions", () => {
  const followup = planGoal("Find the latest message about the Cedar renewal, check the proposal in Drive, find two times next week, prepare my reply and meeting note", { start: nextMonday(), zone: "UTC" });
  assert.equal(followup.intent, "client_followup");
  assert.equal(followup.steps.length, 7);
  assert.deepEqual(followup.steps.find((s) => s.id === "s4").dependsOn, ["s1"]);
  assert.deepEqual(followup.steps.find((s) => s.id === "s6").dependsOn, ["s3", "s4", "s5"]);
  assert.equal(followup.requiresApproval, true);
  const missing = planGoal("Find the latest message and check the proposal in Drive, find two times next week, prepare my reply and meeting note");
  assert.equal(missing.intent, "client_followup");
  assert.equal(missing.question.field, "topic");
  const github = planGoal("Prepare a handoff for RafalW3bCraft/account-desk");
  assert.equal(github.intent, "github_handoff");
  assert.equal(github.steps[0].tool, "github.handoff");
  const cal = planGoal("Find a free time next week", { start: nextMonday(), zone: "America/New_York" });
  assert.equal(cal.intent, "calendar_availability");
  const gmail = planGoal("Search Gmail for Cedar renewal");
  assert.equal(gmail.intent, "inbox_search");
  assert.equal(gmail.steps[0].tool, "gmail.search");
  assert.equal(gmail.steps[0].input.query, "Cedar renewal");
  const code = planGoal("Run python code");
  assert.equal(code.question.field, "code");
  const unsupported = planGoal("Write a marketing strategy");
  assert.equal(unsupported.status, "blocked");
  assert.match(unsupported.summary, /without a model/i);
});

test("registry exposes typed schemas, permissions and availability", () => {
  const tools = registrySnapshot({ google: false, local: true });
  assert.ok(tools.length >= 20);
  const draft = tools.find((t) => t.id === "gmail.draft");
  assert.equal(draft.kind, "write");
  assert.equal(draft.approval, "explicit");
  assert.equal(draft.available, false);
  assert.equal(tools.find((t) => t.id === "github.handoff").available, true);
  assert.equal(validateToolInput(getTool("gmail.draft"), { to: "a@b.co", subject: "Hi", body: "Body" }), true);
  assert.throws(() => validateToolInput(getTool("gmail.draft"), { to: "a@b.co" }));
  assert.throws(() => validateToolInput(getTool("gmail.draft"), { to: "a@b.co", subject: "Hi", body: "Body", extra: 1 }));
});

test("agent completes a cited client follow-up, holds stale steps and replans only dependents", async (t) => {
  const state = { threads: [{ threadId: "thread_1", subject: "Cedar renewal", snippet: "Training?" }], files: [{ id: "doc_1", kind: "doc", title: "Cedar proposal" }], revision: "rev_1", latestId: "msg_1", busy: false, writes: 0, sends: 0 };
  const { call, db } = await liveWorker(t, binding(state));
  const started = await call({ op: "agent:start", goal: "Find the latest message about the Cedar renewal, check the proposal in Drive, find two times next week, prepare my reply and meeting note", start: nextMonday(), zone: "UTC" });
  assert.equal(started.status, 200);
  const task = (await started.json()).task;
  assert.equal(task.status, "waiting_approval");
  assert.equal(task.steps.filter((s) => s.status === "completed").length, 5);
  assert.ok(task.evidence.some((e) => e.source_type === "gmail_thread" && e.source_id === "thread_1"));
  assert.ok(task.evidence.some((e) => e.source_type === "doc" && e.revision === "rev_1"));
  assert.equal(task.artifacts.length, 2);
  assert.equal(state.writes, 0);

  const prepared = await (await call({ op: "agent:prepare", id: task.id, stepId: "s6" })).json();
  assert.ok(prepared.nonce);
  assert.match(prepared.review.body, /Cedar renewal/);
  const approved = await call({ op: "agent:approve", id: task.id, stepId: "s6", nonce: prepared.nonce });
  assert.equal(approved.status, 200);
  assert.equal(state.writes, 1);
  assert.equal(state.sends, 0);
  let after = (await approved.json()).task;
  assert.equal(after.steps.find((s) => s.id === "s6").status, "completed");
  assert.equal(after.steps.find((s) => s.id === "s7").status, "pending");
  assert.equal(after.status, "waiting_approval");
  assert.equal((await call({ op: "agent:approve", id: task.id, stepId: "s6", nonce: prepared.nonce })).status, 422);

  state.revision = "rev_2";
  const held = await call({ op: "agent:prepare", id: task.id, stepId: "s7" });
  assert.equal(held.status, 422);
  assert.match((await held.json()).error, /document changed|proposal changed/i);
  after = (await (await call({ op: "agent:get", id: task.id })).json()).task;
  assert.equal(after.steps.find((s) => s.id === "s7").status, "blocked");
  assert.equal(after.stale.stepId, "s7");
  assert.equal(after.steps.find((s) => s.id === "s6").status, "completed");

  const replanned = await call({ op: "agent:replan", id: task.id });
  assert.equal(replanned.status, 200);
  after = (await replanned.json()).task;
  assert.equal(after.steps.find((s) => s.id === "s6").status, "completed");
  assert.equal(after.steps.find((s) => s.id === "s7").status, "pending");
  assert.ok(after.lastReplan.affected.includes("s7"));
  assert.ok(!after.lastReplan.affected.includes("s6"));
  const noteArtifact = after.artifacts.find((a) => a.step_id === "s7");
  assert.match(noteArtifact.content, /rev_2/);
  const notePrepared = await (await call({ op: "agent:prepare", id: task.id, stepId: "s7" })).json();
  const noteDone = await call({ op: "agent:approve", id: task.id, stepId: "s7", nonce: notePrepared.nonce });
  assert.equal(noteDone.status, 200);
  after = (await noteDone.json()).task;
  assert.equal(after.status, "completed");
  assert.equal(state.writes, 2);
  assert.equal(state.sends, 0);
  assert.equal((await call({ op: "agent:get", id: task.id }, "other-owner")).status, 404);
  assert.ok(db.prepare("SELECT count(*) AS n FROM audit_events WHERE owner='A' AND action LIKE 'agent.%'").get().n >= 3);
});

test("agent asks for explicit selection and answers before running dependent reads", async (t) => {
  const state = { threads: [{ threadId: "thread_1", subject: "Cedar renewal" }, { threadId: "thread_2", subject: "Cedar renewal follow-up" }], files: [{ id: "doc_1", kind: "doc", title: "Cedar proposal" }, { id: "doc_2", kind: "doc", title: "Cedar draft" }], revision: "rev_1", latestId: "msg_1", busy: false, writes: 0, sends: 0 };
  const { call } = await liveWorker(t, binding(state));
  let task = (await (await call({ op: "agent:start", goal: "Find the latest message about the Cedar renewal, check the proposal in Drive, find two times next week, prepare my reply and meeting note", start: nextMonday(), zone: "UTC" })).json()).task;
  assert.equal(task.status, "waiting_input");
  assert.equal(task.pendingSelect.field, "thread");
  assert.equal(task.pendingSelect.options.length, 2);
  const selected = await call({ op: "agent:select", id: task.id, stepId: task.pendingSelect.stepId, value: "thread_2" });
  assert.equal(selected.status, 200);
  task = (await selected.json()).task;
  assert.equal(task.status, "waiting_input");
  assert.equal(task.pendingSelect.field, "doc");
  const docSelected = await call({ op: "agent:select", id: task.id, stepId: task.pendingSelect.stepId, value: "doc_2" });
  task = (await docSelected.json()).task;
  assert.equal(task.status, "waiting_approval");
  assert.equal(task.inputs.threadId, "thread_2");
  assert.equal(task.inputs.docId, "doc_2");
  const missing = await call({ op: "agent:start", goal: "Find the latest message and check the proposal in Drive, find two times next week, prepare my reply and meeting note" });
  const waiting = (await missing.json()).task;
  assert.equal(waiting.status, "waiting_input");
  const answered = await call({ op: "agent:answer", id: waiting.id, field: "topic", value: "Cedar renewal" });
  assert.equal(answered.status, 200);
  assert.equal((await answered.json()).task.status, "waiting_input"); // selection required next
});

test("cancelled tasks cannot prepare writes; conversations and audit are owner-scoped", async (t) => {
  const state = { threads: [{ threadId: "thread_1", subject: "Cedar renewal" }], files: [{ id: "doc_1", kind: "doc", title: "Cedar proposal" }], revision: "rev_1", latestId: "msg_1", busy: false, writes: 0, sends: 0 };
  const { call } = await liveWorker(t, binding(state));
  let task = (await (await call({ op: "agent:start", goal: "Find the latest message about the Cedar renewal, check the proposal in Drive, find two times next week, prepare my reply and meeting note", start: nextMonday(), zone: "UTC" })).json()).task;
  const cancelled = await (await call({ op: "agent:cancel", id: task.id })).json();
  assert.equal(cancelled.task.status, "cancelled");
  assert.equal((await call({ op: "agent:prepare", id: task.id, stepId: "s6" })).status, 409);

  const messages = [{ role: "user", content: "Cedar renewal follow-up" }, { role: "assistant", content: "I found the thread." }];
  const saved = await call({ op: "conversation:save", title: "Cedar renewal", messages });
  assert.equal(saved.status, 200);
  const conversation = (await saved.json()).conversation;
  assert.equal((await (await call({ op: "conversation:list", query: "renewal" })).json()).conversations.length, 1);
  assert.equal((await (await call({ op: "conversation:get", id: conversation.id })).json()).conversation.messages.length, 2);
  assert.equal((await call({ op: "conversation:get", id: conversation.id }, "other")).status, 404);
  assert.equal((await call({ op: "conversation:rename", id: conversation.id, title: "Renamed" })).status, 200);
  assert.equal((await call({ op: "conversation:delete", id: conversation.id })).status, 200);
  assert.equal((await call({ op: "conversation:get", id: conversation.id })).status, 404);

  const audit = await (await call({ op: "audit:list" })).json();
  assert.ok(audit.events.some((e) => e.action === "agent.cancel"));
  assert.equal((await (await call({ op: "audit:list" }, "other")).json()).events.length, 0);
});

test("responses carry correlation IDs and safe reads retry once before failing", async (t) => {
  const state = { threads: [{ threadId: "thread_1", subject: "Cedar renewal" }], files: [{ id: "doc_1", kind: "doc", title: "Cedar proposal" }], revision: "rev_1", latestId: "msg_1", busy: false, writes: 0, sends: 0 };
  const { call } = await liveWorker(t, binding(state));
  const status = await call({ op: "status" });
  assert.match(status.headers.get("x-correlation-id") || "", /^[a-f0-9-]{36}$/);

  const { DatabaseSync } = await import("node:sqlite");
  const { readFileSync, readdirSync } = await import("node:fs");
  const { agentAPI } = await import("../live/agent.js");
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  for (const file of readdirSync("drizzle").sort()) db.exec(readFileSync("drizzle/" + file, "utf8"));
  const DB = { prepare(sql) { const st = db.prepare(sql); return { bind(...args) { return { first: () => st.get(...args), all: () => ({ results: st.all(...args) }), run: () => ({ meta: { changes: st.run(...args).changes } }) }; } }; } };
  let calls = 0;
  const services = {
    env: { DESK_LOCAL: true }, ctx: {},
    async handle(_env, _ctx, _owner, data) {
      if (data.op === "free") {
        calls++;
        if (calls === 1) return Response.json({ error: "Calendar read timed out. Try again." }, { status: 502 });
        return Response.json({ slots: [nextMonday(), new Date(Date.parse(nextMonday()) + 1800000).toISOString()], calendarAccount: account, zone: "UTC", result: "ok" });
      }
      throw Error("Unexpected op " + data.op);
    },
  };
  const started = await agentAPI(DB, "A", { op: "agent:start", goal: "Find a free time next week", zone: "UTC", start: nextMonday() }, Date.now(), services);
  assert.equal(started.task.status, "completed");
  assert.equal(started.task.steps[0].attempts, 2);
  assert.equal(calls, 2);
});

test("agent decline and edits invalidate approval without external writes", async (t) => {
  const state = { threads: [{ threadId: "thread_1", subject: "Cedar renewal" }], files: [{ id: "doc_1", kind: "doc", title: "Cedar proposal" }], revision: "rev_1", latestId: "msg_1", busy: false, writes: 0, sends: 0 };
  const { call } = await liveWorker(t, binding(state));
  const task = (await (await call({ op: "agent:start", goal: "Find the latest message about the Cedar renewal, check the proposal in Drive, find two times next week, prepare my reply and meeting note", start: nextMonday(), zone: "UTC" })).json()).task;
  const first = await (await call({ op: "agent:prepare", id: task.id, stepId: "s6" })).json();
  const declined = await call({ op: "agent:decline", id: task.id, stepId: "s6", nonce: first.nonce });
  assert.equal(declined.status, 200);
  assert.equal(state.writes, 0);
  assert.equal((await call({ op: "agent:approve", id: task.id, stepId: "s6", nonce: first.nonce })).status, 422);
  const second = await (await call({ op: "agent:prepare", id: task.id, stepId: "s6" })).json();
  const edited = await call({ op: "agent:edit", id: task.id, stepId: "s6", content: "Edited after review" });
  assert.equal(edited.status, 200);
  assert.equal((await call({ op: "agent:approve", id: task.id, stepId: "s6", nonce: second.nonce })).status, 422);
  assert.equal(state.writes, 0);
  const third = await (await call({ op: "agent:prepare", id: task.id, stepId: "s6" })).json();
  assert.match(third.review.body, /Edited after review/);
  const approved = await call({ op: "agent:approve", id: task.id, stepId: "s6", nonce: third.nonce });
  assert.equal(approved.status, 200);
  assert.equal(state.writes, 1);
});

test("agent blocks explicitly on no results and concurrent conversation saves conflict", async (t) => {
  const state = { threads: [], files: [], revision: "rev_1", latestId: "msg_1", busy: false, writes: 0, sends: 0 };
  const { call } = await liveWorker(t, binding(state));
  const blocked = (await (await call({ op: "agent:start", goal: "Find the latest message about the Cedar renewal, check the proposal in Drive, find two times next week, prepare my reply and meeting note", start: nextMonday(), zone: "UTC" })).json()).task;
  assert.equal(blocked.status, "blocked");
  assert.match(blocked.blockedReason, /No matching Gmail thread/i);
  const saved = (await (await call({ op: "conversation:save", title: "Chat", messages: [{ role: "user", content: "Hello" }] })).json()).conversation;
  const [a, b] = await Promise.all([
    call({ op: "conversation:save", id: saved.id, title: "A", messages: [{ role: "user", content: "A" }] }),
    call({ op: "conversation:save", id: saved.id, title: "B", messages: [{ role: "user", content: "B" }] }),
  ]);
  assert.equal([a, b].filter((res) => res.status === 200).length, 1);
  assert.equal([a, b].filter((res) => res.status === 409).length, 1);
});

test("an interrupted conversation save is reported as incomplete instead of partial history", async (t) => {
  const state = { threads: [], files: [], revision: "rev_1", latestId: "msg_1", busy: false, writes: 0, sends: 0 };
  const { call, db } = await liveWorker(t, binding(state));
  const saved = (await (await call({ op: "conversation:save", title: "Cedar", messages: [{ role: "user", content: "Hello" }] })).json()).conversation;
  db.prepare("UPDATE conversations SET message_count=-1 WHERE owner='A' AND id=?").run(saved.id);
  const incomplete = await call({ op: "conversation:get", id: saved.id });
  assert.equal(incomplete.status, 409);
  assert.match((await incomplete.json()).error, /incomplete/i);
});

test("agent surfaces an actionable connection message when a provider requires consent", async (t) => {
  const { DatabaseSync } = await import("node:sqlite");
  const { readFileSync, readdirSync } = await import("node:fs");
  const { agentAPI } = await import("../live/agent.js");
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  for (const file of readdirSync("drizzle").sort()) db.exec(readFileSync("drizzle/" + file, "utf8"));
  const DB = { prepare(sql) { const st = db.prepare(sql); return { bind(...args) { return { first: () => st.get(...args), all: () => ({ results: st.all(...args) }), run: () => ({ meta: { changes: st.run(...args).changes } }) }; } }; } };
  class Consent extends Error {}
  const services = { env: { DESK_LOCAL: true }, ctx: {}, async handle() { throw new Consent(); } };
  const result = await agentAPI(DB, "A", { op: "agent:start", goal: "Find a free time next week", zone: "UTC", start: nextMonday() }, Date.now(), services);
  assert.equal(result.task.status, "blocked");
  assert.match(result.task.steps[0].error, /Connect the required account/i);
});

test("a blocked task resumes after the connection becomes available", async (t) => {
  const { DatabaseSync } = await import("node:sqlite");
  const { readFileSync, readdirSync } = await import("node:fs");
  const { agentAPI } = await import("../live/agent.js");
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  for (const file of readdirSync("drizzle").sort()) db.exec(readFileSync("drizzle/" + file, "utf8"));
  const DB = { prepare(sql) { const st = db.prepare(sql); return { bind(...args) { return { first: () => st.get(...args), all: () => ({ results: st.all(...args) }), run: () => ({ meta: { changes: st.run(...args).changes } }) }; } }; } };
  class Consent extends Error {}
  let connected = false;
  const services = {
    env: { DESK_LOCAL: true }, ctx: {},
    async handle(_env, _ctx, _owner, data) {
      if (data.op === "free") {
        if (!connected) throw new Consent();
        return Response.json({ slots: [nextMonday(), new Date(Date.parse(nextMonday()) + 1800000).toISOString()], calendarAccount: account, zone: "UTC", result: "ok" });
      }
      throw Error("Unexpected op " + data.op);
    },
  };
  const started = await agentAPI(DB, "A", { op: "agent:start", goal: "Find a free time next week", zone: "UTC", start: nextMonday() }, Date.now(), services);
  assert.equal(started.task.status, "blocked");
  connected = true;
  const resumed = await agentAPI(DB, "A", { op: "agent:resume", id: started.task.id }, Date.now(), services);
  assert.equal(resumed.task.status, "completed");
  assert.equal(resumed.task.steps[0].attempts, 1);
});
