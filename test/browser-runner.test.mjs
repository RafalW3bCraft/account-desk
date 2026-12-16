import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { browserAPI, closeAllBrowsers } from "../live/browser-runner.mjs";

const hasPlaywright = await import("playwright").then(() => true, () => false);

async function fixture(t) {
  const server = createServer((req, res) => {
    if (req.url === "/") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<title>Account Desk Test Home</title><h1>Account Desk Test Home</h1>
        <a id="to-form" href="/form">Open form</a>
        <button id="details">Details</button>
        <button id="submit-order">Submit order</button>
        <input id="note" name="note" placeholder="Note" />
        <input id="password" type="password" name="password" />
        <form method="post" action="/post"><button id="form-submit" type="submit">Save</button></form>
        <a id="popup" href="/form" target="_blank">Open details</a>
        <a id="download" href="/file.txt" download>Download file</a>`);
      return;
    }
    if (req.url === "/form") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<title>Form Page</title><h1>Form Page</h1><p id="status">Ready</p>
        <select id="choice" name="choice" aria-label="Choice"><option value="one">One</option><option value="two">Two</option></select>
        <button id="safe">Show details</button>
        <script>document.getElementById("safe").onclick=()=>{document.getElementById("status").textContent="Details shown"}</script>`);
      return;
    }
    if (req.url === "/changing") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<title>Changing</title><h1>Changing</h1><button id="changing">Click me</button>
        <script>setTimeout(()=>{document.getElementById("changing").textContent="Changed"},250)</script>`);
      return;
    }
    if (req.url === "/popup") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<title>Popup</title><h1>Popup</h1><a id="pop" href="/form" target="_blank">Open details</a>`);
      return;
    }
    if (req.url === "/redirect") {
      res.writeHead(302, { location: "https://example.invalid/" });
      res.end();
      return;
    }
    res.writeHead(404, { "content-type": "text/html" });
    res.end("<h1>Not found</h1>");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => { await closeAllBrowsers(); server.close(); await once(server, "close"); });
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, env: { DESK_BROWSER_TEST_ORIGINS: base } };
}

test("browser runner inspects, blocks consequential controls, and executes reviewed fill and click", { skip: !hasPlaywright && "Playwright not installed" }, async (t) => {
  const { base, env } = await fixture(t);
  const opened = await browserAPI({ op: "browser:open", url: base + "/" }, env);
  assert.equal(opened.status, undefined, opened.error);
  const session = opened.session;
  assert.equal(session.title, "Account Desk Test Home");
  assert.ok(session.buttons.some((b) => b.text === "Submit order"));
  assert.ok(session.links.some((l) => l.text === "Open form"));
  assert.ok(session.fields.some((f) => f.type === "password" && f.value === "[hidden]"));
  const blocked = await browserAPI({ op: "browser:propose", sessionId: session.sessionId, action: "click", selector: "#submit-order" }, env);
  assert.equal(blocked.status, 422);
  assert.match(blocked.error, /consequential|blocked/i);
  const password = await browserAPI({ op: "browser:propose", sessionId: session.sessionId, action: "fill", selector: "#password", value: "hunter2" }, env);
  assert.equal(password.status, 422);
  assert.match(password.error, /Passwords/i);
  const secret = await browserAPI({ op: "browser:propose", sessionId: session.sessionId, action: "fill", selector: "#note", value: "nvapi-1234567890abcdef" }, env);
  assert.equal(secret.status, 422);
  const fillReview = await browserAPI({ op: "browser:propose", sessionId: session.sessionId, action: "fill", selector: "#note", value: "hello" }, env);
  assert.equal(fillReview.review.action, "fill");
  const filled = await browserAPI({ op: "browser:approve", sessionId: session.sessionId, nonce: fillReview.nonce }, env);
  assert.equal(filled.status, undefined, filled.error);
  assert.equal(filled.session.fields.find((f) => f.id === "note").value, "hello");
  const clickReview = await browserAPI({ op: "browser:propose", sessionId: session.sessionId, action: "click", selector: "#details" }, env);
  const clicked = await browserAPI({ op: "browser:approve", sessionId: session.sessionId, nonce: clickReview.nonce }, env);
  assert.equal(clicked.status, undefined, clicked.error);
  assert.equal((await browserAPI({ op: "browser:approve", sessionId: session.sessionId, nonce: clickReview.nonce }, env)).status, 422);
  const navigated = await browserAPI({ op: "browser:run", sessionId: session.sessionId, steps: [{ action: "navigate", url: base + "/form" }] }, env);
  assert.equal(navigated.session.title, "Form Page");
  const badSelect = await browserAPI({ op: "browser:propose", sessionId: session.sessionId, action: "fill", selector: "#choice", value: "missing" }, env);
  assert.equal(badSelect.status, 422);
  const selectReview = await browserAPI({ op: "browser:propose", sessionId: session.sessionId, action: "fill", selector: "#choice", value: "two" }, env);
  const selected = await browserAPI({ op: "browser:approve", sessionId: session.sessionId, nonce: selectReview.nonce }, env);
  assert.equal(selected.status, undefined, selected.error);
  const safeReview = await browserAPI({ op: "browser:propose", sessionId: session.sessionId, action: "click", selector: "#safe" }, env);
  const safeDone = await browserAPI({ op: "browser:approve", sessionId: session.sessionId, nonce: safeReview.nonce }, env);
  assert.match(safeDone.session.text, /Details shown/);
  assert.ok(safeDone.session.history.some((entry) => entry.action === "click" && entry.outcome === "completed"));
  assert.equal((await browserAPI({ op: "browser:close", sessionId: session.sessionId }, env)).closed, true);
});

