import { readFile, writeFile, mkdir, cp, rm } from "node:fs/promises";
const read = (name) => readFile("live/" + name, "utf8");
const files = {};
for (const [path, name, type] of [
  ["/", "index.html", "text/html"],
  ["/app.js", "app.js", "text/javascript"],
  ["/styles.css", "styles.css", "text/css"],
]) {
  files[path] = [await read(name), type + "; charset=utf-8"];
}
const modules = [
  "providers.js",
  "mcp-schema.js",
  "registry.js",
  "audit.js",
  "conversations.js",
  "mcp.js",
  "practice.js",
  "memory.js",
  "skills.js",
  "calendar.js",
  "mcp-connections.js",
  "mcp-servers.js",
  "followup-checkpoints.js",
  "agent.js",
  "worker.js",
];
const internal =
  /^import\s*\{[\w\s,]+\}\s*from "\.\/(?:providers|mcp|practice|memory|skills|calendar|mcp-schema|mcp-connections|mcp-servers|followup-checkpoints|registry|audit|conversations|agent)\.js";$/gm;
let bundle = "const files=" + JSON.stringify(files) + ";\n";
for (const name of modules) {
  const source = (await read(name)).replace(internal, "");
  bundle += (name === "worker.js" ? source : source.replace(/^export /gm, "")) + "\n";
}
if (/^import\s/m.test(bundle)) throw new Error("Unexpected Worker import");
await rm("dist", { recursive: true, force: true });
await mkdir("dist/server", { recursive: true });
await mkdir("dist/.openai", { recursive: true });
await writeFile("dist/server/index.js", bundle);
await cp(".openai/hosting.json", "dist/.openai/hosting.json");
await cp("drizzle", "dist/drizzle", { recursive: true });
