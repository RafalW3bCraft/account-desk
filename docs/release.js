const $ = (id) => document.getElementById(id);
let suggestion = "",
  busy = false,
  edited = false,
  loaded = "";
$("note").oninput = () => {
  edited = true;
  syncScope();
};
function sameRepo() {
  return (
    loaded && loaded.toLowerCase() === $("repo").value.trim().toLowerCase()
  );
}
function syncScope() {
  const match = Boolean(sameRepo());
  $("scope").textContent = loaded
    ? match
      ? "Source · " + loaded
      : "This note belongs to " +
        loaded +
        ". Restore that repository name to export, or read the new repository."
    : "";
  $("scope").dataset.stale = String(!match);
  $("decision").hidden = !suggestion || !match;
  $("accept").disabled =
    busy || !match || !suggestion || $("note").value.includes(suggestion);
  $("copy").disabled = $("save").disabled =
    busy || !match || !$("note").value.trim();
  $("note").disabled = busy || !loaded;
}
$("repo").oninput = syncScope;
$("accept").onclick = () => {
  if (
    !sameRepo() ||
    busy ||
    !suggestion ||
    $("note").value.includes(suggestion)
  )
    return;
  $("note").value = suggestion + "\n\n" + $("note").value;
  edited = true;
  syncScope();
  $("note").focus();
  $("note").setSelectionRange(0, 0);
  $("note").scrollTop = 0;
  $("notice").textContent = "Next step added. Review the note before sharing.";
};
function issuePriority(issue) {
  const labels = (issue.labels || []).map((label) =>
    String(label.name || label).toLowerCase(),
  );
  if (
    labels.some((name) =>
      /^(p0|p1|critical|urgent|blocker|priority: high)$/.test(name),
    )
  )
    return 3;
  if (labels.includes("bug")) return 2;
  if (!Array.isArray(issue.assignees)) {
    return -1;
  }
  return issue.assignees.length ? 0 : 1;
}
function recommend(items, change, partial, repo) {
  suggestion = "";
  let action, reason, href;
  if (partial) {
    action = "Recover missing GitHub activity before sharing";
    reason =
      "One source was unavailable. Read the repository again or review the source directly.";
    href = "https://github.com/" + repo;
  } else if (items.length) {
    const issue = items[0],
      rank = issuePriority(issue);
    const signal =
      rank === 3
        ? "a priority label"
        : rank === 2
          ? "a bug label"
          : rank === 1
            ? "no assignee"
            : "the most recent issue in the returned list";
    action =
      (rank === 1 ? "Assign an owner to " : "Review ") +
      "#" +
      issue.number +
      " · " +
      issue.title.slice(0, 110);
    reason =
      "Selected because of " +
      signal +
      ". The review covers " +
      items.length +
      " open issue" +
      (items.length === 1 ? "" : "s") +
      " in the latest GitHub response.";
    href = "https://github.com/" + repo + "/issues/" + issue.number;
  } else if (change) {
    action = "Confirm release scope for " + change.sha.slice(0, 7);
    reason =
      "No open issues appeared in the returned items. A commit records a source change. Check deployment before announcing it.";
    href = "https://github.com/" + repo + "/commit/" + change.sha;
  } else return;
  $("focus").textContent = action;
  $("reason").textContent = reason;
  $("evidence").href = href;
  suggestion = "Proposed next step · " + action + "\n" + href;
}
function finish() {
  busy = false;
  $("repo").disabled = $("project").querySelector("button").disabled = false;
  syncScope();
}
async function read(path) {
  const r = await fetch("https://api.github.com/repos/" + path, {
    headers: { Accept: "application/vnd.github+json" },
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.timeout(16000),
  });
  if (!r.ok) throw Error(String(r.status));
  const data = await r.json();
  if (!Array.isArray(data)) throw Error();
  return data;
}
function add(tag, text) {
  const el = document.createElement(tag);
  el.textContent = text;
  $("sources").append(el);
  return el;
}
async function load() {
  if (busy) return;
  const repo = $("repo").value.trim();
  if (!/^[\w-]+\/[\w.-]+$/.test(repo) || repo.split("/")[1].startsWith(".")) {
    $("status").textContent = "Enter a public repository as owner/name.";
    return;
  }
  if (
    edited &&
    !confirm("Replace your edited handoff note with the latest activity?")
  )
    return;
  busy = true;
  const all = document.querySelectorAll("button,input,textarea");
  all.forEach((node) => (node.disabled = true));
  $("status").textContent = "Reading GitHub…";
  $("notice").textContent = "";
  const [commits, issues] = await Promise.allSettled([
    read(repo + "/commits?per_page=5"),
    read(repo + "/issues?state=open&per_page=20"),
  ]);
  if (commits.status === "rejected" && issues.status === "rejected") {
    $("status").textContent =
      "GitHub did not return this repository. Check its name, public visibility or rate limit." +
      (loaded ? " Previous results for " + loaded + " remain below." : "");
    finish();
    return;
  }
  const ranked =
    issues.status === "fulfilled"
      ? issues.value
          .filter((i) => !i.pull_request)
          .sort((a, b) => issuePriority(b) - issuePriority(a))
      : [];
  recommend(ranked, commits.value?.[0], commits.status !== issues.status, repo);
  $("sources").replaceChildren();
  const time = new Date().toISOString();
  const note = [
    repo + " · Project handoff",
    time,
    "https://github.com/" + repo,
  ];
  for (const [label, result] of [
    ["Recent commits", commits],
    ["Open issues in recent activity", issues],
  ]) {
    add("h3", label);
    note.push("", label);
    if (result.status === "rejected") {
      add("p", "Unavailable from GitHub.");
      note.push("Unavailable from GitHub.");
      continue;
    }
    const items = (result === issues ? ranked : result.value).slice(0, 5);
    if (!items.length) {
      add("p", "No matching items returned.");
      note.push("No matching items returned.");
    }
    for (const item of items) {
      const title = item.sha
        ? item.sha.slice(0, 7) +
          " · " +
          item.commit.message.split("\n")[0].slice(0, 160)
        : "#" + item.number + " · " + item.title.slice(0, 160);
      const url =
        "https://github.com/" +
        repo +
        (item.sha ? "/commit/" + item.sha : "/issues/" + item.number);
      const link = document.createElement("a");
      link.textContent = title;
      link.href = url;
      link.target = "_blank";
      link.rel = "noreferrer";
      add("p", "").append(link);
      note.push(title, url);
    }
  }
  loaded = repo;
  edited = false;
  $("note").value = note.join("\n");
  $("status").textContent =
    repo +
    " · " +
    new Date(time).toLocaleString() +
    (commits.status !== issues.status ? " · Partial results" : "");
  finish();
}
$("project").onsubmit = (e) => {
  e.preventDefault();
  load();
};
$("copy").onclick = async () => {
  if (!sameRepo() || busy) return;
  try {
    await navigator.clipboard.writeText($("note").value);
    $("notice").textContent = "Copied to clipboard.";
  } catch {
    $("note").select();
    $("notice").textContent = "Copy the selected text with your keyboard.";
  }
};
$("save").onclick = () => {
  if (!sameRepo() || busy) return;
  const url = URL.createObjectURL(
    new Blob([$("note").value], { type: "text/plain;charset=utf-8" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = loaded.replace("/", "-") + "-handoff.txt";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
};
load();
