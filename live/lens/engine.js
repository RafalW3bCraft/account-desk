// Normalize public GitHub data before computing or rendering any decision.
export function repository(value) {
  const repo = value
    .trim()
    .replace(/^https:\/\/github\.com\//i, "")
    .replace(/\/$/, "")
    .replace(/\.git$/, "");
  if (!/^[\w-]{1,39}\/[\w.-]{1,100}$/.test(repo) || /\/\.{1,2}$/.test(repo))
    throw Error(
      "Enter a public GitHub repository as owner/name or paste its GitHub URL.",
    );
  return repo;
}
export function reference(value) {
  const ref = value.trim();
  if (
    !/^[a-zA-Z0-9_][a-zA-Z0-9_.+/-]{0,150}$/.test(ref) ||
    ref.includes("..") ||
    ref.includes("//") ||
    ref.endsWith("/")
  )
    throw Error("Use a tag, branch name or commit SHA for each ref.");
  return ref;
}

export async function github(path, signal) {
  const response = await fetch("https://api.github.com/repos/" + path, {
    credentials: "omit",
    referrerPolicy: "no-referrer",
    signal,
    headers: { Accept: "application/vnd.github+json" },
  });
  if (!response.ok) {
    const hint = [403, 429].includes(response.status)
      ? "GitHub access is limited. Try again later."
      : response.status === 404
        ? "Check the public repository and base ref."
        : "GitHub returned HTTP " + response.status + ".";
    throw Object.assign(Error(hint), { status: response.status });
  }
  return response.json();
}

function sha(row) {
  if (!/^[a-f0-9]{40}$/i.test(row?.sha))
    throw Error("GitHub did not return a valid commit.");
  return row.sha;
}
export async function inspect(
  input,
  baseInput,
  signal,
  get = github,
  targetInput = "",
) {
  const repo = repository(input);
  const read = (path) => get(repo + "/" + path, signal);
  let base = baseInput.trim() ? reference(baseInput) : "";
  const target = targetInput.trim() ? reference(targetInput) : "HEAD";
  const head = sha(await read("commits/" + encodeURIComponent(target)));
  let fallback = false;
  if (!base) {
    try {
      base = reference((await read("releases/latest")).tag_name);
    } catch (err) {
      if (err.status !== 404) throw err;
      const history = await read("commits?sha=" + head + "&per_page=11");
      if (!Array.isArray(history) || !history.length)
        throw Error("No release or history found.");
      base = sha(history.at(-1));
      fallback = true;
    }
  }
  const baseSha = /^[a-f0-9]{40}$/i.test(base)
    ? base
    : sha(await read("commits/" + encodeURIComponent(base)));
  const range = baseSha + "..." + head;
  const [diff, issueResult] = await Promise.all([
    read("compare/" + range),
    read("issues?state=open&sort=updated&per_page=100").then(
      (rows) => ({ rows }),
      (error) => ({ error }),
    ),
  ]);
  if (signal?.aborted) throw signal.reason;
  if (
    !Array.isArray(diff.files) ||
    !Number.isSafeInteger(diff.ahead_by) ||
    !Number.isSafeInteger(diff.behind_by)
  )
    throw Error("Incomplete GitHub comparison. Try another base.");
  const warnings = [];
  if (diff.ahead_by && !diff.files.length)
    warnings.push(
      "No file details returned for these commits. Verify the comparison manually.",
    );
  if (diff.behind_by > 0)
    warnings.push(
      "Base is not an ancestor of HEAD. Files reflect the common ancestor.",
    );
  if (diff.files.length >= 300)
    warnings.push("GitHub may have capped the file list at 300.");
  const rows = issueResult.rows;
  if (!Array.isArray(rows))
    warnings.push("Open issues unavailable. Check the GitHub issue tracker.");
  else if (rows.length >= 100)
    warnings.push(
      "Only the 100 most recently updated issue and PR records were scanned.",
    );
  const issues = (Array.isArray(rows) ? rows : [])
    .filter((i) => !i.pull_request && Number.isSafeInteger(i.number))
    .map((i) => ({
      number: i.number,
      title: String(i.title),
      labels: (i.labels || []).map((l) => String(l.name || l).toLowerCase()),
    }));
  return {
    repo,
    target,
    base: fallback ? base.slice(0, 8) + " (history fallback)" : base,
    baseSha,
    head,
    count: diff.ahead_by,
    files: diff.files.map((f) => ({
      name: f.filename,
      plus: f.additions,
      minus: f.deletions,
    })),
    issues,
    warnings,
    time: new Date().toISOString(),
    sample: false,
  };
}

const rules = [
  [
    "Data",
    /(^|\/)(migrations?|drizzle|schema)(\/|\.)|\.sql$/i,
    "Review the migration and rehearse rollback.",
  ],
  [
    "Access",
    /(^|\/)(auth|oauth|permissions?|sessions?|login|credentials?)([._/-]|$)/i,
    "Test signed-out access and a denied request.",
  ],
  [
    "Delivery",
    /^\.github\/workflows\/|(^|\/)(Dockerfile|package-lock\.json|yarn\.lock|pnpm-lock\.yaml|deploy)([./-]|$)/i,
    "Confirm a clean build and a rollback target.",
  ],
  ["Tests", /(^|\/)(__tests__|tests?|specs?)\/|\.(test|spec)\./i],
  ["Docs", /(^docs\/|\.mdx?$)/i],
];
export function review(data) {
  const groups = new Map();
  const items = [];
  for (const [area, pattern, instruction] of rules) {
    const matches = data.files.filter((f) => pattern.test(f.name));
    if (matches.length && instruction)
      items.push({
        id: area,
        title: area + " changes",
        detail: instruction,
        evidence: matches.map((f) => f.name),
        kind: "review",
      });
  }
  for (const f of data.files) {
    const area =
      rules.find(([, pattern]) => pattern.test(f.name))?.[0] || "Other";
    if (!groups.has(area)) groups.set(area, []);
    groups.get(area).push(f);
  }
  if (
    data.files.length &&
    !groups.has("Tests") &&
    (groups.size > 1 || !groups.has("Docs"))
  )
    items.push({
      id: "tests",
      title: "No test files changed",
      detail: "Check existing coverage and run the affected tests.",
      kind: "review",
      evidence: [],
    });
  for (const issue of data.issues) {
    const label = issue.labels.find((l) =>
      /^(p0|blocker|critical|priority: critical|release blocker)$/.test(l),
    );
    if (!label) continue;
    items.unshift({
      id: "issue-" + issue.number,
      number: issue.number,
      title: "#" + issue.number + " " + issue.title,
      detail:
        "Labeled “" + label + "”. Confirm whether it blocks this release.",
      evidence: [],
      kind: "blocker",
    });
  }
  return { groups, items };
}
export function decision(data, items, resolved) {
  const pending = items.filter((i) => !resolved.has(i.id));
  const count = pending.filter((i) => i.kind === "blocker").length;
  const status = count
    ? "Hold"
    : data.warnings.length
      ? "Incomplete"
      : !data.count
        ? "No new commits"
        : pending.length
          ? "Review"
          : "Ready for sign-off";
  return { status, pending, count };
}
export function comparison(data) {
  return (
    "https://github.com/" +
    data.repo +
    "/compare/" +
    data.baseSha +
    "..." +
    data.head
  );
}
export function issueLink(data, number) {
  return "https://github.com/" + data.repo + "/issues/" + number;
}
export function brief(data, items, resolved, note) {
  const { status } = decision(data, items, resolved);
  const plain = (s) =>
    String(s).replace(/[\r\n\u202a-\u202e\u2066-\u2069]/g, " ");
  return [
    (data.sample ? "FICTIONAL SAMPLE · " : "") + "Release Lens · " + data.repo,
    "Source assessment: " + decision(data, items, new Set()).status,
    (resolved.size ? "What-if only: " : "Assessment: ") + status,
    "Base: " +
      data.base +
      " → " +
      (data.target || "HEAD") +
      " (" +
      data.head.slice(0, 8) +
      ")",
    data.count +
      " commits ahead · " +
      data.files.length +
      " files shown · " +
      data.issues.length +
      " open issues scanned",
    ...(data.sample ? [] : ["Fetched: " + data.time, comparison(data)]),
    ...data.warnings.map((w) => "Limitation: " + w),
    "",
    "Release checks",
    ...items.map((i) =>
      [
        (resolved.has(i.id) ? "[Assumed resolved] " : "[Open] ") +
          plain(i.title) +
          " — " +
          plain(i.detail),
        ...i.evidence.map((f) => "  " + plain(f)),
        ...(i.number && !data.sample ? [issueLink(data, i.number)] : []),
      ].join("\n"),
    ),
    ...(items.length ? [] : ["No rules matched."]),
    "",
    "Maintainer notes",
    note.trim() || "None",
    "",
    "Advisory only. Path and label rules do not verify CI, issue relevance or deployment safety.",
  ].join("\n");
}

export const sample = {
  repo: "orbit/checkout",
  base: "v2.8.0",
  baseSha: "d98e120a",
  head: "92cc24de",
  count: 14,
  sample: true,
  warnings: [],
  issues: [
    {
      number: 482,
      title: "Receipts sent twice on retry",
      labels: ["release blocker"],
    },
    { number: 480, title: "Improve receipt layout", labels: ["design"] },
  ],
  files: [
    ["src/checkout.ts", 82, 32],
    ["src/receipt.ts", 63, 14],
    ["src/orders.ts", 31, 11],
    ["src/cart.ts", 18, 7],
    ["migrations/024_receipts.sql", 38, 2],
    ["schema/orders.sql", 13, 7],
    ["auth/session.ts", 33, 8],
    ["test/receipt.test.ts", 88, 0],
    ["test/cart.test.ts", 41, 3],
    ["test/orders.test.ts", 22, 0],
    ["docs/receipts.md", 28, 4],
    ["CHANGELOG.md", 6, 0],
  ].map(([name, plus, minus]) => ({ name, plus, minus })),
};
