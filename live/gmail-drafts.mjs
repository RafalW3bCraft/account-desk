// Local-only Gmail draft lifecycle. Reopening and updating drafts detects
// concurrent edits by hashing the exact raw draft bytes before dispatch.
const gmail = "https://gmail.googleapis.com/gmail/v1/users/me";
const idOk = (value) => typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
const hashOk = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const maxRaw = 1_500_000;
const maxAttachment = 2 * 1024 * 1024;

async function sha256(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
export async function rawHash(raw) {
  return sha256(Buffer.from(raw, "base64url"));
}

function decodeTransfer(body, encoding) {
  const kind = String(encoding || "").trim().toLowerCase();
  if (kind === "base64") return Buffer.from(body.replace(/\s+/g, ""), "base64").toString("utf8");
  if (kind === "quoted-printable") return body.replace(/=\r?\n/g, "").replace(/=([0-9A-F]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  return body;
}
function splitMessage(raw) {
  const text = raw.replace(/\r\n/g, "\n");
  const index = text.indexOf("\n\n");
  if (index < 0) return { headers: parseHeaders(text), body: "" };
  return { headers: parseHeaders(text.slice(0, index)), body: text.slice(index + 2) };
}
function parseHeaders(block) {
  const headers = {};
  const unfolded = block.replace(/\n[ \t]+/g, " ");
  for (const line of unfolded.split("\n")) {
    const at = line.indexOf(":");
    if (at < 1) continue;
    const name = line.slice(0, at).trim().toLowerCase();
    if (!(name in headers)) headers[name] = line.slice(at + 1).trim();
  }
  return headers;
}
function textBody(headers, body, depth = 0) {
  if (depth > 8) return { text: "", omitted: true };
  const type = headers["content-type"] || "text/plain";
  const mime = type.split(";")[0].trim().toLowerCase();
  const boundary = /boundary="?([^";]+)"?/i.exec(type)?.[1];
  if (mime.startsWith("multipart/") && boundary) {
    const parts = body.split(new RegExp("--" + boundary.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?:--)?\\r?\\n?")).slice(1, 40);
    const parsed = parts.map((part) => {
      const split = splitMessage(part.trim());
      return { mime: (split.headers["content-type"] || "text/plain").split(";")[0].trim().toLowerCase(), ...textBody(split.headers, split.body, depth + 1) };
    }).filter((part) => part.text);
    if (mime === "multipart/alternative") return parsed.find((part) => part.mime === "text/plain") || parsed[0] || { text: "", omitted: false };
    return { text: parsed.map((part) => part.text).join("\n\n"), omitted: parsed.some((part) => part.omitted) };
  }
  if (!["text/plain", "text/html"].includes(mime)) return { text: "", omitted: true };
  let decoded = decodeTransfer(body, headers["content-transfer-encoding"]);
  if (mime === "text/html") {
    decoded = decoded.replace(/<(script|style|head|template)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, "").replace(/<[^>]*>/g, " ");
  }
  const omitted = decoded.length > 12000;
  return { text: decoded.slice(0, 12000).trim(), omitted };
}
function decodeEncodedWord(word) {
  const match = /^=\?([^?]+)\?([bBqQ])\?([^?]*)\?=$/.exec(word);
  if (!match) return word;
  try {
    if (match[2].toLowerCase() === "b") return Buffer.from(match[3], "base64").toString("utf8");
    const text = match[3].replaceAll("_", " ").replace(/=([0-9A-F]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    return Buffer.from(text, "latin1").toString("utf8");
  } catch { return word; }
}
function decodeHeader(value) {
  return String(value || "").replace(/\?=\s+=\?/g, "?==?").replace(/=\?[^?]+\?[bBqQ]\?[^?]*\?=/g, decodeEncodedWord);
}
function parseRaw(raw) {
  const { headers, body } = splitMessage(Buffer.from(raw, "base64url").toString("utf8"));
  const { text, omitted } = textBody(headers, body);
  return {
    headers: {
      to: decodeHeader(headers.to).slice(0, 500),
      from: decodeHeader(headers.from).slice(0, 500),
      subject: decodeHeader(headers.subject).slice(0, 500),
      inReplyTo: (headers["in-reply-to"] || "").slice(0, 512),
      references: (headers.references || "").slice(0, 1000),
    },
    body: text,
    omitted,
  };
}

async function mailbox(get) {
  const profile = await get(`${gmail}/profile?fields=emailAddress`);
  const account = profile?.emailAddress;
  if (typeof account !== "string" || !/^[^\s@]{1,120}@[^\s@]{1,120}$/.test(account)) throw Error("Mailbox identity is unavailable.");
  return account;
}

export async function readGmailExtras(get, method, args) {
  const account = await mailbox(get);
  if (args.account && args.account !== account) throw Error("Mailbox account changed. Search again.");
  if (method === "draft_list") {
    const query = typeof args.query === "string" ? args.query.trim().slice(0, 160) : "";
    const params = new URLSearchParams({ maxResults: "10" });
    if (query) params.set("q", query);
    const page = await get(`${gmail}/drafts?${params}`);
    const entries = (Array.isArray(page?.drafts) ? page.drafts : []).slice(0, 10).filter((draft) => idOk(draft?.id));
    const drafts = await Promise.all(entries.map(async (draft) => {
      const full = await get(`${gmail}/drafts/${draft.id}?format=metadata&metadataHeaders=Subject&metadataHeaders=To&metadataHeaders=Date`);
      if (full?.id !== draft.id) throw Error("Draft changed. Refresh the draft list.");
      const headers = Array.isArray(full.message?.payload?.headers) ? full.message.payload.headers : [];
      const header = (name) => String(headers.find((h) => h?.name?.toLowerCase() === name)?.value || "").slice(0, 300);
      return { id: draft.id, messageId: full.message?.id || "", threadId: full.message?.threadId || "", subject: header("subject") || "(No subject)", to: header("to"), date: header("date") };
    }));
    return { account, drafts };
  }
  if (method === "draft_read") {
    if (!idOk(args.draftId)) throw Error("Choose a valid draft.");
    const draft = await get(`${gmail}/drafts/${args.draftId}?format=raw`);
    const raw = draft?.message?.raw;
    if (draft?.id !== args.draftId || !idOk(draft?.message?.id) || typeof raw !== "string" || raw.length > maxRaw || !/^[a-zA-Z0-9_-]+={0,2}$/.test(raw))
      throw Error("Draft unavailable or too large to reopen.");
    const parsed = parseRaw(raw);
    return { account, draft: { id: draft.id, messageId: draft.message.id, threadId: draft.message.threadId || "", ...parsed, rawHash: await rawHash(raw) } };
  }
  if (method === "attachment_get") {
    if (!idOk(args.messageId) || !idOk(args.attachmentId)) throw Error("Choose an attachment from an opened message.");
    const data = await get(`${gmail}/messages/${args.messageId}/attachments/${args.attachmentId}`);
    const size = Number(data?.size);
    if (!Number.isSafeInteger(size) || size < 0) throw Error("Attachment size is unavailable.");
    if (size > maxAttachment) throw Error("Attachment exceeds the 2 MB local download limit. Open Gmail for larger files.");
    const raw = data?.data;
    if (typeof raw !== "string" || raw.length > Math.ceil(maxAttachment * 1.4) || !/^[a-zA-Z0-9_-]+={0,2}$/.test(raw))
      throw Error("Attachment data is unavailable or exceeds the limit.");
    return { account, attachment: { messageId: args.messageId, attachmentId: args.attachmentId, size, base64: Buffer.from(raw, "base64url").toString("base64") } };
  }
  throw Error("Unsupported Gmail draft read.");
}

export async function writeGmailDraft(call, token, method, args) {
  if (!idOk(args.draftId) || !hashOk(args.expectedRawHash)) throw Error("Select a draft and reopen it before changing it.");
  const current = await call(`${gmail}/drafts/${args.draftId}?format=raw`, token);
  const raw = current?.message?.raw;
  if (current?.id !== args.draftId || !idOk(current?.message?.id) || typeof raw !== "string" || raw.length > maxRaw)
    throw Error("Draft unavailable. Refresh drafts before retrying.");
  if ((await rawHash(raw)) !== args.expectedRawHash)
    throw Error("The draft changed since it was reviewed. Reopen it and review again.");
  if (method === "draft_delete") {
    await call(`${gmail}/drafts/${args.draftId}`, token, undefined, "DELETE");
    let absent = false;
    try { await call(`${gmail}/drafts/${args.draftId}?format=raw`, token); }
    catch (error) { if (error?.status === 404) absent = true; }
    if (!absent) throw Error("The draft deletion could not be confirmed. Check Gmail before retrying.");
    return { id: args.draftId, result: "Draft deleted and confirmed absent." };
  }
  if (method === "draft_send") {
    const sent = await call(`${gmail}/messages/send`, token, { id: args.draftId });
    if (!idOk(sent?.id)) throw Error("Gmail did not confirm the sent message.");
    const verified = await call(`${gmail}/messages/${sent.id}?format=minimal`, token);
    if (verified?.id !== sent.id) throw Error("The sent message could not be verified.");
    return { id: sent.id, threadId: sent.threadId || verified.threadId || "", result: "Draft sent and confirmed by Gmail." };
  }
  if (method !== "draft_update") throw Error("Invalid draft operation.");
  const parsed = parseRaw(raw);
  if (parsed.omitted && !parsed.body) throw Error("This draft has unsupported content and cannot be replaced safely.");
  const { buildGmailMessage } = await import("./gmail-reply.mjs");
  const inReplyTo = /^<[a-zA-Z0-9_@.+%-]{1,510}>$/.test(parsed.headers.inReplyTo) ? parsed.headers.inReplyTo : "";
  const nextRaw = buildGmailMessage({ from: parsed.headers.from || args.account, to: args.to, subject: args.subject, body: args.body, threadId: current.message.threadId, inReplyTo });
  const updated = await call(`${gmail}/drafts/${args.draftId}`, token, { message: { raw: nextRaw, ...(current.message.threadId ? { threadId: current.message.threadId } : {}) } }, "PUT");
  if (updated?.id !== args.draftId) throw Error("Gmail did not confirm the updated draft.");
  const verified = await call(`${gmail}/drafts/${args.draftId}?format=raw`, token);
  if (verified?.id !== args.draftId || typeof verified?.message?.raw !== "string" || (await rawHash(verified.message.raw)) !== (await rawHash(nextRaw)))
    throw Error("The updated draft could not be read back exactly. Check Gmail before retrying.");
  return { id: args.draftId, result: "Draft updated and read back." };
}
