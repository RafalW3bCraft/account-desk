import { validateMcpInput, mcpSchemaDigest } from "./mcp-schema.js";
const version = "2025-06-18";
export class AssistantError extends Error {}
export class RateLimited extends AssistantError {}
export function check(condition, message) {
  if (!condition) throw new AssistantError(message);
}
export async function request(http, url, options = {}) {
  let r;
  try {
    // Manual mode works across Worker compatibility dates. Reject every
    // non-2xx response before reading data, including all redirect targets.
    r = await http(url, {
      ...options,
      redirect: "manual",
      signal: options.signal || AbortSignal.timeout(30000),
    });
  } catch (err) {
    throw new AssistantError(
      err?.name === "TimeoutError" || err?.name === "AbortError"
        ? "The provider request timed out."
        : "The server could not reach the provider.",
    );
  }
  if (r.ok) return r;
  const limited =
    r.status === 429 ||
    (r.status === 403 &&
      (r.headers.get("x-ratelimit-remaining") === "0" ||
        r.headers.has("retry-after")));
  if (r.body) await r.body.cancel().catch(() => {});
  if (limited) {
    const delay = Number(r.headers.get("retry-after"));
    const reset = Number(r.headers.get("x-ratelimit-reset"));
    const now = Date.now();
    const at = delay > 0 ? now + delay * 1000 : reset * 1000;
    const retry =
      at > now && at - now <= 86400000
        ? " Try again after " +
          new Date(at).toISOString().slice(0, 19).replace("T", " ") +
          " UTC."
        : " Wait before requesting another read.";
    throw new RateLimited("Provider rate limit reached." + retry);
  }
  if (r.status >= 300 && r.status < 400)
    throw new AssistantError(
      "Provider redirected the request. Check the original destination.",
    );
  if (r.status === 404)
    throw new AssistantError(
      "Resource unavailable. Check the name and account access.",
    );
  if (r.status === 401 || r.status === 403)
    throw new AssistantError(
      "Provider denied access. Check the connection and permissions.",
    );
  throw new AssistantError("Provider request failed (HTTP " + r.status + ").");
}
export async function payload(res, id) {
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
    headers: {
      authorization: "Bearer " + token,
      "content-type": "application/json",
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return payload(response);
}

export async function mcp(
  http,
  url,
  token,
  tool,
  args,
  allowed,
  modern = false,
  reviewOptions = {},
) {
  const clientInfo = { name: "account-desk", version: "1.0.0" };
  const protocol = "2026-07-28";
  const deadline = Date.now() + 43000;
  const headers = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  if (token) headers.authorization = "Bearer " + token;
  async function rpc(method, params, notify = false) {
    const id = notify ? undefined : crypto.randomUUID();
    const remaining = deadline - Date.now();
    check(remaining > 0, "MCP discovery timed out.");
    if (modern) {
      headers["MCP-Protocol-Version"] = protocol;
      headers["Mcp-Method"] = method;
      if (method === "tools/call") headers["Mcp-Name"] = params.name;
      params = {
        ...params,
        _meta: {
          "io.modelcontextprotocol/clientInfo": clientInfo,
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/protocolVersion": protocol,
        },
      };
    }
    const r = await request(http, url, {
      signal: AbortSignal.timeout(Math.min(remaining, 30000)),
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
      reply.jsonrpc === "2.0" &&
        reply.id === id &&
        reply.result &&
        !reply.result.isError,
      "MCP returned an error or mismatched response.",
    );
    if (method === "initialize") {
      check(
        [version, "2025-03-26", "2025-11-25"].includes(
          reply.result.protocolVersion,
        ) && reply.result.capabilities?.tools,
        "The MCP server does not support a compatible tools protocol.",
      );
      headers["MCP-Protocol-Version"] = reply.result.protocolVersion;
      const session = r.headers.get("mcp-session-id");
      if (session) headers["Mcp-Session-Id"] = session;
    }
    return reply.result;
  }
  if (modern) {
    const info = await rpc("server/discover", {});
    check(
      info.supportedVersions?.includes(protocol) && info.capabilities?.tools,
      "The server does not support this MCP version or tools.",
    );
  } else
    await rpc("initialize", {
      protocolVersion: version,
      clientInfo,
      capabilities: {},
    });
  try {
    if (!modern) await rpc("notifications/initialized", {}, true);
    const names = new Set(allowed);
    if (tool) check(names.has(tool), "Unapproved MCP tool.");
    const list = new Map(),
      cursors = new Set();
    let cursor;
    do {
      const page = await rpc("tools/list", cursor ? { cursor } : {});
      check(Array.isArray(page.tools), "Invalid tool list.");
      for (const item of page.tools) {
        if (!names.has(item?.name)) continue;
        check(
          item.inputSchema?.type === "object" && !list.has(item.name),
          "Invalid or ambiguous MCP tool schema.",
        );
        check(
          JSON.stringify(item.inputSchema).length <= 20000,
          "Tool schema is too large.",
        );
        list.set(item.name, { name: item.name, schema: item.inputSchema });
      }
      cursor = page.nextCursor;
      if (!cursor || list.size === names.size || (tool && list.has(tool)))
        break;
      check(
        typeof cursor === "string" &&
          cursor.length <= 4096 &&
          !cursors.has(cursor),
        "Invalid MCP page cursor.",
      );
      cursors.add(cursor);
    } while (cursors.size < 6);
    if (!tool)
      return {
        tools: [...list.values()],
        partial: Boolean(cursor && list.size < names.size),
      };
    check(list.has(tool), "That tool is unavailable.");
    if (reviewOptions.strict) {
      const schema = list.get(tool).schema;
      validateMcpInput(schema,args);
      const digest = await mcpSchemaDigest(schema);
      check(!reviewOptions.expected || reviewOptions.expected === digest,
        "The MCP tool schema changed. Discover tools and review again.");
      if (reviewOptions.inspect) return { digest, schema };
    }
    const result = await rpc("tools/call", { name: tool, arguments: args });
    check(Array.isArray(result.content), "Missing MCP tool response.");
    const text = result.content
      ?.filter((x) => x.type === "text")
      .map((x) => x.text)
      .join("\n");
    let data = result.structuredContent;
    if (!data && text) {
      try {
        data = JSON.parse(text);
      } catch {}
    }
    return {
      data,
      text: String(
        text || JSON.stringify(result.structuredContent) || "No text returned.",
      ).slice(0, 5000),
    };
  } finally {
    if (headers["Mcp-Session-Id"])
      await http(url, {
        method: "DELETE",
        headers,
        redirect: "manual",
        signal: AbortSignal.timeout(3000),
      })
        .then((r) => r.body?.cancel())
        .catch(() => {});
  }
}
