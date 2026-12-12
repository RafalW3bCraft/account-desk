import { DeskError, act, brief, clients, fail, initial, slots, sources } from "./agent.mjs";
import { assets } from "./assets.mjs";

const privateHeaders = {
  "cache-control": "private, no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=()",
  "cross-origin-resource-policy": "same-origin",
  "x-frame-options": "SAMEORIGIN",
};
function json(value, status = 200) {
  return Response.json(value, { status, headers: privateHeaders });
}
const github = "connector_76869538009648d5b282a4bb21c3d157",
  gmail = "connector_2128aebfecb84f64a069897515042a44";
async function live(binding, connector, action, args) {
  if (!binding) fail("Live connectors are available in the deployed workspace with your consent.", 503);
  const raw = await binding.invoke(connector, action, args);
  if (raw?.status !== "success")
    fail(
      raw?.status === "reauthentication_required"
        ? "Reconnect your account to continue."
        : "The provider did not confirm this action. Check your connection.",
      raw?.status === "reauthentication_required" ? 401 : 502,
    );
  const result = raw.result;
  if (result?.isError) fail("The provider did not confirm this action.", 502);
  if (result?.structuredContent != null) return result.structuredContent;
  for (const part of result?.content || [])
    if (part.type === "text") {
      try {
        return JSON.parse(part.text);
      } catch {}
    }
  fail("The provider returned an unreadable receipt.", 502);
}
async function allowProviderRequest(db, owner) {
  const windowStart = Math.floor(Date.now() / 60000);
  const result = await db
    .prepare(
      `
    INSERT INTO provider_limits(owner,window_start,calls) VALUES(?,?,1)
    ON CONFLICT(owner) DO UPDATE SET
      calls=CASE WHEN provider_limits.window_start<excluded.window_start THEN 1 ELSE provider_limits.calls+1 END,
      window_start=excluded.window_start
    WHERE provider_limits.window_start<excluded.window_start
       OR (provider_limits.window_start=excluded.window_start AND provider_limits.calls<20)
  `,
    )
    .bind(owner, windowStart)
    .run();
  if (!result.meta.changes)
    fail("Connection request limit reached. Wait one minute before trying again.", 429);
}

// Return status counts only. Never expose provider payloads in the activity feed.
async function operationStatus(db, owner, client) {
  const rows = await db
    .prepare("SELECT status, COUNT(*) AS total FROM operations WHERE owner=? AND client=? GROUP BY status")
    .bind(owner, client)
    .all();
  const counts = { pending: 0, unknown: 0, complete: 0 };
  for (const row of rows.results) if (Object.hasOwn(counts, row.status)) counts[row.status] = row.total;
  return counts;
}

