import test from "node:test";
import assert from "node:assert/strict";
import { liveWorker } from "./helpers/live-worker.mjs";

const realFetch = globalThis.fetch;
test.afterEach(() => { globalThis.fetch = realFetch; });

test("Slack and Notion searches use supported API endpoints and return bounded results", async (t) => {
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || "GET" });
    if (String(url).startsWith("https://slack.com/api/search.messages")) {
      return Response.json({ ok: true, messages: { matches: [{ channel: { name: "client-cedar" }, user: "U1", text: "Cedar renewal question", permalink: "https://slack.example/archives/C1/p1" }] } });
    }
    if (String(url) === "https://api.notion.com/v1/search") {
      return Response.json({ results: [{ id: "page_1", url: "https://notion.example/page_1", properties: { Name: { title: [{ plain_text: "Cedar renewal notes" }] } } }] });
    }
    throw Error("Unexpected fetch " + url);
  };
  const { call } = await liveWorker(t, { async invoke() { throw Error("no connector"); } }, { DESK_LOCAL: true, DESK_SLACK_CHANNEL: "C123456", DESK_NOTION_PAGE: "0123456789abcdef0123456789abcdef" });
  const slack = await call({ op: "team", kind: "slack", destination: "C123456", key: "xoxb-test-token", query: "Cedar" });
  assert.equal(slack.status, 200);
  const slackBody = await slack.json();
  assert.match(slackBody.result, /Cedar renewal question/);
  assert.match(slackBody.link, /slack\.example/);
  assert.ok(calls.some((c) => c.url.includes("search.messages?query=Cedar")));
  const notion = await call({ op: "team", kind: "notion", destination: "0123456789abcdef0123456789abcdef", key: "ntn_test_token", query: "Cedar" });
  assert.equal(notion.status, 200);
  assert.match((await notion.json()).result, /Cedar renewal notes/);
  assert.ok(calls.some((c) => c.url === "https://api.notion.com/v1/search" && c.method === "POST"));
});

test("Runway cancellation is owner-scoped, reviewed and confirmed", async (t) => {
  const jobId = crypto.randomUUID();
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || "GET" });
    if (String(url).endsWith("/tasks/" + jobId) && options.method === "DELETE") return new Response(null, { status: 204 });
    throw Error("Unexpected fetch " + url);
  };
  const { call, db } = await liveWorker(t, { async invoke() { throw Error("no connector"); } });
  db.prepare("INSERT INTO live_receipts(owner,fingerprint,kind,nonce,updated,state,receipt) VALUES('A','fp-video','video','n1',?, 'confirmed', ?)").run(Date.now(), jobId);
  const action = { kind: "videoCancel", id: jobId };
  const other = await call({ op: "review", ...action, key: "rw-test-key" }, "other");
  assert.equal(other.status, 422);
  const review = await (await call({ op: "review", ...action, key: "rw-test-key" })).json();
  assert.ok(review.nonce);
  const approved = await call({ op: "approve", ...action, key: "rw-test-key", nonce: review.nonce, approved: true });
  assert.equal(approved.status, 200);
  assert.match((await approved.json()).result, /Cancellation or deletion requested/);
  assert.equal(calls.filter((c) => c.method === "DELETE").length, 1);
  assert.equal((await call({ op: "approve", ...action, key: "rw-test-key", nonce: review.nonce, approved: true })).status, 422);
  const unknown = await call({ op: "review", kind: "videoCancel", id: crypto.randomUUID(), key: "rw-test-key" });
  assert.equal(unknown.status, 422);
});
