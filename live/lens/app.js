import {
  inspect,
  sample,
  review,
  decision,
  brief,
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
  $("reason").textContent = count
    ? count +
      " possible release blocker" +
      (count === 1 ? "" : "s") +
      ". Check issue relevance before shipping."
    : data.warnings.length
      ? "Resolve gaps in the evidence before making a decision."
      : !data.count
        ? "The selected base has no new commits ahead of it."
        : pending.length
          ? pending[0].detail
          : "No outstanding rule checks. Verify CI and confirm with the release owner.";
  $("remaining").textContent = pending.length + " open";
  $("meter").replaceChildren(
    ...items.map((i) =>
      el("span", "", "segment" + (resolved.has(i.id) ? " done" : "")),
    ),
  );
  $("progress").textContent = items.length
    ? resolved.size + " of " + items.length + " assumed resolved"
    : "No rules matched";
  $("reset").hidden = !resolved.size;
}
function render() {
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
    data.count + " commits ahead · " + data.files.length + " files";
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
function load(next) {
  data = next;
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
}
function canReplace() {
  return (
    (!resolved.size && !$("note").value.trim()) ||
    confirm("Replace the current report and clear its notes and assumptions?")
  );
}
function busy(flag) {
  loading = flag;
  $("report").inert = flag;
  $("report").setAttribute("aria-busy", String(flag));
  for (const id of ["run", "sample", "repo", "base", "target"])
    $(id).disabled = flag;
  $("run").textContent = flag ? "Comparing…" : "Compare →";
}
$("search").onsubmit = async (event) => {
  event.preventDefault();
  if (loading || !canReplace()) return;
  const repo = $("repo").value,
    base = $("base").value,
    target = $("target").value;
  busy(true);
  $("message").textContent = "Reading GitHub commits and issues…";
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
