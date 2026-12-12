import { clients, sources, brief } from "./agent.js?v=4";
import { transition, empty, available, restore, overview, handoff, calendarFile } from "./workspace.js?v=4";

const $ = (id) => document.getElementById(id);
const esc = (value) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const key = "account-desk:demo:v1";
const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
let timeZone = "UTC";
const date = (t) =>
  new Date(t).toLocaleString("en-GB", {
    timeZone,
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }) +
  " " +
  timeZone;
const btn = (id, label, alt = false) =>
  '<button type="button" id="' + id + '" class="' + (alt ? "light" : "primary") + '">' + label + "</button>";
const action = (id, fn) => {
  if ($(id)) $(id).onclick = fn;
};
const prompts = [
  "Onboard CLIENT, draft an update and plan a follow-up.",
  "Prepare a call briefing for CLIENT.",
  "Book a calendar slot for CLIENT.",
];
let db = empty(),
  persistent = true,
  recovered = false;
try {
  db = restore(sessionStorage.getItem(key));
} catch {
  recovered = true;
}
function unsaved() {
  return $("body") && $("body").value !== db.accounts[db.client].draft?.body;
}
function mayLeave() {
  return !unsaved() || confirm("Discard your unsaved message edits? Select Cancel to keep editing.");
}
window.addEventListener("beforeunload", (e) => {
  if (unsaved()) {
    e.preventDefault();
    e.returnValue = true;
  }
});
function save() {
  try {
    sessionStorage.setItem(key, JSON.stringify(db));
    persistent = true;
    recovered = false;
  } catch {
    persistent = false;
  }
}
function run(...steps) {
  try {
    db = transition(db, steps);
    save();
    render();
    $("task").querySelector("h2")?.focus({ preventScroll: true });
  } catch (err) {
    if (/expired|no longer available/i.test(err.message)) render();
    $("status").textContent = err.message;
    $("status").focus();
  }
}
function selectClient() {
  if (!mayLeave()) {
    $("client").value = db.client;
    return;
  }
  db.client = $("client").value;
  save();
  render();
}
$("client").onchange = selectClient;
$("reset").onclick = () => {
  if (confirm("Clear both fictional accounts and all demo receipts in this tab?")) {
    db = empty();
    save();
    render();
  }
};
function downloadFile(name, type, body) {
  const url = URL.createObjectURL(new Blob([body], { type }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
function portfolio() {
  $("portfolio").innerHTML = overview(db)
    .map(
      (item) =>
        '<button type="button" class="account" id="account-' +
        item.id +
        '" aria-current="' +
        (item.id === db.client) +
        '"><span>' +
        esc(item.name) +
        "</span><strong>" +
        esc(item.label) +
        "</strong></button>",
    )
    .join("");
  for (const item of overview(db))
    action("account-" + item.id, () => {
      if (!mayLeave()) return;
      db.client = item.id;
      const s = db.accounts[db.client];
      if (s.portal && s.intent !== "onboard" && item.priority <= 2)
        run(["plan", { prompt: "Resume onboarding" }]);
      else {
        save();
        render();
      }
      $("task").querySelector("h2")?.focus();
    });
}
function exportPanel(s) {
  $("exports").innerHTML = "";
  if (!s.intent) return;
  $("exports").innerHTML =
    '<details><summary>Review and download handoff</summary><div class="box">' +
    esc(handoff(db)) +
    '</div><p>Files use sample data. Drafts and inbox contents stay out of the summary. Calendar files have no guests.</p><div class="actions">' +
    btn("summaryFile", "Download summary", true) +
    (s.booking ? btn("eventFile", "Download calendar file", true) : "") +
    "</div></details>";
  action("summaryFile", () =>
    downloadFile(db.client + "-handoff.txt", "text/plain;charset=utf-8", handoff(db)),
  );
  action("eventFile", () => {
    try {
      downloadFile(db.client + "-follow-up.ics", "text/calendar;charset=utf-8", calendarFile(db));
    } catch (error) {
      $("status").textContent = error.message;
      $("status").focus();
    }
  });
}
$("zone").onchange = () => {
  timeZone = $("zone").value === "local" ? localZone : "UTC";
  // Time display changes must never replace an in-progress draft or request.
  if (!$("body") && !$("prompt")) render();
};
function card(eyebrow, title, description, content) {
  $("task").innerHTML =
    "<small>" + eyebrow + '</small><h2 tabindex="-1">' + title + "</h2><p>" + description + "</p>" + content;
}
function render() {
  const id = db.client,
    c = clients[id],
    s = db.accounts[id],
    draft = s.draft;
  $("status").textContent = recovered
    ? "The previous session could not be restored. A fresh demo is ready."
    : persistent
      ? ""
      : "Temporary mode. Refreshing will clear this run.";
  portfolio();
  exportPanel(s);
  $("client").value = id;
  $("name").textContent = c.name;
  $("facts").innerHTML =
    "<h3>Client evidence</h3>" +
    sources(c)
      .map(
        (x) =>
          '<div class="fact"><small>' +
          x.tool +
          " · Sample</small><b>" +
          esc(x.title) +
          "</b><p>" +
          esc(x.text) +
          "</p></div>",
      )
      .join("");
  $("proof").innerHTML =
    '<div class="row"><h3>Demo receipts</h3><b>' +
    s.receipts.length +
    "</b></div>" +
    (s.receipts.length
      ? s.receipts
          .slice()
          .reverse()
          .map(
            (r) =>
              '<div class="receipt"><b>✓ ' +
              esc(r.tool) +
              "</b><p>" +
              esc(r.tool === "Calendar" ? date(s.booking) : r.detail) +
              "</p></div>",
          )
          .join("")
      : '<div class="fact">Completed actions will appear here.</div>');
  $("history").innerHTML =
    (s.intent
      ? "<nav>" +
        btn("change", "Change request", true) +
        (s.session ? btn("logout", "Sign out of portal", true) : "") +
        "</nav>"
      : "") +
    (s.activity.length
      ? "<details><summary>Activity log · " +
        s.activity.length +
        "</summary>" +
        s.activity
          .map((x) => '<div class="fact">' + esc(x.time.slice(11, 19)) + " UTC · " + esc(x.event) + "</div>")
          .join("") +
        "</details>"
      : "") +
    (draft?.sent
      ? '<details><summary>Recipient inbox · 1 delivery</summary><div class="box">To ' +
        esc(draft.to) +
        "\n" +
        esc(draft.subject) +
        "\n\n" +
        esc(s.mail.find((m) => m.kind === "delivery").body) +
        "</div></details>"
      : "");
  action("change", () => {
    if (mayLeave()) {
      planner(c, s);
      $("prompt").focus();
    }
  });
  action("logout", () => {
    if (mayLeave()) run(["signout"]);
  });
  const synced = s.receipts.some((r) => r.tool === "Slack");
  const stage = !s.intent
    ? 0
    : s.intent !== "onboard"
      ? 4
      : !s.session || !draft
        ? 1
        : !draft.sent
          ? 2
          : !synced
            ? 3
            : 4;
  $("progress").innerHTML =
    s.intent === "brief" || s.intent === "followup"
      ? ""
      : '<div class="steps">' +
        ["Plan", "Portal", "Email", "Team", "Calendar"]
          .map(
            (x, i) =>
              '<div class="step ' +
              (stage === i ? "current" : stage > i ? "done" : "") +
              '">' +
              (stage > i ? "✓ " : i + 1 + " ") +
              x +
              "</div>",
          )
          .join("") +
        "</div>";
  if (!s.intent) return planner(c, s);
  if (s.intent === "brief") {
    card(
      "Call preparation",
      "Your client brief",
      esc(brief(c, s)),
      '<div class="box">Next question for ' +
        c.contact +
        "\nCan we confirm the remaining work on " +
        c.issue +
        " before handover?</div>" +
        btn("schedule", "Plan a follow-up"),
    );
    action("schedule", () => run(["plan", { prompt: prompts[2] }]));
    return;
  }
  if (stage === 1) {
    const returning = s.portal?.confirmed && !s.session;
    const kind = returning ? "login" : "verification";
    const pending = s.mail.find((m) => m.kind === kind && (m.expires ?? s.portal?.expires) > Date.now());
    if (pending) {
      card(
        "Demo inbox · 1 new message",
        esc(pending.subject),
        "This link is valid for 15 minutes and works once for this client.",
        '<div class="box">From  ' +
          esc(pending.from) +
          "\nTo       " +
          esc(pending.to) +
          "\nClient  " +
          c.name +
          "</div>" +
          btn("verify", returning ? "Confirm sign-in" : "Verify portal account"),
      );
      action("verify", () => {
        if ((pending.expires ?? s.portal?.expires) <= Date.now()) {
          render();
          $("status").textContent = "This link expired. Request a new link below.";
          return;
        }
        run([returning ? "confirm-login" : "verify", { token: pending.token }]);
      });
      return;
    }
    const profile = s.session;
    const operation = profile ? "profile" : returning ? "login" : "register";
    card(
      "Partner portal · Demo form",
      profile ? "Save the verified profile" : returning ? "Welcome back" : "Register a partner account",
      profile
        ? "Account " +
            esc(s.reference) +
            " is verified. Save the project and prepare a draft for " +
            c.contact +
            "."
        : returning
          ? "Request a fresh sign-in link for your existing account."
          : "The agent will register your manager address, check the demo inbox and pause for verification.",
      '<form class="box" id="partner"><label>Manager email<input readonly name="email" value="manager@desk.example"></label><label>Project<input readonly name="project" value="' +
        esc(c.project) +
        '"></label></form>' +
        btn(
          "approve",
          profile ? "Save profile and draft email" : returning ? "Send sign-in link" : "Approve registration",
        ),
    );
    $("partner").onsubmit = (e) => {
      e.preventDefault();
      if (db.client !== id || db.accounts[id] !== s) return;
      run([operation], ...(profile ? [["draft"]] : []));
    };
    action("approve", () => $("partner").requestSubmit());
    return;
  }
  if (stage === 2) {
    card(
      "Review before sending · Version " + esc(draft.v),
      esc(draft.subject),
      "From manager@desk.example → " + esc(draft.to),
      '<label>Message<textarea id="body" rows="7" aria-describedby="draftNote" maxlength="4000">' +
        esc(draft.body) +
        '</textarea></label><p id="draftNote" role="status"></p><div class="actions">' +
        btn("deliver", "Approve demo send") +
        btn("save", "Save revision", true) +
        "</div>",
    );
    const dirty = () => {
      $("deliver").disabled = $("body").value !== draft.body;
      $("save").disabled = !$("deliver").disabled || !$("body").value.trim();
      $("draftNote").textContent = !$("body").value.trim()
        ? "Enter a message to save it."
        : $("deliver").disabled
          ? "Unsaved changes. Save this revision before approving delivery."
          : "Review the message and recipient before approving.";
    };
    $("body").oninput = dirty;
    dirty();
    action("save", () => run(["edit", { v: draft.v, body: $("body").value }]));
    action("deliver", () => {
      if (!unsaved()) run(["send", { v: draft.v }]);
    });
    return;
  }
  if (stage === 3) {
    const retry = s.slackFailed;
    card(
      "Internal handoff",
      retry ? "Slack update interrupted" : "Email delivered once",
      retry
        ? "Demo outage. The email, Notion note and GitHub update already have receipts."
        : "Check the recipient inbox below. Approve these simulated team updates together.",
      (retry
        ? '<div class="box warn">Pending · Slack ' + c.channel + "</div>"
        : '<div class="box">Notion   ·   Add ' +
          esc(s.reference) +
          " to " +
          c.project +
          "\nGitHub  ·   Add a handoff note to " +
          c.issue +
          "\nSlack     ·   Post to " +
          c.channel +
          "</div>") + btn("sync", retry ? "Retry Slack only" : "Approve team updates"),
    );
    action("sync", () => run(["sync"]));
    return;
  }
  if (!s.booking) {
    const times = available(db);
    card(
      "Demo calendar",
      "Choose a 30-minute follow-up",
      "These weekday times are free across both clients. No invitations will be sent.",
      '<div class="actions">' + times.map((t, i) => btn("time" + i, date(t))).join("") + "</div>",
    );
    times.forEach((slot, i) => action("time" + i, () => run(["book", { slot }])));
    return;
  }
  card(
    "Follow-up reserved",
    s.intent === "onboard" ? "Onboarding complete" : "Calendar updated",
    date(s.booking) + " · " + c.name,
    (s.intent === "onboard"
      ? '<p class="ok">1 demo delivery · ' + s.receipts.length + " receipts · Team updates complete</p>"
      : "") +
      '<div class="box">' +
      esc(brief(c, s)) +
      "</div>" +
      '<div class="actions">' +
      btn("brief", "Prepare call brief") +
      btn("openExport", "Review handoff", true) +
      "</div>",
  );
  action("openExport", () => {
    const panel = $("exports").querySelector("details");
    panel.open = true;
    panel.querySelector("summary").focus();
    panel.scrollIntoView({ block: "nearest" });
  });
  action("brief", () => run(["plan", { prompt: prompts[1] }]));
}
function planner(c, s) {
  $("progress").innerHTML = "";
  if (s.intent) $("progress").innerHTML = btn("resume", "Resume current task", true);
  action("resume", render);
  card(
    "New request",
    "What should I handle for " + c.name + "?",
    "Start with onboarding to see a draft, a failed Slack update and a safe retry. You can also choose a shorter task.",
    "<nav>" +
      ["Onboarding", "Call brief", "Follow-up"].map((x, i) => btn("preset" + i, x, true)).join("") +
      '</nav><label><textarea aria-label="Request" rows="3" maxlength="600" id="prompt">' +
      esc(s.request || prompts[0].replace("CLIENT", c.name)) +
      "</textarea></label>" +
      btn("plan", "Build plan →") +
      '<p class="tip">Fictional data only · Ctrl or ⌘ + Enter to start</p>',
  );
  prompts.forEach((p, i) =>
    action("preset" + i, () => {
      $("prompt").value = p.replace("CLIENT", c.name);
    }),
  );
  action("plan", () => run(["plan", { prompt: $("prompt").value }]));
  $("prompt").onkeydown = (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      $("plan").click();
    }
  };
  $("prompt").setAttribute("aria-keyshortcuts", "Control+Enter Meta+Enter");
}
render();