test("browser runner rejects changed elements, redirects, popups and downloads, and supports cancel", { skip: !hasPlaywright && "Playwright not installed" }, async (t) => {
  const { base, env } = await fixture(t);
  const changing = await browserAPI({ op: "browser:open", url: base + "/changing" }, env);
  const proposal = await browserAPI({ op: "browser:propose", sessionId: changing.session.sessionId, action: "click", selector: "#changing" }, env);
  await new Promise((resolve) => setTimeout(resolve, 400));
  const stale = await browserAPI({ op: "browser:approve", sessionId: changing.session.sessionId, nonce: proposal.nonce }, env);
  assert.equal(stale.status, 422);
  assert.match(stale.error, /element changed/i);
  await browserAPI({ op: "browser:close", sessionId: changing.session.sessionId }, env);

  const redirect = await browserAPI({ op: "browser:open", url: base + "/redirect" }, env);
  assert.ok(redirect.status >= 400);

  const popup = await browserAPI({ op: "browser:open", url: base + "/popup" }, env);
  const pop = await browserAPI({ op: "browser:propose", sessionId: popup.session.sessionId, action: "click", selector: "#pop" }, env);
  const popped = await browserAPI({ op: "browser:approve", sessionId: popup.session.sessionId, nonce: pop.nonce }, env);
  assert.equal(popped.status, undefined, popped.error);
  assert.ok(popped.session.blocked.popups >= 1);
  await browserAPI({ op: "browser:close", sessionId: popup.session.sessionId }, env);

  const home = await browserAPI({ op: "browser:open", url: base + "/" }, env);
  const download = await browserAPI({ op: "browser:propose", sessionId: home.session.sessionId, action: "click", selector: "#download" }, env);
  assert.equal(download.status, 422);
  const cancelled = await browserAPI({ op: "browser:cancel", sessionId: home.session.sessionId }, env);
  assert.equal(cancelled.cancelled, true);
  assert.equal((await browserAPI({ op: "browser:inspect", sessionId: home.session.sessionId }, env)).status, 404);
});

test("browser runner supports Firefox headless and headed takeover/resume", { skip: !hasPlaywright && "Playwright not installed" }, async (t) => {
  const { base, env } = await fixture(t);
  const firefox = await browserAPI({ op: "browser:open", url: base + "/" }, { ...env, DESK_BROWSER_ENGINE: "firefox" });
  if (firefox.status) assert.match(firefox.error, /could not start/i);
  else {
    assert.equal(firefox.session.engine, "firefox");
    assert.equal(firefox.session.title, "Account Desk Test Home");
    await browserAPI({ op: "browser:close", sessionId: firefox.session.sessionId }, env);
  }
  const headed = await browserAPI({ op: "browser:open", url: base + "/", headed: true }, env);
  if (headed.status === 503) return t.skip("No display available for headed browser test: " + headed.error);
  assert.equal(headed.status, undefined, headed.error);
  assert.equal(headed.session.headed, true);
  const takeover = await browserAPI({ op: "browser:takeover", sessionId: headed.session.sessionId }, env);
  assert.equal(takeover.session.state, "manual");
  const resumed = await browserAPI({ op: "browser:resume", sessionId: headed.session.sessionId }, env);
  assert.equal(resumed.session.state, "active");
  await browserAPI({ op: "browser:close", sessionId: headed.session.sessionId }, env);
});
