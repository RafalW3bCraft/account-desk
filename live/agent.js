// Deterministic, bounded agent planner and task state machine. The planner
// never invents recipients, times, file IDs or outcomes: missing information
// becomes an explicit question, and writes go through the existing
// owner-bound single-use approval ledger.
import { getTool, validateToolInput } from "./registry.js";
import { recordAudit } from "./audit.js";
import { AssistantError } from "./providers.js";

const taskIdOk = (value) => typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const agentText = (value, max, min = 1) => typeof value === "string" && value.trim().length >= min && value.length <= max && ![...value].some((c) => c.charCodeAt(0) < 32 && !"\n\r\t".includes(c));
const taskExpiry = 7 * 86400000;
const taskLimit = 40;
const agentHalf = 1800000;
const readTools = new Set(["gmail.search", "gmail.thread", "gmail.drafts", "drive.search", "docs.read", "sheets.read", "calendar.availability", "github.commits", "github.handoff", "memory.search", "skills.catalog", "browser.inspect"]);

const toolKind = (id) => getTool(id)?.kind || "read";
const isRead = (id) => readTools.has(id) || toolKind(id) === "read";
const isAuto = (id) => isRead(id) || id === "codelab.run";

function defaultStart(now) {
  const step = 30 * 60000;
  return new Date(Math.ceil((now + 3600000) / step) * step).toISOString();
}

