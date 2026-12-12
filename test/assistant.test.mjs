import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { createAssistant } from "../scripts/assistant.mjs";
import { sampleMcp } from "../scripts/connectors.mjs";
const fakeKey = "test-only-key-do-not-use";
function agent(
  http = async () => {
    throw Error("unexpected request");
  },
  options = {},
) {
  const service = createAssistant({ http, ...options });
  return (op, fields = {}, owner = "alice", client = "acme") => service(owner, client, { op, ...fields });
}
test("setup never returns keys, sessions are private, and disconnect clears NIM", async () => {
  const call = agent();
  assert.doesNotMatch(JSON.stringify(await call("setup", { nim: fakeKey })), new RegExp(fakeKey));
  assert.equal((await call("status")).nim, true);
  assert.equal((await call("status", {}, "bob")).nim, false);
  assert.equal((await call("disconnect")).nim, false);
});
test("offline proposals are inert until confirmed and expire on edits", async () => {
  const call = agent();
  const p = await call("chat", { message: "Onboard Acme" });
  assert.equal(p.action, "onboard");
  await assert.rejects(call("approve", { id: p.id, approved: false }));
  await assert.rejects(call("approve", { id: p.id, approved: true }, "alice", "north"));
  const next = await call("chat", { message: "prepare a call brief" });
  await assert.rejects(call("approve", { id: p.id, approved: true }));
  const r = await call("approve", { id: next.id, approved: true });
  assert.match(r.text, /#42/);
  await assert.rejects(call("approve", { id: next.id, approved: true }));
});
test("NIM receives no connection settings, and cannot choose a URL or perform an action", async () => {
  const calls = [];
  const call = agent(async (url, options) => {
    calls.push(url);
    assert.equal(options.headers.authorization, "Bearer " + fakeKey);
    assert.ok(!options.body.includes("voice-private"));
    return Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify({
              reply: "check this",
              action: "unlisted",
              url: "https://unknown.example",
            }),
          },
        },
      ],
    });
  });
  await call("setup", { nim: fakeKey, voiceKey: "voice-private" });
  const p = await call("chat", { message: "prepare a brief" });
  assert.equal(p.action, "none");
  assert.equal(calls.length, 1);
  assert.equal(calls[0], "https://integrate.api.nvidia.com/v1/chat/completions");
});
test("real loopback MCP initialization, discovery and selected-client tool call", async (t) => {
  const srv = createServer(sampleMcp);
  srv.listen(0, "127.0.0.1");
  await once(srv, "listening");
  t.after(() => srv.close());
  const call = agent(fetch, { sampleUrl: "http://127.0.0.1:" + srv.address().port + "/mcp" });
  const tools = await call("discover");
  assert.ok(tools.tools.some((t) => t.name === "get_client_brief"));
  const p = await call("propose", { action: "mcp", tool: "get_client_brief", args: { client: "north" } });
  const r = await call("approve", { id: p.id, approved: true });
  assert.match(r.text, /Acme Studio/);
  assert.doesNotMatch(r.text, /Northline/);
  await assert.rejects(call("propose", { action: "mcp", tool: "unlisted", args: {} }));
});
test("voice generation requires one approval, and setup changes cancel pending actions", async () => {
  let posts = 0;
  const call = agent(async () => {
    posts++;
    return new Response("sound", { headers: { "content-type": "audio/mpeg" } });
  });
  await call("setup", { voiceKey: fakeKey, voiceId: "testVoice" });
  const p = await call("propose", { action: "voice", text: "Brief" });
  assert.equal(posts, 0);
  await call("setup", { voiceId: "differentVoice" });
  await assert.rejects(call("approve", { id: p.id, approved: true }));
  const next = await call("propose", { action: "voice", text: "Brief" });
  const r = await call("approve", { id: next.id, approved: true });
  assert.ok(r.audio);
  await assert.rejects(call("approve", { id: next.id, approved: true }));
  assert.equal(posts, 1);
});
test("Gmail self-send uses the verified identity and exact reviewed content; draft does not send", async () => {
  const writes = [];
  const call = agent(async (url, options) => {
    if (url.endsWith("/profile")) return Response.json({ emailAddress: "test@example.org" });
    if (url.includes("messages?")) return Response.json({ messages: [{ id: "123" }] });
    if (url.includes("messages/123?"))
      return Response.json({ payload: { headers: [{ name: "Subject", value: "sample" }] } });
    writes.push([url, JSON.parse(options.body)]);
    return Response.json({ id: "test-message" });
  });
  await call("setup", { google: fakeKey });
  for (const action of ["inbox", "draft", "send"]) {
    const p = await call("propose", { action, text: "Hello", to: "outside@example.org" });
    if (action !== "inbox") assert.equal(p.target, "test@example.org");
    const r = await call("approve", { approved: true, id: p.id });
    if (action === "inbox") assert.equal(r.text, "sample");
  }
  assert.equal(writes.length, 2);
  assert.match(writes[0][0], /drafts$/);
  assert.match(writes[1][0], /messages\/send$/);
  const message = Buffer.from(writes[1][1].raw, "base64url").toString();
  assert.match(message, /To: test@example.org/);
  assert.match(message, /\r\n\r\nHello$/);
  assert.doesNotMatch(message, /outside@example.org/);
});
test("a timing conflict blocks Google Calendar; confirmed booking has no attendees", async () => {
  const slot = new Date(Date.now() + 86400000).toISOString();
  let busy = [{ start: slot }],
    writes = 0;
  const call = agent(
    async (url, options) => {
      if (url.endsWith("/freeBusy")) return Response.json({ calendars: { primary: { busy } } });
      const event = JSON.parse(options.body);
      assert.equal(event.visibility, "private");
      assert.deepEqual(event.attendees, []);
      writes++;
      return Response.json({ id: "ok" });
    },
    { getDesk: () => ({ revision: 2, state: { booking: slot } }) },
  );
  await call("setup", { google: fakeKey });
  let p = await call("propose", { action: "calendar" });
  await assert.rejects(call("approve", { approved: true, id: p.id }), /occupied/);
  assert.equal(writes, 0);
  busy = [];
  p = await call("propose", { action: "calendar" });
  await call("approve", { approved: true, id: p.id });
  assert.equal(writes, 1);
});
test("video creation and status are scoped to a single client and require approval", async () => {
  let uses = 0;
  const call = agent(async (url, o) => {
    if (url.includes("/tasks/"))
      return Response.json({ status: "SUCCEEDED", output: ["https://example.org/result.mp4"] });
    uses++;
    assert.equal(JSON.parse(o.body).duration, 5);
    return Response.json({ id: "sample-job" });
  });
  await call("setup", { runway: fakeKey });
  const p = await call("propose", { action: "video", text: "Fictional workspace" });
  assert.equal(uses, 0);
  await call("approve", { id: p.id, approved: true });
  assert.equal(uses, 1);
  await assert.rejects(call("propose", { action: "task" }, "alice", "north"));
  const t = await call("propose", { action: "task" });
  assert.match((await call("approve", { id: t.id, approved: true })).output, /result.mp4/);
});
test("browser destinations come from local configuration, never from model URLs", async () => {
  const call = agent(undefined, { env: { DESK_LOGIN_URL: "https://example.org/login" } });
  const p = await call("propose", { action: "login", url: "https://unapproved.example" });
  assert.equal((await call("approve", { id: p.id, approved: true })).url, "https://example.org/login");
  const q = await call("propose", { action: "register" });
  assert.equal(q.url, "/portal?client=acme");
  await call("cancel", { id: q.id });
  await assert.rejects(call("approve", { id: q.id, approved: true }));
});
test("NIM proposals stay scoped by client; chat rejects keys and expired approvals", async (t) => {
  let clock = Date.now();
  t.mock.method(Date, "now", () => clock);
  const prompts = [];
  const call = agent(async (_, o) => {
    prompts.push(JSON.parse(o.body).messages);
    return Response.json({
      choices: [{ message: { content: JSON.stringify({ action: "brief", reply: "Proposal" }) } }],
    });
  });
  await call("setup", { nim: fakeKey });
  await assert.rejects(call("chat", { message: fakeKey }));
  await assert.rejects(call("chat", { message: "Onboard Northline" }));
  const p = await call("chat", { message: "Review this sample" });
  await call("chat", { message: "Call brief" }, "alice", "north");
  assert.doesNotMatch(JSON.stringify(prompts[1]), /Review this sample/);
  clock += 301000;
  await assert.rejects(call("approve", { id: p.id, approved: true }));
  clock += 1800000;
  assert.equal((await call("status")).nim, false);
});
test("custom MCP allowlist, session negotiation and streamed response", async () => {
  const seen = [];
  const call = agent(
    async (url, o) => {
      assert.equal(url, "https://mcp.example.org/tools");
      if (o.method === "DELETE") return new Response(null, { status: 204 });
      const { method, id, params } = JSON.parse(o.body);
      seen.push(method);
      const reply = (result) =>
        Response.json({ jsonrpc: "2.0", id, result }, { headers: { "mcp-session-id": "session1" } });
      if (method === "initialize")
        return reply({ protocolVersion: "2025-06-18", capabilities: { tools: {} } });
      assert.equal(o.headers["Mcp-Session-Id"], "session1");
      if (method === "notifications/initialized") return new Response(null, { status: 202 });
      if (method === "tools/list") return reply({ tools: [{ name: "lookup" }, { name: "hidden" }] });
      assert.equal(params.name, "lookup");
      return new Response(
        "data: " +
          JSON.stringify({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "Found" }] } }) +
          "\n\n",
        { headers: { "content-type": "text/event-stream" } },
      );
    },
    { env: { DESK_MCP_URL: "https://mcp.example.org/tools", DESK_MCP_TOOLS: "lookup" } },
  );
  await call("setup", { mcp: "custom", mcpToken: fakeKey });
  const result = await call("discover");
  assert.deepEqual(
    result.tools.map((t) => t.name),
    ["lookup"],
  );
  const p = await call("propose", { action: "mcp", tool: "lookup", args: { term: "demo" } });
  const r = await call("approve", { id: p.id, approved: true });
  assert.equal(r.text, "Found");
  assert.equal(seen.filter((n) => n === "tools/call").length, 1);
});
test("a demo browser proposal cannot switch registration into login", async () => {
  const call = agent();
  const p = await call("propose", { action: "register" });
  const result = await call("approve", { id: p.id, approved: true });
  assert.equal(result.demoAction, "register");
  assert.equal(result.revision, 0);
  await assert.rejects(call("propose", { action: "login" }), /Register/);
});
test("NIM may select a discovered sample tool, custom tool arguments stay user-controlled", async (t) => {
  const srv = createServer(sampleMcp);
  srv.listen(0, "127.0.0.1");
  await once(srv, "listening");
  t.after(() => srv.close());
  const call = agent(
    async (url, opts) => {
      if (url.includes("integrate.api.nvidia.com")) {
        assert.match(opts.body, /get_open_issue/);
        return Response.json({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  action: "mcp",
                  tool: "get_open_issue",
                  args: { client: "north" },
                  reply: "Check issue.",
                }),
              },
            },
          ],
        });
      }
      return fetch(url, opts);
    },
    { sampleUrl: "http://127.0.0.1:" + srv.address().port + "/mcp" },
  );
  await call("setup", { nim: fakeKey });
  await call("discover");
  const p = await call("chat", { message: "Find the open issue" });
  assert.equal(p.tool, "get_open_issue");
  assert.deepEqual(p.args, { client: "acme" });
  const output = await call("approve", { id: p.id, approved: true });
  assert.match(output.text, /#42/);
});
test("a changed workspace revision cancels demo browser approval before opening", async () => {
  let revision = 3;
  const call = agent(undefined, { getDesk: () => ({ state: {}, revision }) });
  const p = await call("propose", { action: "register" });
  revision++;
  await assert.rejects(call("approve", { id: p.id, approved: true }), /no longer valid/);
});
