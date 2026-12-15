import { verifyCommit, summarize, groupLabel } from "./ci.js";
import {
  repository,
  inspect,
  github,
  sample,
  review,
  decision,
  brief,
  teamUpdate,
  comparison,
  issueLink,
} from "./engine.js";

const $ = (id) => document.getElementById(id);
function el(tag, text, cls) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}
const resolved = new Set();
let data,
  items,
  loading = false;
function update() {
  const { status, pending, count } = decision(data, items, resolved);
  $("scenario").textContent = resolved.size
    ? "What-if scenario"
    : "Source assessment";
  $("status").textContent = status;
  $("reason").textContent =
    data.ci?.state === "failed"
      ? data.ci.advice
      : count
        ? count +
          " possible release blocker" +
          (count === 1 ? "" : "s") +
          ". Check issue relevance before shipping."
        : data.warnings.length
          ? "Resolve gaps in the evidence before making a decision."
          : !data.count
            ? "The selected base has no new commits ahead of it."
            : data.ci && data.ci.state !== "passed"
              ? data.ci.advice
              : pending.length
                ? pending[0].detail
                : data.ci?.advice ||
                  "Example only. Confirm real checks with the release owner.";
  $("meter").hidden = !items.length;
  $("remaining").textContent = pending.length + " open";
  $("meter").replaceChildren(
    ...items.map((i) =>
      el("span", "", "segment" + (resolved.has(i.id) ? " done" : "")),
    ),
  );
  $("progress").textContent = items.length
    ? resolved.size + " of " + items.length + " assumed resolved"
    : "No manual review items";
  $("reset").hidden = !resolved.size;
}
function external(title, href) {
  const a = el("a", title);
  a.href = href;
  a.target = "_blank";
  a.rel = "noreferrer";
  return a;
}
function failures(run) {
  const section = el("div", undefined, "failures");
  section.append(external(run.title + " ↗", run.url));
  if (run.warning) section.append(el("p", run.warning));
  if (run.groups.length) {
    section.append(
      el("p", "First reported failure per job. Open a step to compare logs."),
    );
    const groupList = (groups) => {
      const list = el("ul");
      for (const group of groups) {
        const row = el("li");
        row.append(el("strong", groupLabel(group)));
        for (const job of group.jobs)
          row.append(external(job.name + " ↗", job.url));
        list.append(row);
      }
      return list;
    };
    const [first, ...rest] = run.groups;
    section.append(groupList([first]));
    if (rest.length) {
      const details = el("details");
      details.append(
        el("summary", "Other failed steps (" + rest.length + ")"),
        groupList(rest),
      );
      section.append(details);
    }
  }
  return section;
}
function evidencePanel(ci, context) {
  const panel = el("div", undefined, "revision");
  const title = el(
    "h3",
    context ? "PR head · context only" : "Selected commit",
  );
  title.append(" ", external(ci.sha.slice(0, 8) + " ↗", ci.url));
  const label = el("strong", ci.label, "signal " + ci.state);
  panel.append(title, label);
  for (const summary of summarize(ci))
    panel.append(el("p", summary, "breakdown"));
  if (!ci.rows.length && !ci.gaps.length)
    panel.append(el("p", "No visible results for this revision."));
  for (const gap of ci.gaps) panel.append(el("p", gap));
  for (const run of ci.diagnostics) panel.append(failures(run));
  if (ci.rows.length) {
    const details = el("details");
    const more = el("summary", "View GitHub results");
    more.setAttribute(
      "aria-label",
      "View GitHub results for " + ci.sha.slice(0, 8),
    );
    details.append(more);
    const list = el("ul");
    list.tabIndex = 0;
    list.setAttribute("aria-label", "Results for " + ci.sha.slice(0, 8));
    for (const row of ci.rows) {
      const li = el("li");
      li.append(
        external(row.source + " · " + row.name + " ↗", row.url),
        el("small", row.result.replaceAll("_", " ")),
      );
      list.append(li);
    }
    details.append(list);
    panel.append(details);
  }
  return panel;
}
function showEvidence() {
  $("ci").hidden = !data.ci;
  $("fresh").textContent = "";
  $("evidence").replaceChildren();
  if (!data.ci) return;
  $("scope").replaceChildren();
  if (data.pull)
    $("scope").append(
      external("PR #" + data.pull.number + " ↗", data.pull.url),
      " · ",
    );
  $("scope").append("Checked " + new Date(data.ci.time).toLocaleString());
  $("evidence").append(evidencePanel(data.ci, false));
  if (data.prior) $("evidence").append(evidencePanel(data.prior, true));
}
function render() {
  showEvidence();
  const { groups, items: list } = review(data);
  items = list;
  $("mode").textContent = data.sample ? "Example" : "GitHub";
  $("mode").className = data.sample ? "example" : "live";
  $("name").textContent = data.repo;
  $("range").textContent =
    data.base + " → " + (data.target || "HEAD") + " · " + data.head.slice(0, 8);
  $("diff").hidden = data.sample;
  if (!data.sample) $("diff").href = comparison(data);
  $("warnings").replaceChildren(...data.warnings.map((w) => el("p", w)));
  $("numbers").textContent =
    data.count +
    (data.count === 1 ? " commit ahead · " : " commits ahead · ") +
    data.files.length +
    (data.files.length === 1 ? " file" : " files");
  $("bar").replaceChildren();
  $("legend").replaceChildren();
  $("files").replaceChildren();
  $("paths").open = false;
  $("paths").hidden = !data.files.length;
  for (const [area, files] of groups) {
    for (const file of files) {
      $("bar").append(el("span", "", area));
      const row = el("li");
      row.append(
        el("code", file.name),
        el("small", "+" + file.plus + "  −" + file.minus),
      );
      $("files").append(row);
    }
    const key = el("span");
    key.append(el("i", "", area), el("span", area + " " + files.length));
    $("legend").append(key);
  }
  $("bar").hidden = !data.files.length;
  if (!data.files.length)
    $("legend").append("No file changes in this comparison.");
  $("checks").replaceChildren();
  if (!items.length)
    $("checks").append(
      el(
        "p",
        "No path or label checks triggered. Confirm the release manually.",
      ),
    );
  for (const item of items) {
    const row = el("article");
    const box = el("input");
    box.type = "checkbox";
    box.id = "check-" + item.id;
    box.checked = resolved.has(item.id);
    box.onchange = () => {
      if (box.checked) resolved.add(item.id);
      else resolved.delete(item.id);
      update();
    };
    const info = el("div"),
      label = el("label", item.title);
    label.htmlFor = box.id;
    info.append(label, el("p", item.detail));
    if (item.evidence.length) {
      const details = el("details");
      details.append(
        el(
          "summary",
          item.evidence.length === 1
            ? "1 matching file"
            : item.evidence.length + " matching files",
        ),
      );
      for (const file of item.evidence) details.append(el("code", file));
      info.append(details);
    }
    if (item.number && !data.sample) {
      const a = el("a", "Open issue ↗");
      a.href = issueLink(data, item.number);
      a.target = "_blank";
      a.rel = "noreferrer";
      info.append(a);
    }
    row.append(box, info, el("span", item.kind, item.kind));
    $("checks").append(row);
  }
  update();
}
function draftEdited() {
  return $("draft").value !== $("draft").defaultValue;
}
function prepareDraft() {
  const update = teamUpdate(data, items);
  $("team").hidden = !update;
  $("draft").defaultValue = $("draft").value = update;
  $("draftStatus").textContent = "";
}
$("copyDraft").onclick = async () => {
  const draft = $("draft");
  const text = draft.value;
  if (!text.trim()) {
    draft.focus();
    $("draftStatus").textContent = "Enter a message to copy.";
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    if (text === draft.value) $("draftStatus").textContent = "Update copied.";
  } catch {
    draft.focus();
    draft.select();
    $("draftStatus").textContent =
      "Text selected. Use your device’s Copy command.";
  }
};
$("draft").oninput = () => {
  $("draftStatus").textContent = "";
};
// Form edits are tentative. Drafts, exports and Recheck stay bound to the
// last successful comparison, even after a failed or cancelled request.
const fields = ["repo", "base", "target"];
let shownInputs;
function readInputs() {
  return fields.map((id) => $(id).value.trim());
}
function inputStatus() {
  const changed =
    shownInputs && readInputs().some((value, i) => value !== shownInputs[i]);
  $("changed").hidden = !changed;
  $("selection").textContent = changed
    ? "Inputs changed. Recheck and export still use " +
      data.repo +
      " at " +
      data.head.slice(0, 8) +
      ". Choose Compare to load new results."
    : "";
}
$("search").addEventListener("input", inputStatus);
$("restore").onclick = () => {
  if (loading || !shownInputs) return;
  fields.forEach((id, i) => {
    $(id).value = shownInputs[i];
  });
  inputStatus();
  $("message").textContent =
    "Review inputs restored. No new GitHub request was made.";
  $("repo").focus();
};
function load(next) {
  data = next;
  shownInputs = data.sample ? null : readInputs();
  inputStatus();
  resolved.clear();
  $("note").value = "";
  $("message").textContent = data.sample
    ? "Showing fictional example data. Compare a repository for live evidence."
    : "GitHub snapshot · " +
      new Date(data.time).toLocaleString() +
      " · " +
      data.issues.length +
      " open issues scanned";
  render();
  $("team").open = false;
  prepareDraft();
}
function canReplace() {
  return (
    (!resolved.size && !$("note").value.trim() && !draftEdited()) ||
    confirm(
      "Replace the current report and clear its notes, team draft and assumptions?",
    )
  );
}
function busy(flag) {
  loading = flag;
  $("report").inert = flag;
  $("report").setAttribute("aria-busy", String(flag));
  for (const id of [
    "run",
    "sample",
    "repo",
    "base",
    "target",
    "tryPr",
    "restore",
    "refresh",
  ])
    $(id).disabled = flag;
  $("run").textContent = flag ? "Reading…" : "Compare →";
}
$("refresh").onclick = async () => {
  if (loading || !data.ci) return;
  if (
    draftEdited() &&
    !confirm("Rechecking rebuilds your edited team update. Continue?")
  )
    return;
  const old = data.ci.label;
  busy(true);
  $("message").textContent = "Rechecking pinned commits…";
  const signal = AbortSignal.timeout(60000);
  const read = (path, limit) =>
    github(
      data.repo + "/" + path,
      limit ? AbortSignal.any([signal, limit]) : signal,
    );
  try {
    const [current, prior] = await Promise.all([
      verifyCommit(data.repo, data.head, read, { includeJobs: true }),
      data.prior ? verifyCommit(data.repo, data.prior.sha, read) : null,
    ]);
    data.ci = current;
    data.prior = prior;
    showEvidence();
    update();
    prepareDraft();
    $("fresh").textContent =
      old === current.label
        ? "Selected commit status unchanged."
        : old + " → " + current.label;
    $("message").textContent =
      "Checks refreshed for the displayed commits. Files and issues from " +
      new Date(data.time).toLocaleString() +
      ".";
  } finally {
    busy(false);
    $("refresh").focus();
  }
};
$("search").onsubmit = async (event) => {
  event.preventDefault();
  if (loading || !canReplace()) return;
  if (event.submitter === $("tryPr")) {
    $("repo").value = "https://github.com/RafalW3bCraft/DealPilotAI/pull/17";
    $("base").value = $("target").value = "";
    inputStatus();
  }
  const [repo, base, target] = readInputs();
  busy(true);
  $("message").textContent = "Reading GitHub commits, checks and issues…";
  try {
    load(
      await inspect(repo, base, AbortSignal.timeout(60000), undefined, target),
    );
  } catch (err) {
    const why =
      err.name === "TimeoutError"
        ? "GitHub timed out. Try again."
        : err instanceof TypeError
          ? "Could not reach GitHub. Check your connection."
          : err.message;
    $("message").textContent =
      why +
      " Still showing " +
      (data.sample
        ? "the fictional example"
        : data.repo + " at " + data.head.slice(0, 8)) +
      ".";
  } finally {
    busy(false);
    $("run").focus({ preventScroll: true });
  }
};
$("sample").onclick = () => {
  if (canReplace()) load(sample);
};
$("reset").onclick = () => {
  resolved.clear();
  for (const input of $("checks").querySelectorAll("input"))
    input.checked = false;
  update();
  $("checks").querySelector("input")?.focus();
};
$("about").onclick = () => $("help").showModal();
$("preview").onclick = () => {
  $("text").textContent = brief(data, items, resolved, $("note").value);
  $("copyStatus").textContent = "";
  $("export").showModal();
};
$("close").onclick = () => $("export").close();
$("copy").onclick = async () => {
  try {
    await navigator.clipboard.writeText($("text").textContent);
    $("copyStatus").textContent = "Brief copied.";
  } catch {
    const range = document.createRange();
    range.selectNodeContents($("text"));
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
    $("copyStatus").textContent =
      "Text selected. Use your device’s Copy command.";
  }
};
$("save").onclick = () => {
  const a = el("a");
  a.download =
    "release-" +
    (data.sample ? "example-" : "") +
    data.repo.split("/")[1] +
    "-" +
    data.head.slice(0, 8) +
    ".txt";
  a.href = URL.createObjectURL(
    new Blob([$("text").textContent], { type: "text/plain;charset=utf-8" }),
  );
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
};
load(sample);

// A public Account Desk handoff preselects a revision. Only Compare fetches it.
const handoff = new URLSearchParams(location.hash.slice(1));
if (handoff.has("repository") || handoff.has("sha")) {
  try {
    const repo = repository(handoff.get("repository") || "");
    const sha = handoff.get("sha") || "";
    if (!/^[a-f0-9]{40}$/i.test(sha)) throw Error("Invalid selection");
    $("repo").value = repo;
    $("target").value = sha;
    $("message").textContent =
      "Selected " +
      repo +
      " at " +
      sha.slice(0, 8) +
      ". Choose Compare to replace the fictional example.";
  } catch {
    $("message").textContent =
      "Invalid handoff. Enter a public repository to replace the example.";
  }
}