function extractGoal(goal) {
  const text = goal.trim();
  const urls = text.match(/https:\/\/[^\s"'<>]+/g) || [];
  const withoutUrls = text.replace(/https:\/\/[^\s"'<>]+/g, " ");
  const repo = /\b([A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_-][A-Za-z0-9_.-]{0,99})\b/.exec(withoutUrls)?.[1] || "";
  const email = /\b[a-z0-9_.+%-]{1,64}@[a-z0-9.-]+\.[a-z]{2,}\b/i.exec(withoutUrls)?.[0] || "";
  const about = /\babout\s+(?:the\s+)?(.+?)(?=\s*(?:,|;|\band\b|\bthen\b|[.!?]|$))/i.exec(text)?.[1]?.trim() || "";
  const quoted = /["“]([^"”]{2,80})["”]/.exec(text)?.[1]?.trim() || "";
  return { text, lower: text.toLowerCase(), url: urls[0] || "", repo, email, topic: about || quoted };
}

const followupExample = "Find the latest message about the Cedar renewal, check the proposal in Drive, find two times next week, prepare my reply and meeting note, then show me exactly what you need me to approve.";

export function planGoal(goal, provided = {}, context = {}, now = Date.now()) {
  const g = extractGoal(goal);
  const inputs = { ...provided };
  if (!inputs.topic && g.topic) inputs.topic = g.topic.slice(0, 160);
  if (!inputs.repository && g.repo) inputs.repository = g.repo;
  if (!inputs.url && g.url) inputs.url = g.url;
  if (!inputs.email && g.email) inputs.email = g.email;
  if (!inputs.zone) inputs.zone = typeof context.zone === "string" && context.zone ? context.zone : "UTC";
  if (!inputs.start) inputs.start = defaultStart(now);
  const make = (id, tool, title, input, dependsOn = []) => ({ id, tool, title, input, dependsOn });
  const base = { inputs, summary: "", steps: [], requiresApproval: false, question: null, status: "planned" };

  // Flagship cross-app client follow-up.
  const followup =
    /(thread|message|email|inbox)/.test(g.lower) &&
    /(proposal|drive|doc|file)/.test(g.lower) &&
    /(time|slot|availability|calendar|next week)/.test(g.lower) &&
    /(reply|draft|note|follow)/.test(g.lower);
  if (followup) {
    if (!inputs.topic) {
      return { ...base, intent: "client_followup", title: "Client follow-up", summary: "Find the latest client message and proposal, check availability, then prepare a reply and meeting note for approval.",
        question: { field: "topic", question: "Which client or topic should I search for? For example: Cedar renewal." } };
    }
    const topic = inputs.topic.slice(0, 160);
    const steps = [
      make("s1", "gmail.search", "Find the latest Gmail thread", { query: topic }),
      make("s2", "drive.search", "Find the proposal in Drive", { query: topic }),
      make("s3", "calendar.availability", "Find two organizer times", { start: inputs.start, zone: inputs.zone }),
      make("s4", "gmail.thread", "Read the latest thread message", {}, ["s1"]),
      make("s5", "docs.read", "Read the current proposal", {}, ["s2"]),
      make("s6", "gmail.draft", "Prepare threaded reply draft", {}, ["s3", "s4", "s5"]),
      make("s7", "docs.append", "Prepare meeting note append", {}, ["s4", "s5"]),
    ];
    return { ...base, intent: "client_followup", title: `Client follow-up · ${topic}`.slice(0, 120),
      summary: "Read the selected thread and proposal, check organizer availability, then prepare a reply draft and meeting note. Both writes need separate approval; nothing is sent automatically.",
      steps, requiresApproval: true, inputs };
  }

  // Public project handoff.
  if (inputs.repository && /(handoff|project|commit|issue|repo|repository|github)/.test(g.lower)) {
    return { ...base, intent: "github_handoff", title: `Project handoff · ${inputs.repository}`.slice(0, 120),
      summary: "Read public repository activity through the read-only project handoff tool.",
      steps: [make("s1", "github.handoff", "Prepare public project handoff", { repository: inputs.repository })] };
  }

  // Code lab.
  if (/\b(run|execute|test)\b/.test(g.lower) && /\b(python|javascript|js|node)\b/.test(g.lower)) {
    const language = /python/.test(g.lower) ? "python" : "javascript";
    const fenced = /```(?:python|javascript|js|node)?\s*\n([\s\S]{1,20000}?)```/i.exec(goal)?.[1];
    const code = inputs.code || fenced || "";
    if (!code.trim()) {
      return { ...base, intent: "codelab", title: "Run code", summary: "Execute Python or JavaScript in the local isolated Code lab.",
        question: { field: "code", question: "Paste the code to run (Python or JavaScript). It executes locally without network access." } };
    }
    return { ...base, intent: "codelab", title: `Code lab · ${language}`, summary: "Execute code locally in a network-isolated sandbox with bounded time, memory and output.",
      steps: [make("s1", "codelab.run", "Run code in Code lab", { language, code, stdin: inputs.stdin || "" })] };
  }

  // Browser inspection.
  if (inputs.url && /(browse|open|inspect|read|check|page|site|url)/.test(g.lower)) {
    return { ...base, intent: "browser_inspect", title: "Inspect web page", summary: "Open the page in the isolated local browser and read accessible elements. Read-only.",
      steps: [make("s1", "browser.inspect", "Inspect web page", { url: inputs.url })] };
  }

  // Email draft.
  if (/\b(draft|write|compose)\b/.test(g.lower) && /\b(email|mail|message)\b/.test(g.lower)) {
    const to = inputs.email || "";
    if (!to) {
      return { ...base, intent: "email_draft", title: "Draft email", summary: "Prepare a reviewed email draft. Sending remains a separate action.",
        question: { field: "email", question: "Who should receive this email? Enter one address." } };
    }
    const subject = inputs.subject || "";
    const body = inputs.body || "";
    if (!subject.trim() || !body.trim()) {
      return { ...base, intent: "email_draft", title: `Draft email · ${to}`.slice(0, 120), summary: "Prepare a reviewed email draft. Sending remains separate.",
        question: { field: "draftText", question: "Provide the subject and body for the draft, separated by a blank line." }, inputs };
    }
    return { ...base, intent: "email_draft", title: `Draft email · ${to}`.slice(0, 120), summary: "Prepare a reviewed email draft. Sending remains a separate action.",
      steps: [make("s1", "gmail.draft", "Prepare email draft", { to, subject, body })], requiresApproval: true };
  }

  // Calendar availability.
  if (/\b(free|availability|available|slot|slots|schedule|meeting time|find a time)\b/.test(g.lower)) {
    return { ...base, intent: "calendar_availability", title: "Calendar availability", summary: "Check organizer availability on the primary calendar and propose bounded 30-minute slots.",
      steps: [make("s1", "calendar.availability", "Check calendar availability", { start: inputs.start, zone: inputs.zone, any: Boolean(inputs.any) })] };
  }

  // Inbox search.
  if (/\b(email|emails|gmail|mail|inbox|thread|message)\b/.test(g.lower)) {
    const afterFor = /\b(?:for|about)\s+(.+)$/i.exec(g.text)?.[1]?.trim() || "";
    const query = (inputs.topic || afterFor || g.lower.replace(/.*?\b(?:search|find|latest|show)\b/, "").replace(/^\s*(?:gmail|mail|inbox)\b/i, "")).trim().slice(0, 160) || "";
    if (!query) {
      return { ...base, intent: "inbox_search", title: "Search Gmail", summary: "Search the connected mailbox for matching threads.",
        question: { field: "topic", question: "What should I search for in Gmail?" } };
    }
    return { ...base, intent: "inbox_search", title: `Gmail search · ${query}`.slice(0, 120), summary: "Search Gmail and return matching thread summaries.",
      steps: [make("s1", "gmail.search", "Search Gmail", { query })] };
  }

  // Drive search.
  if (/\b(drive|google doc|document|proposal|spreadsheet|sheet|file)\b/.test(g.lower)) {
    const query = inputs.topic || "";
    if (!query) {
      return { ...base, intent: "drive_search", title: "Search Drive", summary: "Search Drive for Docs and Sheets by title prefix.",
        question: { field: "topic", question: "What file name prefix should I search for in Drive?" } };
    }
    return { ...base, intent: "drive_search", title: `Drive search · ${query}`.slice(0, 120), summary: "Search Drive for matching Docs and Sheets.",
      steps: [make("s1", "drive.search", "Search Drive", { query })] };
  }

  // Memory / skills.
  if (/\b(remember|memory|memories)\b/.test(g.lower)) {
    return { ...base, intent: "memory_search", title: "Search memory", summary: "Search only the memories you explicitly saved.",
      steps: [make("s1", "memory.search", "Search saved memory", { query: inputs.topic || "" })] };
  }
  if (/\bskills?\b/.test(g.lower)) {
    return { ...base, intent: "skills_catalog", title: "Search skills", summary: "Search reviewed skill manifests and personal templates.",
      steps: [make("s1", "skills.catalog", "Search skills catalog", { query: inputs.topic || "" })] };
  }

  return { ...base, intent: "unsupported", title: "Unsupported request", status: "blocked",
    summary: "I can plan these workflows without a model: client follow-up (thread, proposal, availability, reply and note), Gmail search, Drive search, calendar availability, public GitHub handoff, email draft, Code lab, browser inspection, memory and skills. Add details or try the Cedar example.",
    question: { field: "goal", question: "Tell me which workflow you want, or try: " + followupExample } };
}

function slotLabel(iso, zone) {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "shortOffset" }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function buildDraftText(task) {
  const { threadDetail, docDetail, slots, zone } = task.state.inputs;
  const latest = threadDetail?.latest;
  const doc = docDetail;
  const labels = (slots || []).slice(0, 2).map((slot) => slotLabel(slot, zone));
  const subject = latest?.subject || "your message";
  const docTitle = doc?.title || "the proposal";
  return [
    "Hi,",
    "",
    `Thanks for your message about ${subject}. I reviewed ${docTitle} and want to confirm the open questions before we finalize.`,
    "",
    `I can offer ${labels[0] || "a time next week"}${labels[1] ? " or " + labels[1] : ""} for a 30-minute call (organizer time, ${zone}). Would either work for you?`,
    "",
    "Thanks",
  ].join("\n");
}

function buildNoteText(task) {
  const { threadDetail, docDetail, slots, zone } = task.state.inputs;
  const latest = threadDetail?.latest;
  const doc = docDetail;
  const labels = (slots || []).slice(0, 2).map((slot) => slotLabel(slot, zone));
  return [
    `Meeting preparation — ${doc?.title || "Proposal"}`,
    `- Latest thread message: ${latest?.subject || "Client message"} (${latest?.id || "unknown"})`,
    `- Proposal: ${doc?.title || "Proposal"}, revision ${doc?.revision || "unknown"}`,
    "- Open questions: confirm the items raised in the latest message and the current proposal.",
    `- Proposed organizer times: ${labels.length ? labels.join(" or ") : "not checked"}${zone ? ` (${zone})` : ""}`,
    "- Next step: confirm the client's preferred time before booking.",
  ].join("\n");
}

const artifactFor = (tool) => tool === "gmail.draft" ? { kind: "draft", title: "Threaded reply draft", build: buildDraftText } : tool === "docs.append" ? { kind: "note", title: "Meeting note", build: buildNoteText } : null;

function q(db, sql, ...args) {
  return db.prepare(sql).bind(...args);
}

async function loadTask(db, owner, id, now) {
  if (!taskIdOk(id)) return null;
  const row = await q(db, "SELECT * FROM agent_tasks WHERE owner=? AND id=? AND expires>?", owner, id, now).first();
  if (!row) return null;
  const steps = (await q(db, "SELECT * FROM agent_steps WHERE owner=? AND task_id=? ORDER BY position", owner, id).all()).results
    .map((item) => ({ ...item, dependsOn: JSON.parse(item.depends_on), input: JSON.parse(item.input), output: JSON.parse(item.output) }));
  const evidence = (await q(db, "SELECT * FROM agent_evidence WHERE owner=? AND task_id=? ORDER BY retrieved,id", owner, id).all()).results;
  const artifacts = (await q(db, "SELECT * FROM agent_artifacts WHERE owner=? AND task_id=? ORDER BY created,id", owner, id).all()).results;
  return { ...row, plan: JSON.parse(row.plan), state: JSON.parse(row.state), steps, evidence, artifacts };
}

// Source bodies and page contents are not retained automatically. Tasks keep
// identifiers, titles, revisions, short citation excerpts and reviewed
// artifacts until the task expires (7 days) or the owner deletes it.
function compactTask(task) {
  const state = JSON.parse(JSON.stringify(task.state || {}));
  if (state.inputs?.threadDetail?.latest) state.inputs.threadDetail.latest.body = "";
  if (Array.isArray(state.inputs?.docDetail?.tabs))
    state.inputs.docDetail.tabs = state.inputs.docDetail.tabs.map((tab) => ({ title: tab.title, tabId: tab.tabId, noteTarget: Boolean(tab.noteTarget) }));
  const steps = task.steps.map((step) => {
    const output = JSON.parse(JSON.stringify(step.output || {}));
    if (output.mailPage) output.mailPage = { account: output.mailPage.account, emails: (output.mailPage.emails || []).map((email) => ({ threadId: email.threadId, subject: email.subject })) };
    if (output.thread) output.thread = { id: output.thread.id, account: output.thread.account, messages: (output.thread.messages || []).map((message) => ({ id: message.id, subject: message.subject, reply: message.reply || null })) };
    if (output.file) output.file = { id: output.file.id, title: output.file.title, account: output.file.account, revision: output.file.revision, omitted: Boolean(output.file.omitted), tabs: (output.file.tabs || []).map((tab) => ({ title: tab.title, tabId: tab.tabId, noteTarget: Boolean(tab.noteTarget) })) };
    if (output.files?.files) output.files = { account: output.files.account, files: (output.files.files || []).map((file) => ({ id: file.id, kind: file.kind, title: file.title })) };
    if (step.tool === "browser.inspect") {
      const opened = output.session || output;
      output.title = opened.title; output.url = opened.url;
      delete output.text; delete output.links; delete output.buttons; delete output.fields; delete output.history; delete output.session;
    }
    if (step.tool === "codelab.run") {
      output.stdout = String(output.stdout || "").slice(0, 2000);
      output.stderr = String(output.stderr || "").slice(0, 1000);
      output.files = (output.files || []).map((file) => ({ name: file.name, size: file.size }));
    }
    if (output.values) delete output.values;
    return { ...step, output };
  });
  return { state, steps };
}
async function persist(db, owner, task, now) {
  const stored = compactTask(task);
  const res = await q(db, "UPDATE agent_tasks SET status=?,plan=?,state=?,updated=? WHERE owner=? AND id=? AND updated=?",
    task.status, JSON.stringify(task.plan), JSON.stringify(stored.state), now, owner, task.id, task.updated).run();
  if (!res.meta.changes) return false;
  task.updated = now;
  for (const step of stored.steps)
    await q(db, "UPDATE agent_steps SET status=?,input=?,output=?,error=?,attempts=?,started=?,finished=? WHERE owner=? AND task_id=? AND id=?",
      step.status, JSON.stringify(step.input || {}), JSON.stringify(step.output || {}), step.error || null, step.attempts || 0,
      step.started || null, step.finished || null, owner, task.id, step.id).run();
  return true;
}

function taskView(task) {
  const { inputs, question, pendingSelect, lastReplan, stale, blockedReason } = task.state;
  return {
    id: task.id, title: task.title, goal: task.goal, intent: task.intent, status: task.status,
    created: task.created, updated: task.updated, expires: task.expires,
    summary: task.plan.summary, requiresApproval: Boolean(task.plan.requiresApproval),
    question: question || null, pendingSelect: pendingSelect || null, stale: stale || null, lastReplan: lastReplan || null,
    blockedReason: blockedReason || null,
    inputs: inputs ? { topic: inputs.topic || "", zone: inputs.zone || "UTC", start: inputs.start || "", threadId: inputs.thread?.id || "", docId: inputs.doc?.id || "", tabId: inputs.tabId || "", slots: inputs.slots || [] } : {},
    steps: task.steps.map((step) => ({
      id: step.id, position: step.position, tool: step.tool, title: step.title, status: step.status,
      dependsOn: step.dependsOn, kind: toolKind(step.tool), approval: getTool(step.tool)?.approval || "none",
      input: step.input, output: step.output, error: step.error || null, attempts: step.attempts || 0,
      started: step.started || null, finished: step.finished || null,
    })),
    evidence: task.evidence, artifacts: task.artifacts,
  };
}

const conflict = () => Object.assign(new Error("The task changed in another request. Reload before continuing."), { status: 409 });

function queueSelect(task, selection) {
  if (!Array.isArray(task.state.pendingQueue)) task.state.pendingQueue = [];
  if (!task.state.pendingQueue.some((item) => item.field === selection.field && item.stepId === selection.stepId))
    task.state.pendingQueue.push(selection);
  if (!task.state.pendingSelect) task.state.pendingSelect = task.state.pendingQueue.shift();
}

async function createTask(db, owner, goal, provided, context, now) {
  if (!agentText(goal, 3000)) throw Object.assign(new Error("Describe your goal in 1–3,000 characters."), { status: 422 });
  await q(db, "DELETE FROM agent_tasks WHERE owner=? AND expires<=?", owner, now).run();
  const count = await q(db, "SELECT count(*) AS total FROM agent_tasks WHERE owner=?", owner).first();
  if (count.total >= taskLimit) throw Object.assign(new Error("Task limit reached. Delete an old task before starting another (limit: 40)."), { status: 409 });
  const plan = planGoal(goal, provided, context, now);
  const id = crypto.randomUUID();
  const status = plan.status === "blocked" ? "blocked" : plan.question ? "waiting_input" : "planned";
  const state = {
    inputs: plan.inputs, question: plan.question || null, pendingSelect: null, lastReplan: null, stale: null, blockedReason: plan.status === "blocked" ? plan.summary : null,
  };
  await q(db, "INSERT INTO agent_tasks(owner,id,title,goal,intent,status,plan,state,created,updated,expires) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
    owner, id, plan.title, goal.trim(), plan.intent, status, JSON.stringify({ summary: plan.summary, requiresApproval: plan.requiresApproval, steps: plan.steps }),
    JSON.stringify(state), now, now, now + taskExpiry).run();
  for (let index = 0; index < plan.steps.length; index++) {
    const step = plan.steps[index];
    await q(db, "INSERT INTO agent_steps(owner,task_id,id,position,tool,title,status,depends_on,input,output,attempts) VALUES(?,?,?,?,?,?,?,?,?,?,0)",
      owner, id, step.id, index, step.tool, step.title, "pending", JSON.stringify(step.dependsOn || []), JSON.stringify(step.input || {}), "{}").run();
  }
  await recordAudit(db, owner, "agent.create", "success", plan.intent, "task " + id, now);
  return loadTask(db, owner, id, now);
}

function stepById(task, id) {
  return task.steps.find((step) => step.id === id) || null;
}

function resolveReadInput(step, task) {
  const inputs = task.state.inputs;
  const tool = step.tool;
  if (tool === "gmail.search") return { input: { query: inputs.topic || step.input.query } };
  if (tool === "drive.search") return { input: { query: inputs.topic || step.input.query } };
  if (tool === "gmail.thread") {
    if (!inputs.thread) return { blocked: "Select a Gmail thread before reading it." };
    return { input: { threadId: inputs.thread.id, account: inputs.thread.account } };
  }
  if (tool === "docs.read") {
    if (!inputs.doc) return { blocked: "Select a Google Doc before reading it." };
    return { input: { id: inputs.doc.id, account: inputs.doc.account } };
  }
  if (tool === "sheets.read") {
    if (!inputs.sheet) return { blocked: "Select a Google Sheet before reading it." };
    return { input: { id: inputs.sheet.id, account: inputs.sheet.account, range: inputs.sheet.range || "A1:Z100" } };
  }
  if (tool === "calendar.availability") return { input: { start: inputs.start, zone: inputs.zone, any: Boolean(inputs.any) } };
  if (tool === "github.commits") return { input: { repo: inputs.repository } };
  if (tool === "github.handoff") return { input: { repository: inputs.repository } };
  if (tool === "memory.search") return { input: { query: inputs.topic || "" } };
  if (tool === "skills.catalog") return { input: { query: inputs.topic || "" } };
  if (tool === "browser.inspect") return { input: { url: inputs.url } };
  if (tool === "gmail.drafts") return { input: { query: inputs.topic || "" } };
  return { input: step.input || {} };
}

async function callOp(services, owner, data) {
  try {
    const res = await services.handle(services.env, services.ctx, owner, data, true);
    let body = {};
    try { body = await res.json(); } catch { body = { error: "Unreadable response." }; }
    return { status: res.status, body };
  } catch (err) {
    if (err?.constructor?.name === "Consent")
      return { status: 401, body: { error: "Connect the required account in Connections, then retry this task.", connect: true } };
    return { status: err instanceof AssistantError ? 422 : (Number.isSafeInteger(err?.status) ? err.status : 502), body: { error: err?.message || "Operation failed." } };
  }
}

async function executeRead(step, task, services, owner, now) {
  const tool = step.tool;
  let op;
  if (tool === "gmail.search") op = { op: "mail", query: step.input.query };
  else if (tool === "gmail.thread") op = { op: "mailThread", id: step.input.threadId, account: step.input.account };
  else if (tool === "gmail.drafts") op = { op: "draftList", query: step.input.query || "" };
  else if (tool === "drive.search") op = { op: "files", query: step.input.query };
  else if (tool === "docs.read") op = { op: "fileRead", kind: "doc", id: step.input.id, account: step.input.account };
  else if (tool === "sheets.read") op = { op: "fileRead", kind: "sheet", id: step.input.id, account: step.input.account, range: step.input.range };
  else if (tool === "calendar.availability") op = { op: "free", start: step.input.start, zone: step.input.zone, any: step.input.any === true };
  else if (tool === "github.commits") op = { op: "repo", repo: step.input.repo };
  else if (tool === "github.commits") op = { op: "repo", repo: step.input.repo };
  else if (tool === "github.handoff") op = { op: "builtin", message: { jsonrpc: "2.0", id: crypto.randomUUID(), method: "tools/call", params: { name: "project_handoff", arguments: { repository: step.input.repository } } } };
  else if (tool === "memory.search") op = { op: "memory:list", query: step.input.query || "" };
  else if (tool === "skills.catalog") op = { op: "skills:catalog", query: step.input.query || "" };
  else if (tool === "browser.inspect") {
    const opened = await callOp(services, owner, { op: "browser:open", url: step.input.url });
    if (opened.status === 200 && opened.body.session) {
      const s = opened.body.session;
      await callOp(services, owner, { op: "browser:close", sessionId: s.sessionId });
      return { ok: true, output: { url: s.url, title: s.title, text: s.text, links: s.links, buttons: s.buttons, fields: s.fields, history: s.history }, attempts: 1 };
    }
    return { ok: false, error: opened.body?.error || "Browser inspection unavailable.", attempts: 1 };
  }
  else if (tool === "codelab.run") op = { op: "codelab:run", sessionId: crypto.randomUUID(), language: step.input.language, code: step.input.code, stdin: step.input.stdin || "" };
  else return { ok: false, error: "This read tool is not connected to the agent yet.", attempts: 1 };
  const toolDef = getTool(tool);
  validateToolInput(toolDef, step.input);
  let attempts = 0;
  let last;
  const maxAttempts = toolDef.limits?.retrySafeReads ? 2 : 1;
  while (attempts < maxAttempts) {
    attempts++;
    last = await callOp(services, owner, op);
    if (last.status === 200) break;
    const retryable = last.status >= 500 || /timed out|unreachable|interrupted/i.test(String(last.body?.error || ""));
    if (!retryable || attempts >= maxAttempts) break;
  }
  if (last.status !== 200) return { ok: false, error: last.body?.error || "Read failed.", attempts, status: last.status };
  return { ok: true, output: last.body, attempts };
}

function evidenceId(task, stepId, suffix) {
  return task.id.slice(0, 8) + "-" + stepId + "-" + suffix;
}

async function addEvidence(db, owner, task, stepId, item, now) {
  const id = evidenceId(task, stepId, item.source_type + "-" + String(item.source_id).slice(0, 40));
  const existing = task.evidence.find((e) => e.id === id);
  const row = {
    owner, task_id: task.id, id, step_id: stepId, source_type: item.source_type, source_id: String(item.source_id).slice(0, 200),
    account: item.account || null, title: (item.title || "").slice(0, 200), url: (item.url || "").slice(0, 500),
    revision: item.revision ? String(item.revision).slice(0, 200) : null, excerpt: (item.excerpt || "").slice(0, 600), retrieved: now,
  };
  if (existing) Object.assign(existing, row);
  else task.evidence.push(row);
  await q(db, `INSERT INTO agent_evidence(owner,task_id,id,step_id,source_type,source_id,account,title,url,revision,excerpt,retrieved)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(owner,task_id,id) DO UPDATE SET step_id=excluded.step_id,source_type=excluded.source_type,source_id=excluded.source_id,account=excluded.account,title=excluded.title,url=excluded.url,revision=excluded.revision,excerpt=excluded.excerpt,retrieved=excluded.retrieved`,
    row.owner, row.task_id, row.id, row.step_id, row.source_type, row.source_id, row.account, row.title, row.url, row.revision, row.excerpt, row.retrieved).run();
}

async function applyReadResult(db, owner, task, step, output, now) {
  const inputs = task.state.inputs;
  const tool = step.tool;
  if (tool === "gmail.search") {
    const page = output.mailPage;
    if (!page) {
      task.state.blockedReason = task.state.blockedReason ? task.state.blockedReason + " " : "";
      task.state.blockedReason += "Opening a Gmail thread for a verified reply is available in the local workspace only. Connect a local Google token to continue.";
      return;
    }
    const threads = (page.emails || []).map((email) => ({ id: email.threadId, subject: email.subject || "(No subject)", snippet: email.snippet || "", account: page.account }));
    for (const thread of threads)
      await addEvidence(db, owner, task, step.id, { source_type: "gmail", source_id: thread.id, account: thread.account, title: thread.subject, url: "https://mail.google.com/", excerpt: thread.snippet, revision: thread.id }, now);
    if (!threads.length) { task.state.blockedReason = (task.state.blockedReason ? task.state.blockedReason + " " : "") + `No matching Gmail thread for "${inputs.topic || step.input.query}". Try a different search phrase.`; return; }
    if (threads.length === 1) { inputs.thread = { id: threads[0].id, account: threads[0].account, subject: threads[0].subject }; return; }
    queueSelect(task, { stepId: nextDependent(task, step.id), field: "thread", question: "Which Gmail thread should I use?", options: threads.map((thread) => ({ value: thread.id, label: thread.subject, account: thread.account })) });
    return;
  }
  if (tool === "drive.search") {
    const files = output.files;
    if (!files) { task.state.blockedReason = (task.state.blockedReason ? task.state.blockedReason + " " : "") + "Drive search is available in the local workspace only."; return; }
    const docs = (files.files || []).filter((file) => file.kind === "doc").map((file) => ({ id: file.id, account: files.account, title: file.title || "(Untitled)" }));
    for (const doc of docs)
      await addEvidence(db, owner, task, step.id, { source_type: "drive", source_id: doc.id, account: doc.account, title: doc.title, url: `https://docs.google.com/document/d/${doc.id}/edit`, revision: "", excerpt: "Google Docs proposal" }, now);
    if (!docs.length) { task.state.blockedReason = (task.state.blockedReason ? task.state.blockedReason + " " : "") + `No matching Google Doc for "${inputs.topic || step.input.query}". Try a different title prefix.`; return; }
    if (docs.length === 1) { inputs.doc = docs[0]; return; }
    queueSelect(task, { stepId: nextDependent(task, step.id), field: "doc", question: "Which Google Doc is the current proposal?", options: docs.map((doc) => ({ value: doc.id, label: doc.title, account: doc.account })) });
    return;
  }
  if (tool === "gmail.thread") {
    const thread = output.thread;
    const latest = thread?.messages?.at(-1);
    if (!thread || !latest) { step.status = "blocked"; step.error = "The thread could not be read."; return; }
    inputs.threadDetail = {
      id: thread.id, account: thread.account, incomplete: Boolean(thread.incomplete),
      latest: { id: latest.id, subject: latest.subject || "", from: latest.from || "", date: latest.date || null, body: (latest.body || "").slice(0, 6000), reply: latest.reply || null },
    };
    await addEvidence(db, owner, task, step.id, { source_type: "gmail_thread", source_id: thread.id, account: thread.account, title: latest.subject || "(No subject)", url: "https://mail.google.com/", revision: latest.id, excerpt: (latest.body || "").slice(0, 600) }, now);
    if (!latest.reply) { step.status = "blocked"; step.error = "The latest thread message has no supported single external reply address and subject. Reply directly in Gmail or choose another thread."; }
    return;
  }
  if (tool === "docs.read") {
    const file = output.file;
    if (!file) { step.status = "blocked"; step.error = "The document could not be read."; return; }
    inputs.docDetail = {
      id: file.id, title: file.title || "(Untitled)", account: file.account, revision: file.revision || "", omitted: Boolean(file.omitted),
      tabs: (file.tabs || []).map((tab) => ({ title: tab.title || "", tabId: tab.tabId || "", text: (tab.text || "").slice(0, 4000), noteTarget: !file.omitted && Boolean(tab.tabId) && String(tab.text || "").endsWith("\n") })),
    };
    await addEvidence(db, owner, task, step.id, { source_type: "doc", source_id: file.id, account: file.account, title: file.title || "(Untitled)", url: `https://docs.google.com/document/d/${file.id}/edit`, revision: file.revision || "", excerpt: (file.tabs?.[0]?.text || "").slice(0, 600) }, now);
    return;
  }
  if (tool === "calendar.availability") {
    inputs.slots = Array.isArray(output.slots) ? output.slots : [];
    inputs.calendarAccount = output.calendarAccount || "";
    inputs.zone = output.zone || inputs.zone;
    await addEvidence(db, owner, task, step.id, { source_type: "calendar", source_id: inputs.calendarAccount || "primary", account: inputs.calendarAccount || "", title: "Organizer availability", url: "https://calendar.google.com/", revision: inputs.slots.join(","), excerpt: inputs.slots.slice(0, 5).map((slot) => slotLabel(slot, inputs.zone)).join(" or ") }, now);
    return;
  }
  if (tool === "github.handoff" || tool === "github.commits") {
    const data = output.result?.structuredContent || output;
    const repo = inputs.repository || step.input.repository || step.input.repo || "";
    await addEvidence(db, owner, task, step.id, { source_type: "github", source_id: repo, account: "public", title: "Public GitHub activity", url: "https://github.com/" + repo, revision: "", excerpt: String(output.result || JSON.stringify(data)).slice(0, 600) }, now);
    return;
  }
  if (tool === "memory.search") {
    await addEvidence(db, owner, task, step.id, { source_type: "memory", source_id: "memory", title: "Saved memory", excerpt: `${output.total || 0} matching memories`, revision: "" }, now);
    return;
  }
  if (tool === "skills.catalog") {
    await addEvidence(db, owner, task, step.id, { source_type: "skills", source_id: "catalog", title: "Skills catalog", excerpt: `${(output.skills || []).length} skills`, revision: "" }, now);
    return;
  }
  if (tool === "browser.inspect") {
    await addEvidence(db, owner, task, step.id, { source_type: "browser", source_id: output.url || inputs.url, title: output.title || "Web page", url: output.url || inputs.url, revision: "", excerpt: "Page inspected in the isolated browser; body text is not retained." }, now);
  }
  if (tool === "codelab.run") {
    await addEvidence(db, owner, task, step.id, { source_type: "codelab", source_id: output.session?.id || "run", title: "Code lab run", revision: "", excerpt: String(output.stdout || output.result || "").slice(0, 600) }, now);
  }
}

function nextDependent(task, stepId) {
  const dependent = task.steps.find((step) => step.dependsOn.includes(stepId) && step.tool === "gmail.thread");
  return dependent?.id || stepId;
}

async function finalizeReads(db, owner, task, now) {
  const reads = task.steps.filter((step) => isAuto(step.tool));
  if (reads.some((step) => step.status !== "completed")) {
    if (task.steps.some((step) => step.status === "blocked" || step.status === "failed")) task.status = "blocked";
    else if (task.state.pendingSelect) task.status = "waiting_input";
    return;
  }
  if (task.state.blockedReason) { task.status = "blocked"; return; }
  const writes = task.steps.filter((step) => !isAuto(step.tool));
  if (!writes.length) { task.status = "completed"; return; }
  let waiting = false, blocked = false;
  for (const step of writes) {
    if (step.status === "completed" || step.status === "waiting_approval") { waiting = true; continue; }
    if (!step.dependsOn.every((dep) => stepById(task, dep)?.status === "completed")) { blocked = true; step.status = "blocked"; step.error = "A required read step has not completed."; continue; }
    const inputs = task.state.inputs;
    if (step.tool === "gmail.draft") {
      const latest = inputs.threadDetail?.latest;
      if (!latest?.reply) { step.status = "blocked"; step.error = "The latest thread message cannot be used for a verified reply."; blocked = true; continue; }
      if (!inputs.docDetail?.revision) { step.status = "blocked"; step.error = "A revision from the selected proposal is required. Read it again."; blocked = true; continue; }
      if (!Array.isArray(inputs.slots) || inputs.slots.length < 2) { step.status = "blocked"; step.error = "Fewer than two free organizer slots were found. Replan with another search start."; blocked = true; continue; }
    }
    if (step.tool === "docs.append") {
      const tabs = (inputs.docDetail?.tabs || []).filter((tab) => tab.noteTarget);
      if (!tabs.length) { step.status = "blocked"; step.error = "The proposal has no fully readable destination tab for a verified note append."; blocked = true; continue; }
      if (tabs.length > 1 && !inputs.tabId) {
        queueSelect(task, { stepId: step.id, field: "tab", question: "Which document tab should receive the meeting note?", options: tabs.map((tab) => ({ value: tab.tabId, label: tab.title || tab.tabId })) });
        task.status = "waiting_input"; return;
      }
      if (!inputs.tabId) inputs.tabId = tabs[0].tabId;
    }
    const spec = artifactFor(step.tool);
    if (spec && !task.artifacts.some((artifact) => artifact.step_id === step.id)) {
      const artifact = { owner, task_id: task.id, id: crypto.randomUUID(), step_id: step.id, kind: spec.kind, title: spec.title, content: spec.build(task).slice(0, 12000), created: now };
      task.artifacts.push(artifact);
      await q(db, "INSERT INTO agent_artifacts(owner,task_id,id,step_id,kind,title,content,created) VALUES(?,?,?,?,?,?,?,?)",
        owner, task.id, artifact.id, artifact.step_id, artifact.kind, artifact.title, artifact.content, artifact.created).run();
    }
    step.status = "pending"; step.error = null;
    waiting = true;
  }
  task.status = waiting ? "waiting_approval" : blocked ? "blocked" : "completed";
}

async function runReads(db, owner, task, services, now) {
  if (task.status === "cancelled") return;
  task.state.blockedReason = task.state.blockedReason || null;
  for (let pass = 0; pass < 16; pass++) {
    if (task.state.pendingSelect) { task.status = "waiting_input"; return; }
    const ready = task.steps.filter((step) => step.status === "pending" && isAuto(step.tool) && step.dependsOn.every((dep) => stepById(task, dep)?.status === "completed"));
    if (!ready.length) break;
    const runnable = [];
    for (const step of ready) {
      const resolved = resolveReadInput(step, task);
      if (resolved.blocked) { step.status = "blocked"; step.error = resolved.blocked; continue; }
      step.input = resolved.input;
      step.status = "running"; step.started = now; step.attempts = 0;
      runnable.push(step);
    }
    if (!runnable.length) break;
    const results = await Promise.all(runnable.map((step) => executeRead(step, task, services, owner, now)));
    for (let index = 0; index < runnable.length; index++) {
      const step = runnable[index], result = results[index];
      step.attempts = result.attempts || 1;
      step.finished = Date.now();
      if (result.ok) {
        step.status = "completed"; step.output = result.output; step.error = null;
        await applyReadResult(db, owner, task, step, result.output, now);
      } else {
        step.status = "failed"; step.error = result.error || "Read failed.";
      }
    }
    if (task.state.pendingSelect) task.status = "waiting_input";
    else if (runnable.some((step) => step.status === "blocked" || step.status === "failed")) task.status = "blocked";
    else if (task.state.blockedReason) task.status = "blocked";
    if (!(await persist(db, owner, task, now))) throw conflict();
    if (task.status === "waiting_input" || task.status === "blocked") return;
  }
  await finalizeReads(db, owner, task, now);
  if (!(await persist(db, owner, task, now))) throw conflict();
}

function buildWriteAction(task, step) {
  const inputs = task.state.inputs;
  const artifact = task.artifacts.find((item) => item.step_id === step.id);
  const content = artifact?.content || "";
  if (step.tool === "gmail.draft") {
    const latest = inputs.threadDetail?.latest;
    const doc = inputs.docDetail;
    return { kind: "draft", to: latest.reply.address, subject: latest.reply.subject, body: content, threadId: inputs.threadDetail.id, inReplyTo: latest.id,
      followup: { documentId: doc.id, revision: doc.revision, driveAccount: doc.account, calendarAccount: inputs.calendarAccount, slots: inputs.slots.slice(0, 2) } };
  }
  if (step.tool === "docs.append") {
    const latest = inputs.threadDetail.latest;
    const doc = inputs.docDetail;
    return { kind: "docNote", id: doc.id, revision: doc.revision, tabId: inputs.tabId, account: doc.account, text: content,
      mailEvidence: { thread: inputs.threadDetail.id, message: latest.id, account: inputs.threadDetail.account } };
  }
  if (step.tool === "calendar.eventCreate") {
    return { kind: "event", title: inputs.title || "", start: inputs.start, ...(inputs.calendarAccount ? { calendarAccount: inputs.calendarAccount } : {}) };
  }
  if (step.tool === "gmail.send") {
    return { kind: "send", to: inputs.email, subject: inputs.subject, body: content };
  }
  if (step.tool === "mcp.tool") return { kind: "tool", tool: inputs.tool, args: inputs.args || {} };
  return null;
}

async function prepareWrite(db, owner, task, step, services, now, key) {
  if (step.status === "completed") throw Object.assign(new Error("This step is already completed."), { status: 409 });
  if (step.dependsOn.some((dep) => stepById(task, dep)?.status !== "completed")) throw Object.assign(new Error("A required read step has not completed."), { status: 409 });
  const action = buildWriteAction(task, step);
  if (!action) throw Object.assign(new Error("This write step is not supported yet."), { status: 422 });
  const res = await callOp(services, owner, { ...action, op: "review", ...(key ? { key } : {}) });
  if (res.status !== 200) {
    step.status = "blocked"; step.error = res.body?.error || "Review could not be prepared.";
    task.state.stale = { stepId: step.id, reason: step.error, at: now };
    task.status = "waiting_approval";
    if (!(await persist(db, owner, task, now))) throw conflict();
    return { status: res.status === 422 ? 422 : 502, error: step.error, task: taskView(task) };
  }
  step.output = { nonce: res.body.nonce, review: res.body.review, action, preparedAt: now, revision: (step.output?.revision || 0) + 1 };
  step.status = "waiting_approval"; step.error = null;
  task.state.stale = null;
  task.status = "waiting_approval";
  if (!(await persist(db, owner, task, now))) throw conflict();
  return { nonce: res.body.nonce, review: res.body.review, step: taskView(task).steps.find((item) => item.id === step.id) };
}

async function approveWrite(db, owner, task, step, services, now, nonce, key) {
  if (!step.output?.nonce || step.output.nonce !== nonce) throw Object.assign(new Error("Review this step again before approving."), { status: 422 });
  const action = step.output.action;
  if (!action) throw Object.assign(new Error("The prepared action is unavailable. Review again."), { status: 422 });
  const res = await callOp(services, owner, { ...action, op: "approve", approved: true, nonce, ...(key ? { key } : {}) });
  if (res.status === 200) {
    step.status = "completed";
    step.output = { ...step.output, nonce: null, receipt: res.body.id || null, result: res.body.result || "Confirmed by provider.", completedAt: now };
    step.finished = now;
    task.state.stale = null;
    const writes = task.steps.filter((item) => !isAuto(item.tool));
    task.status = writes.every((item) => item.status === "completed") ? "completed" : "waiting_approval";
    if (!(await persist(db, owner, task, now))) throw conflict();
    await recordAudit(db, owner, "agent.approve", "success", step.tool, "task " + task.id, now);
    return { task: taskView(task), result: res.body };
  }
  const message = res.body?.error || "The write could not be approved.";
  step.output = { ...step.output, nonce: null };
  step.status = "blocked"; step.error = message;
  task.state.stale = { stepId: step.id, reason: message, at: now };
  const writes = task.steps.filter((item) => !isAuto(item.tool));
  task.status = writes.some((item) => item.status === "pending") ? "waiting_approval" : "blocked";
  if (!(await persist(db, owner, task, now))) throw conflict();
  await recordAudit(db, owner, "agent.approve", res.status >= 500 ? "held" : "denied", step.tool, message.slice(0, 200), now);
  return { status: res.status === 422 ? 422 : 502, error: message, task: taskView(task) };
}

export async function agentAPI(db, owner, data, now, services) {
  const op = typeof data.op === "string" ? data.op.slice("agent:".length) : "";
  const allowed = {
    list: [], get: ["id"], plan: ["goal", "zone", "start", "context"], start: ["goal", "zone", "start", "context"],
    run: ["id", "key"], select: ["id", "stepId", "value"], answer: ["id", "field", "value"],
    cancel: ["id"], resume: ["id", "key"], replan: ["id", "key"], delete: ["id"],
    prepare: ["id", "stepId", "key"], edit: ["id", "stepId", "content", "key"], approve: ["id", "stepId", "nonce", "key"],
    decline: ["id", "stepId", "nonce", "key"],
  };
  if (!Object.hasOwn(allowed, op) || Object.keys(data).some((key) => key !== "op" && !allowed[op].includes(key)))
    return { status: 422, error: "Invalid agent operation or fields." };
  const fail = (status, error, extra = {}) => ({ status, error, ...extra });
  if (op === "list") {
    await q(db, "DELETE FROM agent_tasks WHERE owner=? AND expires<=?", owner, now).run();
    const rows = (await q(db, "SELECT id,title,intent,status,updated,expires FROM agent_tasks WHERE owner=? ORDER BY updated DESC,id LIMIT 40", owner).all()).results;
    return { tasks: rows };
  }
  if (op === "plan" || op === "start") {
    const context = data.context && typeof data.context === "object" && !Array.isArray(data.context) ? { zone: typeof data.context.zone === "string" ? data.context.zone.slice(0, 80) : "" } : {};
    const provided = { ...(data.zone ? { zone: String(data.zone).slice(0, 80) } : {}), ...(data.start ? { start: String(data.start).slice(0, 40) } : {}), ...(data.context?.inputs && typeof data.context.inputs === "object" ? data.context.inputs : {}) };
    const task = await createTask(db, owner, data.goal, provided, context, now);
    if (op === "start" && task.status === "planned") await runReads(db, owner, task, services, now);
    return { task: taskView(await loadTask(db, owner, task.id, now) || task) };
  }
  if (!taskIdOk(data.id)) return fail(422, "Choose a valid task.");
  const task = await loadTask(db, owner, data.id, now);
  if (!task) return fail(404, "Task not found or expired.");
  if (op === "get") return { task: taskView(task) };
  if (op === "delete") {
    await q(db, "DELETE FROM agent_evidence WHERE owner=? AND task_id=?", owner, task.id).run();
    await q(db, "DELETE FROM agent_artifacts WHERE owner=? AND task_id=?", owner, task.id).run();
    await q(db, "DELETE FROM agent_steps WHERE owner=? AND task_id=?", owner, task.id).run();
    await q(db, "DELETE FROM agent_tasks WHERE owner=? AND id=?", owner, task.id).run();
    return { deleted: true };
  }
  if (task.status === "cancelled" && !["get"].includes(op)) return fail(409, "This task was cancelled. Start a new task to continue.", { task: taskView(task) });
  if (op === "cancel") {
    for (const step of task.steps) {
      if (step.output?.nonce) await callOp(services, owner, { op: "cancel", nonce: step.output.nonce, ...(data.key ? { key: data.key } : {}) });
      if (!["completed", "failed"].includes(step.status)) step.status = "cancelled";
      step.output = { ...(step.output || {}), nonce: null };
    }
    task.status = "cancelled"; task.state.question = null; task.state.pendingSelect = null;
    if (!(await persist(db, owner, task, now))) throw conflict();
    await recordAudit(db, owner, "agent.cancel", "success", task.intent, "task " + task.id, now);
    return { task: taskView(task) };
  }
  if (op === "select") {
    const select = task.state.pendingSelect;
    if (!select) return fail(409, "There is no pending selection for this task.");
    if (data.stepId !== select.stepId) return fail(422, "Select the requested step.");
    const option = select.options.find((item) => item.value === data.value);
    if (!option) return fail(422, "Choose one of the listed options.");
    if (select.field === "thread") task.state.inputs.thread = { id: option.value, account: option.account, subject: option.label };
    else if (select.field === "doc") task.state.inputs.doc = { id: option.value, account: option.account, title: option.label };
    else if (select.field === "tab") task.state.inputs.tabId = option.value;
    else return fail(422, "Unsupported selection.");
    task.state.pendingSelect = Array.isArray(task.state.pendingQueue) && task.state.pendingQueue.length ? task.state.pendingQueue.shift() : null;
    task.status = task.state.pendingSelect ? "waiting_input" : "planned";
    if (!(await persist(db, owner, task, now))) throw conflict();
    if (task.status === "planned") await runReads(db, owner, task, services, now);
    return { task: taskView(await loadTask(db, owner, task.id, now) || task) };
  }
  if (op === "answer") {
    if (!task.state.question) return fail(409, "There is no pending question for this task.");
    if (data.field !== task.state.question.field && data.field !== "goal") return fail(422, "Answer the requested field.");
    if (typeof data.value !== "string" || !data.value.trim() || data.value.length > 3000) return fail(422, "Enter an answer of 1–3,000 characters.");
    const inputs = { ...task.state.inputs };
    if (task.state.question.field === "draftText") {
      const [subject, ...rest] = data.value.split(/\r?\n/);
      inputs.subject = subject.trim().slice(0, 180);
      inputs.body = rest.join("\n").trim().slice(0, 6000);
    } else if (task.state.question.field === "email") {
      inputs.email = data.value.trim().slice(0, 254);
    } else if (task.state.question.field === "code") {
      inputs.code = data.value.slice(0, 20000);
    } else {
      inputs[task.state.question.field] = data.value.trim().slice(0, 160);
    }
    const plan = planGoal(task.goal, inputs, { zone: inputs.zone }, now);
    task.plan = { summary: plan.summary, requiresApproval: plan.requiresApproval, steps: plan.steps };
    task.intent = plan.intent; task.title = plan.title;
    task.state.inputs = plan.inputs; task.state.question = plan.question || null; task.state.pendingSelect = null; task.state.blockedReason = plan.status === "blocked" ? plan.summary : null;
    task.status = plan.status === "blocked" ? "blocked" : plan.question ? "waiting_input" : "planned";
    await q(db, "DELETE FROM agent_steps WHERE owner=? AND task_id=?", owner, task.id).run();
    task.steps = plan.steps.map((step, index) => ({ id: step.id, position: index, tool: step.tool, title: step.title, status: "pending", dependsOn: step.dependsOn || [], input: step.input || {}, output: {}, attempts: 0 }));
    for (const step of task.steps)
      await q(db, "INSERT INTO agent_steps(owner,task_id,id,position,tool,title,status,depends_on,input,output,attempts) VALUES(?,?,?,?,?,?,?,?,?,?,0)",
        owner, task.id, step.id, step.position, step.tool, step.title, step.status, JSON.stringify(step.dependsOn), JSON.stringify(step.input), "{}").run();
    if (!(await persist(db, owner, task, now))) throw conflict();
    if (task.status === "planned") await runReads(db, owner, task, services, now);
    return { task: taskView(await loadTask(db, owner, task.id, now) || task) };
  }
  if (op === "run" || op === "resume") {
    if (task.status === "completed") return { task: taskView(task) };
    if (task.status === "waiting_input") return { task: taskView(task) };
    if (op === "resume" && task.status === "blocked" && !task.state.stale) {
      for (const step of task.steps) if (step.status === "failed") { step.status = "pending"; step.error = null; step.attempts = 0; }
      task.state.blockedReason = null;
      task.status = "planned";
      if (!(await persist(db, owner, task, now))) throw conflict();
    }
    if (task.status === "planned" || task.status === "running") await runReads(db, owner, task, services, now);
    return { task: taskView(await loadTask(db, owner, task.id, now) || task) };
  }
  if (op === "replan") {
    const blocked = task.steps.filter((step) => !isAuto(step.tool) && ["blocked", "failed"].includes(step.status));
    const targets = blocked.length ? blocked : task.steps.filter((step) => !isAuto(step.tool) && step.status !== "completed");
    if (!targets.length) return fail(409, "There are no affected steps to replan.");
    const affected = new Set(targets.map((step) => step.id));
    const reset = new Set(affected);
    let changed = true;
    while (changed) {
      changed = false;
      for (const id of [...reset]) {
        const step = stepById(task, id);
        for (const dep of step?.dependsOn || [])
          if (!reset.has(dep)) { reset.add(dep); changed = true; }
      }
    }
    for (const step of task.steps) {
      if (!reset.has(step.id)) continue;
      if (!isRead(step.tool)) { step.status = "pending"; step.error = null; step.output = {}; step.finished = null; }
      else { step.status = "pending"; step.error = null; step.output = {}; step.finished = null; }
    }
    const ids = [...affected];
    const reason = task.state.stale?.reason || "Requested after a changed source or failed approval.";
    for (const artifact of task.artifacts.filter((item) => ids.includes(item.step_id))) {
      await q(db, "DELETE FROM agent_artifacts WHERE owner=? AND task_id=? AND id=?", owner, task.id, artifact.id).run();
    }
    task.artifacts = task.artifacts.filter((item) => !ids.includes(item.step_id));
    task.state.stale = null; task.state.pendingSelect = null; task.state.blockedReason = null;
    task.state.lastReplan = { at: now, affected: ids, reason };
    task.status = "planned";
    if (!(await persist(db, owner, task, now))) throw conflict();
    await runReads(db, owner, task, services, now);
    await recordAudit(db, owner, "agent.replan", "success", task.intent, "affected " + ids.join(","), now);
    return { task: taskView(await loadTask(db, owner, task.id, now) || task) };
  }
  if (op === "edit") {
    const step = stepById(task, data.stepId);
    if (!step || isRead(step.tool)) return fail(422, "Choose a prepared write step.");
    if (!agentText(data.content, 12000)) return fail(422, "Enter 1–12,000 characters of plain text.");
    const artifact = task.artifacts.find((item) => item.step_id === step.id);
    if (!artifact) return fail(409, "Prepare this step before editing it.");
    if (step.output?.nonce) await callOp(services, owner, { op: "cancel", nonce: step.output.nonce, ...(data.key ? { key: data.key } : {}) });
    artifact.content = data.content.trim();
    await q(db, "UPDATE agent_artifacts SET content=? WHERE owner=? AND task_id=? AND id=?", artifact.content, owner, task.id, artifact.id).run();
    step.output = { ...(step.output || {}), nonce: null, revision: (step.output?.revision || 0) + 1 };
    step.status = "pending"; step.error = null;
    task.state.stale = null;
    if (!(await persist(db, owner, task, now))) throw conflict();
    return { task: taskView(task), artifact };
  }
  if (op === "prepare") {
    const step = stepById(task, data.stepId);
    if (!step || isRead(step.tool)) return fail(422, "Choose a write step to prepare.");
    const prepared = await prepareWrite(db, owner, task, step, services, now, data.key);
    return prepared;
  }
  if (op === "decline") {
    const step = stepById(task, data.stepId);
    if (!step || step.output?.nonce !== data.nonce) return fail(422, "Review this step again before declining.");
    await callOp(services, owner, { op: "cancel", nonce: data.nonce, ...(data.key ? { key: data.key } : {}) });
    step.output = { ...(step.output || {}), nonce: null };
    step.status = "pending";
    if (!(await persist(db, owner, task, now))) throw conflict();
    return { task: taskView(task) };
  }
  if (op === "approve") {
    const step = stepById(task, data.stepId);
    if (!step || isRead(step.tool)) return fail(422, "Choose a reviewed write step.");
    if (typeof data.nonce !== "string" || !data.nonce) return fail(422, "Review this step first.");
    return await approveWrite(db, owner, task, step, services, now, data.nonce, data.key);
  }
  return fail(422, "Unsupported agent operation.");
}
