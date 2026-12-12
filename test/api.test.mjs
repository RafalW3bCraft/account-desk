import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import "../scripts/build.mjs";
const { default: app } = await import("../dist/server/index.js");
function fixture(binding, extras) {
  const db = new DatabaseSync(":memory:");
  for (const f of readdirSync("drizzle").sort()) db.exec(readFileSync("drizzle/" + f, "utf8"));
  const DB = {
    prepare(sql) {
      const st = db.prepare(sql);
      return {
        bind(...args) {
          return {
            run: () => ({ meta: { changes: st.run(...args).changes } }),
            first: () => st.get(...args),
            all: () => ({ results: st.all(...args) }),
          };
        },
      };
    },
  };
  async function call(owner, client, path, data, origin = "https://example.test") {
    const headers = { "content-type": "application/json", origin };
    if (owner) headers["oai-authenticated-user-id"] = owner;
    const req = new Request("https://example.test/api/" + path + "?client=" + client, {
      method: data ? "POST" : "GET",
      headers,
      body: data ? JSON.stringify(data) : undefined,
    });
    const r = await app.fetch(req, { DB, extras }, { props: { CONNECTORS: binding } });
    return { code: r.status, ...(await r.json()) };
  }
  async function act(action, fields = {}, owner = "A", client = "acme") {
    const { revision } = await call(owner, client, "state");
    return call(owner, client, "action", { action, revision, ...fields });
  }
  async function setup() {
    await act("plan", { prompt: "onboard" });
    await act("register");
    const { state } = await call("A", "acme", "state");
    await act("verify", { token: state.portal.token });
    await act("profile");
    await act("draft");
  }
  return { call, act, setup, DB, db };
}
test("separates workspace state across users and clients", async () => {
  const x = fixture();
  await x.act("plan", { prompt: "onboard" });
  await x.act("register");
  const a = await x.call("A", "acme", "state");
  for (const [owner, client] of [
    ["B", "acme"],
    ["A", "north"],
  ]) {
    const o = await x.call(owner, client, "state");
    assert.equal(o.state.portal, null);
    assert.deepEqual(o.state.mail, []);
  }
  assert.ok(a.state.portal.token);
  assert.equal((await x.call("", "acme", "state")).code, 401);
});
test("rejects outdated edits and cross-origin actions", async () => {
  const x = fixture();
  const d = { action: "plan", prompt: "onboard", revision: 0 };
  assert.equal((await x.call("A", "acme", "action", d, "https://other.example")).code, 403);
  assert.equal((await x.call("A", "acme", "action", d)).code, 200);
  assert.equal((await x.call("A", "acme", "action", d)).code, 409);
});
test("cannot double book between clients for the same user", async () => {
  const x = fixture();
  await x.act("plan", { prompt: "schedule" }, "A", "acme");
  await x.act("plan", { prompt: "schedule" }, "A", "north");
  const { slots } = await x.call("A", "acme", "state");
  assert.equal((await x.act("book", { slot: slots[0] })).code, 200);
  assert.equal((await x.act("book", { slot: slots[0] }, "A", "north")).code, 409);
});
test("Gmail live self-test uses reviewed body, fixed recipient, and one invocation", async () => {
  const calls = [];
  const x = fixture({
    invoke: async (...args) => {
      calls.push(args);
      return { status: "success", result: { structuredContent: { id: "test-id" } } };
    },
  });
  await x.setup();
  const { revision } = await x.call("A", "acme", "state");
  const d = { action: "live-send", revision, v: 1, approved: true, to: "elsewhere@example.org" };
  for (let i = 0; i < 2; i++) assert.equal((await x.call("A", "acme", "live", d)).id, "test-id");
  assert.equal(calls.length, 1);
  assert.equal(calls[0][2].to, "me");
});
test("unknown live send outcome is held for reconciliation", async () => {
  let calls = 0;
  const x = fixture({
    invoke: async () => {
      calls++;
      throw Error("connection dropped");
    },
  });
  await x.setup();
  const { revision } = await x.call("A", "acme", "state");
  const d = { action: "live-send", revision, v: 1, approved: true };
  assert.equal((await x.call("A", "acme", "live", d)).code, 502);
  assert.equal((await x.call("A", "acme", "live", d)).code, 409);
  assert.equal(calls, 1);
});
test("changed draft cannot be sent using previous review", async () => {
  const x = fixture();
  await x.setup();
  await x.act("edit", { v: 1, body: "Changed" });
  const { revision } = await x.call("A", "acme", "state");
  const r = await x.call("A", "acme", "live", { action: "live-send", revision, v: 1, approved: true });
  assert.notEqual(r.code, 200);
});
test("live calendar conflict produces no external write", async () => {
  const calls = [];
  const x = fixture({
    invoke: async (id, action) => {
      calls.push(action);
      return { status: "success", result: { structuredContent: { events: [{ id: "busy" }] } } };
    },
  });
  await x.act("plan", { prompt: "schedule" });
  const { slots } = await x.call("A", "acme", "state");
  await x.act("book", { slot: slots[0] });
  const { revision } = await x.call("A", "acme", "state");
  assert.equal(
    (await x.call("A", "acme", "live", { action: "calendar-live", slot: slots[0], approved: true, revision }))
      .code,
    409,
  );
  assert.deepEqual(calls, ["search_events"]);
});

