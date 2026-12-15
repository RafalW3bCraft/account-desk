import test from "node:test";
import assert from "node:assert/strict";
import { verifyCommit, ciLines, summarize } from "../live/lens/ci.js";
import { decision, brief, sample, review } from "../live/lens/engine.js";
const sha = "f".repeat(40),
  other = "e".repeat(40);
const success = {
  id: 42,
  head_sha: sha,
  name: "build",
  run_attempt: 1,
  status: "completed",
  conclusion: "success",
};
const failed = { ...success, conclusion: "failure" };
async function verify({
  actions = [],
  checks = [],
  statuses = [],
  count = checks.length,
  statusSha = sha,
  deny = false,
} = {}) {
  return verifyCommit("owner/repo", sha, async (path) => {
    assert.ok(path.includes(sha));
    if (path.startsWith("actions/"))
      return { total_count: actions.length, workflow_runs: actions };
    if (path.includes("check-runs")) {
      if (deny) throw Object.assign(Error("limited"), { status: 403 });
      return { total_count: count, check_runs: checks };
    }
    return { sha: statusSha, total_count: statuses.length, statuses };
  });
}
test("merge failure cannot be checked away or hidden behind other passing results", async () => {
  const ci = await verify({ actions: [failed], checks: [success] });
  const data = { ...sample, sample: false, head: sha, ci };
  const { items } = review(data);
  const resolved = new Set(items.map((i) => i.id));
  assert.equal(decision(data, items, resolved).status, "Hold");
  assert.match(brief(data, items, resolved, ""), /What-if only: Hold/);
  assert.deepEqual(summarize(ci), ["Actions · 1 failed", "Checks · 1 passed"]);
});
test("other commit, truncated page, denied read or malformed row cannot grant a pass", async () => {
  for (const input of [
    { checks: [{ ...success, head_sha: other }] },
    { statusSha: other },
    { count: 101 },
    { deny: true },
    { checks: [null] },
  ]) {
    const ci = await verify({ actions: [success], ...input });
    assert.equal(ci.state, "incomplete");
    assert.ok(ci.gaps.length);
  }
});
test("a newer in-progress rerun replaces the earlier success regardless of order", async () => {
  const next = {
    ...success,
    status: "in_progress",
    conclusion: null,
    run_attempt: 2,
  };
  for (const actions of [
    [success, next],
    [next, success],
  ]) {
    const ci = await verify({ actions });
    assert.equal(ci.state, "pending");
    assert.equal(ci.rows.length, 1);
  }
});
test("similar workflow names do not collapse distinct results", async () => {
  const ci = await verify({ actions: [failed, { ...success, id: 43 }] });
  assert.equal(ci.state, "failed");
  assert.equal(ci.rows.length, 2);
});
test("skipped, cancelled and unexpected check states require review", async () => {
  for (const conclusion of [
    "skipped",
    "cancelled",
    "neutral",
    "unrecognized",
    null,
  ])
    assert.equal(
      (await verify({ checks: [{ ...success, conclusion }] })).state,
      "unverified",
    );
});
test("legacy status errors block while only visible success is reported", async () => {
  const status = { id: 4, context: "external", state: "error" };
  assert.equal((await verify({ statuses: [status] })).state, "failed");
  const ci = await verify({
    checks: [success],
    statuses: [{ ...status, state: "success" }],
  });
  assert.equal(ci.label, "Visible checks passed");
  assert.match(ci.advice, /required checks/);
});
test("failure evidence preserves GitHub job links and cannot inject report lines", async () => {
  const ci = await verify({
    checks: [
      {
        ...failed,
        html_url: "https://github.com/owner/repo/actions/runs/81/job/42",
        name: "qa\nInjected\u202e",
      },
    ],
  });
  assert.equal(
    ci.rows[0].url,
    "https://github.com/owner/repo/actions/runs/81/job/42",
  );
  assert.doesNotMatch(ciLines(ci).join("\n"), /\nInjected|\u202e/);
});
