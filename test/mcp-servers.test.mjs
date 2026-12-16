import test from "node:test";
import assert from "node:assert/strict";
import { liveWorker } from "./helpers/live-worker.mjs";

test("named MCP servers are owner-scoped, validated and removable", async (t) => {
  const { call } = await liveWorker(t, { async invoke() { throw Error("No provider call expected"); } }, { DESK_LOCAL: true, DESK_MCP_SERVERS: JSON.stringify([{ id: "admin-one", name: "Admin", url: "https://admin.example.test/rpc", tools: ["read"], protocol: "legacy" }]) });
  const initial = await (await call({ op: "mcpServer:list" })).json();
  assert.deepEqual(initial.servers.map((s) => [s.id, s.source]), [["admin-one", "admin"]]);
  assert.equal((await call({ op: "mcpServer:add", name: "Local", url: "http://insecure.example.test/rpc", tools: ["read"] })).status, 422);
  assert.equal((await call({ op: "mcpServer:add", name: "Local", url: "https://user:pass@example.test/rpc", tools: ["read"] })).status, 422);
  assert.equal((await call({ op: "mcpServer:add", name: "Local", url: "https://local.example.test/rpc", tools: [] })).status, 422);
  const added = await (await call({ op: "mcpServer:add", name: "Local tools", url: "https://local.example.test/rpc", tools: ["read", "write"], protocol: "2026-07-28", requiresToken: true })).json();
  assert.match(added.server.id, /^srv-[a-f0-9]{12}$/);
  assert.equal(added.server.enabled, false);
  assert.equal(added.server.source, "owner");
  assert.equal((await call({ op: "mcpServer:add", name: "Duplicate", url: "https://local.example.test/rpc", tools: ["read"] })).status, 409);
  assert.equal((await call({ op: "mcpServer:add", name: "Admin", url: "https://other.example.test/rpc", tools: ["read"] }, "other")).status, 200);
  const other = await (await call({ op: "mcpServer:list" }, "other")).json();
  assert.equal(other.servers.filter((s) => s.source === "owner").length, 1);
  assert.equal((await call({ op: "mcpServer:update", id: added.server.id, name: "Changed" }, "other")).status, 404);
  const updated = await (await call({ op: "mcpServer:update", id: added.server.id, name: "Renamed", tools: ["read"] })).json();
  assert.equal(updated.server.name, "Renamed");
  assert.deepEqual(updated.server.tools, ["read"]);
  assert.equal((await call({ op: "mcpServer:update", id: "admin-one", name: "Nope" })).status, 422);
  assert.equal((await call({ op: "mcpServer:update", id: "srv-000000000000", name: "Nope" })).status, 404);
  const enabled = await call({ op: "mcpConnection", mcpServer: added.server.id, change: "enable" });
  assert.equal(enabled.status, 200);
  const status = await (await call({ op: "status" })).json();
  assert.equal(status.mcpServers.find((s) => s.id === added.server.id).enabled, true);
  assert.equal((await call({ op: "mcpServer:revoke", id: added.server.id })).status, 200);
  assert.equal((await (await call({ op: "mcpServer:list" })).json()).servers.find((s) => s.id === added.server.id).enabled, false);
  assert.equal((await call({ op: "mcpServer:reconnect", id: added.server.id })).status, 200);
  assert.equal((await call({ op: "mcpServer:remove", id: added.server.id })).status, 200);
  assert.equal((await call({ op: "mcpServer:remove", id: added.server.id })).status, 404);
});

test("owner server limit is enforced", async (t) => {
  const { call } = await liveWorker(t, { async invoke() { throw Error("No provider call expected"); } });
  for (let i = 0; i < 10; i++) {
    const res = await call({ op: "mcpServer:add", name: "Server " + i, url: `https://s${i}.example.test/rpc`, tools: ["read"] });
    assert.equal(res.status, 200);
  }
  assert.equal((await call({ op: "mcpServer:add", name: "Too many", url: "https://s10.example.test/rpc", tools: ["read"] })).status, 409);
});