test("request checks reject invalid media, encoding, oversized input and wrong methods before creating records", async () => {
  const { DB, db } = fixture();
  const raw = (body, type = "application/json", method = "POST") =>
    app.fetch(
      new Request("https://example.test/api/action", {
        method,
        body,
        headers: { "oai-authenticated-user-id": "A", origin: "https://example.test", "content-type": type },
      }),
      { DB },
      {},
    );
  assert.equal((await raw("{}", "application/jsonx")).status, 415);
  assert.equal((await raw(undefined, "application/json", "GET")).status, 405);
  assert.equal((await raw(Uint8Array.of(255))).status, 400);
  assert.equal((await raw("漢".repeat(4100))).status, 413);
  assert.equal((await raw('{"action":[],"revision":0}')).status, 400);
  assert.equal(db.prepare("SELECT count(*) AS n FROM desks").get().n, 0);
});
test("provider failures never expose upstream details and malformed issue requests stay local", async () => {
  let count = 0;
  const x = fixture({
    invoke: async () => {
      count++;
      return { status: "error", message: "private upstream details" };
    },
  });
  const issue = { action: "issue", revision: 0, issue: 1 };
  for (const repo of ["../test", ["owner/project"], "owner/."])
    assert.equal((await x.call("A", "acme", "live", { ...issue, repo })).code, 422);
  assert.equal(count, 0);
  const response = await x.call("A", "acme", "live", { ...issue, repo: "owner/project" });
  assert.equal(response.code, 502);
  assert.doesNotMatch(response.error, /private/);
  const y = fixture({
    invoke: async () => {
      throw Object.assign(Error("private details"), { status: 401 });
    },
  });
  const r = await y.call("A", "acme", "live", { action: "inbox", revision: 0 });
  assert.equal(r.code, 500);
  assert.doesNotMatch(r.error, /private/);
});
test("Gmail search returns at most three subject lines without snippets", async () => {
  const x = fixture({
    invoke: async () => ({
      status: "success",
      result: { structuredContent: { emails: Array(5).fill({ snippet: "private" }) } },
    }),
  });
  const r = await x.call("A", "acme", "live", { action: "inbox", revision: 0 });
  assert.equal(r.matches.length, 3);
  assert.doesNotMatch(JSON.stringify(r), /private/);
});
test("local approval covers the exact current destination and briefing", async () => {
  let writes = 0;
  const x = fixture(null, {
    info: () => ({ slack: true, channel: "C2" }),
    invoke: async () => {
      writes++;
      return { id: "ack" };
    },
  });
  const { brief, revision } = await x.call("A", "acme", "state");
  const d = { action: "slack-post", approved: true, reviewed: brief, revision, destination: "C2" };
  for (const changes of [{ approved: false }, { reviewed: "old" }, { destination: "C1" }])
    assert.equal((await x.call("A", "acme", "live", { ...d, ...changes })).code, 409);
  assert.equal(writes, 0);
  for (let i = 0; i < 2; i++) assert.equal((await x.call("A", "acme", "live", d)).id, "ack");
  assert.equal(writes, 1);
});
test("a second calendar selection cannot silently replace a booked event", async () => {
  const x = fixture();
  await x.act("plan", { prompt: "schedule" });
  const { slots } = await x.call("A", "acme", "state");
  assert.equal((await x.act("book", { slot: slots[0] })).code, 200);
  assert.equal((await x.act("book", { slot: slots[1] })).code, 409);
  assert.equal((await x.call("A", "acme", "state")).state.booking, slots[0]);
});
test("a simultaneous send cannot pass the operation claim twice", async () => {
  const entered = Promise.withResolvers(),
    release = Promise.withResolvers();
  let writes = 0;
  const x = fixture({
    invoke: async () => {
      writes++;
      entered.resolve();
      await release.promise;
      return { status: "success", result: { structuredContent: { id: "ok" } } };
    },
  });
  await x.setup();
  const { revision } = await x.call("A", "acme", "state");
  const d = { action: "live-send", v: 1, revision, approved: true };
  const first = x.call("A", "acme", "live", d);
  await entered.promise;
  try {
    assert.equal((await x.call("A", "acme", "live", d)).code, 409);
  } finally {
    release.resolve();
  }
  assert.equal((await first).id, "ok");
  assert.equal(writes, 1);
});

