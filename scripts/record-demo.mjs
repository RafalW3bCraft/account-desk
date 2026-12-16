// Records original screen walkthroughs of the real local product using
// fictional Cedar practice data and a live public GitHub read. No voiceover
// is generated; the builder must add their own human narration before
// submitting to the event.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(".");
const outDir = join(root, "submission");
await mkdir(join(outDir, "screenshots"), { recursive: true });
const { chromium } = await import("playwright");
const browser = await chromium.launch({ headless: true, chromiumSandbox: true });

async function freePort() {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  const closed = once(probe, "close");
  probe.close();
  await closed;
  return port;
}
async function startServer(temp, args, port) {
  const child = spawn(process.execPath, args, { cwd: temp, env: { PATH: process.env.PATH, PORT: String(port) }, stdio: ["ignore", "pipe", "pipe"] });
  let diagnostic = "";
  child.stderr.on("data", (data) => { diagnostic = (diagnostic + data).slice(-2000); });
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) throw new Error("Server exited: " + diagnostic);
    if (await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(500) }).then((res) => res.ok, () => false)) return child;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
  }
  throw new Error("Server did not start: " + diagnostic);
}
async function stop(child) {
  if (child && child.exitCode === null) { const exited = once(child, "exit"); child.kill(); await exited; }
}
async function record(name, run) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, recordVideo: { dir: outDir, size: { width: 1280, height: 800 } }, acceptDownloads: true, reducedMotion: "reduce" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const video = page.video();
  try {
    await run(page);
    assert.deepEqual(errors, [], "page errors during recording: " + errors.join("; "));
  } finally {
    await context.close();
    const path = await video.path();
    await rename(path, join(outDir, name));
  }
  console.log("Recorded", name);
}

// 1. Fictional Cedar practice workspace: flagship follow-up, stale source, replan, approval and restart.
{
  const temp = await mkdtemp(join(tmpdir(), "desk-demo-practice-"));
  for (const file of ["live", "drizzle", ".openai", "package.json"]) await cp(join(root, file), join(temp, file), { recursive: true });
  const port = await freePort();
  let child = await startServer(temp, ["live/start.mjs", "--practice"], port);
  const base = `http://127.0.0.1:${port}`;
  try {
    await record("demo-practice.webm", async (page) => {
      const visible = (text) => page.getByText(text, { exact: false }).first().waitFor({ state: "visible", timeout: 15000 });
      const click = (name) => page.getByRole("button", { name, exact: true }).click();
      await page.goto(base);
      await page.waitForTimeout(1200);
      await page.screenshot({ path: join(outDir, "screenshots", "01-conversation-workspace.png") });
      await click("Use Cedar example");
      await click("Prepare fictional follow-up");
      await visible("Evidence read. Review each output separately.");
      await page.waitForTimeout(1400);
      await page.screenshot({ path: join(outDir, "screenshots", "02-practice-evidence.png") });
      await click("Review draft for approval");
      await visible("Ready for your approval");
      await page.waitForTimeout(900);
      await click("Simulate occupied slot");
      await visible("Held because the cited evidence changed.");
      await page.waitForTimeout(1400);
      await page.screenshot({ path: join(outDir, "screenshots", "03-stale-source-held.png") });
      await click("Refresh affected previews");
      await visible("Affected previews refreshed");
      await click("Review draft for approval");
      await visible("Ready for your approval");
      await click("Approve and save practice draft");
      await visible("Verified practice receipt:");
      await page.waitForTimeout(1200);
      await page.screenshot({ path: join(outDir, "screenshots", "04-approved-receipt.png") });
      await stop(child);
      child = await startServer(temp, ["live/start.mjs", "--practice"], port);
      await page.reload();
      await click("Find saved practice tasks");
      await page.getByRole("button", { name: /Open Cedar task / }).click();
      await visible("Verified practice receipt:");
      await page.waitForTimeout(1200);
      await page.screenshot({ path: join(outDir, "screenshots", "05-resumed-after-restart.png") });
    });
  } finally {
    await stop(child);
    await rm(temp, { recursive: true, force: true });
  }
}

// 2. Live public GitHub read through the planner (real network, no credentials).
{
  const temp = await mkdtemp(join(tmpdir(), "desk-demo-live-"));
  for (const file of ["live", "drizzle", ".openai", "package.json"]) await cp(join(root, file), join(temp, file), { recursive: true });
  const port = await freePort();
  const child = await startServer(temp, ["live/start.mjs"], port);
  const base = `http://127.0.0.1:${port}`;
  try {
    await record("demo-live-github.webm", async (page) => {
      const visible = (text) => page.getByText(text, { exact: false }).first().waitFor({ state: "visible", timeout: 20000 });
      await page.goto(base);
      await page.waitForTimeout(1000);
      await page.getByRole("button", { name: "Public project handoff", exact: true }).click();
      await page.getByRole("button", { name: "Plan & act", exact: true }).click();
      await visible("Public GitHub");
      await page.waitForTimeout(2000);
      await page.screenshot({ path: join(outDir, "screenshots", "06-live-public-github.png") });
    });
  } finally {
    await stop(child);
    await rm(temp, { recursive: true, force: true });
  }
}

await browser.close();
console.log("Demo recordings and screenshots saved to submission/.");
