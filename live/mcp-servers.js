// Owner-scoped named MCP servers. Administrators still own the environment
// configuration; these entries are validated HTTPS destinations with
// allowlisted tool names. Credentials are never stored in this table.
import { mcpConnectionState, configuredMcpServers } from "./mcp-connections.js";

const serverId = (value) => typeof value === "string" && /^srv-[a-f0-9]{12}$/.test(value);
const cleanName = (value) => typeof value === "string" && value.trim().length > 0 && value.length <= 80 && !/[\x00-\x1f]/.test(value);
const cleanTool = (value) => typeof value === "string" && /^[A-Za-z0-9_.-]{1,128}$/.test(value);
const safeUrl = (value) => {
  if (typeof value !== "string" || !value || value.length > 500 || !URL.canParse(value)) return "";
  const u = new URL(value);
  return u.protocol === "https:" && !u.username && !u.password && !u.search && !u.hash ? u.href : "";
};
const cleanTools = (value) => Array.isArray(value) && value.length >= 1 && value.length <= 40 &&
  value.every(cleanTool) && new Set(value).size === value.length;
const mcpServerError = (status, message) => ({ status, error: message });

export async function mcpServerAPI(db, owner, data, now, env, safeEndpoint) {
  const op = typeof data.op === "string" ? data.op.slice("mcpServer:".length) : "";
  const allowed = {
    list: [], add: ["name", "url", "tools", "protocol", "requiresToken"],
    update: ["id", "name", "url", "tools", "protocol", "requiresToken"],
    remove: ["id"], reconnect: ["id"], revoke: ["id"], revoke: ["id"],
  };
  if (!Object.hasOwn(allowed, op) || Object.keys(data).some((key) => key !== "op" && !allowed[op].includes(key)))
    return mcpServerError(422, "Invalid MCP server operation or fields.");
  const q = (sql, ...args) => db.prepare(sql).bind(...args);
  if (op === "list")
    return { servers: await mcpConnectionState(db, owner, configuredMcpServers(env, safeEndpoint)) };
  if (op === "add") {
    if (!cleanName(data.name)) return mcpServerError(422, "Enter a server name of 1–80 characters.");
    const url = safeUrl(data.url);
    if (!url) return mcpServerError(422, "Enter an HTTPS endpoint without credentials, query strings or fragments.");
    if (!cleanTools(data.tools)) return mcpServerError(422, "Enter 1–40 unique tool names (letters, digits, dot, dash, underscore).");
    const protocol = data.protocol ?? "legacy";
    if (!["legacy", "2026-07-28"].includes(protocol)) return mcpServerError(422, "Choose a supported MCP protocol.");
    if (data.requiresToken !== undefined && typeof data.requiresToken !== "boolean") return mcpServerError(422, "Check the token requirement.");
    const count = await q("SELECT count(*) AS total FROM mcp_servers WHERE owner=?", owner).first();
    if (count.total >= 10) return mcpServerError(409, "Named server limit reached. Remove one before adding another (limit: 10).");
    const existing = await q("SELECT id FROM mcp_servers WHERE owner=? AND url=?", owner, url).first();
    if (existing) return mcpServerError(409, "That endpoint is already configured for this account.");
    const id = "srv-" + crypto.randomUUID().replaceAll("-", "").slice(0, 12);
    await q("INSERT INTO mcp_servers(owner,id,name,url,tools,protocol,requires_token,enabled,revision,created,updated) VALUES(?,?,?,?,?,?,?,0,?,?,?)",
      owner, id, data.name.trim(), url, JSON.stringify(data.tools), protocol, data.requiresToken ? 1 : 0, crypto.randomUUID(), now, now).run();
    return { server: (await mcpConnectionState(db, owner, [])).find((server) => server.id === id) };
  }
  if (!serverId(data.id)) return mcpServerError(422, "Choose a valid named server.");
  const row = await q("SELECT * FROM mcp_servers WHERE owner=? AND id=?", owner, data.id).first();
  if (!row) return mcpServerError(404, "Named MCP server not found. Administrator-configured servers cannot be edited here.");
  if (op === "remove") {
    await q("DELETE FROM mcp_servers WHERE owner=? AND id=?", owner, data.id).run();
    await q("DELETE FROM mcp_connection_state WHERE owner=? AND server_id=?", owner, data.id).run();
    return { removed: true };
  }
  if (op === "reconnect" || op === "revoke" || op === "revoke") {
    const enabled = op === "reconnect" ? 1 : 0;
    await q("UPDATE mcp_servers SET enabled=?,revision=?,updated=? WHERE owner=? AND id=?", enabled, crypto.randomUUID(), now, owner, data.id).run();
    return { result: op === "reconnect" ? "Server reconnected. Discover tools again with its scoped token." : "Server revoked locally. Unclaimed reviews are invalidated; revoke the credential at the provider if needed." };
  }
  if (op === "update") {
    const name = data.name === undefined ? row.name : data.name;
    const url = data.url === undefined ? row.url : safeUrl(data.url);
    const tools = data.tools === undefined ? JSON.parse(row.tools) : data.tools;
    const protocol = data.protocol === undefined ? row.protocol : data.protocol;
    if (!cleanName(name) || !url || !cleanTools(tools) || !["legacy", "2026-07-28"].includes(protocol))
      return mcpServerError(422, "Check the server name, HTTPS endpoint, tool names and protocol.");
    if (data.requiresToken !== undefined && typeof data.requiresToken !== "boolean") return mcpServerError(422, "Check the token requirement.");
    const duplicate = await q("SELECT id FROM mcp_servers WHERE owner=? AND url=? AND id!=?", owner, url, data.id).first();
    if (duplicate) return mcpServerError(409, "That endpoint is already configured for this account.");
    const requiresToken = data.requiresToken === undefined ? row.requires_token : data.requiresToken ? 1 : 0;
    await q("UPDATE mcp_servers SET name=?,url=?,tools=?,protocol=?,requires_token=?,revision=?,updated=? WHERE owner=? AND id=?",
      name.trim(), url, JSON.stringify(tools), protocol, requiresToken, crypto.randomUUID(), now, owner, data.id).run();
    return { server: (await mcpConnectionState(db, owner, [])).find((server) => server.id === data.id) };
  }
  return mcpServerError(422, "Unsupported MCP server operation.");
}
