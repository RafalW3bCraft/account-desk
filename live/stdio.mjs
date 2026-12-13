// Run with node live/stdio.mjs. Stdout is reserved for MCP responses.
import { deskRpc } from "./mcp.js";
import { once } from "node:events";
let buffer = "",
  overflow = false;
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) {
  const lines = chunk.split("\n");
  for (const [i, part] of lines.entries()) {
    if (buffer.length + part.length > 24000) overflow = true;
    if (!overflow) buffer += part;
    if (i === lines.length - 1) break;
    let result;
    try {
      if (overflow) throw Error();
      result = await deskRpc(JSON.parse(buffer));
    } catch {
      result = {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Invalid JSON or oversized line." },
      };
    }
    buffer = "";
    overflow = false;
    if (result && !process.stdout.write(JSON.stringify(result) + "\n"))
      await once(process.stdout, "drain");
  }
}
