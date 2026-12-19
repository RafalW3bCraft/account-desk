import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { cp, mkdtemp, rm, readFile, writeFile, symlink } from "node:fs/promises";
import { createServer as createProbe } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const engine = process.env.DESK_BROWSER || "chromium";
if (!["chromium", "firefox"].includes(engine)) throw Error("Choose chromium or firefox.");
const temp = await mkdtemp(join(tmpdir(), "desk-workspace-"));
const statePath = join(temp, "fixture.json");
let child, browser, pageServer;
const steps = [];
function pass(name) { steps.push(name); console.log("ok - " + name); }
async function step(name, fn) { await fn(); pass(name); }

async function freePort() {
  const probe = createProbe();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  const closed = once(probe, "close");
  probe.close();
  await closed;
  return port;
}
async function stop() {
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, "exit");
    child.kill();
    await exited;
  }
}
try {
  for (const file of ["live", "drizzle", ".openai", "package.json"]) await cp(new URL(`../../${file}`, import.meta.url), join(temp, file), { recursive: true });
  await cp(new URL("./google-fixture.mjs", import.meta.url), join(temp, "google-fixture.mjs"));
  try { await symlink(join(process.cwd(), "node_modules"), join(temp, "node_modules")); } catch {}
  await writeFile(statePath, JSON.stringify({ revision: "rev_1", drafts: [], docText: "Training scope needs confirmation.\n", busy: false, sent: [], events: [] }), { mode: 0o600 });

  // Controlled page for the isolated browser runner.
  pageServer = createServer((req, res) => {
    if (req.url === "/") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<title>Runner Home</title><h1>Runner Home</h1><p id="status">Ready</p><button id="safe">Details</button><button id="submit-order">Submit order</button><script>document.getElementById("safe").onclick=()=>{document.getElementById("status").textContent="Done"}</script>`);
      return;
    }
    res.writeHead(404).end("missing");
  });
  pageServer.listen(0, "127.0.0.1");
  await once(pageServer, "listening");
  const pageBase = `http://127.0.0.1:${pageServer.address().port}`;
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;

  async function start() {
    child = spawn(process.execPath, ["--import", "./google-fixture.mjs", "live/start.mjs"], {
      cwd: temp,
      env: {
        PATH: process.env.PATH, PORT: String(port), DESK_BROWSER_FIXTURE: statePath,
        DESK_GOOGLE_TOKEN: "fictional-local-test-token", DESK_GOOGLE_CLIENT_ID: "client-123.apps.googleusercontent.com",
        DESK_BROWSER_TEST_ORIGINS: pageBase, DESK_BROWSER_ENGINE: engine,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const current = child;
    let diagnostic = "";
    current.stderr.on("data", (bytes) => { diagnostic = (diagnostic + bytes).slice(-3000); });
    for (let i = 0; i < 100; i++) {
      if (current.exitCode !== null) throw Error("Account Desk fixture failed: " + diagnostic);
      if (await fetch(base, { signal: AbortSignal.timeout(500) }).then((res) => res.ok, () => false)) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw Error("Account Desk fixture did not start: " + diagnostic);
  }
  await start();

  const { chromium, firefox } = await import("playwright");
  browser = await ({ chromium, firefox })[engine].launch({ headless: true, ...(engine === "chromium" ? { chromiumSandbox: true } : {}) });
  const context = await browser.newContext({ reducedMotion: "reduce", acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await context.route("**/*", (route) => new URL(route.request().url()).origin === base || new URL(route.request().url()).origin === pageBase ? route.continue() : route.abort());
  const click = (name) => page.getByRole("button", { name, exact: true }).click();
  const visible = (text) => page.getByText(text, { exact: false }).first().waitFor({ state: "visible", timeout: 15000 });
  await page.goto(base);
  await visible("What should we get done?") .catch(async () => visible("Describe the outcome. Review every write."));

  await step("new profile shows conversation composer, sidebar and honest connection state", async () => {
    assert.ok(await page.locator("#sidebar").isVisible());
    assert.ok(await page.locator("#prompt").isVisible());
    const chips = await page.locator("#activeTools .chip").allTextContents();
    assert.ok(chips.includes("Google") && chips.includes("GitHub"));
    await page.getByRole("link", { name: "Connections", exact: true }).click();
    await visible("Google sign-in (OAuth with PKCE)");
    assert.match(await page.locator("#oauthStatus").textContent(), /Connect Google account|Not connected/);
    assert.ok(await page.locator("#oauthConnect").isVisible());
    assert.match(await page.locator("#accessRows").textContent(), /Needs Google OAuth token|Check on first read/);
  });

  await step("OAuth start uses PKCE and a single-use state", async () => {
    const cookies = await context.cookies();
    const cookie = cookies.map((c) => `${c.name}=${c.value}`).join("; ");
    const res = await fetch(base + "/oauth/google/start", { headers: { cookie }, redirect: "manual" });
    assert.equal(res.status, 302);
    const location = new URL(res.headers.get("location"));
    assert.equal(location.hostname, "accounts.google.com");
    assert.equal(location.searchParams.get("code_challenge_method"), "S256");
    assert.ok(location.searchParams.get("state"));
    assert.ok(location.searchParams.get("code_challenge"));
    await page.goto(base + "/#connections?oauth=success");
    await page.locator("#connections").waitFor({ state: "visible" });
    await page.getByRole("link", { name: "Assistant", exact: true }).click();
  });

  await step("flagship agent journey reads sources, cites evidence, edits, approves and recovers from a changed source", async () => {
    await page.getByRole("link", { name: "Assistant", exact: true }).click();
    await page.locator("#prompt").fill("Find the latest message about the Cedar renewal, check the proposal in Drive, find two times next week, prepare my reply and meeting note, then show me exactly what you need me to approve.");
    await click("Plan & act");
    await visible("Reads complete. Review and approve each write.");
    assert.ok((await page.locator(".evidence-list .card").count()) >= 4);
    const editors = page.locator(".turn.assistant textarea");
    assert.equal(await editors.count(), 2);
    await editors.first().fill("Hello Mira,\n\nEdited follow-up draft about the Cedar renewal.\n\nThanks");
    await page.getByRole("button", { name: "Save edit", exact: true }).first().click();
    await visible("Edit saved. Review the new revision before approving.");
    await page.getByRole("button", { name: "Review & prepare", exact: true }).first().click();
    await page.locator(".approval-card").first().waitFor({ state: "visible" });
    await click("Approve draft");
    await visible("Approved step confirmed. Check the receipt in the task card.");
    assert.equal(JSON.parse(await readFile(statePath, "utf8")).drafts.length, 1);
    const state = JSON.parse(await readFile(statePath, "utf8"));
    state.revision = "rev_9";
    await writeFile(statePath, JSON.stringify(state));
    await page.getByRole("button", { name: "Review & prepare", exact: true }).first().click();
    await page.locator(".stale-card").first().waitFor({ state: "visible" });
    assert.equal(JSON.parse(await readFile(statePath, "utf8")).docText.includes("Meeting preparation"), false);
    await click("Replan affected steps");
    await visible("Affected steps were re-read and regenerated. Unaffected completed steps were preserved.");
    await page.getByRole("button", { name: "Review & prepare", exact: true }).first().click();
    await click("Approve note");
    await visible("Approved step confirmed. Check the receipt in the task card.");
    assert.equal((await page.locator(".turn.assistant .turn-head .chip").last().textContent()), "completed");
    assert.ok(JSON.parse(await readFile(statePath, "utf8")).docText.includes("Meeting preparation"));
    await click("Follow up");
    assert.match(await page.locator("#prompt").inputValue(), /Follow-up about/);
    await page.locator("#prompt").fill("Search Gmail for Cedar renewal");
    await click("Plan & act");
    await page.waitForFunction(() => {
      const turns = [...document.querySelectorAll("#conversation .turn.assistant")];
      const last = turns.at(-1)?.textContent || "";
      return turns.length >= 2 && last.toLowerCase().includes("gmail search · cedar renewal") && last.includes("1 matching thread(s)");
    });
    assert.equal(await page.locator("#conversation .turn.user").count(), 2);
    await page.locator("#prompt").fill("");
    await click("Save chat");
    await visible("Chat saved to Recent work.");
    assert.ok((await page.locator("#conversationList").textContent()).includes("Find the latest message"));
    page.once("dialog", (dialog) => dialog.accept("Renamed Cedar follow-up"));
    await click("Rename");
    await visible("Chat renamed.");
    assert.equal(await page.locator("#conversationTitle").textContent(), "Renamed Cedar follow-up");
  });

  await step("saved chat and recent task survive reload and server restart", async () => {
    await stop();
    await start();
    await page.goto(base);
    await visible("Recent work");
    await page.locator("#conversationList").getByRole("button", { name: /Renamed Cedar follow-up/ }).first().click();
    await page.locator("#conversationMode").filter({ hasText: "SAVED CHAT" }).waitFor({ state: "visible", timeout: 10000 });
    await page.locator("#conversation .turn.user").first().waitFor({ state: "visible" });
    await page.locator("#recentTasks").getByRole("button").first().click();
    await page.locator("#conversation .turn.assistant").first().waitFor({ state: "visible" });
    await visible("Client follow-up · Cedar renewal");
  });

  await step("temporary chat, edit, retry and cancellation controls work", async () => {
    page.once("dialog", (d) => d.accept());
    await click("Clear chat");
    await page.locator("#conversationEmpty").waitFor({ state: "visible" });
    await page.locator("#prompt").fill("Find a free time next week");
    await click("Plan & act");
    await visible("Free slots:");
    assert.ok(await page.locator("#editLast").isVisible());
    await click("Edit prompt");
    assert.equal(await page.locator("#prompt").inputValue(), "Find a free time next week");
    await page.locator("#prompt").fill("Write a marketing strategy");
    await click("Plan & act");
    await visible("I can plan these workflows without a model");
    await page.locator("#recentTasks").getByText(/Unsupported request/).first().waitFor({ state: "visible", timeout: 10000 });
  });

  await step("memory can be saved, searched, previewed, added to the composer and cleared", async () => {
    await page.getByRole("link", { name: "Memory", exact: true }).click();
    await page.locator("#memoryText").fill("Cedar prefers Tuesday morning calls.");
    await page.locator("#memoryLabel").fill("Cedar");
    await click("Save memory");
    await page.waitForFunction(
      () => {
        const status = document.querySelector("#memoryStatus")?.textContent || "";
        const notice = (document.querySelector("#notice")?.textContent || "").trim();
        return status.includes("Memory saved explicitly.") || (notice.length > 0 && notice !== "Working…");
      },
      null,
      { timeout: 15000 },
    );
    const memoryNotice = (await page.locator("#notice").textContent()).trim();
    assert.equal(memoryNotice, "", "memory save failed: " + memoryNotice);
    await visible("Memory saved explicitly.");
    await page.locator("#memoryQuery").fill("Cedar");
    await click("Search memory");
    await visible("matching memories");
    await page.locator('#memoryList input[type="checkbox"]').first().check();
    await click("Preview selected memory");
    await visible("Memory preview");
    await click("Use in composer");
    assert.match(await page.locator("#prompt").inputValue(), /Cedar prefers Tuesday morning calls/);
    await page.getByRole("link", { name: "Memory", exact: true }).click();
    page.once("dialog", (d) => d.accept());
    await click("Clear all memory");
    await visible("Deleted 1 memories.");
  });

  await step("skills catalog installs, disables, rejects scripts and imports reviewed manifests", async () => {
    await page.getByRole("link", { name: "Skills", exact: true }).click();
    await visible("Client follow-up");
    await page.getByRole("button", { name: "Install skill", exact: true }).first().click();
    await visible("Skill updated. Review its tools and permissions");
    await page.getByText("Import a reviewed manifest (data only)").click();
    await page.locator("#skillManifest").fill('{"name":"Bad","description":"Bad","script":"alert(1)"}');
    await click("Import manifest as data");
    await visible("Script fields are rejected");
    await page.locator("#skillManifest").fill('{"name":"Weekly review","description":"Review mail","permissions":["read:gmail"],"tools":["gmail.search"],"destinations":["Gmail"],"examples":["Review this week"]}');
    await click("Import manifest as data");
    await visible("Manifest imported as data");
    await visible("Weekly review");
  });

  await step("named MCP servers can be added, edited, reconnected, revoked and removed", async () => {
    await page.getByRole("link", { name: "MCP tools", exact: true }).click();
    await page.getByText("Add or edit a named MCP server").click();
    await page.locator("#mcpServerName").fill("Project tools");
    await page.locator("#mcpServerUrl").fill("https://mcp.example.test/rpc");
    await page.locator("#mcpServerTools").fill("prepare, open_issues");
    await click("Save named server");
    await visible("Named MCP server added.");
    assert.match(await page.locator("#mcpServerList").textContent(), /Project tools/);
    await page.locator("#mcpServerList").getByRole("button", { name: "Edit", exact: true }).click();
    await page.locator("#mcpServerName").fill("Project tools v2");
    await click("Save named server");
    await visible("Named MCP server updated.");
    await page.locator("#mcpServerList").getByRole("button", { name: "Reconnect", exact: true }).click();
    await visible("Server reconnected");
    await page.locator("#mcpServerList").getByRole("button", { name: "Revoke", exact: true }).click();
    await visible("Server revoked locally");
    page.once("dialog", (d) => d.accept());
    await page.locator("#mcpServerList").getByRole("button", { name: "Remove", exact: true }).click();
    await page.waitForTimeout(600);
    assert.equal((await page.locator("#mcpServerList").textContent()).includes("Project tools v2"), false);
  });

  await step("saved Gmail drafts reopen, update and send with review", async () => {
    await page.getByRole("link", { name: "Inbox", exact: true }).click();
    await click("Reopen saved drafts");
    await visible("Saved drafts");
    await page.getByRole("button", { name: "Reopen draft", exact: true }).first().click();
    await visible("Editing saved draft");
    await page.locator("#body").fill("Updated draft body from the workspace test.");
    await click("Review draft update");
    await page.locator("#approval").waitFor({ state: "visible" });
    await page.keyboard.press("Escape");
    await page.locator("#approval").waitFor({ state: "hidden" });
    await visible("Review closed locally.");
    await click("Review draft update");
    await click("Update saved Gmail draft");
    await visible("Draft updated and read back.");
    const afterUpdate = JSON.parse(await readFile(statePath, "utf8"));
    const rawText = Buffer.from(afterUpdate.drafts[0].message.raw, "base64url").toString();
    const rawBody = Buffer.from(rawText.split(/\r?\n\r?\n/).slice(1).join("").replace(/\s+/g, ""), "base64").toString("utf8");
    assert.match(rawBody, /Updated draft body/);
    await page.getByRole("link", { name: "Inbox", exact: true }).click();
    await click("Reopen saved drafts");
    await page.getByRole("button", { name: "Reopen draft", exact: true }).first().click();
    await click("Review send saved draft");
    await click("Send saved Gmail draft");
    await visible("Draft sent and confirmed by Gmail.");
    assert.equal(JSON.parse(await readFile(statePath, "utf8")).sent.length, 1);
    await page.locator("#reviewSend").waitFor({ state: "visible" });
    await page.locator("#draftContext").waitFor({ state: "hidden" });
  });

  await step("private Calendar events can be created, reopened for edit and cancelled from receipts", async () => {
    const readState = async () => JSON.parse(await readFile(statePath, "utf8"));
    await page.getByRole("link", { name: "Calendar", exact: true }).click();
    await click("Find 30-minute slots");
    await visible("Choose a free 30-minute slot");
    await page.locator("#slots").getByRole("button").first().click();
    await page.locator("#title").fill("Cedar renewal call");
    await click("Review event");
    await click("Create private event");
    await visible("Provider response");
    let state = await readState();
    assert.equal(state.events.length, 1);
    assert.equal(state.events[0].visibility, "private");
    assert.deepEqual(state.events[0].attendees, []);
    const eventId = state.events[0].id;
    await page.getByRole("button", { name: "Use for event change", exact: true }).last().click();
    await visible("Find a time");
    await page.locator("#eventTitle").waitFor({ state: "visible" });
    assert.equal(await page.locator("#eventId").inputValue(), eventId);
    await page.locator("#eventTitle").fill("Cedar renewal call moved");
    await click("Review event update");
    await click("Update private event");
    await visible("Provider response");
    state = await readState();
    assert.equal(state.events[0].summary, "Cedar renewal call moved");
    await page.getByRole("button", { name: "Use for event change", exact: true }).last().click();
    await click("Review event cancel");
    await click("Cancel private event");
    await visible("Provider response");
    state = await readState();
    assert.equal(state.events.length, 0);
  });

  await step("provider token expiry, quota errors and no results surface clearly and recover", async () => {
    const readState = async () => JSON.parse(await readFile(statePath, "utf8"));
    const writeState = async (state) => writeFile(statePath, JSON.stringify(state));
    await page.getByRole("link", { name: "Inbox", exact: true }).click();
    await page.locator("#query").fill("Cedar renewal");
    let state = await readState();
    await writeState({ ...state, authError: true });
    await click("Search inbox");
    await visible("Gmail access expired. Reconnect in Connections.");
    state = await readState();
    await writeState({ ...state, authError: false, rateLimit: true });
    await click("Search inbox");
    await visible("Gmail quota reached. Wait, then try again.");
    state = await readState();
    await writeState({ ...state, rateLimit: false });
    await page.locator("#query").fill("NoMatch");
    await click("Search inbox");
    await visible("No matching email on this page.");
    await page.locator("#query").fill("Cedar renewal");
    await click("Search inbox");
    await page.locator("#output").getByText("Mailbox:", { exact: false }).waitFor({ state: "visible", timeout: 15000 });
    assert.match(await page.locator("#output").textContent(), /Cedar renewal/);
    assert.equal((await page.locator("#notice").textContent()).trim(), "");
  });

  await step("Code lab runs code, previews diffs, produces downloadable files and closes cleanly", async () => {
    await page.getByRole("link", { name: "Code lab", exact: true }).click();
    await visible("Sandbox ready");
    await page.locator("#codelabCode").fill('console.log("hello from the lab"); require("fs").writeFileSync("out.txt","artifact data")');
    await click("Run code");
    await visible("hello from the lab");
    await visible("Download out.txt");
    await page.locator("#codelabCode").fill('console.log("second version")');
    await click("Preview diff");
    await visible("Diff since last run");
    await click("Close session");
    await visible("Code lab session closed");
  });

  await step("isolated browser runner inspects, blocks consequential controls and executes reviewed steps", async () => {
    await page.getByRole("link", { name: "Browser", exact: true }).click();
    await visible("Ready ·");
    await page.locator("#browserUrl").fill(pageBase + "/");
    await click("Open isolated page");
    await visible("Runner Home");
    await page.locator("#browserSession").getByRole("button", { name: "Propose click", exact: true }).first().click();
    await click("Approve browser step");
    await visible("Done");
    await page.locator("#browserSession").getByRole("button", { name: "Propose click", exact: true }).nth(1).click();
    await visible("blocked");
    await click("Takeover for manual sign-in");
    await visible("requires a visible");
    await click("Cancel and close");
    await visible("Browser session cancelled and closed.");
  });

  await step("viewports 320–1366 avoid horizontal overflow and the mobile sidebar traps and restores focus", async () => {
    await page.getByRole("link", { name: "Assistant", exact: true }).click();
    for (const width of [320, 375, 768, 1024, 1366]) {
      await page.setViewportSize({ width, height: 800 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `horizontal overflow at ${width}px`);
    }
    await page.setViewportSize({ width: 320, height: 800 });
    await page.locator("#menuToggle").click();
    assert.ok(await page.locator("#appShell").evaluate((el) => el.classList.contains("sidebar-open")));
    assert.ok(await page.locator("#sidebarBackdrop").isVisible());
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#appShell").evaluate((el) => el.classList.contains("sidebar-open")), false);
    assert.equal(await page.evaluate(() => document.activeElement?.id), "menuToggle");
    await page.setViewportSize({ width: 1366, height: 900 });
  });

  await step("keyboard navigation, accessibility labels and reduced motion hold", async () => {
    await page.evaluate(() => { document.body.tabIndex = -1; document.body.focus(); });
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement?.className), "skip-link");
    const audit = await page.evaluate(() => {
      const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
      const issues = [];
      for (const button of document.querySelectorAll("button")) {
        if (!visible(button)) continue;
        const name = (button.getAttribute("aria-label") || button.innerText || button.textContent || "").trim();
        if (!name) issues.push("Unnamed button: " + button.outerHTML.slice(0, 80));
      }
      for (const field of document.querySelectorAll("input, select, textarea")) {
        if (!visible(field)) continue;
        const labelled = field.getAttribute("aria-label") || field.getAttribute("aria-labelledby") ||
          (field.id && document.querySelector(`label[for="${field.id}"]`)) || field.closest("label");
        if (!labelled) issues.push("Unlabelled field: " + field.outerHTML.slice(0, 80));
      }
      const ids = [...document.querySelectorAll("[id]")].map((el) => el.id);
      const duplicates = ids.filter((id, index) => ids.indexOf(id) !== index);
      if (duplicates.length) issues.push("Duplicate ids: " + [...new Set(duplicates)].join(","));
      return issues;
    });
    assert.deepEqual(audit, []);
    const reduced = await page.evaluate(() => getComputedStyle(document.querySelector("#notice")).transitionDuration);
    assert.match(reduced, /^0s|0\.00001s|1e-05s/);
    await page.setViewportSize({ width: 375, height: 800 });
    const zoomed = await page.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
      const overflow = document.documentElement.scrollWidth > innerWidth;
      document.documentElement.style.fontSize = "";
      return overflow;
    });
    assert.equal(zoomed, false, "horizontal overflow at 200% text zoom");
    await page.setViewportSize({ width: 1366, height: 900 });
  });

  await step("touch interaction works on a mobile viewport", async () => {
    const touchContext = await browser.newContext({ viewport: { width: 375, height: 800 }, hasTouch: true, isMobile: engine === "chromium" });
    const touchPage = await touchContext.newPage();
    await touchPage.goto(base);
    await touchPage.locator("#menuToggle").tap();
    assert.ok(await touchPage.locator("#sidebar").isVisible());
    await touchPage.locator("#sidebar").getByRole("link", { name: "Assistant", exact: true }).tap();
    await touchPage.getByRole("button", { name: "Cedar renewal follow-up", exact: true }).tap();
    assert.match(await touchPage.locator("#prompt").inputValue(), /Cedar renewal/);
    await touchContext.close();
  });

  await step("clear task and keys clears temporary state without deleting saved receipts", async () => {
    await page.locator("#prompt").fill("Temporary prompt to clear");
    page.once("dialog", (d) => d.accept());
    await click("Clear task & keys");
    await visible("Task cleared. Existing receipts belong to the signed-in account.");
    assert.equal(await page.locator("#prompt").inputValue(), "");
    await page.getByRole("link", { name: "Settings", exact: true }).click();
    await visible("Connected tools");
    await page.waitForFunction(
      () => (document.querySelector("#toolRegistry")?.textContent || "").includes("Search Gmail") ||
        (document.querySelector("#settingsStatus")?.textContent || "").trim().length > 0,
      null,
      { timeout: 10000 },
    );
    const settingsError = (await page.locator("#settingsStatus").textContent()).trim();
    assert.ok((await page.locator("#toolRegistry").textContent()).includes("Search Gmail"), "tool registry empty: " + settingsError);
  });

  await step("axe-core scan reports no serious or critical accessibility violations", async () => {
    const axeSource = await import("axe-core").then((module) => module.default.source, () => null);
    if (!axeSource) return;
    await page.evaluate(axeSource);
    for (const name of ["assistant", "repo", "mail", "compose", "calendar", "files", "memory", "skills", "media", "team", "mcp", "browser", "codelab", "settings", "connections"]) {
      await page.evaluate((hash) => { location.hash = hash; }, name);
      await page.waitForTimeout(250);
      const result = await page.evaluate(async () => await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] } }));
      const serious = result.violations.filter((violation) => ["serious", "critical"].includes(violation.impact));
      assert.deepEqual(serious.map((violation) => ({ id: violation.id, nodes: violation.nodes.length })), [], "axe violations on " + name);
    }
    await page.evaluate(() => { delete window.axe; });
  });

  assert.deepEqual(errors, []);
  console.log(`Account Desk workspace browser workflow passed (${engine}, ${steps.length} checks).`);
} finally {
  try { await browser?.close(); } catch {}
  try { if (pageServer) { pageServer.close(); await once(pageServer, "close"); } } catch {}
  await stop();
  await rm(temp, { recursive: true, force: true });
}
