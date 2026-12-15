import test from "node:test";
import assert from "node:assert/strict";
import {
  repository,
  reference,
  inspect,
  review,
  decision,
  sample,
  brief,
  comparison,
} from "../live/lens/engine.js";

const head = "a".repeat(40),
  base = "b".repeat(40);
function fixture(overrides = {}) {
  const paths = [];
  const routes = {
    "commits/HEAD": { sha: head },
    "releases/latest": { tag_name: "v2" },
    "commits/v2": { sha: base },
    ["compare/" + base + "..." + head]: {
      ahead_by: 4,
      behind_by: 0,
      files: [{ filename: "server.js", additions: 2, deletions: 1 }],
    },
    "issues?state=open&sort=updated&per_page=100": [
      { number: 3, title: "PR", labels: ["critical"], pull_request: {} },
      { number: 7, title: "Issue", labels: [{ name: "P0" }] },
    ],
    ["actions/runs?head_sha=" + head + "&per_page=100"]: {
      total_count: 0,
      workflow_runs: [],
    },
    ["commits/" + head + "/check-runs?filter=latest&per_page=100"]: {
      total_count: 0,
      check_runs: [],
    },
    ["commits/" + head + "/status?per_page=100"]: {
      sha: head,
      total_count: 0,
      statuses: [],
    },
    ...overrides,
  };
  return {
    paths,
    get: async (path) => {
      paths.push(path);
      const value = routes[path.slice("acme/tools/".length)];
      assert.ok(value, path);
      if (value instanceof Error) throw value;
      return value;
    },
  };
}
const read = (f, ref = "") => inspect("acme/tools", ref, undefined, f.get);
test("only GitHub repository names and safe comparison refs are accepted", () => {
  assert.equal(repository(" https://github.com/a/b.git "), "a/b");
  for (const input of [
    "a/..",
    "a/.",
    "a/b?token=1",
    "https://elsewhere.example/user/repo",
    "org/r/p",
    "",
  ])
    assert.throws(() => repository(input));
  assert.equal(reference("release/v1.0"), "release/v1.0");
  for (const ref of ["..", "a...b", "a#b", "a/b?foo", "ref/"])
    assert.throws(() => reference(ref));
});
test("diff links are immutable, open PRs excluded and critical issues linked", async () => {
  const f = fixture(),
    data = await read(f);
  assert.equal(data.issues.length, 1);
  assert.equal(
    comparison(data),
    "https://github.com/acme/tools/compare/" + base + "..." + head,
  );
  const { items } = review(data);
  assert.deepEqual(
    items.map((i) => i.id),
    ["issue-7", "tests"],
  );
  assert.match(brief(data, items, new Set(), ""), /acme\/tools\/issues\/7/);
});
test("only a missing release triggers a bounded history fallback", async () => {
  const f = fixture({
    "releases/latest": Object.assign(Error("No release"), { status: 404 }),
    ["commits?sha=" + head + "&per_page=11"]: [{ sha: head }, { sha: base }],
  });
  const data = await read(f);
  assert.match(data.base, /history fallback/);
  await assert.rejects(
    read(
      fixture({
        "releases/latest": Object.assign(Error("Limited"), { status: 403 }),
      }),
    ),
    /Limited/,
  );
});
test("a selected base skips latest release lookup", async () => {
  const f = fixture({ "commits/release%2Fv2": { sha: base } });
  await read(f, "release/v2");
  assert.ok(!f.paths.some((p) => p.endsWith("latest")));
});
test("unavailable issue data and capped comparisons cannot produce sign-off", async () => {
  const f = fixture({
    "issues?state=open&sort=updated&per_page=100": Error("Offline"),
    ["compare/" + base + "..." + head]: {
      ahead_by: 2,
      behind_by: 1,
      files: Array(300).fill({ filename: "README.md" }),
    },
  });
  const data = await read(f);
  assert.equal(data.warnings.length, 3);
  assert.equal(
    decision(data, review(data).items, new Set()).status,
    "Incomplete",
  );
});
test("all 100 issue records are treated as potentially truncated", async () => {
  const data = await read(
    fixture({
      "issues?state=open&sort=updated&per_page=100": Array(100).fill({
        number: 2,
        labels: [],
      }),
    }),
  );
  assert.equal(data.warnings.length, 1);
});
test("what-if decisions preserve the original hold and never change source data", () => {
  const { items } = review(sample);
  assert.deepEqual(
    items.map((i) => i.id),
    ["issue-482", "Data", "Access"],
  );
  const resolved = new Set();
  assert.equal(decision(sample, items, resolved).status, "Hold");
  resolved.add(items[0].id);
  assert.equal(decision(sample, items, resolved).status, "Review");
  items.forEach((i) => resolved.add(i.id));
  assert.equal(decision(sample, items, resolved).status, "Ready for sign-off");
  const output = brief(sample, items, resolved, "Ask the owner");
  for (const value of [
    "FICTIONAL SAMPLE",
    "Source assessment: Hold",
    "What-if only: Ready for sign-off",
    "Ask the owner",
  ])
    assert.ok(output.includes(value));
  assert.ok(!output.includes("github.com/"));
  assert.equal(decision(sample, items, new Set()).status, "Hold");
});
test("no new commits does not imply a releasable change", () => {
  assert.equal(
    decision({ ...sample, count: 0 }, [], new Set()).status,
    "No new commits",
  );
});
test("a named candidate branch is resolved and pinned before comparing", async () => {
  const f = fixture({ "commits/release%2Fnext": { sha: head } });
  const data = await inspect(
    "acme/tools",
    "v2",
    undefined,
    f.get,
    "release/next",
  );
  assert.equal(data.target, "release/next");
  assert.ok(!f.paths.some((p) => p.endsWith("/HEAD")));
  assert.ok(
    brief(data, review(data).items, new Set(), "").includes("release/next"),
  );
});
test("missing file evidence on a nonempty range requires review", async () => {
  const data = await read(
    fixture({
      ["compare/" + base + "..." + head]: {
        ahead_by: 1,
        behind_by: 0,
        files: [],
      },
    }),
  );
  assert.equal(decision(data, [], new Set()).status, "Incomplete");
});