async function operation(db, owner, client, revision, kind, call) {
  const args = [owner, client, kind];
  const claim = await db
    // Recheck the revision in the same statement as the write claim. The
    // calendar availability request may have yielded to a newer review.
    .prepare(
      `INSERT OR IGNORE INTO operations(owner,client,operation,status,receipt)
       SELECT owner,client,?,'pending',NULL FROM desks
       WHERE owner=? AND client=? AND revision=?`,
    )
    .bind(kind, owner, client, revision)
    .run();
  if (!claim.meta.changes) {
    const prior = await db
      .prepare("SELECT status,receipt FROM operations WHERE owner=? AND client=? AND operation=?")
      .bind(...args)
      .first();
    if (!prior) fail("The workspace changed. Refresh and review.");
    if (prior.status === "complete") return JSON.parse(prior.receipt);
    fail("Previous attempt needs reconciliation. Check the provider before repeating.");
  }
  try {
    const receipt = await call();
    await db
      .prepare("UPDATE operations SET status='complete',receipt=? WHERE owner=? AND client=? AND operation=?")
      .bind(JSON.stringify(receipt), ...args)
      .run();
    return receipt;
  } catch (error) {
    await db
      .prepare("UPDATE operations SET status='unknown' WHERE owner=? AND client=? AND operation=?")
      .bind(...args)
      .run();
    fail("The provider did not confirm the write. Check the destination before trying again.", 502);
  }
}
async function liveAction(env, ctx, owner, client, s, action, d) {
  const binding = ctx?.props?.CONNECTORS;
  if (["slack-read", "slack-post", "notion-read", "notion-append", "voice-generate"].includes(action)) {
    const provider = action.split("-")[0];
    if (!env.extras?.info(client)[provider]) fail("Configure this local connection first.", 503);
    const text = brief(clients[client], s);
    if (action.endsWith("-read")) return env.extras.invoke(client, action, text);
    if (d.approved !== true || d.reviewed !== text) fail("Review the current briefing.");
    const mapping = env.extras.info(client);
    const destination =
      provider === "slack" ? mapping.channel : provider === "notion" ? mapping.page : mapping.voiceId;
    if (!destination || d.destination !== destination)
      fail("The destination changed. Reload and review the connection.");
    // Old deployments keyed local writes without a destination. Do not replay
    // them when upgrading, even if a channel or page has since changed.
    const previous = await env.DB.prepare(
      "SELECT status FROM operations WHERE owner=? AND client=? AND operation=?",
    )
      .bind(owner, client, action + "-" + (s.reference || "pending"))
      .first();
    if (previous)
      fail("An earlier version already attempted this update. Check the provider before proceeding.");
    return operation(
      env.DB,
      owner,
      client,
      d.revision,
      JSON.stringify([action, s.reference, destination]),
      async () => {
        const result = await env.extras.invoke(client, action, text);
        if (!result.id) fail("Provider receipt missing. Check the destination.", 502);
        return result;
      },
    );
  }
  if (action === "calendar-live") {
    if (!s.booking || s.booking !== d.slot || Date.parse(s.booking) < Date.now() || d.approved !== true)
      fail("Review a future demo follow-up first.");
    const calendar = "connector_947e0d954944416db111db556030eea6";
    const end = new Date(Date.parse(s.booking) + 30 * 60000).toISOString();
    const prior = await env.DB.prepare(
      "SELECT status,receipt FROM operations WHERE owner=? AND client=? AND operation=?",
    )
      .bind(owner, client, "calendar-" + s.booking)
      .first();
    if (prior?.status === "complete") return JSON.parse(prior.receipt);
    const free = await live(binding, calendar, "search_events", {
      calendar_id: "primary",
      time_min: s.booking,
      time_max: end,
      timezone_str: "UTC",
      max_results: 1,
    });
    if (!Array.isArray(free.events)) fail("Calendar availability could not be verified.", 502);
    if (free.events.length) fail("This time is occupied on your Google Calendar.");
    return operation(env.DB, owner, client, d.revision, "calendar-" + s.booking, async () => {
      const event = await live(binding, calendar, "create_event", {
        calendar_id: "primary",
        attendees: [],
        title: "Account Desk demo · " + clients[client].name + " follow-up",
        start_time: s.booking,
        end_time: end,
        timezone_str: "UTC",
        visibility: "private",
        notify: false,
      });
      if (!event.id) fail("Missing Google Calendar receipt.", 502);
      return { id: event.id };
    });
  }
  if (action === "issue") {
    if (
      typeof d.repo !== "string" ||
      d.repo.split("/").some((part) => part === "." || part === "..") ||
      !/^[A-Za-z0-9_.-]{1,90}\/[A-Za-z0-9_.-]{1,90}$/.test(d.repo) ||
      !Number.isSafeInteger(d.issue) ||
      d.issue < 1
    )
      fail("Enter owner/repository and a positive issue number.", 422);
    const result = await live(binding, github, "fetch_issue", {
      repository_full_name: d.repo,
      issue_number: d.issue,
    });
    return {
      title: result.title || result.issue?.title,
      state: result.issue?.state,
      url: result.url || result.issue?.html_url,
    };
  }
  if (action === "inbox") {
    const result = await live(binding, gmail, "search_emails", {
      query: 'in:inbox subject:"Account Desk demo"',
      max_results: 3,
    });
    const rows = result.emails || result.messages || result.results || result.threads || [];
    if (!Array.isArray(rows)) fail("Unexpected mailbox result.", 502);
    return {
      matches: rows
        .slice(0, 3)
        .map((x) => ({ subject: typeof x?.subject === "string" ? x.subject.slice(0, 250) : "(No subject)" })),
      query: 'in:inbox subject:"Account Desk demo"',
    };
  }
  if (!["live-draft", "live-send"].includes(action)) fail("Unknown connector action.", 404);
  if (!binding) fail("Connect Gmail in the deployed workspace first.", 503);
  if (!s.draft || d.v !== s.draft.v || d.approved !== true) fail("Review and approve the current version.");
  const subject = "Account Desk demo · " + s.draft.subject;
  const key = action + "-" + s.reference + "-" + s.draft.v;
  return operation(env.DB, owner, client, d.revision, key, async () => {
    const args = { to: "me", subject, payload: { mime_type: "text/plain", body: { content: s.draft.body } } };
    const result = await live(binding, gmail, action === "live-send" ? "send_email" : "create_draft", args);
    const id = result.id || result.draft_id || result.message?.id;
    if (!id) fail("Missing provider receipt. Check Gmail before retrying.", 502);
    return { id, destination: "Your connected Gmail account", action };
  });
}
async function parseInput(req) {
  const limit = 12000;
  if (Number(req.headers.get("content-length")) > limit) fail("Request too large.", 413);
  const reader = req.body?.getReader();
  if (!reader) fail("Missing request body.", 400);
  let length = 0,
    text = "";
  const decoder = new TextDecoder("utf-8", { fatal: true });
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) {
        void reader.cancel().catch(() => {});
        fail("Request too large.", 413);
      }
      text += decoder.decode(value, { stream: true });
    }
    const d = JSON.parse(text + decoder.decode());
    if (
      !d ||
      typeof d !== "object" ||
      Array.isArray(d) ||
      typeof d.action !== "string" ||
      !Number.isSafeInteger(d.revision) ||
      d.revision < 0
    )
      fail("Invalid request.", 400);
    return d;
  } catch (error) {
    if (error instanceof DeskError) throw error;
    fail("Invalid JSON.", 400);
  } finally {
    reader.releaseLock();
  }
}
export default {
  async fetch(req, env, ctx) {
    try {
      const url = new URL(req.url),
        path = url.pathname;
      if (req.method === "GET" && Object.hasOwn(assets, path)) {
        const [content, type] = assets[path];
        return new Response(content, {
          headers: {
            ...privateHeaders,
            "content-type": type,
            "content-security-policy":
              "default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; frame-src 'self'; media-src 'self' blob:; frame-ancestors 'self'; base-uri 'none'; form-action 'self'",
          },
        });
      }
      if (!path.startsWith("/api/")) return json({ error: "Not found" }, 404);
      const owner = req.headers.get("oai-authenticated-user-id");
      if (!owner) fail("Sign in to open your workspace.", 401);
      const client = url.searchParams.get("client") || "acme";
      if (!Object.hasOwn(clients, client)) fail("Unknown client.", 404);
      const read = path === "/api/state";
      if (!read && path !== "/api/live" && path !== "/api/action") fail("Not found.", 404);
      if (req.method !== (read ? "GET" : "POST")) fail("Method not allowed.", 405);
      if (req.headers.get("sec-fetch-site") === "cross-site") fail("Open the workspace directly.", 403);
      let d;
      if (!read) {
        if (req.headers.get("origin") !== url.origin) fail("Use the workspace form to submit.", 403);
        const mime = req.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
        if (mime !== "application/json") fail("Expected a JSON request.", 415);
        d = await parseInput(req);
      }
      const db = env.DB;
      await db
        .prepare("INSERT OR IGNORE INTO desks(owner,client,payload) VALUES(?,?,?)")
        .bind(owner, client, JSON.stringify(initial()))
        .run();
      const row = await db
          .prepare("SELECT revision,payload FROM desks WHERE owner=? AND client=?")
          .bind(owner, client)
          .first(),
        s = JSON.parse(row.payload);
      const other = await db
        .prepare("SELECT json_extract(payload,'$.booking') slot FROM desks WHERE owner=? AND client<>?")
        .bind(owner, client)
        .all();
      const busy = other.results.map((r) => r.slot).filter(Boolean);
      if (req.method === "GET" && path === "/api/state")
        return json({
          state: s,
          providerStatus: await operationStatus(db, owner, client),
          revision: row.revision,
          client: clients[client],
          sources: sources(clients[client]),
          brief: brief(clients[client], s),
          slots: slots(new Date(), busy),
          local: env.extras?.info(client) || {},
          hosted: Boolean(ctx?.props?.CONNECTORS),
        });
      if (d.revision !== row.revision) fail("The workspace changed. Refresh and review.");
      if (path === "/api/live") {
        await allowProviderRequest(db, owner);
        return json(await liveAction(env, ctx, owner, client, s, d.action, d));
      }
      act(s, client, d.action, d, busy);
      const changed = await db
        .prepare("UPDATE desks SET payload=?,revision=revision+1 WHERE owner=? AND client=? AND revision=?")
        .bind(JSON.stringify(s), owner, client, row.revision)
        .run();
      if (!changed.meta.changes) fail("Another update finished first. Refresh and review.");
      return json({ ok: true });
    } catch (e) {
      if (e instanceof DeskError) return json({ error: e.message }, e.status);
      if (String(e?.message).includes("desk_slot"))
        return json({ error: "That slot was just booked. Choose another." }, 409);
      return json({ error: "The workspace could not complete the request." }, 500);
    }
  },
};
