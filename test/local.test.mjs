import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

test(
  "local HTTP sessions require an issued cookie and expire independently",
  { timeout: 10000 },
  async (t) => {
    const path = mkdtempSync(join(tmpdir(), "desk-"));
    const dbPath = join(path, "local.sqlite");
    const child = spawn(process.execPath, ["scripts/dev.mjs"], {
      env: {
        ...process.env,
        DESK_HOST: "127.0.0.1",
        DESK_DB: dbPath,
        DESK_LOCAL_INTEGRATIONS: "0",
        PORT: "0",
      },
    });
    t.after(async () => {
      if (child.exitCode === null) {
        const exited = once(child, "exit");
        child.kill();
        await exited;
      }
      rmSync(path, { recursive: true, force: true });
    });
    const [ready] = await once(child.stdout, "data", { signal: AbortSignal.timeout(5000) });
    const root = "http://127.0.0.1:" + ready.toString().trim().split(" ").at(-1);
    const state = (cookie) =>
      fetch(root + "/api/state?client=acme", { headers: { cookie, "oai-authenticated-user-id": "fixture" } });
    const home = await fetch(root);
    const raw = home.headers.get("set-cookie");
    assert.match(raw, /HttpOnly; SameSite=Strict; Max-Age=28800/);
    assert.doesNotMatch(home.headers.get("content-security-policy"), /unsafe-inline/);
    const cookie = raw.split(";")[0];
    assert.equal((await state("desk_local=" + crypto.randomUUID())).status, 401);
    assert.equal((await state(cookie)).status, 200);
    const db = new DatabaseSync(dbPath);
    db.prepare("UPDATE local_sessions SET expires=0").run();
    db.close();
    assert.equal((await state(cookie)).status, 401);
  },
);