test("no CI evidence cannot produce sign-off even after manual checks are cleared", async () => {
  const data = await read(fixture());
  const { items } = review(data);
  const result = decision(data, items, new Set(items.map((i) => i.id)));
  assert.equal(result.status, "Verification missing");
});

test("a historical PR failure cannot transfer to a merge without checks", async () => {
  const original = "c".repeat(40);
  const f = fixture({
    "pulls/17": {
      number: 17,
      merged: true,
      merge_commit_sha: head,
      base: { sha: base },
      head: { sha: original },
    },
    ["actions/runs?head_sha=" + original + "&per_page=100"]: {
      total_count: 1,
      workflow_runs: [
        {
          id: 701,
          head_sha: original,
          name: "CI",
          status: "completed",
          conclusion: "failure",
        },
      ],
    },
    ["commits/" + original + "/check-runs?filter=latest&per_page=100"]: {
      total_count: 0,
      check_runs: [],
    },
    ["commits/" + original + "/status?per_page=100"]: {
      sha: original,
      total_count: 0,
      statuses: [],
    },
    "issues?state=open&sort=updated&per_page=100": [],
  });
  const data = await inspect(
    "https://github.com/acme/tools/pull/17",
    "",
    undefined,
    f.get,
  );
  assert.equal(data.prior.state, "failed");
  assert.equal(data.ci.state, "missing");
  assert.equal(data.head, head);
  assert.equal(data.baseSha, base);
  const { items } = review(data);
  assert.equal(decision(data, items, new Set()).status, "Verification missing");
  const output = brief(data, items, new Set(), "");
  assert.match(output, /Earlier PR revision · context only/);
  assert.ok(output.includes("Checks for " + original + " · Hold"));
  assert.ok(output.includes("Checks for " + head + " · Verification missing"));
  assert.ok(!f.paths.includes("acme/tools/commits/HEAD"));
});
test("unmerged PRs ignore a synthetic merge commit and use the head", async () => {
  const f = fixture({
    "pulls/1": {
      number: 1,
      merged: false,
      merge_commit_sha: "c".repeat(40),
      base: { sha: base },
      head: { sha: head },
    },
  });
  const data = await inspect(
    "https://github.com/acme/tools/pull/1/",
    "",
    undefined,
    f.get,
  );
  assert.equal(data.head, head);
  assert.equal(data.prior, null);
  assert.equal(data.target, "PR #1 head");
});
test("reject ambiguous or malformed PR inputs before making calls", async () => {
  const f = fixture();
  await assert.rejects(
    inspect("https://github.com/acme/tools/pull/17", "v2", undefined, f.get),
    /Clear both/,
  );
  for (const value of [
    "https://github.com/acme/tools/pull/17?token=1",
    "https://example.org/acme/tools/pull/17",
    "https://github.com/acme/tools/pull/0",
  ])
    await assert.rejects(inspect(value, "", undefined, f.get));
  assert.deepEqual(f.paths, []);
});
