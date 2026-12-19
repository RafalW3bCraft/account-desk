// Test process only: no actual provider requests may leave this browser fixture.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
const fixturePath = process.env.DESK_BROWSER_FIXTURE;
const account = "operator@example.test";
const gmail = "https://gmail.googleapis.com/gmail/v1/users/me";
const fields = ["From", "Reply-To", "Subject", "Message-ID"];
const headers = [["From", "Cedar <client@example.test>"], ["Reply-To", "client@example.test"], ["Subject", "Cedar renewal"], ["Message-ID", "<cedar@example.test>"]].map(([name, value]) => ({ name, value }));
const document = (state) => ({
  documentId: "cedar_doc", title: "Cedar renewal proposal", revisionId: state.revision,
  tabs: [{ tabProperties: { tabId: "tab_notes", title: "Meeting notes" }, documentTab: { body: { content: [{ paragraph: { elements: [{ textRun: { content: state.docText } }] } }] } } }],
});
const message = { id: "cedar_message", threadId: "cedar_thread", payload: { mimeType: "text/plain", headers, body: { data: Buffer.from("Can we confirm the rollout training scope?").toString("base64url") } } };
const ok = (data) => Response.json(data);
const noContent = () => new Response(null, { status: 204 });
const readState = () => JSON.parse(readFileSync(fixturePath, "utf8"));
const writeState = (state) => writeFileSync(fixturePath, JSON.stringify(state));
const draftHeaders = (raw) => {
  const text = Buffer.from(raw, "base64url").toString("utf8");
  const block = text.split(/\r?\n\r?\n/)[0];
  const map = {};
  for (const line of block.replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/)) {
    const at = line.indexOf(":");
    if (at > 0) map[line.slice(0, at).toLowerCase()] = line.slice(at + 1).trim();
  }
  return map;
};
globalThis.fetch = async (value, options = {}) => {
  const url = new URL(value);
  const state = { docText: "Training scope needs confirmation.\n", busy: false, sent: [], ...readState() };
  const auth = new Headers(options.headers).get("authorization");
  assert.equal(auth, "Bearer fictional-local-test-token");
  if (state.authError) return new Response("unauthorized", { status: 401 });
  if (state.rateLimit) return new Response("rate limited", { status: 429, headers: { "retry-after": "60" } });
  const method = options.method || "GET";
  if (url.href.startsWith(gmail + "/profile")) return ok({ emailAddress: account });
  if (url.origin === "https://gmail.googleapis.com" && url.pathname.endsWith("/messages") && method === "GET") {
    if (url.searchParams.get("q") === "NoMatch") return ok({ messages: [] });
    return ok({ messages: [{ id: message.id, threadId: message.threadId }] });
  }
  if (url.href.startsWith(gmail + "/messages/cedar_message?")) {
    if (url.searchParams.getAll("metadataHeaders").length > 1) assert.deepEqual(url.searchParams.getAll("metadataHeaders").sort(), [...fields].sort());
    return ok({ ...message, snippet: "Cedar asks about training." });
  }
  if (url.href.startsWith(gmail + "/threads/cedar_thread?")) return ok({ id: message.threadId, messages: [message] });
  if (url.href.startsWith(gmail + "/drafts?") && method === "GET") return ok({ drafts: state.drafts.map((d) => ({ id: d.id })) });
  if (url.href.includes("/drafts/") && url.searchParams.get("format") === "metadata") {
    const id = url.pathname.split("/").pop();
    const draft = state.drafts.find((d) => d.id === id);
    if (!draft) return new Response("missing", { status: 404 });
    const parsed = draftHeaders(draft.message.raw);
    return ok({ id: draft.id, message: { id: draft.message.id, threadId: draft.message.threadId, payload: { headers: [{ name: "Subject", value: parsed.subject || "" }, { name: "To", value: parsed.to || "" }, { name: "Date", value: "Mon, 16 Dec 2026 09:00:00 +0000" }] } } });
  }
  if (url.href.includes("/drafts/") && url.searchParams.get("format") === "raw") {
    const id = url.pathname.split("/").pop();
    const draft = state.drafts.find((d) => d.id === id);
    if (!draft) return new Response("missing", { status: 404 });
    return ok({ id: draft.id, message: { id: draft.message.id, threadId: draft.message.threadId, raw: draft.message.raw } });
  }
  if (url.href === gmail + "/drafts" && method === "POST") {
    const { message: draft } = JSON.parse(options.body);
    assert.equal(draft.threadId, "cedar_thread");
    assert.match(Buffer.from(draft.raw, "base64url").toString(), /In-Reply-To: <cedar@example.test>/);
    const id = "demo_draft_" + (state.drafts.length + 1);
    state.drafts.push({ id, message: { id: "msg_" + id, ...draft } });
    writeState(state);
    return ok(state.drafts.at(-1));
  }
  if (url.href.includes("/drafts/") && method === "PUT") {
    const id = url.pathname.split("/").pop();
    const draft = state.drafts.find((d) => d.id === id);
    if (!draft) return new Response("missing", { status: 404 });
    const { message: next } = JSON.parse(options.body);
    draft.message = { ...draft.message, ...next };
    writeState(state);
    return ok({ id });
  }
  if (url.href.includes("/drafts/") && method === "DELETE") {
    const id = url.pathname.split("/").pop();
    state.drafts = state.drafts.filter((d) => d.id !== id);
    writeState(state);
    return noContent();
  }
  if (url.href === gmail + "/messages/send" && method === "POST") {
    const body = JSON.parse(options.body);
    if (body.id) {
      const draft = state.drafts.find((d) => d.id === body.id);
      if (!draft) return new Response("missing", { status: 404 });
      state.drafts = state.drafts.filter((d) => d.id !== body.id);
      state.sent = [...(state.sent || []), { id: "sent_1", threadId: draft.message.threadId }];
      writeState(state);
      return ok({ id: "sent_1", threadId: draft.message.threadId });
    }
    state.sent = [...(state.sent || []), { id: "sent_new", threadId: null }];
    writeState(state);
    return ok({ id: "sent_new" });
  }
  if (url.href.startsWith(gmail + "/messages/sent_1?")) return ok({ id: "sent_1", threadId: "cedar_thread" });
  if (url.href.startsWith("https://www.googleapis.com/drive/v3/about?")) return ok({ user: { emailAddress: account } });
  if (url.href.startsWith("https://www.googleapis.com/drive/v3/files?")) return ok({ files: [{ id: "cedar_doc", name: "Cedar renewal proposal", mimeType: "application/vnd.google-apps.document" }] });
  if (url.href.startsWith("https://docs.googleapis.com/v1/documents/cedar_doc?")) return ok(document(state));
  if (url.href === "https://docs.googleapis.com/v1/documents/cedar_doc:batchUpdate" && method === "POST") {
    const body = JSON.parse(options.body);
    const request = body.requests?.[0] || {};
    if (request.insertText) state.docText += request.insertText.text.replace(/^\n/, "") + "\n";
    if (request.replaceAllText) state.docText = state.docText.replace(request.replaceAllText.containsText.text, request.replaceAllText.replaceText);
    state.revision = "rev_" + ((Number(String(state.revision).replace(/\D/g, "")) || 1) + 1);
    writeState(state);
    return ok({ documentId: "cedar_doc" });
  }
  if (url.href.startsWith("https://www.googleapis.com/calendar/v3/users/me/calendarList/primary?")) return ok({ primary: true, accessRole: "owner", id: account });
  if (url.href === "https://www.googleapis.com/calendar/v3/freeBusy") return ok({ calendars: { [account]: { busy: state.busy ? [{ start: JSON.parse(options.body).timeMin, end: JSON.parse(options.body).timeMax }] : [] } } });
  const eventBase = "https://www.googleapis.com/calendar/v3/calendars/";
  if (url.href.startsWith(eventBase)) {
    const match = /^https:\/\/www\.googleapis\.com\/calendar\/v3\/calendars\/[^/]+\/events(?:\/([^?]+))?/.exec(url.href);
    if (match) {
      const events = Array.isArray(state.events) ? state.events : [];
      const id = match[1] ? decodeURIComponent(match[1]) : "";
      if (method === "POST" && !id) {
        const body = JSON.parse(options.body);
        const event = { id: "evt_" + (events.length + 1), summary: body.summary, start: body.start, end: body.end, visibility: body.visibility || "private", attendees: body.attendees || [] };
        state.events = [...events, event];
        writeState(state);
        return ok(event);
      }
      const index = events.findIndex((event) => event.id === id);
      if (index < 0) return new Response("missing", { status: 404 });
      if (method === "GET") return ok(events[index]);
      if (method === "PATCH") {
        const body = JSON.parse(options.body);
        events[index] = { ...events[index], summary: body.summary, start: body.start, end: body.end };
        state.events = events;
        writeState(state);
        return ok(events[index]);
      }
      if (method === "DELETE") {
        events.splice(index, 1);
        state.events = events;
        writeState(state);
        return noContent();
      }
    }
  }
  throw Error("Browser fixture refused unexpected provider destination: " + method + " " + url.origin + url.pathname);
};
