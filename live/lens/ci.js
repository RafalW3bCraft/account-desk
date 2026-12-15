// Only compare evidence for one immutable revision. The three GitHub views
// overlap (a workflow can have several job checks), so never sum their counts.
const sources = [
  [
    "Actions",
    "workflow_runs",
    (sha) => "actions/runs?head_sha=" + sha + "&per_page=100",
  ],
  [
    "Checks",
    "check_runs",
    (sha) => "commits/" + sha + "/check-runs?filter=latest&per_page=100",
  ],
  ["Statuses", "statuses", (sha) => "commits/" + sha + "/status?per_page=100"],
];
const outcomes = {
  failed: [
    "Hold",
    "Inspect the failed checks and rerun them on this revision.",
  ],
  pending: [
    "Checks pending",
    "Wait for the current run to finish, then recheck this commit.",
  ],
  incomplete: [
    "Evidence incomplete",
    "Check the unavailable or incomplete GitHub sources before sign-off.",
  ],
  missing: [
    "Verification missing",
    "No checks were found for this commit. Request a run on this exact revision.",
  ],
  unverified: [
    "Review checks",
    "A skipped, cancelled or inconclusive result needs review.",
  ],
  passed: [
    "Visible checks passed",
    "Confirm required checks and release scope with the owner. Branch protection was not evaluated.",
  ],
};
function clean(value) {
  return String(value)
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ")
    .slice(0, 220);
}
function classify(row, legacy) {
  if (!legacy && row.status !== "completed")
    return [
      "queued",
      "waiting",
      "in_progress",
      "requested",
      "pending",
    ].includes(row.status)
      ? "pending"
      : "unknown";
  const value = legacy ? row.state : row.conclusion;
  return [
    "failure",
    "error",
    "timed_out",
    "action_required",
    "startup_failure",
    "success",
    "pending",
    "cancelled",
    "neutral",
    "skipped",
    "stale",
  ].includes(value)
    ? value
    : "unknown";
}
function link(repo, sha, source, row) {
  const root = "https://github.com/" + repo;
  if (source === "Actions") return root + "/actions/runs/" + row.id;
  if (source === "Checks") {
    const job = String(row.html_url || "").match(
      /\/actions\/runs\/(\d+)\/job\/(\d+)$/,
    );
    if (job && job[2] === String(row.id))
      return root + "/actions/runs/" + job[1] + "/job/" + row.id;
    return root + "/runs/" + row.id;
  }
  return root + "/commit/" + sha;
}
function isFailure(r) {
  return [
    "failure",
    "error",
    "timed_out",
    "action_required",
    "startup_failure",
  ].includes(r.result);
}

// Summarize each source separately. A single Actions failure can appear in
// both the workflow and job lists.
export function summarize(ci) {
  return sources.flatMap(([source]) => {
    const rows = ci.rows.filter((r) => r.source === source);
    if (!rows.length) return [];
    const failed = rows.filter(isFailure).length;
    const passed = rows.filter((r) => r.result === "success").length;
    const rest = rows.length - passed - failed;
    const labels = [
      failed && failed + " failed",
      passed && passed + " passed",
      rest && rest + " unresolved",
    ].filter(Boolean);
    return [source + " · " + labels.join(", ")];
  });
}

export async function verifyCommit(repo, sha, read) {
  const result = await Promise.allSettled(
    sources.map(async ([, , path]) => read(path(sha))),
  );
  const rows = [],
    gaps = [];
  for (const [index, response] of result.entries()) {
    const [source, key] = sources[index];
    const legacy = key === "statuses";
    const doc = response.value;
    const records = doc?.[key];
    if (
      !Array.isArray(records) ||
      !Number.isSafeInteger(doc.total_count) ||
      doc.total_count < 0 ||
      (legacy && doc.sha !== sha)
    ) {
      gaps.push(
        source +
          " unavailable" +
          ([403, 429].includes(response.reason?.status)
            ? " (access or quota limit)"
            : ""),
      );
      continue;
    }
    if (doc.total_count !== records.length || records.length >= 100)
      gaps.push(source + " may be truncated");
    const seen = new Map();
    for (const row of records) {
      if (
        !row ||
        (!legacy && row.head_sha !== sha) ||
        !Number.isSafeInteger(row.id) ||
        row.id < 1
      ) {
        gaps.push(source + " returned invalid or unrelated evidence");
        continue;
      }
      // Combined status already selects a context's latest result. Preserve
      // separate run IDs, even if two workflows have the same name.
      const previous = seen.get(row.id);
      if (!previous || (row.run_attempt ?? 1) > (previous.run_attempt ?? 1))
        seen.set(row.id, row);
    }
    for (const row of seen.values()) {
      rows.push({
        source,
        name: clean((legacy ? row.context : row.name) || source + " " + row.id),
        result: classify(row, legacy),
        url: link(repo, sha, source, row),
      });
    }
  }
  const failed = rows.some(isFailure);
  const state = failed
    ? "failed"
    : gaps.length
      ? "incomplete"
      : !rows.length
        ? "missing"
        : rows.some((r) => r.result === "pending")
          ? "pending"
          : rows.some((r) => r.result !== "success")
            ? "unverified"
            : "passed";
  const [label, advice] = outcomes[state];
  return {
    sha,
    state,
    label,
    advice,
    rows,
    gaps: [...new Set(gaps)],
    time: new Date().toISOString(),
    url: "https://github.com/" + repo + "/commit/" + sha,
  };
}
export function ciLines(ci) {
  return [
    "Checks for " + ci.sha + " · " + ci.label,
    "Checked: " + ci.time,
    ci.url,
    ci.advice,
    ...summarize(ci),
    ...ci.gaps.map((g) => "Limitation: " + g),
    ...ci.rows.map(
      (r) => r.source + " · " + r.result + " · " + r.name + "\n" + r.url,
    ),
  ];
}
