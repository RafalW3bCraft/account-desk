import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { empty, transition, available } from "../docs/workspace.js";
import { classify } from "../src/agent.mjs";
const start = () =>
  transition(empty(), [["plan", { prompt: "Onboard a partner and book a follow up" }], ["register"]]);
const verified = () => {
  const db = start();
  return transition(db, [["verify", { token: db.accounts.acme.portal.token }], ["profile"], ["draft"]]);
};
test("judge demo runs the same planner as the backend", async () => {
  assert.equal(await readFile("docs/agent.js", "utf8"), await readFile("src/agent.mjs", "utf8"));
  assert.equal(classify("Onboard Acme Studio and prepare a follow-up email"), "onboard");
  assert.equal(classify("Prepare a call briefing for Acme Studio."), "brief");
  assert.equal(classify("Book a calendar slot for Northline."), "followup");
});
test("failed action groups roll back on the demo", () => {
  const db = verified();
  assert.throws(
    () =>
      transition(db, [
        ["edit", { v: 1, body: "New" }],
        ["send", { v: 1 }],
      ]),
    /latest/,
  );
  assert.equal(db.accounts.acme.draft.v, 1);
});
test("judge demo produces seven receipts and keeps client bookings separate", () => {
  let db = verified();
  const slot = available(db)[0];
  db = transition(db, [["send", { v: 1 }], ["sync"], ["sync"], ["sync"], ["book", { slot }]]);
  assert.equal(db.accounts.acme.receipts.length, 7);
  db.client = "north";
  assert.equal(db.accounts.north.mail.length, 0);
  assert.ok(!available(db).includes(slot));
  assert.throws(
    () =>
      transition(db, [
        ["plan", { prompt: "Book meeting" }],
        ["book", { slot }],
      ]),
    /available/,
  );
});
test("a mismatched login message cannot sign in the returning manager", () => {
  const db = transition(verified(), [["signout"], ["login"]]);
  const m = db.accounts.acme.mail[0];
  m.from = "unknown@example.com";
  assert.throws(() => transition(db, [["confirm-login", { token: m.token }]]), /match/);
});
test("bad saved data does not reopen a mismatched client or recipient", async () => {
  const { restore } = await import("../docs/workspace.js");
  const db = verified();
  assert.deepEqual(restore(JSON.stringify(db)), db);
  db.accounts.acme.draft.to = "wrong@example.org";
  assert.throws(() => restore(JSON.stringify(db)), /Incompatible/);
  assert.throws(() => restore('{"client":"unknown"}'));
  assert.throws(() => restore("bad data"));
  assert.deepEqual(restore(null), empty());
});
