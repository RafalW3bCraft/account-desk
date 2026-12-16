// Local-only Code lab. Every execution runs inside a fresh bubblewrap guest
// with no network namespace, no host mounts beyond read-only runtimes and the
// session directory, a cleared environment, bounded CPU/memory/file size and
// a wall-clock timeout. There is no fallback to unsandboxed execution.
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, rmSync, statSync } from "node:fs";
import { join, resolve, basename } from "node:path";
import { randomUUID } from "node:crypto";

const root = resolve(".local/codelab");
const pythonPath = ["/usr/bin/python3", "/usr/local/bin/python3"].find((candidate) => existsSync(candidate)) || "/usr/bin/python3";
const maxOutput = 65536;
const maxCode = 20000;
const maxStdin = 4000;
const maxFiles = 20;
const maxInputFile = 100000;
const maxArtifact = 262144;
const maxArtifacts = 20;
const defaultTimeout = 5000;
const maxTimeout = 8000;
const sessionTtl = 3600000;
const sessionLimit = 10;
const active = new Map();

const sessionIdOk = (value) => typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const fileNameOk = (value) => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(value) && !value.includes("..");
const textOk = (value, max, min = 0) => typeof value === "string" && value.length >= min && value.length <= max && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value);
const fail = (error, status = 422) => ({ status, error });

