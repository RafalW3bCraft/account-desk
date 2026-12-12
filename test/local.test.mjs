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
    const screen = await fetch(root + "/assistant", { headers: { cookie } });
    assert.equal(screen.status, 200);
    assert.match(await screen.text(), /NVIDIA NIM API key/);
    const rpc = (data, origin = root, c = cookie) =>
      fetch(root + "/api/assistant?client=acme", {
        method: "POST",
        headers: { cookie: c, origin, "content-type": "application/json" },
        body: JSON.stringify(data),
      });
    assert.equal((await rpc({ op: "status" }, "https://example.org")).status, 403);
    assert.equal((await rpc({ op: "status" }, root, "")).status, 401);
    const info = await (await rpc({ op: "discover" })).json();
    assert.equal(info.tools.length, 2);
    const proposal = await (
      await rpc({ op: "propose", action: "mcp", tool: "get_open_issue", args: {} })
    ).json();
    const result = await (await rpc({ op: "approve", id: proposal.id, approved: true })).json();
    assert.match(result.text, /#42/);
    const db = new DatabaseSync(dbPath);
    db.prepare("UPDATE local_sessions SET expires=0").run();
    db.close();
    assert.equal((await state(cookie)).status, 401);
  },
);
