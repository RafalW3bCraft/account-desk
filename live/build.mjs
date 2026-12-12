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
const bundle =
  "const files=" +
  JSON.stringify(files) +
  ";\n" +
  (await read("providers.js")).replace(/^export /gm, "") +
  "\n" +
  (await read("worker.js")).replace(/^import .*;$/gm, "");
await rm("dist", { recursive: true, force: true });
await mkdir("dist/server", { recursive: true });
await mkdir("dist/.openai", { recursive: true });
await writeFile("dist/server/index.js", bundle);
await cp(".openai/hosting.json", "dist/.openai/hosting.json");
await cp("drizzle", "dist/drizzle", { recursive: true });
