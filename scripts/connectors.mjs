import { clients, brief, initial } from "../src/agent.mjs";
import { randomUUID } from "node:crypto";

const version = "2025-06-18";
const tools = [
  {
    name: "get_client_brief",
    description: "Read the selected sample client's current commitments.",
    inputSchema: {
      type: "object",
      properties: { client: { type: "string", enum: Object.keys(clients) } },
      required: ["client"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "get_open_issue",
    description: "Read the selected sample client's open issue.",
    inputSchema: {
      type: "object",
      properties: { client: { type: "string", enum: Object.keys(clients) } },
      required: ["client"],
    },
    annotations: { readOnlyHint: true },
  },
];

// Stateless, read-only Streamable HTTP server. It exposes only fictional data.
export async function sampleMcp(req, res) {
  if (
    req.method !== "POST" ||
    req.headers.origin ||
    !req.headers["content-type"]?.startsWith("application/json")
  ) {
    res.writeHead(405);
    res.end();
    return;
  }
  const reply = (v, status = 200) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(v));
  };
  try {
    const parts = [];
    let n = 0;
    for await (const chunk of req) {
      n += chunk.length;
      if (n > 16000) return reply({}, 413);
      parts.push(chunk);
    }
    const { id, method, params } = JSON.parse(Buffer.concat(parts).toString());
    const ok = (result) => reply({ id, jsonrpc: "2.0", result });
    if (method === "initialize")
      return ok({
        protocolVersion: version,
        capabilities: { tools: {} },
        serverInfo: { name: "account-desk-sample", version: "1.0.0" },
      });
    if (method === "notifications/initialized") {
      res.writeHead(202);
      res.end();
      return;
    }
    if (method === "ping") return ok({});
    if (method === "tools/list") return ok({ tools });
    if (
      method === "tools/call" &&
      tools.some((x) => x.name === params?.name) &&
      Object.hasOwn(clients, params?.arguments?.client)
    ) {
      const c = clients[params.arguments.client];
      const body = params.name === "get_open_issue" ? c.issue + " " + c.issueTitle : brief(c, initial());
      return ok({ content: [{ type: "text", text: c.name + " · " + body }] });
    }
    reply({ id, jsonrpc: "2.0", error: { code: -32601, message: "Unsupported method or tool" } });
  } catch {
    reply({}, 400);
  }
}

export class AssistantError extends Error {}
export function check(condition, message) {
  if (!condition) throw new AssistantError(message);
}
export async function request(http, url, options = {}) {
  const r = await http(url, { ...options, redirect: "error", signal: AbortSignal.timeout(30000) });
  check(
    r.ok,
    r.status === 401 || r.status === 403
      ? "Connection needs a valid key or permission."
      : "Provider did not confirm the request. Check the destination first.",
  );
  return r;
}
async function payload(res, id) {
  const events = res.headers.get("content-type")?.includes("text/event-stream");
  let count = 0,
    raw = "";
  const decoder = new TextDecoder();
  for await (const chunk of res.body) {
    count += chunk.byteLength;
    check(count <= 1000000, "Response exceeds the size limit.");
    raw += decoder.decode(chunk, { stream: true });
    if (events) {
      const records = raw.split(/\r?\n\r?\n/);
      raw = records.pop();
      for (const record of records) {
        const line = record
          .split(/\r?\n/)
          .filter((s) => s.startsWith("data:"))
          .map((s) => s.slice(5).trimStart())
          .join("\n");
        if (!line) continue;
        const obj = JSON.parse(line);
        if (obj.id === id) return obj;
      }
    }
  }
  check(!events, "No matching MCP response.");
  return JSON.parse(raw + decoder.decode());
}
export async function api(http, url, token, body, headers = {}) {
  const response = await request(http, url, {
    method: body ? "POST" : "GET",
    headers: { authorization: "Bearer " + token, "content-type": "application/json", ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  return payload(response);
}

export async function mcp(http, url, token, tool, args) {
  const headers = { "content-type": "application/json", accept: "application/json, text/event-stream" };
  if (token) headers.authorization = "Bearer " + token;
  async function rpc(method, params, notify = false) {
    const id = notify ? undefined : randomUUID();
    const r = await request(http, url, {
      method: "POST",
      headers: { ...headers },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    });
    if (notify) {
      await r.body?.cancel();
      return;
    }
    const reply = await payload(r, id);
    check(
      reply.jsonrpc === "2.0" && reply.id === id && reply.result && !reply.result.isError,
      "MCP returned an error or mismatched response.",
    );
    if (method === "initialize") {
      check(
        [version, "2025-03-26", "2025-11-25"].includes(reply.result.protocolVersion) &&
          reply.result.capabilities?.tools,
        "The MCP server does not support a compatible tools protocol.",
      );
      headers["MCP-Protocol-Version"] = reply.result.protocolVersion;
      const session = r.headers.get("mcp-session-id");
      if (session) headers["Mcp-Session-Id"] = session;
    }
    return reply.result;
  }
  await rpc("initialize", {
    protocolVersion: version,
    clientInfo: { name: "account-desk", version: "1.0.0" },
    capabilities: {},
  });
  try {
    await rpc("notifications/initialized", {}, true);
    const list = (await rpc("tools/list", {})).tools;
    check(Array.isArray(list), "Invalid tool list.");
    if (!tool)
      return list
        .slice(0, 40)
        .filter((t) => typeof t.name === "string")
        .map((t) => ({ name: t.name, schema: t.inputSchema }));
    check(
      list.some((t) => t.name === tool),
      "That tool is unavailable.",
    );
    const result = await rpc("tools/call", { name: tool, arguments: args });
    const text = result.content
      ?.filter((x) => x.type === "text")
      .map((x) => x.text)
      .join("\n");
    return {
      text: String(text || JSON.stringify(result.structuredContent) || "No text returned.").slice(0, 5000),
    };
  } finally {
    if (headers["Mcp-Session-Id"])
      await http(url, { method: "DELETE", headers, redirect: "error", signal: AbortSignal.timeout(3000) })
        .then((r) => r.body?.cancel())
        .catch(() => {});
  }
}
