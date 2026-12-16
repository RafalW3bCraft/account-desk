// Local-only isolated browser runner. Uses Playwright with an isolated context
// (never imports cookies or storage), Chromium's OS sandbox enabled, an origin
// allowlist, blocked popups/downloads/cross-origin requests and read-only
// defaults. Consequential controls are refused and click/fill steps require a
// short-lived single-use review that is revalidated immediately before action.
import { randomUUID } from "node:crypto";

const sessions = new Map();
let playwrightPromise = null;
const sessionLimit = 5;
const sessionTtl = 900000;
const maxHistory = 100;
const proposalTtl = 300000;

const blockedClickText = /(buy|purchase|pay|checkout|place order|delete|remove|submit|send|post|publish|share|invite|confirm order|transfer|sign out|log out|change password|reset password|unsubscribe|deactivate|close account|upgrade|subscribe|book now|reserve)/i;
const blockedField = /(password|passcode|otp|one-time|verification|security code|cvv|card number|ssn|social security)/i;
const credentialValue = /(?:nvapi-|sk-[a-z0-9_-]{12,}|Bearer\s+[a-z0-9._-]{8,}|ya29\.|(?:gh[pousr]|github_pat)_[a-z0-9_]{15,}|xox[bpar]-)/i;

const fail = (error, status = 422) => ({ status, error });
const originOf = (value) => { try { return new URL(value).origin; } catch { return ""; } };

