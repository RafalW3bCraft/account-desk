import test from "node:test";
import assert from "node:assert/strict";
import { liveWorker } from "./helpers/live-worker.mjs";

const account = "operator@example.test";
const ok = (structuredContent) => ({ status: "success", result: { structuredContent } });
const future = () => new Date(Math.ceil((Date.now() + 86400000) / 1800000) * 1800000).toISOString();

test("draft update, delete and send require fresh review and never repeat on concurrent edits", async (t) => {
  let hash = "a".repeat(64);
  const calls = [];
  const { call } = await liveWorker(t, {
    async invoke(_id, method, args) {
      calls.push(method);
      if (method === "get_profile") return ok({ email: account });
      if (method === "draft_read") return ok({ account, draft: { id: args.draftId, messageId: "m1", threadId: "t1", to: "client@example.test", subject: "Cedar", body: "Body", rawHash: hash } });
      if (method === "draft_update") return ok({ id: args.draftId, result: "Draft updated and read back." });
      if (method === "draft_delete") return ok({ id: args.draftId, result: "Draft deleted and confirmed absent." });
      if (method === "draft_send") return ok({ id: "sent_1", threadId: "t1", result: "Draft sent and confirmed by Gmail." });
      throw Error("Unexpected " + method);
    },
  });
  const action = { kind: "draftUpdate", draftId: "draft_1", expectedRawHash: hash, to: "client@example.test", subject: "Re: Cedar", body: "Updated body" };
  const { nonce } = await (await call({ op: "review", ...action })).json();
  hash = "b".repeat(64);
  const stale = await call({ op: "approve", ...action, nonce, approved: true });
  assert.equal(stale.status, 422);
  assert.match((await stale.json()).error, /draft changed/i);
  assert.equal(calls.filter((m) => m === "draft_update").length, 0);
  hash = "a".repeat(64);
  const fresh = await (await call({ op: "review", ...action })).json();
  const updated = await call({ op: "approve", ...action, nonce: fresh.nonce, approved: true });
  assert.equal(updated.status, 200);
  assert.equal(calls.filter((m) => m === "draft_update").length, 1);
  assert.equal((await call({ op: "approve", ...action, nonce: fresh.nonce, approved: true })).status, 422);

  for (const kind of ["draftDelete", "draftSend"]) {
    const a = { kind, draftId: "draft_1", expectedRawHash: hash };
    const r = await (await call({ op: "review", ...a })).json();
    const done = await call({ op: "approve", ...a, nonce: r.nonce, approved: true });
    assert.equal(done.status, 200);
  }
  assert.equal(calls.filter((m) => m === "draft_delete").length, 1);
  assert.equal(calls.filter((m) => m === "draft_send").length, 1);
});

test("docs replacement and drive creation bind review to exact content and revision", async (t) => {
  let revision = "rev_1";
  let text = "Cedar scope\n";
  const calls = [];
  const { call } = await liveWorker(t, {
    async invoke(_id, method, args) {
      calls.push(method);
      if (method === "drive_identity") return ok({ email: account });
      if (method === "docs_read") return ok({ id: args.id, account, title: "Proposal", revision, omitted: false, tabs: [{ tabId: "tab_1", title: "Notes", text }] });
      if (method === "docs_replace") { revision = "rev_2"; text = "Cedar Ltd scope\n"; return ok({ id: "rev_2", revision: "rev_2", result: "Document text replaced and read back." }); }
      if (method === "drive_create") return ok({ id: "doc_new", result: "Google Doc created and verified." });
      throw Error("Unexpected " + method);
    },
  });
  const replace = { kind: "docsReplace", id: "doc_1", tabId: "tab_1", revision: "rev_1", account, find: "Cedar", replace: "Cedar Ltd" };
  const { nonce } = await (await call({ op: "review", ...replace })).json();
  revision = "rev_2";
  const stale = await call({ op: "approve", ...replace, nonce, approved: true });
  assert.equal(stale.status, 422);
  assert.match((await stale.json()).error, /document changed/i);
  revision = "rev_1";
  const fresh = await (await call({ op: "review", ...replace })).json();
  const done = await call({ op: "approve", ...replace, nonce: fresh.nonce, approved: true });
  assert.equal(done.status, 200);
  assert.equal(calls.filter((m) => m === "docs_replace").length, 1);

  const create = { kind: "driveCreate", title: "Cedar plan", text: "Starter" };
  const review = await (await call({ op: "review", ...create })).json();
  const created = await call({ op: "approve", ...create, nonce: review.nonce, approved: true });
  assert.equal(created.status, 200);
  assert.equal((await created.json()).id, "doc_new");
});

