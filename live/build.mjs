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
const internal =
  /^import\s*\{[\w\s,]+\}\s*from "\.\/(?:providers|mcp|practice|memory|skills|calendar|mcp-schema|mcp-connections|followup-checkpoints)\.js";$/gm;
const bundle =
  "const files=" +
  JSON.stringify(files) +
  ";\n" +
  (await read("providers.js")).replace(internal, "").replace(/^export /gm, "") +
  "\n" +
  (await read("mcp-schema.js")).replace(internal, "").replace(/^export /gm, "") +
  "\n" +
  (await read("mcp.js")).replace(internal, "").replace(/^export /gm, "") +
  "\n" +
  (await read("practice.js")).replace(/^export /gm, "") +
  "\n" +
  (await read("memory.js")).replace(/^export /gm, "") +
  "\n" +
  (await read("skills.js")).replace(/^export /gm, "") +
  "\n" +
  (await read("calendar.js")).replace(/^export /gm, "") +
  "\n" +
  (await read("mcp-connections.js")).replace(internal, "").replace(/^export /gm, "") +
  "\n" +
  (await read("followup-checkpoints.js")).replace(internal, "").replace(/^export /gm, "") +
  "\n" +
  (await read("worker.js")).replace(internal, "");
if (/^import\s/m.test(bundle)) throw new Error("Unexpected Worker import");
await rm("dist", { recursive: true, force: true });
await mkdir("dist/server", { recursive: true });
await mkdir("dist/.openai", { recursive: true });
await writeFile("dist/server/index.js", bundle);
await cp(".openai/hosting.json", "dist/.openai/hosting.json");
await cp("drizzle", "dist/drizzle", { recursive: true });
