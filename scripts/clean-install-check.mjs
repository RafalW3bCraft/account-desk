// Verifies a fresh checkout (no node_modules, no dist, no .local) builds and
// starts on loopback in practice mode without any runtime npm dependencies.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const temp = await mkdtemp(join(tmpdir(), "desk-clean-"));
let child;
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
try {
  for (const file of ["live", "drizzle", ".openai", "package.json"]) await cp(file, join(temp, file), { recursive: true });
  const run = (args) => new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, args, { cwd: temp, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    proc.stdout.on("data", (data) => { output += data; });
    proc.stderr.on("data", (data) => { output += data; });
    proc.on("close", (code) => code === 0 ? resolve(output) : reject(new Error(`${args.join(" ")} failed (${code}): ${output.slice(-800)}`)));
  });
  await run(["--check", "live/app.js"]);
  await run(["live/build.mjs"]);
  await run(["--check", "dist/server/index.js"]);
  const port = await freePort();
  child = spawn(process.execPath, ["live/start.mjs", "--practice"], { cwd: temp, env: { PATH: process.env.PATH, PORT: String(port) }, stdio: ["ignore", "pipe", "pipe"] });
  let diagnostic = "";
  child.stderr.on("data", (data) => { diagnostic = (diagnostic + data).slice(-2000); });
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw new Error("Fresh server exited: " + diagnostic);
    if (await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(500) }).then((res) => res.ok, () => false)) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const home = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(home.status, 200);
  const html = await home.text();
  assert.match(html, /Prepare fictional follow-up/);
  assert.match(html, /Describe the outcome\. Review every write\./);
  const cookie = home.headers.get("set-cookie")?.split(";")[0] || "";
  const status = await fetch(`http://127.0.0.1:${port}/api`, {
    method: "POST", headers: { cookie, origin: `http://127.0.0.1:${port}`, "content-type": "application/json" },
    body: JSON.stringify({ op: "status" }),
  });
  assert.equal(status.status, 200);
  const body = await status.json();
  assert.equal(body.practice, true);
  assert.equal(body.local, true);
  assert.ok(status.headers.get("x-correlation-id"));
  assert.equal(body.oauth.configured, false);
  console.log("Clean install check passed: build, syntax, loopback server and practice status.");
} finally {
  if (child && child.exitCode === null) { const exited = once(child, "exit"); child.kill(); await exited; }
  await rm(temp, { recursive: true, force: true });
}
