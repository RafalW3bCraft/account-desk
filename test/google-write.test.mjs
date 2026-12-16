import test from "node:test";
import assert from "node:assert/strict";
import { replaceDocText, createDriveDoc, updateCalendarEvent, deleteCalendarEvent, shareDriveFile, readDriveMeta } from "../live/google-write.mjs";

const docResponse = (revision, text) => ({ documentId: "doc_1", revisionId: revision, tabs: [{ tabProperties: { tabId: "tab_1", title: "Notes" }, documentTab: { body: { content: [{ paragraph: { elements: [{ textRun: { content: text } }] } }] } } }] });

test("docs replace requires one exact occurrence and revision, then verifies read-back", async () => {
  let revision = "rev_1", text = "Cedar renewal scope\nOther text\n";
  let writes = 0;
  const call = async (url, token, body, method = body ? "POST" : "GET") => {
    if (url.includes(":batchUpdate")) {
      writes++;
      const find = body.requests[0].replaceAllText.containsText.text;
      const replace = body.requests[0].replaceAllText.replaceText;
      text = text.replace(find, replace);
      revision = "rev_2";
      return { documentId: "doc_1" };
    }
    if (url.includes("/documents/doc_1")) return docResponse(revision, text);
    throw Error("Unexpected " + url);
  };
  const args = { id: "doc_1", tabId: "tab_1", revision: "rev_1", account: "a@b.co", find: "Cedar", replace: "Cedar Ltd" };
  await assert.rejects(() => replaceDocText(call, { ...args, find: "Missing" }, "tok"), /must occur once/i);
  await assert.rejects(() => replaceDocText(call, { ...args, find: "t" }, "tok"), /must occur once/i);
  const out = await replaceDocText(call, args, "tok");
  assert.equal(out.revision, "rev_2");
  assert.equal(writes, 1);
  await assert.rejects(() => replaceDocText(call, args, "tok"), /document changed/i);
});

test("drive create verifies the new document and optional starter text", async () => {
  let created = 0;
  const call = async (url, token, body, method = body ? "POST" : "GET") => {
    if (url.includes("/drive/v3/files?fields=")) { created++; return { id: "new_doc", name: body.name, mimeType: "application/vnd.google-apps.document" }; }
    if (url.includes("/drive/v3/files/new_doc?")) return { id: "new_doc", name: "Cedar plan", mimeType: "application/vnd.google-apps.document" };
    if (url.includes("/documents/new_doc?includeTabsContent=true")) return docResponse("rev_1", "Starter text\n");
    if (url.includes("/documents/new_doc:batchUpdate")) return { documentId: "new_doc" };
    throw Error("Unexpected " + url);
  };
  const out = await createDriveDoc(call, { title: "Cedar plan", text: "Starter text" }, "tok");
  assert.equal(out.id, "new_doc");
  assert.equal(created, 1);
  await assert.rejects(() => createDriveDoc(call, { title: "" }, "tok"), /title/i);
});

test("calendar event update and delete verify the provider state", async () => {
  let event = { id: "evt_1", summary: "Old", start: { dateTime: "2026-12-21T09:00:00.000Z" }, end: { dateTime: "2026-12-21T09:30:00.000Z" } };
  let deleted = false;
  const call = async (url, token, body, method = body ? "POST" : "GET") => {
    if (method === "DELETE") { deleted = true; return {}; }
    if (method === "PATCH") { event = { ...event, summary: body.summary, start: body.start, end: body.end }; return event; }
    if (deleted) { const error = Error("missing"); error.status = 404; throw error; }
    return event;
  };
  const args = { eventId: "evt_1", calendar_id: "a@b.co", title: "New", start: "2026-12-21T10:00:00.000Z", end: "2026-12-21T10:30:00.000Z" };
  const updated = await updateCalendarEvent(call, args, "tok");
  assert.equal(updated.id, "evt_1");
  const removed = await deleteCalendarEvent(call, args, "tok");
  assert.match(removed.result, /cancelled/i);
});

test("Drive sharing verifies the permission and sends no notification email", async () => {
  const calls = [];
  const call = async (url, token, body, method = body ? "POST" : "GET") => {
    calls.push({ url, body, method });
    if (url.includes("/permissions?sendNotificationEmail=false")) return { id: "perm_1", emailAddress: body.emailAddress, role: body.role, type: "user" };
    if (url.includes("/permissions/perm_1")) return { id: "perm_1", emailAddress: "client@example.test", role: "reader", type: "user" };
    if (url.includes("/files/file_1?")) return { id: "file_1", name: "Proposal", mimeType: "application/vnd.google-apps.document" };
    throw Error("Unexpected " + url);
  };
  const shared = await shareDriveFile(call, { fileId: "file_1", email: "client@example.test", role: "reader" }, "tok");
  assert.match(shared.result, /No email invitation/);
  assert.ok(calls[0].url.includes("sendNotificationEmail=false"));
  await assert.rejects(() => shareDriveFile(call, { fileId: "file_1", email: "bad", role: "reader" }, "tok"), /recipient email/);
  await assert.rejects(() => shareDriveFile(call, { fileId: "file_1", email: "a@b.co", role: "owner" }, "tok"), /reader, commenter or writer/);
  const meta = await readDriveMeta(call, { id: "file_1" }, "tok");
  assert.equal(meta.name, "Proposal");
});

test("calendar cancellation is idempotent when the event is already absent", async () => {
  const calls = [];
  const call = async (url, token, body, method = body ? "POST" : "GET") => {
    calls.push(method || "GET");
    const error = Error("missing");
    error.status = 404;
    throw error;
  };
  const out = await deleteCalendarEvent(call, { eventId: "evt_1", calendar_id: "a@b.co" }, "tok");
  assert.match(out.result, /already cancelled|absent/i);
  assert.equal(calls[0], "DELETE");
});