test("calendar event update and cancel only touch events created through Account Desk", async (t) => {
  let busy = false;
  const calls = [];
  const { call } = await liveWorker(t, {
    async invoke(_id, method, args) {
      calls.push(method);
      if (method === "list_calendars") return ok({ calendars: [{ primary: true, access_role: "owner", id: account }] });
      if (method === "get_availability") return ok({ calendars: [{ busy: busy ? [{ start: args.time_min, end: args.time_max }] : [] }] });
      if (method === "create_event") return ok({ id: "evt_1" });
      if (method === "update_event") return ok({ id: args.eventId, result: "Event updated and read back." });
      if (method === "delete_event") return ok({ id: args.eventId, result: "Event cancelled and confirmed absent." });
      throw Error("Unexpected " + method);
    },
  });
  const start = future();
  const create = { kind: "event", title: "Cedar call", start, calendarAccount: account };
  const review = await (await call({ op: "review", ...create })).json();
  const created = await call({ op: "approve", ...create, nonce: review.nonce, approved: true });
  assert.equal(created.status, 200);
  assert.equal((await created.json()).id, "evt_1");

  const update = { kind: "eventUpdate", eventId: "evt_1", title: "Cedar call (moved)", start: future(), calendarAccount: account };
  const notOwned = await call({ op: "review", ...update, eventId: "other_event" });
  assert.equal(notOwned.status, 422);
  const upReview = await (await call({ op: "review", ...update })).json();
  busy = true;
  const conflict = await call({ op: "approve", ...update, nonce: upReview.nonce, approved: true });
  assert.equal(conflict.status, 422);
  assert.match((await conflict.json()).error, /occupied/i);
  busy = false;
  const upFresh = await (await call({ op: "review", ...update })).json();
  assert.equal((await call({ op: "approve", ...update, nonce: upFresh.nonce, approved: true })).status, 200);
  const del = { kind: "eventDelete", eventId: "evt_1", calendarAccount: account };
  const delReview = await (await call({ op: "review", ...del })).json();
  assert.equal((await call({ op: "approve", ...del, nonce: delReview.nonce, approved: true })).status, 200);
  assert.equal(calls.filter((m) => m === "update_event").length, 1);
  assert.equal(calls.filter((m) => m === "delete_event").length, 1);
});

test("Drive sharing is reviewed, rechecks the file and verifies the permission", async (t) => {
  let fileExists = true;
  const calls = [];
  const { call } = await liveWorker(t, {
    async invoke(_id, method, args) {
      calls.push(method);
      if (method === "drive_identity") return ok({ email: account });
      if (method === "drive_meta") return fileExists ? ok({ id: args.id, name: "Proposal", mimeType: "application/vnd.google-apps.document" }) : ok({});
      if (method === "drive_share") return ok({ id: "perm_1", result: "Sharing permission added and verified. No email invitation was sent." });
      throw Error("Unexpected " + method);
    },
  });
  const action = { kind: "driveShare", fileId: "file_1", email: "client@example.test", role: "reader" };
  const review = await (await call({ op: "review", ...action })).json();
  fileExists = false;
  const stale = await call({ op: "approve", ...action, nonce: review.nonce, approved: true });
  assert.equal(stale.status, 422);
  assert.equal(calls.filter((m) => m === "drive_share").length, 0);
  fileExists = true;
  const fresh = await (await call({ op: "review", ...action })).json();
  const done = await call({ op: "approve", ...action, nonce: fresh.nonce, approved: true });
  assert.equal(done.status, 200);
  assert.match((await done.json()).result, /No email invitation/);
  assert.equal(calls.filter((m) => m === "drive_share").length, 1);
});
