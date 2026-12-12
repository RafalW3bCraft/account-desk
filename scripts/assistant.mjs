import { clients, initial, brief, classify, act } from "../src/agent.mjs";
import { api, check, mcp, AssistantError } from "./connectors.mjs";
import { localProviders } from "./local-providers.mjs";
import { randomUUID, createHash } from "node:crypto";

const gmail = "https://gmail.googleapis.com/gmail/v1/users/me";
const calendar = "https://www.googleapis.com/calendar/v3";
const runway = "https://api.dev.runwayml.com/v1";
const runHeaders = { "X-Runway-Version": "2024-11-06" };
const titles = {
  brief: "Prepare a client brief",
  onboard: "Start onboarding in the workspace",
  followup: "Plan a follow-up in the workspace",
  login: "Open sign-in in a new tab",
  register: "Open registration in a new tab",
  inbox: "Read up to three Account Desk demo subjects",
  draft: "Create a Gmail draft to myself",
  send: "Send Gmail to myself",
  calendar: "Create a private 30-minute event, no guests",
  voice: "Generate spoken audio · uses credits",
  video: "Generate a five-second Runway video · uses credits",
  task: "Check Runway video status",
  mcp: "Run an approved MCP tool",
};
const settings = ["nim", "model", "google", "voiceKey", "voiceId", "runway", "mcpToken"];
const defaultModel = "meta/llama-3.3-70b-instruct";
function trusted(raw) {
  if (!raw) return "";
  const u = new URL(raw);
  check(
    u.protocol === "https:" && !u.username && !u.password && !u.search && !u.hash,
    "Use a configured HTTPS address without embedded credentials.",
  );
  return u.href;
}
function localIntent(text) {
  for (const [re, action] of [
    [/sign in|login/i, "login"],
    [/sign up|register/i, "register"],
    [/read.*mail|inbox/i, "inbox"],
    [/voice|aloud|elevenlabs/i, "voice"],
    [/video|runway/i, "video"],
    [/draft/i, "draft"],
    [/send.*mail/i, "send"],
    [/mcp/i, "mcp"],
  ])
    if (re.test(text)) return action;
  return classify(text) || "none";
}
function state() {
  return {
    config: { model: defaultModel },
    pending: new Map(),
    jobs: new Map(),
    history: new Map(),
    tools: [],
    attempts: new Map(),
    until: Date.now() + 1800000,
  };
}
export function createAssistant({
  http = fetch,
  sampleUrl,
  env = {},
  getDesk = () => ({ revision: 0, state: initial() }),
  claim,
} = {}) {
  const sessions = new Map();
  const clean = () => {
    for (const [k, v] of sessions) if (v.until <= Date.now()) sessions.delete(k);
  };
  setInterval(clean, 60000).unref();
  const remote = trusted(env.DESK_MCP_URL);
  const portal = { login: trusted(env.DESK_LOGIN_URL), register: trusted(env.DESK_REGISTER_URL) };
  const allowed = (env.DESK_MCP_TOOLS || "")
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  return async function handle(owner, client, d) {
    check(
      owner && Object.hasOwn(clients, client) && d && typeof d.op === "string",
      "Choose an active workspace.",
    );
    clean();
    if (d.op === "disconnect") sessions.delete(owner);
    if (!sessions.has(owner)) sessions.set(owner, state());
    const s = sessions.get(owner),
      c = clients[client];
    const current = getDesk(owner, client);
    const now = Date.now();
    const profile = () => ({
      nim: Boolean(s.config.nim),
      model: s.config.model,
      google: Boolean(s.config.google),
      voice: Boolean(s.config.voiceKey && s.config.voiceId),
      runway: Boolean(s.config.runway),
      remote: remote || null,
      mcp: s.config.useRemote ? "custom" : "sample",
      portal,
      tools: s.tools,
      until: s.until,
      booking: current.state.booking,
      job: s.jobs.get(client) || null,
    });
    if (d.op === "status" || d.op === "disconnect") return profile();
    if (d.op === "setup") {
      const config = { ...s.config };
      for (const k of settings) {
        if (!d[k]) continue;
        check(typeof d[k] === "string" && /^[!-~]{1,4096}$/.test(d[k]), "Invalid credential or identifier.");
        config[k] = d[k];
      }
      check(
        /^[\w./-]{1,150}$/.test(config.model) && (!config.voiceId || /^[\w-]{1,100}$/.test(config.voiceId)),
        "Invalid model or voice ID.",
      );
      if (d.mcp !== undefined) config.useRemote = d.mcp === "custom";
      if (config.useRemote)
        check(remote && allowed.length, "Configure DESK_MCP_URL and DESK_MCP_TOOLS on the server first.");
      s.config = config;
      s.pending.clear();
      s.tools = [];
      s.history.clear();
      s.until = now + 1800000;
      return profile();
    }
    const key = s.config;
    const valid = () =>
      check(
        sessions.get(owner) === s && s.config === key && Date.now() < s.until,
        "Settings expired or changed. Review again.",
      );
    const mcpUrl = key.useRemote ? remote : sampleUrl;
    const token = key.useRemote ? key.mcpToken : null;
    const count = Array.from(s.attempts.keys()).filter((t) => t > now - 60000);
    for (const t of s.attempts.keys()) if (t <= now - 60000) s.attempts.delete(t);
    check(count.length < 20, "Too many requests. Wait a minute.");
    s.attempts.set(now + Math.random(), true);
    if (d.op === "discover") {
      check(mcpUrl, "No MCP server configured.");
      const tools = await mcp(http, mcpUrl, token);
      valid();
      s.tools = tools.filter((t) => !key.useRemote || allowed.includes(t.name));
      return profile();
    }
    if (d.op === "cancel") {
      if (s.pending.get(client)?.id === d.id) s.pending.delete(client);
      return { ok: true };
    }
    if (d.op === "approve") {
      const p = s.pending.get(client);
      check(
        p && p.id === d.id && d.approved === true && p.expires > now && p.revision === current.revision,
        "Approval is no longer valid. Review a fresh proposal.",
      );
      s.pending.delete(client);
      const { action, text } = p;
      if (action === "brief") return { text: brief(c, current.state) };
      if (action === "followup" || action === "onboard")
        return { plan: action, revision: p.revision, text: "Open the task room to review the next step." };
      if (action === "login" || action === "register")
        return {
          url: p.url,
          demoAction: p.demoAction,
          revision: p.revision,
          text: p.demoAction
            ? "The approved demo form is visible below. Open the task room to confirm its inbox message."
            : "Continue in your browser. Enter credentials and handle verification on the site.",
        };
      const lock = () => {
        valid();
        const signature = createHash("sha256")
          .update(JSON.stringify([action, text, p.slot, p.tool, p.args, p.target]))
          .digest("hex");
        if (claim)
          check(
            claim(owner, client, signature, current.revision),
            "Already attempted or the workspace changed. Check the destination before repeating.",
          );
      };
      if (action === "mcp") {
        check(
          s.tools.some((x) => x.name === p.tool),
          "Discover the server again.",
        );
        if (key.useRemote) lock();
        return mcp(http, mcpUrl, token, p.tool, p.args);
      }
      if (action === "voice") {
        lock();
        const voice = localProviders(
          { ELEVENLABS_API_KEY: key.voiceKey, ELEVENLABS_VOICE_ID: key.voiceId },
          http,
        );
        const r = await voice.invoke(client, "voice-generate", text);
        return { audio: r.audio, text: "Audio ready." };
      }
      if (action === "video") {
        lock();
        const task = await api(
          http,
          runway + "/text_to_video",
          key.runway,
          { model: "gen4.5", promptText: text, ratio: "1280:720", duration: 5 },
          runHeaders,
        );
        check(
          typeof task.id === "string" && /^[\w-]+$/.test(task.id),
          "No confirmed video task. Check Runway.",
        );
        s.jobs.set(client, task.id);
        return { text: "Runway task created. Check status from this client.", job: task.id };
      }
      if (action === "task") {
        const task = await api(
          http,
          runway + "/tasks/" + encodeURIComponent(p.target),
          key.runway,
          null,
          runHeaders,
        );
        return {
          text: "Runway · " + String(task.status),
          output: task.output?.[0]?.startsWith("https://") ? task.output[0] : undefined,
        };
      }
      if (action === "inbox") {
        const result = await api(
          http,
          gmail + "/messages?maxResults=3&q=in%3Ainbox%20subject%3A%22Account%20Desk%20demo%22",
          key.google,
        );
        const subjects = [];
        for (const m of (result.messages || []).slice(0, 3)) {
          valid();
          const msg = await api(
            http,
            gmail + "/messages/" + encodeURIComponent(m.id) + "?format=metadata&metadataHeaders=Subject",
            key.google,
          );
          subjects.push(msg.payload?.headers?.find((h) => h.name === "Subject")?.value || "(No subject)");
        }
        return { text: subjects.join("\n") || "No matching demo messages." };
      }
      if (action === "calendar") {
        const end = new Date(Date.parse(p.slot) + 1800000).toISOString();
        check(Date.parse(p.slot) > now && current.state.booking === p.slot, "Book a future time first.");
        const free = await api(http, calendar + "/freeBusy", key.google, {
          timeMin: p.slot,
          timeMax: end,
          items: [{ id: "primary" }],
        });
        const availability = free.calendars?.primary;
        check(
          !availability?.errors?.length && availability?.busy?.length === 0,
          "This time is occupied or availability is unknown.",
        );
        lock();
        const result = await api(http, calendar + "/calendars/primary/events?sendUpdates=none", key.google, {
          summary: "Account Desk demo · " + c.name,
          start: { dateTime: p.slot },
          end: { dateTime: end },
          visibility: "private",
          attendees: [],
        });
        check(result.id, "Check Calendar for a receipt.");
        return { text: "Calendar event confirmed · " + result.id };
      }
      if (action === "draft" || action === "send") {
        lock();
        const raw = Buffer.from(
          [
            "To: " + p.target,
            "Subject: Account Desk demo - " + c.name,
            "MIME-Version: 1.0",
            'Content-Type: text/plain; charset="UTF-8"',
            "",
            text,
          ].join("\r\n"),
        ).toString("base64url");
        const result = await api(
          http,
          gmail + (action === "draft" ? "/drafts" : "/messages/send"),
          key.google,
          action === "draft" ? { message: { raw } } : { raw },
        );
        check(result.id, "Check Gmail for a receipt.");
        return { text: "Gmail confirmed · " + result.id };
      }
      throw new AssistantError("Unsupported operation.");
    }
    check(d.op === "chat" || d.op === "propose", "Unknown assistant command.");
    s.pending.delete(client);
    const ticket = randomUUID();
    s.pending.set(client, { ticket });
    let selectedTool = d.tool;
    let action = d.action,
      reply = "",
      text = d.text || "";
    const overview = brief(c, current.state);
    if (d.op === "chat") {
      const message = String(d.message || "").trim();
      check(message && message.length <= 600, "Enter a request of up to 600 characters.");
      check(
        !Object.values(key).some(
          (v) =>
            typeof v === "string" &&
            v !== key.model &&
            v !== key.voiceId &&
            v.length >= 8 &&
            message.includes(v),
        ) && !/nvapi-|Bearer\s+|sk-[\w-]{12,}/i.test(message),
        "Keep credentials out of chat. Use Connections.",
      );
      try {
        act(initial(), client, "plan", { prompt: message });
      } catch (e) {
        if (e.message.includes("mentions")) throw new AssistantError(e.message);
      }
      if (key.nim) {
        const history = s.history.get(client) || [];
        const response = await api(http, "https://integrate.api.nvidia.com/v1/chat/completions", key.nim, {
          model: key.model,
          temperature: 0.1,
          max_tokens: 450,
          messages: [
            {
              role: "system",
              content:
                "You are Account Desk. Return only JSON with reply, action and text. No markdown. Suggest one action from " +
                Object.keys(titles).join(", ") +
                " or none. Never claim execution. Never request secrets. Use text for proposed mail, speech or video content only. Client: " +
                c.name +
                ". " +
                overview +
                (key.useRemote
                  ? ""
                  : " For MCP supply tool as one of these sample tool names: " +
                    s.tools.map((t) => t.name).join(", ")),
            },
            ...history,
            { role: "user", content: message },
          ],
        });
        valid();
        let parsed;
        try {
          parsed = JSON.parse(
            response.choices[0].message.content.replace(/^\x60{3}(?:json)?|\x60{3}$/g, "").trim(),
          );
        } catch {
          throw new AssistantError("NIM returned an unreadable proposal. Try a shorter request.");
        }
        action = Object.hasOwn(titles, parsed?.action) ? parsed.action : "none";
        if (action === "mcp" && !key.useRemote && s.tools.some((t) => t.name === parsed?.tool))
          selectedTool = parsed.tool;
        reply = String(parsed?.reply || "Review the suggested action.").slice(0, 1600);
        text = typeof parsed?.text === "string" ? parsed.text : "";
        if (s.pending.get(client)?.ticket === ticket)
          s.history.set(
            client,
            [...history, { role: "user", content: message }, { role: "assistant", content: reply }].slice(-6),
          );
      } else {
        action = localIntent(message);
        reply =
          action === "none"
            ? "Try a call brief, onboarding, inbox or follow-up. Connect NVIDIA NIM for open-ended conversation."
            : "I can help with " + c.name + ". Review this step before continuing.";
        if (action === "video") text = message;
      }
    }
    if (action === "none") return { action, reply };
    check(Object.hasOwn(titles, action), "Choose a supported action.");
    const p = {
      action,
      id: randomUUID(),
      revision: current.revision,
      expires: now + 300000,
      reply,
      title: titles[action],
      client: c.name,
    };
    if (["send", "draft", "inbox", "calendar"].includes(action))
      check(key.google, "Connect a Google OAuth access token with the required permissions first.");
    if (["voice", "draft", "send", "video"].includes(action)) {
      check(typeof text === "string" && text.length <= 2000, "Use up to 2,000 characters.");
      p.text = text.trim() || current.state.draft?.body || overview;
    }
    if (action === "send" || action === "draft") {
      const profile = await api(http, gmail + "/profile", key.google);
      check(
        typeof profile.emailAddress === "string" && /^[a-z0-9_.+-]+@[a-z0-9.-]+$/i.test(profile.emailAddress),
        "Gmail identity unavailable.",
      );
      p.target = profile.emailAddress;
      p.subject = "Account Desk demo - " + c.name;
    }
    if (action === "calendar") {
      check(
        current.state.booking && Date.parse(current.state.booking) > now,
        "Book a future demo follow-up first.",
      );
      p.slot = current.state.booking;
      p.target = "Primary Google Calendar";
    }
    if (action === "voice") {
      check(key.voiceId && key.voiceKey, "Set up ElevenLabs first.");
      p.target = key.voiceId;
    }
    if (action === "video") {
      check(key.runway && text.trim() && text.length <= 1000, "Set a Runway key and provide a short prompt.");
      p.target = "Runway Gen-4.5 · 1280 × 720";
    }
    if (action === "task") {
      p.target = s.jobs.get(client);
      check(p.target && key.runway, "No recent Runway task for this client.");
    }
    if (action === "register" || action === "login") {
      p.url = portal[action] || "/portal?client=" + client;
      if (!portal[action]) {
        const desk = current.state;
        if (action === "register") {
          check(!desk.portal?.confirmed, "This demo account already exists. Review it in the task room.");
          check(!(desk.portal?.expires > now), "Registration is pending. Confirm the link in Mailbox.");
        } else {
          check(desk.portal?.confirmed, "Register and verify this demo account first.");
          check(!desk.session, "You are already signed in to this portal.");
        }
        p.demoAction = action;
        p.title = action === "register" ? "Register this fictional account" : "Request a demo sign-in link";
        p.target = "manager@desk.example · included portal";
      }
    }
    if (action === "mcp") {
      const tool = s.tools.find((t) => t.name === selectedTool);
      check(tool, "Discover and choose an approved MCP tool first.");
      check(
        !key.useRemote ||
          (d.args &&
            typeof d.args === "object" &&
            !Array.isArray(d.args) &&
            JSON.stringify(d.args).length <= 2500),
        "Provide a small JSON object.",
      );
      p.tool = tool.name;
      p.args = key.useRemote ? structuredClone(d.args) : { client };
      p.target = mcpUrl;
    }
    valid();
    check(s.pending.get(client)?.ticket === ticket, "A newer request replaced this one.");
    s.pending.set(client, p);
    return p;
  };
}
