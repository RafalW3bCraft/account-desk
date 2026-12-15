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
    .replace(
      /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g,
      " ",
    )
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

// Optional diagnostic detail never changes the selected revision's verdict.
// Pin the attempt as well as the run so a rerun can't silently replace logs.
async function inspectJobs(repo, sha, run, read) {
  const path = "actions/runs/" + run.id + "/attempts/" + run.run_attempt;
  const url = "https://github.com/" + repo + "/" + path;
  const title =
    clean(run.name || "Workflow") +
    " · run " +
    run.id +
    " · attempt " +
    run.run_attempt;
  const result = { title, url, groups: [], warning: "" };
  let doc;
  try {
    doc = await read(path + "/jobs?per_page=100", AbortSignal.timeout(8000));
  } catch (err) {
    result.warning = [403, 429].includes(err?.status)
      ? "Job details limited by GitHub access or quota."
      : "Job details unavailable. Open the run to inspect its logs.";
    return result;
  }
  if (!Array.isArray(doc?.jobs)) {
    result.warning = "Job details unavailable. Check the run on GitHub.";
    return result;
  }
  const groups = new Map(),
    seen = new Set();
  let partial = doc.total_count !== doc.jobs.length || doc.jobs.length >= 100;
  for (const job of doc.jobs.slice(0, 100)) {
    if (
      !job ||
      job.head_sha !== sha ||
      job.run_id !== run.id ||
      job.run_attempt !== run.run_attempt ||
      !Number.isSafeInteger(job.id) ||
      job.id < 1 ||
      seen.has(job.id)
    ) {
      partial = true;
      continue;
    }
    seen.add(job.id);
    if (!isFailure({ result: classify(job, false) })) continue;
    const step = Array.isArray(job.steps)
      ? job.steps
          .filter(
            (s) =>
              s &&
              Number.isSafeInteger(s.number) &&
              s.number > 0 &&
              isFailure({ result: classify(s, false) }),
          )
          .sort((a, b) => a.number - b.number)[0]
      : null;
    // Count a job once, even when both a build and its cleanup failed.
    const key =
      typeof step?.name === "string" && step.name.trim() ? step.name : null;
    if (!key) partial = true;
    if (!groups.has(key))
      groups.set(key, {
        step: key ? clean(key) : "Failed step unavailable",
        jobs: [],
      });
    groups.get(key).jobs.push({
      name: clean(job.name || "Job " + job.id),
      url:
        "https://github.com/" +
        repo +
        "/actions/runs/" +
        run.id +
        "/job/" +
        job.id +
        (step ? "#step:" + step.number + ":1" : ""),
    });
  }
  result.groups = [...groups.values()].sort(
    (a, b) => b.jobs.length - a.jobs.length,
  );
  if (!groups.size || partial)
    result.warning = "Incomplete job details. Check the full workflow run.";
  return result;
}

export function groupLabel(group) {
  return (
    group.step +
    " · " +
    group.jobs.length +
    (group.jobs.length === 1 ? " job" : " jobs")
  );
}

export async function verifyCommit(
  repo,
  sha,
  read,
  { includeJobs = false } = {},
) {
  const runs = [];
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
      if (
        includeJobs &&
        source === "Actions" &&
        isFailure({ result: classify(row, false) })
      ) {
        if (Number.isSafeInteger(row.run_attempt) && row.run_attempt > 0)
          runs.push(row);
        else
          gaps.push("Workflow attempt missing. Verify failed steps on GitHub.");
      }
      rows.push({
        source,
        name: clean((legacy ? row.context : row.name) || source + " " + row.id),
        result: classify(row, legacy),
        url: link(repo, sha, source, row),
      });
    }
  }
  if (runs.length > 2)
    gaps.push("Job details limited to two failed workflows.");
  const diagnostics = await Promise.all(
    runs.slice(0, 2).map((run) => inspectJobs(repo, sha, run, read)),
  );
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
    diagnostics,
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
    ...(ci.diagnostics || []).flatMap((run) => [
      "First reported failure per job · " + run.title,
      run.url,
      ...(run.warning ? ["Limitation: " + run.warning] : []),
      ...run.groups.flatMap((group) => [
        groupLabel(group),
        ...group.jobs.map((job) => "  " + job.name + " · " + job.url),
      ]),
    ]),
    ...ci.rows.map(
      (r) => r.source + " · " + r.result + " · " + r.name + "\n" + r.url,
    ),
  ];
}
