import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codelabAPI, codelabSandboxAvailable } from "../live/codelab.mjs";
const sandboxReady = codelabSandboxAvailable();
const sandboxSkip = !sandboxReady && "bubblewrap user namespaces are unavailable in this environment";

async function withTempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), "desk-codelab-"));
  const original = process.cwd();
  process.chdir(dir);
  t.after(async () => { process.chdir(original); await rm(dir, { recursive: true, force: true }); });
  return dir;
}
const newSession = () => crypto.randomUUID();

test("Code lab runs JavaScript and Python with stdin and file creation", { skip: sandboxSkip }, async (t) => {
  await withTempDir(t);
  const js = newSession();
  const out = await codelabAPI({ op: "codelab:run", sessionId: js, language: "javascript", code: 'const fs=require("fs"); const input=fs.readFileSync(0,"utf8").trim(); console.log("hello "+input); fs.writeFileSync("result.txt","done");', stdin: "cedar" });
  assert.equal(out.status, undefined);
  assert.equal(out.exitCode, 0);
  assert.equal(out.stdout.trim(), "hello cedar");
  assert.equal(out.files.find((f) => f.name === "result.txt")?.text, "done");
  assert.equal(out.result, "Code finished successfully.");
  const py = newSession();
  const pyOut = await codelabAPI({ op: "codelab:run", sessionId: py, language: "python", code: 'import sys\nprint("py " + sys.stdin.read().strip())', stdin: "ok" });
  assert.equal(pyOut.exitCode, 0);
  assert.equal(pyOut.stdout.trim(), "py ok");
  const file = await codelabAPI({ op: "codelab:file", sessionId: js, name: "result.txt" });
  assert.equal(Buffer.from(file.base64, "base64").toString(), "done");
  await codelabAPI({ op: "codelab:close", sessionId: js });
  assert.equal((await codelabAPI({ op: "codelab:file", sessionId: js, name: "result.txt" })).status, 404);
});

test("Code lab blocks secrets, network, loops and excessive output", { skip: sandboxSkip }, async (t) => {
  await withTempDir(t);
  process.env.DESK_FAKE_SECRET = "do-not-leak";
  t.after(() => { delete process.env.DESK_FAKE_SECRET; });
  const secret = newSession();
  const secretOut = await codelabAPI({ op: "codelab:run", sessionId: secret, language: "python", code: 'import os\nprint(os.environ.get("DESK_FAKE_SECRET","none"))' });
  assert.equal(secretOut.stdout.trim(), "none");
  const net = newSession();
  const netOut = await codelabAPI({ op: "codelab:run", sessionId: net, language: "python", code: 'import socket\ns=socket.socket()\ns.settimeout(1)\ntry:\n s.connect(("1.1.1.1",80)); print("connected")\nexcept OSError as e:\n print("blocked", e.errno)' });
  assert.match(netOut.stdout, /blocked/);
  const loop = newSession();
  const loopOut = await codelabAPI({ op: "codelab:run", sessionId: loop, language: "javascript", code: "while (true) {}", timeoutMs: 1200 });
  assert.equal(loopOut.timedOut, true);
  assert.match(loopOut.result, /time limit/i);
  const noisy = newSession();
  const noisyOut = await codelabAPI({ op: "codelab:run", sessionId: noisy, language: "python", code: 'print("x"*200000)' });
  assert.equal(noisyOut.truncated, true);
  assert.match(noisyOut.result, /64 KB/i);
  const syntax = newSession();
  const syntaxOut = await codelabAPI({ op: "codelab:run", sessionId: syntax, language: "python", code: "def broken(:\n pass" });
  assert.notEqual(syntaxOut.exitCode, 0);
  assert.ok(syntaxOut.diagnostics.length > 0);
});

test("Code lab isolates sessions, validates files and previews diffs", { skip: sandboxSkip }, async (t) => {
  await withTempDir(t);
  const a = newSession(), b = newSession();
  const first = await codelabAPI({ op: "codelab:run", sessionId: a, language: "javascript", code: 'require("fs").writeFileSync("only-a.txt","a")' });
  assert.ok(first.files.some((f) => f.name === "only-a.txt"));
  const second = await codelabAPI({ op: "codelab:run", sessionId: b, language: "javascript", code: "console.log(1)" });
  assert.ok(!second.files.some((f) => f.name === "only-a.txt"));
  assert.equal((await codelabAPI({ op: "codelab:file", sessionId: b, name: "only-a.txt" })).status, 404);
  assert.equal((await codelabAPI({ op: "codelab:run", sessionId: a, language: "javascript", code: "1", files: [{ name: "../escape.txt", content: "x" }] })).status, 422);
  const preview = await codelabAPI({ op: "codelab:preview", sessionId: a, language: "javascript", code: 'require("fs").writeFileSync("only-a.txt","changed")' });
  assert.equal(preview.diff.changed, true);
  assert.ok(preview.diff.lines.some((line) => line.startsWith("-")));
  assert.ok(preview.diff.lines.some((line) => line.startsWith("+")));
});

test("Code lab prunes excessive session file output", { skip: sandboxSkip }, async (t) => {
  await withTempDir(t);
  const id = newSession();
  const out = await codelabAPI({ op: "codelab:run", sessionId: id, language: "javascript", code: 'const fs=require("fs"); for(let i=0;i<130;i++) fs.writeFileSync("f"+i+".txt","x");' });
  assert.equal(out.filesPruned, true);
  assert.equal(out.files.length, 0);
});