function allowedFromEnv(env) {
  const allowed = new Set();
  for (const list of [env.DESK_BROWSER_ALLOWED_ORIGINS || "", env.DESK_BROWSER_TEST_ORIGINS || ""]) {
    for (const item of list.split(",").map((value) => value.trim()).filter(Boolean)) {
      const origin = originOf(item);
      if (origin) allowed.add(origin);
    }
  }
  return allowed;
}
function isLoopback(hostname) {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]" || hostname === "::1";
}
function validateUrl(value, env, extraOrigins = new Set()) {
  if (typeof value !== "string" || !value || value.length > 500 || !URL.canParse(value)) return { error: "Enter a valid URL." };
  const u = new URL(value);
  if (u.username || u.password) return { error: "Remove credentials from the URL." };
  if (!["https:", "http:"].includes(u.protocol)) return { error: "Only http(s) pages can be opened." };
  const origin = u.origin;
  const envAllowed = allowedFromEnv(env);
  if (u.protocol === "http:" && !(envAllowed.has(origin) && isLoopback(u.hostname)) && !extraOrigins.has(origin))
    return { error: "Only HTTPS destinations are allowed. Loopback HTTP requires an explicit test allowlist." };
  if (!envAllowed.has(origin) && !extraOrigins.has(origin)) {
    if (u.protocol === "http:" || isLoopback(u.hostname)) return { error: "This destination is not in the allowlist." };
    if (/^(10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(u.hostname)) return { error: "Private network destinations are not allowed." };
  }
  return { url: u.href, origin };
}

async function loadPlaywright() {
  if (!playwrightPromise) {
    playwrightPromise = import("playwright").catch(() => {
      playwrightPromise = null;
      throw Object.assign(new Error("Playwright is not installed. Install it locally: npm install --no-save --package-lock=false playwright && npx playwright install chromium"), { status: 503 });
    });
  }
  return playwrightPromise;
}

async function playwrightAvailable() {
  try { await loadPlaywright(); return true; } catch { return false; }
}

function historyEntry(session, entry) {
  session.history.push({ at: Date.now(), ...entry });
  if (session.history.length > maxHistory) session.history = session.history.slice(-maxHistory);
}

const pageInspect = () => {
  const clean = (value, max = 140) => String(value || "").replace(/\s+/g, " ").trim().slice(0, max);
  const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const selectorOf = (el) => {
    if (el.id && /^[A-Za-z][A-Za-z0-9_-]{0,60}$/.test(el.id)) return "#" + el.id;
    const parts = [];
    let node = el;
    for (let depth = 0; node && node.nodeType === 1 && depth < 5; depth++, node = node.parentElement) {
      if (node.id && /^[A-Za-z][A-Za-z0-9_-]{0,60}$/.test(node.id)) { parts.unshift("#" + node.id); break; }
      let index = 1;
      for (let sibling = node.previousElementSibling; sibling; sibling = sibling.previousElementSibling) if (sibling.tagName === node.tagName) index++;
      parts.unshift(node.tagName.toLowerCase() + ":nth-of-type(" + index + ")");
    }
    return parts.join(" > ");
  };
  const links = [...document.querySelectorAll("a[href]")].filter(visible).slice(0, 40).map((a) => ({ text: clean(a.innerText), href: String(a.href).slice(0, 300), selector: selectorOf(a) }));
  const buttons = [...document.querySelectorAll("button, [role=button], input[type=button], input[type=submit]")].filter(visible).slice(0, 40).map((b) => ({ text: clean(b.innerText || b.value || b.getAttribute("aria-label")), type: b.type || "", disabled: !!b.disabled, selector: selectorOf(b) }));
  const fields = [...document.querySelectorAll("input, textarea, select")].filter(visible).slice(0, 40).map((f) => ({
    tag: f.tagName.toLowerCase(), type: f.type || "text", name: f.name || "", id: f.id || "",
    placeholder: clean(f.placeholder, 80), label: clean(f.labels?.[0]?.innerText || "", 80),
    value: f.type === "password" ? "[hidden]" : clean(f.value, 80), selector: selectorOf(f),
  }));
  const headings = [...document.querySelectorAll("h1,h2,h3")].filter(visible).slice(0, 20).map((h) => ({ level: h.tagName.toLowerCase(), text: clean(h.innerText, 160) }));
  return { title: String(document.title).slice(0, 200), url: String(location.href).slice(0, 500), text: clean(document.body?.innerText || "", 6000), headings, links, buttons, fields };
};

async function snapshot(session) {
  const page = session.page;
  const info = await page.evaluate(pageInspect);
  const sameOrigin = (href) => originOf(href) === session.origin && session.allowedOrigins.has(originOf(href));
  return {
    sessionId: session.id, state: session.state, headed: session.headed, engine: session.engine,
    ...info,
    suggestedSteps: info.links.filter((link) => sameOrigin(link.href)).slice(0, 8).map((link) => ({ action: "navigate", url: link.href, label: link.text })),
    history: session.history.slice(-20),
    blocked: session.blocked,
  };
}

function prune() {
  const now = Date.now();
  const list = [...sessions.values()].sort((a, b) => b.usedAt - a.usedAt);
  for (let index = 0; index < list.length; index++) {
    const session = list[index];
    if (session.busy) continue;
    if (index >= sessionLimit || now - session.usedAt > sessionTtl) void closeSession(session.id);
  }
}
async function closeSession(id) {
  const session = sessions.get(id);
  if (!session) return false;
  sessions.delete(id);
  try { await session.context.close(); } catch {}
  try { await session.browser.close(); } catch {}
  return true;
}

async function openSession(data, env) {
  prune();
  const validation = validateUrl(data.url, env);
  if (validation.error) return fail(validation.error);
  const pw = await loadPlaywright();
  const engine = env.DESK_BROWSER_ENGINE === "firefox" ? "firefox" : "chromium";
  const headed = data.headed === true || env.DESK_HEADED === "1";
  if (headed && !process.env.DISPLAY && process.platform !== "darwin" && process.platform !== "win32")
    return fail("A visible browser session requires a display. Use headless mode or start a desktop session.", 503);
  let browser;
  try {
    browser = await pw[engine].launch({ headless: !headed, ...(engine === "chromium" ? { chromiumSandbox: true } : {}) });
  } catch (error) {
    return fail("The isolated browser could not start: " + String(error.message || "").slice(0, 200), 503);
  }
  const allowedOrigins = new Set([validation.origin, ...allowedFromEnv(env)]);
  const context = await browser.newContext({ acceptDownloads: false });
  const blocked = { popups: 0, downloads: 0, requests: 0, dialogs: 0 };
  const page = await context.newPage();
  const session = { id: randomUUID(), browser, context, page, engine, headed, allowedOrigins, origin: validation.origin, history: [], state: "active", blocked, proposals: new Map(), usedAt: Date.now(), busy: false, cancelled: false };
  sessions.set(session.id, session);
  context.on("page", (extra) => { if (extra !== page) { blocked.popups++; extra.close().catch(() => {}); historyEntry(session, { action: "popup", outcome: "blocked", url: "" }); } });
  page.on("download", (download) => { blocked.downloads++; download.cancel().catch(() => {}); historyEntry(session, { action: "download", outcome: "blocked", url: "" }); });
  page.on("dialog", (dialog) => { blocked.dialogs++; dialog.dismiss().catch(() => {}); historyEntry(session, { action: "dialog", outcome: "blocked", url: "" }); });
  await context.route("**/*", (route) => {
    const origin = originOf(route.request().url());
    if (!allowedOrigins.has(origin)) { blocked.requests++; historyEntry(session, { action: "request", outcome: "blocked", detail: origin }); return route.abort("blockedbyclient"); }
    return route.continue();
  });
  try {
    await page.goto(validation.url, { waitUntil: "domcontentloaded", timeout: 12000 });
    const finalOrigin = originOf(page.url());
    if (!allowedOrigins.has(finalOrigin)) {
      historyEntry(session, { action: "navigate", outcome: "blocked", detail: "redirected off allowlist" });
      await closeSession(session.id);
      return fail("The page redirected outside the allowed destinations. Session closed.", 422);
    }
    historyEntry(session, { action: "navigate", outcome: "completed", url: page.url().slice(0, 500) });
    return { session: await snapshot(session) };
  } catch (error) {
    await closeSession(session.id);
    return fail("The page could not be opened: " + String(error.message || "").slice(0, 200), 502);
  }
}

async function inspectExisting(session, url) {
  if (url) {
    const validation = validateUrl(url, session.env || {}, session.allowedOrigins);
    if (validation.error) return fail(validation.error);
    if (!session.allowedOrigins.has(validation.origin)) return fail("That destination is not allowed in this browser session.");
    await session.page.goto(validation.url, { waitUntil: "domcontentloaded", timeout: 12000 });
    if (!session.allowedOrigins.has(originOf(session.page.url()))) {
      session.state = "blocked";
      return fail("The page redirected outside the allowed destinations. Session stopped.", 422);
    }
    historyEntry(session, { action: "navigate", outcome: "completed", url: session.page.url().slice(0, 500) });
  }
  return { session: await snapshot(session) };
}

function blockedClick(info) {
  if (info.disabled) return "This control is disabled.";
  if (info.inForm && ["submit", "image", "reset"].includes(String(info.type).toLowerCase())) return "Submit and reset controls are blocked. Review the form directly in the provider.";
  if (blockedClickText.test([info.text, info.name, info.id, info.ariaLabel].filter(Boolean).join(" "))) return "This control looks consequential (send, submit, purchase, delete or account change). Account Desk stops before it.";
  if (info.tag === "a" && (!info.href || info.href.startsWith("javascript:") || info.download)) return "This link is not a safe navigation.";
  if (info.formMethod && info.formMethod.toLowerCase() === "post" && info.tag === "button") return "Form-submitting buttons are blocked.";
  return "";
}
const elementInfo = (locator) => locator.evaluate((el) => ({
  tag: el.tagName.toLowerCase(),
  type: el.getAttribute("type") || (el.tagName === "BUTTON" ? (el.form ? "submit" : "button") : el.type || ""),
  text: String(el.innerText || el.value || "").replace(/\s+/g, " ").trim().slice(0, 200),
  disabled: !!el.disabled, href: el.tagName === "A" ? String(el.href).slice(0, 500) : "", download: el.hasAttribute("download"),
  inForm: !!el.form, formMethod: el.form?.method || "", name: el.name || "", id: el.id || "", ariaLabel: el.getAttribute("aria-label") || "",
  autocomplete: el.getAttribute("autocomplete") || "", placeholder: el.getAttribute("placeholder") || "",
  label: String(el.labels?.[0]?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 100),
  options: el.tagName === "SELECT" ? [...el.options].slice(0, 80).map((option) => ({ value: String(option.value).slice(0, 200), label: String(option.textContent || "").trim().slice(0, 120) })) : [],
}));

async function locate(session, selector) {
  if (typeof selector !== "string" || !selector.trim() || selector.length > 300 || /[\r\n]/.test(selector)) return { error: "Choose a valid CSS selector." };
  const locator = session.page.locator(selector);
  const count = await locator.count();
  if (count !== 1) return { error: count === 0 ? "The element is no longer on the page. Inspect the page again." : "That selector matches several elements. Choose a more specific one." };
  return { locator };
}

async function propose(session, data) {
  const action = data.action;
  if (!["click", "fill"].includes(action)) return fail("Only reviewed click and fill steps can be proposed.");
  if (session.state !== "active") return fail("The browser session is not active. Resume or open a new session.");
  const found = await locate(session, data.selector);
  if (found.error) return fail(found.error);
  const info = await elementInfo(found.locator);
  if (action === "click") {
    const blockedReason = blockedClick(info);
    if (blockedReason) return fail(blockedReason);
  } else {
    const field = [info.type, info.name, info.id, info.autocomplete, info.placeholder, info.label].join(" ");
    if (String(info.type).toLowerCase() === "password" || blockedField.test(field)) return fail("Passwords, verification codes and payment fields cannot be filled automatically. Complete them manually in a visible session.");
    if (typeof data.value !== "string" || data.value.length > 500 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(data.value)) return fail("Enter up to 500 characters of plain text.");
    if (credentialValue.test(data.value)) return fail("Credentials cannot be filled into a web page. Remove the secret.");
    if (!["input", "textarea", "select"].includes(info.tag)) return fail("Choose a text field, textarea or select.");
    if (info.tag === "select" && !info.options.some((option) => option.value === data.value))
      return fail("Choose one of the listed options in this select control.");
  }
  const nonce = randomUUID();
  const proposal = { nonce, action, selector: data.selector, value: data.value, info, expires: Date.now() + proposalTtl };
  session.proposals.set(nonce, proposal);
  return { review: { action, selector: data.selector, element: info.text || info.label || info.placeholder, elementType: info.tag, fieldType: info.type, destination: originOf(session.page.url()), value: action === "fill" ? data.value : undefined, expires: proposal.expires }, nonce };
}

async function approve(session, nonce) {
  const proposal = session.proposals.get(nonce);
  if (!proposal || proposal.expires <= Date.now()) { session.proposals.delete(nonce); return fail("Approval expired or was already used. Propose the step again."); }
  session.proposals.delete(nonce);
  if (session.state !== "active") return fail("The browser session is not active.");
  const currentOrigin = originOf(session.page.url());
  if (!session.allowedOrigins.has(currentOrigin)) return fail("The page moved outside the allowed destinations. Session stopped.");
  const found = await locate(session, proposal.selector);
  if (found.error) return fail(found.error);
  const info = await elementInfo(found.locator);
  if (info.tag !== proposal.info.tag || info.type !== proposal.info.type || info.text !== proposal.info.text || info.disabled)
    return fail("The element changed after review. Inspect the page and review the step again.");
  if (proposal.action === "click") {
    const blockedReason = blockedClick(info);
    if (blockedReason) return fail(blockedReason);
  } else {
    const field = [info.type, info.name, info.id, info.autocomplete, info.placeholder, info.label].join(" ");
    if (String(info.type).toLowerCase() === "password" || blockedField.test(field)) return fail("This field cannot be filled automatically.");
  }
  session.busy = true;
  session.usedAt = Date.now();
  try {
    if (proposal.action === "click") await found.locator.click({ timeout: 5000 });
    else if (info.tag === "select") await found.locator.selectOption(proposal.value, { timeout: 5000 });
    else await found.locator.fill(proposal.value, { timeout: 5000 });
    await session.page.waitForLoadState("domcontentloaded", { timeout: 3000 }).catch(() => {});
    if (proposal.action === "click") await new Promise((resolve) => setTimeout(resolve, 200));
    const finalOrigin = originOf(session.page.url());
    if (!session.allowedOrigins.has(finalOrigin)) {
      session.state = "blocked";
      historyEntry(session, { action: proposal.action, selector: proposal.selector, outcome: "blocked", detail: "redirected off allowlist" });
      return fail("The action navigated outside the allowed destinations. Session stopped.", 422);
    }
    historyEntry(session, { action: proposal.action, selector: proposal.selector, outcome: "completed", url: session.page.url().slice(0, 500) });
    return { session: await snapshot(session) };
  } catch (error) {
    historyEntry(session, { action: proposal.action, selector: proposal.selector, outcome: "failed", detail: String(error.message || "").slice(0, 200) });
    return fail("The browser step failed: " + String(error.message || "").slice(0, 200), 502);
  } finally {
    session.busy = false;
  }
}

export async function browserAPI(data, env = {}, now = Date.now()) {
  const op = typeof data.op === "string" ? data.op.slice("browser:".length) : "";
  const allowed = {
    status: [], open: ["url", "headed"], inspect: ["sessionId", "url"], run: ["sessionId", "steps"],
    propose: ["sessionId", "action", "selector", "value"], approve: ["sessionId", "nonce"],
    cancel: ["sessionId"], close: ["sessionId"], takeover: ["sessionId"], resume: ["sessionId"],
  };
  if (!Object.hasOwn(allowed, op) || Object.keys(data).some((key) => key !== "op" && !allowed[op].includes(key)))
    return fail("Invalid browser operation or fields.");
  if (op === "status") {
    prune();
    return {
      available: await playwrightAvailable(),
      headedAvailable: Boolean(process.env.DISPLAY) || process.platform === "darwin" || process.platform === "win32",
      engine: env.DESK_BROWSER_ENGINE === "firefox" ? "firefox" : "chromium",
      allowedOrigins: [...allowedFromEnv(env)],
      sessions: [...sessions.values()].map((session) => ({ id: session.id, url: session.page.url().slice(0, 300), state: session.state, headed: session.headed, steps: session.history.length })),
    };
  }
  if (op === "open") return await openSession(data, env);
  if (!sessionIdOk(data.sessionId)) return fail("Choose a valid browser session.");
  const session = sessions.get(data.sessionId);
  if (!session) return fail("Browser session not found or closed.", 404);
  session.env = env;
  session.usedAt = now;
  if (op === "close") { await closeSession(session.id); return { closed: true }; }
  if (op === "cancel") {
    session.cancelled = true; session.state = "cancelled";
    for (const proposal of session.proposals.values()) proposal.expires = 0;
    session.proposals.clear();
    try { await session.page.close(); } catch {}
    historyEntry(session, { action: "cancel", outcome: "completed" });
    await closeSession(session.id);
    return { cancelled: true, result: "Browser session cancelled and closed. No further steps can run." };
  }
  if (op === "takeover") {
    if (!session.headed) return fail("Manual authentication takeover requires a visible (headed) browser session. Open a headed session to sign in yourself.", 422);
    session.state = "manual";
    historyEntry(session, { action: "takeover", outcome: "manual" });
    return { session: await snapshot(session), result: "Browser paused for manual sign-in. Complete it in the visible window, then choose Resume." };
  }
  if (op === "resume") {
    if (session.state !== "manual") return fail("The session is not paused for manual sign-in.", 409);
    if (!session.allowedOrigins.has(originOf(session.page.url()))) return fail("The current page is outside the allowed destinations. Close the session or add the origin to the allowlist.", 422);
    session.state = "active";
    historyEntry(session, { action: "resume", outcome: "completed", url: session.page.url().slice(0, 500) });
    return { session: await snapshot(session) };
  }
  if (session.state === "cancelled" || session.state === "blocked") return fail("This browser session is stopped. Open a new session.", 409);
  if (op === "inspect") return await inspectExisting(session, data.url);
  if (op === "run") {
    if (!Array.isArray(data.steps) || data.steps.length < 1 || data.steps.length > 12 || data.steps.some((step) => !step || step.action !== "navigate" || typeof step.url !== "string"))
      return fail("Bounded runs accept 1–12 navigation steps only. Click and fill require separate review.");
    for (const step of data.steps) {
      const validation = validateUrl(step.url, env, session.allowedOrigins);
      if (validation.error) return fail(validation.error);
      if (!session.allowedOrigins.has(validation.origin)) return fail("That destination is not allowed in this session.");
      await session.page.goto(validation.url, { waitUntil: "domcontentloaded", timeout: 12000 });
      if (!session.allowedOrigins.has(originOf(session.page.url()))) {
        session.state = "blocked";
        return fail("The page redirected outside the allowed destinations. Session stopped.", 422);
      }
      historyEntry(session, { action: "navigate", outcome: "completed", url: session.page.url().slice(0, 500) });
    }
    return { session: await snapshot(session) };
  }
  if (op === "propose") return await propose(session, data);
  if (op === "approve") {
    if (typeof data.nonce !== "string" || !data.nonce) return fail("Propose the step first.");
    return await approve(session, data.nonce);
  }
  return fail("Unsupported browser operation.");
}
function sessionIdOk(value) {
  return typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
}

export async function closeAllBrowsers() {
  for (const id of [...sessions.keys()]) await closeSession(id);
}
