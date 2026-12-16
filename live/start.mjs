import "./build.mjs";
import { applyMigrations } from "./database.mjs";
import { readGoogleFiles, GoogleFilesError } from "./google-files.mjs";
import { buildGmailMessage, writeGmailReply } from "./gmail-reply.mjs";
import { readSheetSnapshot, updateSheetRow } from "./sheets-update.mjs";
import { appendDoc, appendSheetRow, replaceDocText, createDriveDoc, updateCalendarEvent, deleteCalendarEvent, readDriveMeta, shareDriveFile } from "./google-write.mjs";
import { readGmail, GmailReadError } from "./gmail-read.mjs";
import { readGmailExtras, writeGmailDraft } from "./gmail-drafts.mjs";
import { codelabAPI } from "./codelab.mjs";
import { browserAPI, closeAllBrowsers } from "./browser-runner.mjs";
import { createGoogleOAuth } from "./oauth.mjs";
import { AssistantError, RateLimited, payload } from "./providers.js";
const { default: app } = await import("../dist/server/index.js");
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import { spawn } from "node:child_process";

const env = process.env;
const isPractice = env.DESK_PRACTICE === "1" || process.argv.includes("--practice");
process.umask(0o077);
mkdirSync(".local", { recursive: true });
const db = new DatabaseSync(isPractice ? ".local/practice.sqlite" : ".local/live.sqlite");
applyMigrations(db);
const DB = {
  prepare(sql) {
    const stmt = db.prepare(sql);
    return {
      bind(...args) {
        return {
          first: () => stmt.get(...args),
          run: () => ({ meta: stmt.run(...args) }),
          all: () => ({ results: stmt.all(...args) }),
        };
      },
    };
  },
};
const git = "https://api.github.com/repos/";
const calendar = "https://www.googleapis.com/calendar/v3";
const mail = "https://gmail.googleapis.com/gmail/v1/users/me";
async function call(url, token, body, method = body ? "POST" : "GET") {
  const res = await fetch(url, {
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      "user-agent": "account-desk",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    method,
    body: body ? JSON.stringify(body) : undefined,
    redirect: "error",
    signal: AbortSignal.timeout(25000),
  });
  if (!res.ok) {
    void res.body?.cancel().catch(() => {});
    const error = Error("No provider receipt.");
    error.status = res.status;
    throw error;
  }
  if (res.status === 204) return {};
  const text = await res.text();
  if (!text.trim()) return {};
  try { return JSON.parse(text); } catch { return {}; }
}
async function execute(method, a, token) {
  if (method === "search_commits") {
    const data = await call(
      git + a.repository_full_name + "/commits?per_page=5",
      token,
    );
    return {
      commits: data.map((c) => ({ sha: c.sha, message: c.commit.message })),
    };
  }
  if (!token) throw Error("Google not configured.");
  if (method === "get_profile") {
    const profile = await call(mail + "/profile?fields=emailAddress", token);
    return { email: profile.emailAddress };
  }
  if (method === "drive_identity") {
    const about = await call(
      "https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)",
      token,
    );
    return { email: about.user?.emailAddress };
  }
  if (method === "docs_append") {
    return appendDoc(call, { id: a.id, tabId:a.tabId, revision: a.revision, text: a.text }, token);
  }
  if (method === "sheets_append") {
    return appendSheetRow(call, { id: a.id, range: a.range, row: a.row }, token);
  }
  if (method === "sheets_snapshot") return readSheetSnapshot(call,token,a);
  if (method === "sheets_update") return updateSheetRow(call,token,a);
  if (method === "list_calendars") {
    // Only the primary identity is needed by the private approval flow.
    const entry = await call(
      calendar + "/users/me/calendarList/primary?fields=id,primary,accessRole",
      token,
    );
    return {
      calendars: [
        { id: entry.id, primary: entry.primary, access_role: entry.accessRole },
      ],
    };
  }
  if (method === "get_availability") {
    const data = await call(calendar + "/freeBusy", token, {
      timeMin: a.time_min,
      timeMax: a.time_max,
      items: [{ id: a.calendar_ids[0] }],
    });
    return { calendars: [data.calendars[a.calendar_ids[0]]] };
  }
  if (method === "draft_update" || method === "draft_delete" || method === "draft_send") {
    return writeGmailDraft(call, token, method, a);
  }
  if (method === "drive_create") return createDriveDoc(call, a, token);
  if (method === "drive_meta") return readDriveMeta(call, a, token);
  if (method === "drive_share") return shareDriveFile(call, a, token);
  if (method === "docs_replace") return replaceDocText(call, a, token);
  if (method === "update_event") return updateCalendarEvent(call, a, token);
  if (method === "delete_event") return deleteCalendarEvent(call, a, token);
  if (method === "create_event") {
    return call(
      calendar +
        "/calendars/" +
        encodeURIComponent(a.calendar_id) +
        "/events?sendUpdates=none",
      token,
      {
        summary: a.title,
        start: { dateTime: a.start_time },
        end: { dateTime: a.end_time },
        visibility: "private",
      },
    );
  }
  if (method === "create_draft" || method === "send_email") {
    const mailbox = await call(mail + "/profile?fields=emailAddress", token);
    if (mailbox.emailAddress !== a.from_address)
      throw Error("Sender account changed.");
    if (!/^[a-z0-9_.+%-]+@[a-z0-9.-]+$/i.test(mailbox.emailAddress))
      throw Error("Account unavailable.");
    const fields = { from:mailbox.emailAddress, to:a.to, subject:a.subject, body:a.payload.body.content };
    if (a.thread_id) return writeGmailReply(call, token, method, {...fields,threadId:a.thread_id,sourceId:a.in_reply_to});
    const message = { raw:buildGmailMessage(fields) };
    return method === "create_draft"
      ? call(mail + "/drafts", token, { message })
      : call(mail + "/messages/send", token, message);
  }
  throw Error("Unsupported action.");
}
async function googleRead(method, args, token) {
  const mailRead = method === "search_emails" || method === "get_thread";
  const mailExtra = ["draft_list", "draft_read", "attachment_get"].includes(method);
  const provider = mailRead || mailExtra ? "Gmail" : "Google Workspace";
  const read = mailRead ? readGmail : mailExtra ? readGmailExtras : readGoogleFiles;
  // Each request has its own deadline; the overall read is also bounded.
  const deadline = AbortSignal.timeout(20000);
  try {
    const structuredContent = await read(async (url) => {
      const response = await fetch(url, {
        headers: { accept: "application/json", authorization: "Bearer " + token },
        redirect: "error",
        signal: deadline,
      });
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        if (response.status === 401) throw new GmailReadError(`${provider} access expired. Reconnect in Connections.`);
        if (response.status === 403) throw new GmailReadError(`${provider} denied this read. Check your account and required read scope.`);
        if (response.status === 429) throw new RateLimited(`${provider} quota reached. Wait, then try again.`);
        if (response.status === 404) throw new GmailReadError(`${provider} resource unavailable. Search again.`);
        throw new GmailReadError(`${provider} could not complete the read. Try again later.`);
      }
      return payload(response);
    }, method, args);
    return { status: "success", result: { structuredContent } };
  } catch (error) {
    const message = deadline.aborted ? `${provider} read timed out. Try again.`
      : error instanceof RateLimited || error instanceof GmailReadError || error instanceof GoogleFilesError ? error.message
      : error instanceof AssistantError && error.message === "Response exceeds the size limit."
        ? `${provider} response exceeds the read limit. Open the source directly for its full content.`
        : `${provider} read unavailable. Check your connection and try again.`;
    return { status: "local_google_read_failed", message };
  }
}
function localConnection(provider, override) {
  return {
    async invoke(_id, method, args) {
      const service = method === "search_commits" ? "github" : "google";
      if (provider && provider !== service)
        throw Error("Account scope mismatch.");
      const token =
        override ||
        (service === "github" ? env.DESK_GITHUB_TOKEN : env.DESK_GOOGLE_TOKEN || await oauth.getToken());
      if (service === "google" && !token)
        return { status: "reauthentication_required" };
      if (["search_emails", "get_thread", "draft_list", "draft_read", "attachment_get", "drive_search", "docs_read", "sheets_read"].includes(method))
        return googleRead(method, args, token);
      const structuredContent = await execute(method, args, token);
      return { status: "success", result: { structuredContent } };
    },
  };
}
const port = Number(env.PORT || 5173);
const oauth = createGoogleOAuth(env, port);
const CONNECTORS = localConnection();
function setConnector(provider, account, status, scopes = []) {
  if (!account) return;
  db.prepare(`INSERT INTO connector_meta(owner,provider,account,status,scopes,updated) VALUES(?,?,?,?,?,?)
    ON CONFLICT(owner,provider,account) DO UPDATE SET status=excluded.status,scopes=excluded.scopes,updated=excluded.updated`)
    .run("local-owner", provider, account, status, JSON.stringify(scopes), Date.now());
}
async function localOps(d, _owner, _env, now) {
  if (typeof d.op === "string" && d.op.startsWith("codelab:")) {
    if (isPractice) return { status: 403, error: "Code lab is unavailable in practice mode." };
    return await codelabAPI(d, now);
  }
  if (typeof d.op === "string" && d.op.startsWith("browser:")) {
    if (isPractice) return { status: 403, error: "Browser automation is unavailable in practice mode." };
    return await browserAPI(d, env);
  }
  if (d.op === "oauth:status") return oauth.status();
  if (d.op === "oauth:disconnect") {
    if (isPractice) return { status: 403, error: "Google OAuth is unavailable in practice mode." };
    const current = oauth.status();
    await oauth.disconnect();
    if (current.account) setConnector("google", current.account, "disconnected", current.scopes);
    return oauth.status();
  }
  return { status: 404, error: "Unavailable local operation." };
}
const host = "127.0.0.1:" + port;
const secret = randomBytes(32).toString("hex");
const baseRuntime = {
  DB,
  DESK_LOGIN_URL: env.DESK_LOGIN_URL,
  DESK_REGISTER_URL: env.DESK_REGISTER_URL,
  DESK_MCP_SERVERS: env.DESK_MCP_SERVERS,
  DESK_MCP_URL: env.DESK_MCP_URL,
  DESK_MCP_PROTOCOL: env.DESK_MCP_PROTOCOL,
  DESK_LOCAL_GOOGLE: false,
  DESK_LOCAL_GITHUB: Boolean(env.DESK_GITHUB_TOKEN),
  DESK_MCP_TOOLS: env.DESK_MCP_TOOLS,
  DESK_LOCAL: true,
  DESK_PRACTICE: isPractice,
  DESK_SLACK_CHANNEL: env.DESK_SLACK_CHANNEL,
  DESK_NOTION_PAGE: env.DESK_NOTION_PAGE,
};
const server = createServer(async (req, res) => {
  try {
    if (
      req.headers.host !== host ||
      !req.url.startsWith("/") ||
      req.url.startsWith("//") ||
      (req.headers["sec-fetch-site"] === "cross-site" && req.method !== "GET")
    ) {
      res.writeHead(403).end();
      return;
    }
    const h = new Headers({
      "content-type": req.headers["content-type"] || "",
      origin: req.headers.origin || "",
    });
    const auth = req.headers.cookie
      ?.split(/;\s*/)
      .includes("account_desk=" + secret);
    if (req.method === "GET" && req.url.startsWith("/oauth/google/start")) {
      if (!auth) { res.writeHead(401, { "content-type": "text/plain" }).end("Open the Account Desk workspace first."); return; }
      const target = oauth.startUrl();
      if (!target) { res.writeHead(503, { "content-type": "text/plain", "cache-control": "no-store" }).end("Set DESK_GOOGLE_CLIENT_ID to enable Google sign-in."); return; }
      res.writeHead(302, { location: target, "cache-control": "no-store" }).end();
      return;
    }
    if (req.method === "GET" && req.url.startsWith("/oauth/google/callback")) {
      const result = await oauth.handleCallback(new URL(req.url, "http://" + host));
      if (result.ok) {
        setConnector("google", result.account, "connected", result.scope.split(/\s+/).filter(Boolean));
        res.writeHead(302, { location: "/#connections?oauth=success", "cache-control": "no-store" }).end();
      } else {
        res.writeHead(302, { location: "/#connections?oauth=error", "cache-control": "no-store" }).end();
      }
      return;
    }
    if (auth) h.set("oai-authenticated-user-id", "local-owner");
    if (req.method === "GET" && req.url === "/")
      res.setHeader(
        "Set-Cookie",
        "account_desk=" + secret + "; HttpOnly; SameSite=Strict; Path=/",
      );
    const r = new Request("http://" + host + req.url, {
      method: req.method,
      headers: h,
      ...(req.method === "POST"
        ? { body: Readable.toWeb(req), duplex: "half" }
        : {}),
    });
    const oauthState = oauth.status();
    const runtime = {
      ...baseRuntime,
      DESK_LOCAL_GOOGLE: Boolean(env.DESK_GOOGLE_TOKEN || oauthState.connected),
      DESK_OAUTH_CONFIGURED: oauthState.configured,
      DESK_OAUTH_CONNECTED: oauthState.connected,
      DESK_OAUTH_ACCOUNT: oauthState.account,
      DESK_OAUTH_EXPIRED: oauthState.expired,
    };
    const result = await app.fetch(r, runtime, {
      props: { CONNECTORS, localConnection, localOps },
    });
    res.writeHead(result.status, Object.fromEntries(result.headers));
    res.end(new Uint8Array(await result.arrayBuffer()));
  } catch {
    res.writeHead(500).end();
  }
});
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    void closeAllBrowsers().finally(() => process.exit(0));
  });
}
server.listen(port, "127.0.0.1", () => {
  const url = "http://" + host + "/";
  console.log("Account Desk is listening at " + url);
  if (env.DESK_OPEN === "1") {
    const command =
      process.platform === "darwin"
        ? "open"
        : process.platform === "win32"
          ? "explorer.exe"
          : "xdg-open";
    const child = spawn(command, [url], { detached: true, stdio: "ignore" });
    child.on("error", () =>
      console.log("Open the printed address in a browser."),
    );
    child.unref();
  }
});
