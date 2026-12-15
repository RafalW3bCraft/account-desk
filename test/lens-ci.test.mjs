import test from "node:test";
import assert from "node:assert/strict";
import { verifyCommit, ciLines, summarize } from "../live/lens/ci.js";
import {
  decision,
  brief,
  sample,
  review,
  teamUpdate,
} from "../live/lens/engine.js";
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

const step = {
  number: 3,
  name: "Tests and coverage",
  status: "completed",
  conclusion: "failure",
};
const job = {
  ...failed,
  id: 11,
  run_id: 42,
  name: "Python 3.13",
  steps: [{ ...step, number: 5, name: "Cleanup" }, step],
};
async function inspectFailure(
  jobs,
  { runs = [failed], paths = [], count = jobs?.length, status } = {},
) {
  return verifyCommit(
    "owner/repo",
    sha,
    async (path, signal) => {
      if (path.includes("/jobs?")) {
        paths.push(path);
        if (status) throw Object.assign(Error(), { status });
        return { total_count: count, jobs };
      }
      if (path.startsWith("actions/"))
        return { total_count: runs.length, workflow_runs: runs };
      if (path.includes("check-runs"))
        return { total_count: 0, check_runs: [] };
      return { sha, total_count: 0, statuses: [] };
    },
    { includeJobs: true },
  );
}
test("one first failing step per job, matched by run, attempt and SHA", async () => {
  const paths = [];
  const ci = await inspectFailure(
    [
      job,
      { ...job, id: 12, name: "Python 3.14", html_url: "https://invalid.test" },
      { ...job, id: 13, conclusion: "success" },
    ],
    { paths },
  );
  assert.deepEqual(paths, ["actions/runs/42/attempts/1/jobs?per_page=100"]);
  const [run] = ci.diagnostics;
  assert.equal(run.warning, "");
  assert.equal(run.groups.length, 1);
  assert.equal(run.groups[0].jobs.length, 2);
  const output = ciLines(ci).join("\n");
  assert.match(output, /Tests and coverage · 2 jobs/);
  assert.match(
    output,
    /https:\/\/github.com\/owner\/repo\/actions\/runs\/42\/job\/12#step:3:1/,
  );
  assert.doesNotMatch(output, /Cleanup|invalid.test/);
  assert.deepEqual(summarize(ci), ["Actions · 1 failed"]);
});
test("stale and duplicate jobs are excluded and incomplete coverage disclosed", async () => {
  const ci = await inspectFailure([
    job,
    job,
    null,
    ...[
      { head_sha: other },
      { run_id: 43 },
      { run_attempt: 2 },
      { id: -1 },
    ].map((fields) => ({ ...job, id: 88, name: "unrelated", ...fields })),
  ]);
  assert.equal(ci.diagnostics[0].groups[0].jobs.length, 1);
  assert.match(ci.diagnostics[0].warning, /Incomplete/);
  assert.doesNotMatch(ciLines(ci).join("\n"), /unrelated/);
});
test("missing steps, job quota, invalid data and truncated pages cannot erase a hold", async () => {
  for (const ci of [
    await inspectFailure([{ ...job, steps: null }]),
    await inspectFailure([], { status: 429 }),
    await inspectFailure(null),
    await inspectFailure([job], { count: 300 }),
  ]) {
    assert.equal(ci.label, "Hold");
    assert.ok(ci.diagnostics[0].warning);
    assert.match(ciLines(ci).join("\n"), /Limitation:/);
  }
});
test("bounded detail requests apply to the selected revision only and honor reruns", async () => {
  const paths = [];
  const ci = await inspectFailure([job], {
    runs: [
      failed,
      { ...failed, run_attempt: 2 },
      { ...failed, id: 43 },
      { ...failed, id: 44 },
    ],
    paths,
  });
  assert.equal(paths.length, 2);
  assert.match(paths[0], /attempts\/2/);
  assert.equal(ci.diagnostics[0].groups.length, 0);
  assert.match(ci.gaps.join(" "), /two failed/);
  assert.deepEqual((await verify({ actions: [failed] })).diagnostics, []);
});
test("team update includes only pinned observations and sanitized job details", async () => {
  const ci = await inspectFailure([
    { ...job, name: "Tests\nforged\u2028line" },
  ]);
  const data = { ...sample, head: sha, baseSha: other, sample: false, ci };
  const { items } = review(data);
  const draft = teamUpdate(data, items);
  assert.match(draft, /Tests and coverage · 1 job/);
  assert.match(draft, /Tests forged line/);
  assert.match(draft, /Hold/);
  assert.doesNotMatch(draft, /assumed|what-if/i);
  assert.equal(teamUpdate({ ...data, head: other }, items), "");
  assert.equal(teamUpdate(sample, items), "");
});