test("a changed workspace cancels the calendar write after an availability check", async () => {
  const calls = [];
  const x = fixture({
    invoke: async (_, action) => {
      calls.push(action);
      await x.act("plan", { prompt: "prepare a call briefing" });
      return { status: "success", result: { structuredContent: { events: [] } } };
    },
  });
  await x.act("plan", { prompt: "schedule" });
  const { slots } = await x.call("A", "acme", "state");
  await x.act("book", { slot: slots[0] });
  const { revision } = await x.call("A", "acme", "state");
  const r = await x.call("A", "acme", "live", {
    action: "calendar-live",
    slot: slots[0],
    revision,
    approved: true,
  });
  assert.equal(r.code, 409);
  assert.deepEqual(calls, ["search_events"]);
  assert.equal(x.db.prepare("SELECT count(*) AS n FROM operations").get().n, 0);
});

test("provider request limits are owner-wide, expire, and leave the demo usable", async (t) => {
  t.mock.method(Date, "now", () => 180000);
  let calls = 0;
  const x = fixture({
    invoke: async () => {
      calls++;
      return { status: "success", result: { structuredContent: { emails: [] } } };
    },
  });
  const input = { action: "inbox", revision: 0 };
  for (let i = 0; i < 20; i++) assert.equal((await x.call("A", "acme", "live", input)).code, 200);
  assert.equal((await x.call("A", "north", "live", input)).code, 429);
  assert.equal(calls, 20);
  assert.equal((await x.call("B", "acme", "live", input)).code, 200);
  assert.equal((await x.call("A", "north", "state")).code, 200);
  Date.now.mock.mockImplementation(() => 240000);
  assert.equal((await x.call("A", "north", "live", input)).code, 200);
});
test("older provider writes remain protected and status counts stay private", async () => {
  let writes = 0;
  const x = fixture(null, {
    info: () => ({ slack: true, channel: "C1" }),
    invoke: async () => {
      writes++;
      return { id: "ok" };
    },
  });
  x.db
    .prepare("INSERT INTO operations VALUES(?,?,?,?,?)")
    .run("A", "acme", "slack-post-pending", "unknown", "private");
  const { brief, providerStatus } = await x.call("A", "acme", "state");
  assert.deepEqual(providerStatus, { complete: 0, pending: 0, unknown: 1 });
  const r = await x.call("A", "acme", "live", {
    action: "slack-post",
    destination: "C1",
    reviewed: brief,
    approved: true,
    revision: 0,
  });
  assert.equal(r.code, 409);
  assert.equal(writes, 0);
  for (const [owner, client] of [
    ["A", "north"],
    ["B", "acme"],
  ]) {
    const state = await x.call(owner, client, "state");
    assert.equal(state.providerStatus.unknown, 0);
    assert.doesNotMatch(JSON.stringify(state), /private/);
  }
});
test("confirmed calendar events use a private time block without guests and replay the receipt", async () => {
  const calls = [];
  const x = fixture({
    invoke: async (_, action, args) => {
      calls.push({ action, args });
      return {
        status: "success",
        result: { structuredContent: action === "search_events" ? { events: [] } : { id: "event-1" } },
      };
    },
  });
  await x.act("plan", { prompt: "schedule" });
  const { slots } = await x.call("A", "acme", "state");
  await x.act("book", { slot: slots[0] });
  const { revision } = await x.call("A", "acme", "state");
  for (let i = 0; i < 2; i++)
    assert.equal(
      (
        await x.call("A", "acme", "live", {
          action: "calendar-live",
          slot: slots[0],
          revision,
          approved: true,
        })
      ).id,
      "event-1",
    );
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].args.attendees, []);
  assert.equal(calls[1].args.notify, false);
  assert.equal(calls[1].args.visibility, "private");
  assert.equal(Date.parse(calls[1].args.end_time) - Date.parse(calls[1].args.start_time), 1800000);
});
test("server edition supports sign-out, return, partial failure and retry without duplicate mail", async () => {
  const x = fixture();
  await x.setup();
  for (const action of ["signout", "login"]) assert.equal((await x.act(action)).code, 200);
  const { state } = await x.call("A", "acme", "state");
  assert.equal((await x.act("confirm-login", { token: "bogus" })).code, 409);
  await x.act("confirm-login", { token: state.mail[0].token });
  for (const action of ["send", "send", "sync", "sync", "sync"])
    assert.equal((await x.act(action, { v: 1 })).code, 200);
  const end = await x.call("A", "acme", "state");
  assert.equal(end.state.mail.length, 1);
  assert.equal(end.state.receipts.length, 6);
});
test("provider read responses handle reauthentication, error envelopes and valid text", async () => {
  const responses = [
    { status: "reauthentication_required" },
    { status: "success", result: { isError: true } },
    { status: "success", result: { content: [{ type: "text", text: "invalid" }] } },
    {
      status: "success",
      result: { content: [{ type: "text", text: JSON.stringify({ emails: [{ subject: "Subject" }] }) }] },
    },
  ];
  const x = fixture({ invoke: async () => responses.shift() });
  for (const code of [401, 502, 502, 200])
    assert.equal((await x.call("A", "acme", "live", { action: "inbox", revision: 0 })).code, code);
});
