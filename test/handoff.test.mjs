import { test } from "node:test";
import assert from "node:assert/strict";
import * as desk from "../docs/workspace.js";
import { act, initial } from "../src/agent.mjs";

function onboarding() {
  let db = desk.transition(desk.empty(), [["plan", { prompt: "onboard Acme" }], ["register"]]);
  const token = db.accounts.acme.portal.token;
  return desk.transition(db, [["verify", { token }], ["profile"], ["draft"]]);
}
test("wrong-client requests stop before creating a plan", () => {
  for (const text of [
    "Onboard Northline",
    "Prepare a call brief for Sam Reed",
    "book a meeting for sam@northline.example",
  ]) {
    const s = initial();
    assert.throws(() => act(s, "acme", "plan", { prompt: text }), /Northline/);
    assert.deepEqual(s, initial());
  }
});
test("account overview prioritizes interrupted handoffs over new requests", () => {
  const db = desk.transition(onboarding(), [["send", { v: 1 }], ["sync"]]);
  db.client = "north";
  const overview = desk.overview(db);
  assert.equal(overview[0].id, "acme");
  assert.match(overview[0].label, /Retry Slack/);
  assert.match(overview[1].label, /Start/);
  db.client = "acme";
  const recovered = desk.transition(db, [["sync"]]);
  assert.match(desk.overview(recovered)[0].label, /follow-up/i);
  const done = desk.transition(recovered, [["book", { slot: desk.available(recovered)[0] }]]);
  assert.equal(desk.overview(done).find((x) => x.id === "acme").label, "Onboarding complete");
});
test("handoff export contains selected facts, excludes message text and link data", () => {
  const db = onboarding();
  const s = db.accounts.acme;
  s.draft.body = "PRIVATE BODY";
  s.request = "PRIVATE PROMPT";
  s.mail.push({ token: "PRIVATE TOKEN" });
  const result = desk.handoff(db);
  assert.match(result, /Acme Studio/);
  assert.match(result, /#42/);
  assert.match(result, /Review/);
  assert.doesNotMatch(result, /PRIVATE|Northline|@|https:/);
});
test("calendar download uses a stable event id, 30 minutes UTC and no invitations", () => {
  const db = desk.empty();
  assert.throws(() => desk.calendarFile(db), /Book/);
  const planned = desk.transition(db, [["plan", { prompt: "schedule" }]]);
  const slot = desk.available(planned)[0];
  const booked = desk.transition(planned, [["book", { slot }]]);
  const ics = desk.calendarFile(booked);
  const stamp = (d) => new Date(d).toISOString().replace(/[-:]/g, "").replace(".000", "");
  assert.ok(ics.includes("DTSTART:" + stamp(slot) + "\r\nDTEND:" + stamp(Date.parse(slot) + 1800000)));
  assert.match(ics, /UID:[a-f0-9-]+@account-desk.example/);
  assert.doesNotMatch(ics, /ATTENDEE|ORGANIZER|METHOD:REQUEST/);
  assert.equal(ics, desk.calendarFile(booked));
  booked.accounts.acme.receipts[0].id = "wrong\r\nATTENDEE:x";
  assert.throws(() => desk.calendarFile(booked), /receipt/i);
});
test("call preparation and calendar-only tasks keep accurate next steps", () => {
  const db = desk.transition(desk.empty(), [["plan", { prompt: "prepare a call briefing" }]]);
  assert.match(desk.overview(db)[0].label, /brief/i);
  const follow = desk.transition(db, [
    ["plan", { prompt: "schedule" }],
    ["book", { slot: desk.available(db)[0] }],
  ]);
  assert.match(desk.handoff(follow), /Follow-up booked/);
  assert.doesNotMatch(desk.handoff(follow), /Onboarding complete/);
});
test("a signed-out account prompts for sign-in before draft review", () => {
  const db = desk.transition(onboarding(), [["signout"]]);
  assert.equal(desk.overview(db)[0].label, "Sign back in");
});
test("a pending link shows expiry and the right next step after renewal", () => {
  const db = desk.transition(desk.empty(), [["plan", { prompt: "onboard" }], ["register"]]);
  db.accounts.acme.portal.expires = 0;
  assert.equal(desk.overview(db)[0].label, "Renew expired link");
  const fresh = desk.transition(db, [["register"]]);
  assert.equal(desk.overview(fresh)[0].label, "Verify access");
});
test("an interrupted client keeps one delivery through repeated handoff attempts", () => {
  const prepared = onboarding();
  assert.throws(() => desk.transition(prepared, [["edit", { v: 2, body: "Old" }]]), /changed/);
  const edited = desk.transition(prepared, [["edit", { v: 1, body: "New text" }]]);
  assert.throws(() => desk.transition(edited, [["send", { v: 1 }]]), /latest/);
  const sent = desk.transition(edited, [
    ["send", { v: 2 }],
    ["send", { v: 2 }],
  ]);
  assert.equal(desk.overview(sent)[0].label, "Approve team updates");
  const done = desk.transition(sent, [["sync"], ["sync"], ["sync"]]);
  assert.equal(done.accounts.acme.mail.length, 1);
  assert.match(desk.handoff(done), /Portal, Mail, Notion, GitHub, Slack/);
  assert.throws(() => desk.transition(done, [["book", { slot: "unavailable" }]]), /available/);
});
test("demo returning sign-in is single use and preserves the original reference", () => {
  let db = desk.transition(onboarding(), [["signout"], ["login"], ["login"]]);
  const original = db.accounts.acme.reference;
  assert.equal(db.accounts.acme.mail.length, 1);
  const token = db.accounts.acme.mail[0].token;
  assert.throws(() => desk.transition(db, [["confirm-login", { token: "bad" }]]));
  db = desk.transition(db, [["confirm-login", { token }]]);
  assert.throws(() => desk.transition(db, [["confirm-login", { token }]]));
  assert.equal(db.accounts.acme.reference, original);
});
