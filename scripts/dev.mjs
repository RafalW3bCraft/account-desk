import "./build.mjs";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { randomUUID, createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import { localProviders } from "./local-providers.mjs";
import { createAssistant } from "./assistant.mjs";
import { AssistantError, sampleMcp } from "./connectors.mjs";
import { initial } from "../src/agent.mjs";
import app from "../dist/server/index.js";
mkdirSync(".local", { recursive: true });
const db = new DatabaseSync(process.env.DESK_DB || ".local/desk.sqlite");
db.exec("CREATE TABLE IF NOT EXISTS migrations(name TEXT PRIMARY KEY)");
for (const f of readdirSync("drizzle").sort()) {
  if (db.prepare("select 1 from migrations where name=?").get(f)) continue;
  db.exec("BEGIN");
  try {
    db.exec(readFileSync("drizzle/" + f, "utf8"));
    db.prepare("insert into migrations values(?)").run(f);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
const DB = {
  prepare(sql) {
    const st = db.prepare(sql);
    return {
      bind(...args) {
        return {
          first: () => st.get(...args),
          all: () => ({ results: st.all(...args) }),
          run: () => ({ meta: { changes: st.run(...args).changes } }),
        };
      },
    };
  },
};
const port = Number(process.env.PORT || process.argv.find((_, i, a) => a[i - 1] === "--port") || 5173);
const extras = process.env.DESK_LOCAL_INTEGRATIONS === "1" ? localProviders(process.env) : null;
if (extras && process.env.DESK_HOST && process.env.DESK_HOST !== "127.0.0.1")
  throw Error("Local provider mode requires loopback.");
// Opaque, expiring sessions for the single-developer loopback preview.
// The cookie is not the database owner ID. Only the server can issue a session.
db.exec(
  "CREATE TABLE IF NOT EXISTS local_sessions (digest TEXT PRIMARY KEY, owner TEXT NOT NULL, expires INTEGER NOT NULL)",
);
const digest = (token) => createHash("sha256").update(token).digest("hex");
const maxAge = 8 * 60 * 60;
const localOnly = !process.env.DESK_HOST || process.env.DESK_HOST === "127.0.0.1";
const assistantFiles = new Map([
  ["/assistant", ["assistant.html", "text/html"]],
  ["/assistant.js", ["assistant.js", "text/javascript"]],
  ["/assistant.css", ["assistant.css", "text/css"]],
]);
let assistant;
function getDesk(owner, client) {
  const row = db.prepare("SELECT payload,revision FROM desks WHERE owner=? AND client=?").get(owner, client);
  return row ? { state: JSON.parse(row.payload), revision: row.revision } : { state: initial(), revision: 0 };
}
db.exec(
  "CREATE TABLE IF NOT EXISTS assistant_claims(owner TEXT, client TEXT, signature TEXT, created INTEGER, PRIMARY KEY(owner,client,signature))",
);
function claim(owner, client, signature, revision) {
  return (
    db
      .prepare(
        "INSERT OR IGNORE INTO assistant_claims SELECT ?,?,?,? WHERE COALESCE((SELECT revision FROM desks WHERE owner=? AND client=?),0)=?",
      )
      .run(owner, client, signature, Date.now(), owner, client, revision).changes > 0
  );
}
const server = createServer(async (req, res) => {
  try {
    const activePort = server.address().port;
    if (localOnly && !["127.0.0.1:" + activePort, "localhost:" + activePort].includes(req.headers.host)) {
      res.writeHead(403);
      res.end();
      return;
    }
    if (req.headers["sec-fetch-site"] === "cross-site") {
      res.writeHead(403);
      res.end("Open the local workspace directly.");
      return;
    }
    if (localOnly && req.url === "/sample-mcp") return sampleMcp(req, res);
    const target = new URL(req.url, "http://" + req.headers.host);
    const token = req.headers.cookie?.match(/(?:^|; *)desk_local=([a-f0-9-]{36})(?:;|$)/)?.[1];
    const now = Date.now();
    let owner =
      token &&
      db.prepare("SELECT owner FROM local_sessions WHERE digest=? AND expires>?").get(digest(token), now)
        ?.owner;
    if (!owner && req.method === "GET" && ["/", "/assistant"].includes(target.pathname)) {
      const next = randomUUID();
      owner = randomUUID();
      db.prepare("DELETE FROM local_sessions WHERE expires<=?").run(now);
      db.prepare("INSERT INTO local_sessions VALUES(?,?,?)").run(digest(next), owner, now + maxAge * 1000);
      res.setHeader(
        "set-cookie",
        "desk_local=" + next + "; Path=/; HttpOnly; SameSite=Strict; Max-Age=" + maxAge,
      );
    }
    if (localOnly && assistantFiles.has(target.pathname) && req.method === "GET") {
      const [name, mime] = assistantFiles.get(target.pathname);
      res.writeHead(200, {
        "content-type": mime + "; charset=utf-8",
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
        "x-content-type-options": "nosniff",
        "content-security-policy":
          "default-src 'self';script-src 'self';style-src 'self';media-src 'self' blob:;frame-ancestors 'none';base-uri 'none';form-action 'none';object-src 'none'",
      });
      res.end(readFileSync("scripts/" + name));
      return;
    }
    const h = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") h.set(k, v);
    h.delete("oai-authenticated-user-id");
    if (owner) h.set("oai-authenticated-user-id", owner);
    const parts = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 12000) {
        res.writeHead(413, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Request too large." }));
        return;
      }
      parts.push(chunk);
    }
    const body = Buffer.concat(parts);
    const url = target;
    if (localOnly && url.pathname === "/api/assistant") {
      const respond = (status, data) => {
        res.writeHead(status, {
          "content-type": "application/json",
          "cache-control": "private, no-store",
          "x-content-type-options": "nosniff",
        });
        res.end(JSON.stringify(data));
      };
      if (!owner) return respond(401, { error: "Session expired. Reload the assistant." });
      if (
        req.method !== "POST" ||
        req.headers.origin !== "http://" + req.headers.host ||
        req.headers["content-type"]?.split(";")[0] !== "application/json"
      )
        return respond(403, { error: "Open the assistant on this computer." });
      try {
        assistant ??= createAssistant({
          sampleUrl: "http://127.0.0.1:" + activePort + "/sample-mcp",
          env: process.env,
          getDesk,
          claim,
        });
        const result = await assistant(
          owner,
          url.searchParams.get("client") || "acme",
          JSON.parse(body.toString("utf8")),
        );
        return respond(200, result);
      } catch (e) {
        return respond(e instanceof AssistantError ? 422 : 502, {
          error:
            e instanceof AssistantError
              ? e.message
              : "The assistant could not confirm the request. Check the provider before repeating a write.",
        });
      }
    }
    // Managed preview proxy supplies the browser's HTTPS origin.
    if (!extras && h.get("x-forwarded-proto") === "https") url.protocol = "https:";
    const response = await app.fetch(
      new Request(url, {
        method: req.method,
        headers: h,
        body: ["GET", "HEAD"].includes(req.method) ? undefined : body,
      }),
      { DB, extras },
      {},
    );
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch {
    res.writeHead(500);
    res.end("Local server error");
  }
});
server.listen(port, process.env.DESK_HOST || "127.0.0.1", () =>
  console.log("Account Desk on port " + server.address().port),
);