export function codelabSandboxAvailable() {
  if (!existsSync("/usr/bin/bwrap")) return false;
  try {
    execFileSync("/usr/bin/bwrap", ["--ro-bind", "/usr", "/usr", "--ro-bind", "/lib", "/lib", "--ro-bind", "/lib64", "/lib64", "--ro-bind", "/bin", "/bin", "--dev", "/dev", "--unshare-all", "--die-with-parent", "--", "/bin/true"], { timeout: 3000, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function cleanup() {
  if (!existsSync(root)) return;
  const entries = readdirSync(root).map((name) => ({ name, dir: join(root, name) })).filter((entry) => sessionIdOk(entry.name));
  const now = Date.now();
  const live = entries.map((entry) => ({ ...entry, mtime: statSync(entry.dir).mtimeMs })).sort((a, b) => b.mtime - a.mtime);
  for (let index = 0; index < live.length; index++) {
    const entry = live[index];
    if (active.has(entry.name)) continue;
    if (index >= sessionLimit || now - entry.mtime > sessionTtl) rmSync(entry.dir, { recursive: true, force: true });
  }
}

function sessionDir(id) {
  return join(root, id);
}
function readSession(id) {
  try { return JSON.parse(readFileSync(join(sessionDir(id), ".session.json"), "utf8")); } catch { return null; }
}
function writeSession(id, data) {
  writeFileSync(join(sessionDir(id), ".session.json"), JSON.stringify(data), { mode: 0o600 });
}

function lineDiff(before, after) {
  const a = String(before).split("\n"), b = String(after).split("\n");
  if (a.length > 400 || b.length > 400) {
    const added = b.filter((line) => !a.includes(line)).length, removed = a.filter((line) => !b.includes(line)).length;
    return { changed: before !== after, added, removed, lines: [], summary: "Large change: " + added + " added, " + removed + " removed lines." };
  }
  const dp = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const lines = [];
  let i = 0, j = 0, added = 0, removed = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { lines.push("  " + a[i]); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { lines.push("- " + a[i]); i++; removed++; }
    else { lines.push("+ " + b[j]); j++; added++; }
  }
  while (i < a.length) { lines.push("- " + a[i++]); removed++; }
  while (j < b.length) { lines.push("+ " + b[j++]); added++; }
  return { changed: before !== after, added, removed, lines: lines.slice(0, 300), summary: added + " added, " + removed + " removed lines." };
}

function diagnostics(language, stderr) {
  const out = [];
  for (const line of String(stderr).split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^(?:SyntaxError|TypeError|ReferenceError|RangeError|Error|Traceback|NameError|ZeroDivisionError|IndentationError|ModuleNotFoundError)/.test(trimmed) || /:\d+/.test(trimmed))
      out.push({ severity: "error", message: trimmed.slice(0, 300) });
    if (out.length >= 8) break;
  }
  return out;
}

function pruneArtifacts(dir, inputNames, language) {
  const main = language === "python" ? "main.py" : "main.js";
  const skip = new Set([".session.json", main, ...inputNames]);
  let count = 0, total = 0;
  for (const name of readdirSync(dir)) {
    if (skip.has(name) || !fileNameOk(name)) continue;
    const info = statSync(join(dir, name));
    if (!info.isFile()) continue;
    count++;
    total += info.size;
  }
  if (count <= 100 && total <= 5 * 1024 * 1024) return false;
  for (const name of readdirSync(dir)) {
    if (skip.has(name) || !fileNameOk(name)) continue;
    try { rmSync(join(dir, name), { force: true }); } catch {}
  }
  return true;
}
function listArtifacts(dir, inputNames, language) {
  const main = language === "python" ? "main.py" : "main.js";
  const skip = new Set([".session.json", main, ...inputNames]);
  const files = [];
  for (const name of readdirSync(dir)) {
    if (skip.has(name) || !fileNameOk(name)) continue;
    const full = join(dir, name);
    const info = statSync(full);
    if (!info.isFile()) continue;
    if (info.size > maxArtifact) { files.push({ name, size: info.size, omitted: true, reason: "Exceeds 256 KB artifact limit." }); continue; }
    if (files.length >= maxArtifacts) { files.push({ name, size: info.size, omitted: true, reason: "Artifact limit reached." }); break; }
    const bytes = readFileSync(full);
    const isText = !bytes.includes(0) && bytes.length < 65536;
    files.push({ name, size: info.size, ...(isText ? { text: bytes.toString("utf8") } : { base64: bytes.toString("base64") }) });
  }
  return files;
}

export async function codelabAPI(data, now = Date.now()) {
  if (!existsSync(root)) mkdirSync(root, { recursive: true, mode: 0o700 });
  cleanup();
  const op = typeof data.op === "string" ? data.op.slice("codelab:".length) : "";
  const allowed = {
    run: ["sessionId", "language", "code", "stdin", "files", "timeoutMs"],
    preview: ["sessionId", "language", "code"],
    cancel: ["sessionId"], close: ["sessionId"], list: [], file: ["sessionId", "name"],
  };
  if (!Object.hasOwn(allowed, op) || Object.keys(data).some((key) => key !== "op" && !allowed[op].includes(key)))
    return fail("Invalid Code lab operation or fields.");
  if (op === "list") {
    const sessions = existsSync(root) ? readdirSync(root).filter(sessionIdOk).map((id) => ({ id, ...(readSession(id) || {}) })).map(({ id, language, runs, created }) => ({ id, language, runs: runs || 0, created })) : [];
    return { sessions, sandbox: codelabSandboxAvailable() };
  }
  if (!sessionIdOk(data.sessionId)) return fail("Choose a valid Code lab session.");
  const id = data.sessionId;
  if (op === "file") {
    if (!fileNameOk(data.name)) return fail("Choose a valid file name.");
    const full = join(sessionDir(id), data.name);
    if (!existsSync(full) || !statSync(full).isFile()) return fail("File not found in this session.", 404);
    const info = statSync(full);
    if (info.size > maxArtifact) return fail("File exceeds the 256 KB download limit.");
    const bytes = readFileSync(full);
    return { name: data.name, size: info.size, base64: bytes.toString("base64") };
  }
  if (op === "close") {
    const child = active.get(id);
    if (child?.pid > 1) { try { process.kill(-child.pid, "SIGKILL"); } catch {} }
    active.delete(id);
    rmSync(sessionDir(id), { recursive: true, force: true });
    return { closed: true };
  }
  if (op === "cancel") {
    const child = active.get(id);
    if (!child) return { cancelled: false, result: "No Code lab run is active for this session." };
    if (child.pid > 1) { try { process.kill(-child.pid, "SIGKILL"); } catch {} }
    active.delete(id);
    return { cancelled: true, result: "Code lab run cancelled. Partial output may be incomplete." };
  }
  if (!["python", "javascript"].includes(data.language)) return fail("Choose Python or JavaScript.");
  if (!textOk(data.code, maxCode, 1)) return fail("Enter 1–20,000 characters of code.");
  const previous = readSession(id);
  const diff = previous?.lastCode !== undefined ? lineDiff(previous.lastCode, data.code) : null;
  if (op === "preview") return { diff };
  if (!codelabSandboxAvailable()) return fail("The isolated Code lab sandbox (bubblewrap) is unavailable on this host. No code was executed.", 503);
  if (data.stdin !== undefined && !textOk(data.stdin, maxStdin)) return fail("Standard input must be up to 4,000 characters.");
  if (data.timeoutMs !== undefined && (!Number.isSafeInteger(data.timeoutMs) || data.timeoutMs < 500 || data.timeoutMs > maxTimeout))
    return fail("Choose a timeout between 500 and 8,000 ms.");
  const inputFiles = data.files === undefined ? [] : data.files;
  if (!Array.isArray(inputFiles) || inputFiles.length > maxFiles || inputFiles.some((file) => !file || !fileNameOk(file.name) || typeof file.content !== "string" || file.content.length > maxInputFile || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(file.content)))
    return fail("Provide up to 20 input files with valid names and up to 100,000 characters each.");
  if (active.has(id)) return fail("A Code lab run is already active in this session. Cancel it or wait.", 409);
  const dir = sessionDir(id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const inputNames = inputFiles.map((file) => file.name);
  for (const file of inputFiles) writeFileSync(join(dir, file.name), file.content, { mode: 0o600 });
  writeFileSync(join(dir, data.language === "python" ? "main.py" : "main.js"), data.code, { mode: 0o600 });
  const timeoutMs = data.timeoutMs || defaultTimeout;
  const started = Date.now();
  // Track the wrapper process so cancellation can kill its process group.
  const tracker = { pid: 0 };
  active.set(id, tracker);
  const result = await (async () => {
    const interpreter = data.language === "python" ? "/opt/account-desk/python3" : "/opt/account-desk/node";
    const script = data.language === "python" ? "main.py" : "main.js";
    // Node 24 reserves a large virtual address range for V8; cap its heap
    // explicitly and allow the virtual reservation while keeping CPU, file
    // size and wall-clock limits tight.
    const memory = data.language === "python" ? "262144" : "2097152";
    const heap = data.language === "javascript" ? " --max-old-space-size=256" : "";
    const shell = `ulimit -v ${memory} 2>/dev/null; ulimit -t 5 2>/dev/null; ulimit -f 4096 2>/dev/null; exec ${interpreter}${heap} ${script}`;
    const args = [
      "--ro-bind", "/usr", "/usr", "--ro-bind", "/lib", "/lib", "--ro-bind", "/lib64", "/lib64",
      "--ro-bind", "/bin", "/bin", "--dev", "/dev", "--bind", dir, "/work",
      "--ro-bind", process.execPath, "/opt/account-desk/node",
      "--ro-bind", pythonPath, "/opt/account-desk/python3",
      "--unshare-all", "--die-with-parent", "--chdir", "/work",
      "--clearenv", "--setenv", "PATH", "/usr/bin:/bin", "--setenv", "HOME", "/work", "--setenv", "TMPDIR", "/work",
      "/bin/sh", "-c", shell,
    ];
    return await new Promise((resolvePromise) => {
      const child = spawn("/usr/bin/bwrap", args, { stdio: ["pipe", "pipe", "pipe"], detached: true, env: { PATH: "/usr/bin:/bin" } });
      tracker.pid = child.pid;
      let stdout = "", stderr = "", bytes = 0, timedOut = false, truncated = false, done = false;
      const finish = (outcome) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (active.get(id) === tracker) active.delete(id);
        resolvePromise({ stdout, stderr, timedOut, truncated, ...outcome });
      };
      const timer = setTimeout(() => {
        timedOut = true;
        try { process.kill(-child.pid, "SIGKILL"); } catch {}
        finish({ code: null, signal: "SIGKILL" });
      }, timeoutMs);
      const collect = (chunk, which) => {
        bytes += chunk.length;
        if (bytes > maxOutput) {
          truncated = true;
          try { process.kill(-child.pid, "SIGKILL"); } catch {}
          return;
        }
        if (which === "stdout") stdout += chunk.toString("utf8");
        else stderr += chunk.toString("utf8");
      };
      child.stdout.on("data", (chunk) => collect(chunk, "stdout"));
      child.stderr.on("data", (chunk) => collect(chunk, "stderr"));
      child.on("error", (error) => finish({ code: null, error: error.message }));
      child.on("close", (code, signal) => finish({ code, signal }));
      try { child.stdin.end(data.stdin || ""); } catch {}
    });
  })();
  const pruned = pruneArtifacts(dir, inputNames, data.language);
  const files = pruned ? [] : listArtifacts(dir, inputNames, data.language);
  const session = {
    language: data.language, lastCode: data.code, runs: (previous?.runs || 0) + 1,
    created: previous?.created || started, updated: now, lastExit: result.code, lastTimedOut: result.timedOut,
  };
  writeSession(id, session);
  return {
    session: { id, language: session.language, runs: session.runs, created: session.created },
    exitCode: result.code, signal: result.signal || null,
    stdout: result.stdout.slice(0, maxOutput), stderr: result.stderr.slice(0, maxOutput),
    timedOut: result.timedOut, truncated: result.truncated,
    durationMs: Date.now() - started,
    diagnostics: diagnostics(data.language, result.stderr),
    diff, files, filesPruned: pruned,
    result: result.timedOut ? "Execution stopped after the time limit. Check for an infinite loop." : result.truncated ? "Output exceeded 64 KB and was stopped." : result.code === 0 ? "Code finished successfully." : "Code exited with an error. Review the diagnostics.",
  };
}
