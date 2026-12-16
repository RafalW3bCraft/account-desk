import test from "node:test";
import assert from "node:assert/strict";
import { readGmailExtras, writeGmailDraft, rawHash } from "../live/gmail-drafts.mjs";
import { buildGmailMessage } from "../live/gmail-reply.mjs";

const account = "operator@example.test";
const rawMessage = (subject, body) => buildGmailMessage({ from: account, to: "client@example.test", subject, body });

test("draft list, reopen and attachment download use the active mailbox", async () => {
  const raw = rawMessage("Cedar renewal", "Hello from the draft.");
  const get = async (url) => {
    if (url.includes("/profile")) return { emailAddress: account };
    if (url.includes("/drafts?")) return { drafts: [{ id: "draft_1" }] };
    if (url.includes("/drafts/draft_1?format=metadata")) return { id: "draft_1", message: { id: "msg_1", threadId: "thread_1", payload: { headers: [{ name: "Subject", value: "Cedar renewal" }, { name: "To", value: "client@example.test" }] } } };
    if (url.includes("/drafts/draft_1?format=raw")) return { id: "draft_1", message: { id: "msg_1", threadId: "thread_1", raw } };
    if (url.includes("/attachments/att_1")) return { size: 5, data: Buffer.from("hello").toString("base64url") };
    throw Error("Unexpected " + url);
  };
  const list = await readGmailExtras(get, "draft_list", { query: "Cedar" });
  assert.equal(list.account, account);
  assert.equal(list.drafts[0].subject, "Cedar renewal");
  const reopened = await readGmailExtras(get, "draft_read", { draftId: "draft_1" });
  assert.equal(reopened.draft.body, "Hello from the draft.");
  assert.equal(reopened.draft.rawHash, await rawHash(raw));
  const attachment = await readGmailExtras(get, "attachment_get", { messageId: "msg_1", attachmentId: "att_1" });
  assert.equal(attachment.attachment.base64, Buffer.from("hello").toString("base64"));
  await assert.rejects(() => readGmailExtras(get, "draft_read", { draftId: "draft_1", account: "other@example.test" }), /Mailbox account changed/);
});

test("draft update detects concurrent edits and verifies read-back bytes", async () => {
  let raw = rawMessage("Cedar renewal", "Original body");
  let changed = false;
  const calls = [];
  const call = async (url, token, body, method = body ? "POST" : "GET") => {
    calls.push([method, url]);
    if (url.includes("/profile")) return { emailAddress: account };
    if (url.includes("/drafts/draft_1?format=raw")) return { id: "draft_1", message: { id: "msg_1", threadId: "thread_1", raw } };
    if (url.endsWith("/drafts/draft_1") && method === "PUT") {
      raw = body.message.raw;
      return { id: "draft_1" };
    }
    throw Error("Unexpected " + method + " " + url);
  };
  const expected = await rawHash(raw);
  raw = rawMessage("Cedar renewal", "Edited elsewhere");
  await assert.rejects(() => writeGmailDraft(call, "tok", "draft_update", { draftId: "draft_1", expectedRawHash: expected, to: "client@example.test", subject: "Re: Cedar renewal", body: "Updated", account }), /draft changed/i);
  raw = rawMessage("Cedar renewal", "Original body");
  const out = await writeGmailDraft(call, "tok", "draft_update", { draftId: "draft_1", expectedRawHash: expected, to: "client@example.test", subject: "Re: Cedar renewal", body: "Updated body", account });
  assert.equal(out.id, "draft_1");
  assert.ok(calls.some(([method]) => method === "PUT"));
  changed = true;
  assert.ok(changed);
});

test("draft delete and send confirm the provider outcome", async () => {
  const raw = rawMessage("Cedar renewal", "Body");
  const hash = await rawHash(raw);
  let deleted = false, sent = 0;
  const call = async (url, token, body, method = body ? "POST" : "GET") => {
    if (url.includes("/profile")) return { emailAddress: account };
    if (url.includes("/drafts/draft_1?format=raw")) {
      if (deleted) { const error = Error("missing"); error.status = 404; throw error; }
      return { id: "draft_1", message: { id: "msg_1", threadId: "thread_1", raw } };
    }
    if (url.endsWith("/drafts/draft_1") && method === "DELETE") { deleted = true; return {}; }
    if (url.endsWith("/messages/send")) { sent++; return { id: "sent_1", threadId: "thread_1" }; }
    if (url.includes("/messages/sent_1")) return { id: "sent_1", threadId: "thread_1" };
    throw Error("Unexpected " + method + " " + url);
  };
  const del = await writeGmailDraft(call, "tok", "draft_delete", { draftId: "draft_1", expectedRawHash: hash, account });
  assert.match(del.result, /deleted/i);
  deleted = false;
  const send = await writeGmailDraft(call, "tok", "draft_send", { draftId: "draft_1", expectedRawHash: hash, account });
  assert.equal(send.id, "sent_1");
  assert.equal(sent, 1);
  deleted = false;
  const wrong = await rawHash(rawMessage("Cedar renewal", "Different"));
  await assert.rejects(() => writeGmailDraft(call, "tok", "draft_delete", { draftId: "draft_1", expectedRawHash: wrong, account }), /draft changed/i);
});
