const $ = (id) => document.getElementById(id);
let edited = false,
  loaded = "";
$("note").oninput = () => {
  edited = true;
};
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
    all.forEach((node) => (node.disabled = false));
    if (!loaded)
      for (const id of ["note", "save", "copy"]) $(id).disabled = true;
    return;
  }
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
    const items = result.value.filter((item) => !item.pull_request).slice(0, 5);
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
  all.forEach((node) => (node.disabled = false));
}
$("project").onsubmit = (e) => {
  e.preventDefault();
  load();
};
$("copy").onclick = async () => {
  try {
    await navigator.clipboard.writeText($("note").value);
    $("notice").textContent = "Copied to clipboard.";
  } catch {
    $("note").select();
    $("notice").textContent = "Copy the selected text with your keyboard.";
  }
};
$("save").onclick = () => {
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
