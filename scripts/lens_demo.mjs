// Build a portable demo using only the public Release Lens assets. The private
// workspace, its server and any local settings stay out of the file.
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";

const read = async (name) =>
  (
    await readFile(new URL("../live/lens/" + name, import.meta.url), "utf8")
  ).replaceAll("\r\n", "\n");
const hash = (text) =>
  "'sha256-" + createHash("sha256").update(text).digest("base64") + "'";

const [html, css, ci, engine, app] = await Promise.all(
  ["index.html", "lens.css", "ci.js", "engine.js", "app.js"].map(read),
);
// Keep one module scope. Fail closed if new dependencies need bundling.
const js = [ci, engine, app]
  .join("\n")
  .replace(/^import\s*\{[\w\s,]+\}\s*from "\.\/(?:ci|engine)\.js";$/gm, "");
if (/^\s*import\b|<\/script/i.test(js) || /<\/style/i.test(css))
  throw Error("Check the portable demo's inline assets.");
const policy = [
  "default-src 'none'",
  "script-src " + hash(js),
  "style-src " + hash(css),
  "connect-src https://api.github.com",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ");
const source =
  "https://github.com/RafalW3bCraft/account-desk/tree/buildathon/fireworks-release-lens";
const demo = html
  .replace(
    '<link rel="stylesheet" href="./lens.css" />',
    () =>
      '<meta http-equiv="Content-Security-Policy" content="' +
      policy +
      '" />\n' +
      '<meta name="referrer" content="no-referrer" />\n<style>' +
      css +
      "</style>",
  )
  .replace(
    '<script type="module" src="./app.js"></script>',
    () => '<script type="module">' + js + "</script>",
  )
  .replace(
    'href="/" id="desk"',
    'href="' + source + '" id="desk" target="_blank" rel="noreferrer"',
  );
if (![policy, js, css, source].every((part) => demo.includes(part)))
  throw Error(
    "The demo template changed. Check the embedded assets and links.",
  );

const directory = new URL("../dist/", import.meta.url);
await mkdir(directory, { recursive: true });
await writeFile(new URL("Release-Lens.html", directory), demo);
console.log("Open dist/Release-Lens.html in a browser.");
