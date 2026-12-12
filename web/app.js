const $ = (s) => document.querySelector(s),
  E = (x) =>
    String(x ?? "").replace(
      /[&<>"']/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
    );
const labels = { room: "Task room", mail: "Mailbox", log: "Activity", connections: "Connections" };
let audioURL = null;
let client = /^#north(?:-mail)?$/.test(location.hash) ? "north" : "acme",
  view = /^#(north|acme)-mail$/.test(location.hash) ? "mail" : "room",
  desk,
  serial = 0,
  locked = false,
  liveResult = "";
const feedback = (t) => ($("#feedback").textContent = t);
const btn = (label, action, primary = false) =>
  '<button data-act="' + action + '" class="' + (primary ? "primary" : "") + '">' + label + "</button>";
async function request(path, data, selected = client) {
  const options = data
    ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) }
    : {};
  let r;
  try {
    r = await fetch("/api/" + path + "?client=" + encodeURIComponent(selected), {
      ...options,
      signal: AbortSignal.timeout(30000),
    });
  } catch {
    throw Error(
      data
        ? "Could not confirm this action. Check the latest state before retrying."
        : "Cannot reach the workspace. Check your connection.",
    );
  }
  const j = await r.json().catch(() => null);
  if (!r.ok || !j) throw Error(j?.error || "The workspace returned an unexpected reply. Reload and review.");
  return j;
}
function releaseAudio() {
  if (audioURL) URL.revokeObjectURL(audioURL);
  audioURL = null;
}
function dirty() {
  const field = $("#body");
  return field && field.value !== desk?.state.draft?.body;
}
function mayLeave() {
  return !dirty() || confirm("Discard your unsaved message edits? Select Cancel to continue editing.");
}
window.addEventListener("beforeunload", (e) => {
  if (dirty()) {
    e.preventDefault();
    e.returnValue = true;
  }
});
async function refresh() {
  const gen = ++serial,
    selected = client;
  try {
    const value = await request("state", null, selected);
    if (gen !== serial || selected !== client) return;
    desk = value;
    render();
  } catch (e) {
    if (gen !== serial || selected !== client) return;
    desk = null;
    feedback(e.message);
    $("#page").innerHTML = btn("Reload workspace", "reload", true);
  }
}
function clearWorkspace() {
  desk = null;
  liveResult = "";
  releaseAudio();
  for (const id of ["clienttag", "project", "accounts"]) $("#" + id).textContent = "";
  $("#page").textContent = "Opening account…";
}
function updateDraftButtons() {
  if (!$("#body")) return;
  const changed = dirty(),
    empty = !$("#body").value.trim();
  $('[data-act="send"]').disabled = Boolean(changed || empty);
  $('[data-act="edit"]').disabled = Boolean(!changed || empty);
  $("#draftNote").textContent = empty
    ? "Enter a message to save it."
    : changed
      ? "Unsaved edits. Save a revision before approving."
      : "Review version " + desk.state.draft.v + " before approving delivery.";
}
function sourceCards() {
  return desk.sources
    .map(
      (x) =>
        '<div class="source"><small>' +
        E(x.tool) +
        " · sample</small><h3>" +
        E(x.title) +
        "</h3><p>" +
        E(x.text) +
        "</p></div>",
    )
    .join("");
}
function fields() {
  const s = desk.state,
    d = s.draft;
  if (!d) return "<p>Complete the portal profile to prepare an email.</p>";
  return (
    '<p class="hint">Demo sender · manager@desk.example</p><p><b>To</b> ' +
    E(d.to) +
    "</p><p><b>Subject</b> " +
    E(d.subject) +
    "</p>" +
    (d.sent
      ? "<pre>" + E(d.body) + '</pre><span class="pill">Delivered to demo inbox</span>'
      : '<label for="body">Message</label><textarea id="body" aria-describedby="draftNote" maxlength="4000">' +
        E(d.body) +
        '</textarea><p id="draftNote" role="status" class="hint"></p><div class="actions">' +
        btn("Save edits", "edit") +
        btn("Approve &amp; deliver demo email", "send", true) +
        "</div>")
  );
}
function calendar() {
  const s = desk.state;
  return (
    '<div class="card"><h2>Follow-up</h2>' +
    (s.booking
      ? "<p>Booked in demo calendar · " + E(new Date(s.booking).toUTCString()) + "</p>"
      : '<label for="slot">30-minute time slot · UTC</label><select id="slot">' +
        desk.slots
          .map((d) => '<option value="' + E(d) + '">' + E(new Date(d).toUTCString()) + "</option>")
          .join("") +
        '</select><div class="actions">' +
        btn("Book demo follow-up", "book") +
        "</div>") +
    "</div>"
  );
}
function room() {
  const s = desk.state,
    c = desk.client;
  const ask =
    '<div class="command"><form id="ask"><label for="prompt">What should we work on?</label><div class="row"><input id="prompt" required maxlength="600" value="' +
    E(s.request || "Onboard " + c.name + " and prepare a follow-up email") +
    '"><button class="primary">Build plan</button></div></form><small>Try onboarding, a call brief, or a calendar follow-up.</small></div>';
  let task =
    '<div class="card"><h2>Onboarding workspace</h2><p>Build a plan to register a portal account, verify its inbox message, and review a client update.</p></div>';
  if (s.intent === "brief") task = '<div class="card"><h2>Call brief</h2><p>' + E(desk.brief) + "</p></div>";
  if (s.intent === "followup") task = calendar();
  if (s.intent === "onboard") {
    const synced = s.receipts.some((r) => r.tool === "Slack");
    const steps = [
      ["Register a partner account", !!s.portal],
      ["Confirm access and save profile", !!s.portal?.profile],
      ["Review and deliver email", !!s.draft?.sent],
      ["Update team records", synced],
    ];
    let next = "";
    if (!s.portal || (!s.portal.confirmed && s.portal.expires <= Date.now()))
      next = btn("Authorize portal registration", "browser", true);
    else if (!s.portal.confirmed) next = btn("Open verification email", "mail", true);
    else if (!s.session)
      next = s.mail.some((m) => m.kind === "login" && m.expires > Date.now())
        ? btn("Open sign-in email", "mail", true)
        : btn("Send sign-in link", "browser", true);
    else if (!s.portal.profile) next = btn("Save profile in portal", "browser", true);
    else if (!s.draft) next = btn("Prepare email draft", "draft", true);
    else if (!s.draft.sent) next = btn("Review email draft", "mail", true);
    else if (!synced) next = btn(s.slackFailed ? "Retry Slack only" : "Sync team records", "sync", true);
    else next = '<span class="pill">Onboarding complete</span>';
    task =
      '<div class="card"><h2>Onboarding plan</h2><p class="hint">' +
      E(s.request) +
      '</p><ul class="steps">' +
      steps
        .map(
          ([t, done]) =>
            '<li><span class="dot ' +
            (done ? "done" : "") +
            '">' +
            (done ? "✓" : "") +
            "</span>" +
            t +
            "</li>",
        )
        .join("") +
      "</ul>" +
      next +
      (s.slackFailed && !synced
        ? '<p class="hint">Demo interruption: Slack is pending. The email, Notion and GitHub receipts are saved.</p>'
        : "") +
      '</div><div class="card"><h2>Browser session</h2><p class="hint">The agent operates this project-owned portal form.</p><iframe title="Partner portal" src="/portal?client=' +
      client +
      '"></iframe></div>' +
      (s.draft?.sent ? calendar() : "");
  }
  return (
    ask +
    '<div class="cols"><div>' +
    task +
    '</div><div class="card"><h2>Account evidence</h2>' +
    sourceCards() +
    "</div></div>"
  );
}
function mailbox() {
  const s = desk.state;
  return (
    '<div class="card"><h2>Account inbox</h2><div class="source"><small>Client request · sample</small><h3>' +
    E(desk.client.contact) +
    "</h3><p>Please set up our partner portal and let me know which delivery item remains open.</p></div>" +
    s.mail
      .map(
        (m) =>
          '<div class="source"><small>' +
          E(m.to) +
          "</small><h3>" +
          E(m.subject) +
          "</h3>" +
          (m.kind === "login"
            ? btn("Confirm returning sign-in", "confirm-login", true)
            : m.kind === "verification"
              ? btn("Confirm portal access", "verify", true)
              : "<pre>" + E(m.body) + "</pre>") +
          "</div>",
      )
      .join("") +
    '</div><div class="card"><h2>Follow-up draft</h2>' +
    fields() +
    '</div><div class="actions">' +
    btn("Return to task room", "room") +
    "</div>"
  );
}
function providerStatus() {
  const counts = desk.providerStatus;
  if (!counts || !(counts.complete + counts.unknown + counts.pending)) return "";
  const open = counts.pending + counts.unknown;
  const help = open
    ? "Check the destination before repeating an update. Account Desk blocks automatic replay when the result is uncertain."
    : "All recorded writes have receipts.";
  return (
    '<div class="card"><h2>Connected account writes</h2><p>' +
    E(counts.complete) +
    " confirmed · " +
    E(counts.pending) +
    " pending · " +
    E(counts.unknown) +
    ' unconfirmed</p><p class="hint">' +
    help +
    "</p>" +
    btn("Refresh activity", "refresh-log") +
    "</div>"
  );
}
function activity() {
  const s = desk.state;
  return (
    providerStatus() +
    '<div class="cols"><div class="card"><h2>Run history</h2>' +
    s.activity
      .map(
        (r) =>
          '<div class="rece"><p>' +
          E(r.event) +
          "</p><small>" +
          E(new Date(r.time).toLocaleTimeString()) +
          "</small></div>",
      )
      .join("") +
    (s.activity.length ? "" : "<p>No actions yet.</p>") +
    '</div><div class="card"><h2>Receipts · ' +
    s.receipts.length +
    "</h2>" +
    s.receipts
      .map(
        (r) =>
          '<div class="rece"><b>' +
          E(r.tool) +
          "</b><p>" +
          E(r.detail) +
          "</p><small>" +
          E(r.id.slice(0, 8)) +
          "</small></div>",
      )
      .join("") +
    "</div></div>"
  );
}
function extras() {
  const f = desk.local || {};
  if (!f.slack && !f.notion && !f.voice) return "";
  let actions = "";
  if (f.slack)
    actions += btn("Read Slack channel", "slack-read") + btn("Post brief to " + E(f.channel), "slack-post");
  if (f.notion)
    actions += btn("Read Notion page", "notion-read") + btn("Append brief to " + E(f.page), "notion-append");
  if (f.voice)
    actions += btn("Generate ElevenLabs briefing with " + E(f.voiceId) + " (uses credits)", "voice-generate");
  return (
    '<div class="card"><h2>Local provider actions</h2><p>' +
    E(desk.brief) +
    '</p><div class="actions">' +
    actions +
    '</div><div id="provider-result" role="status"></div></div>'
  );
}
function connections() {
  const s = desk.state;
  if (!desk.hosted)
    return (
      extras() +
      '<div class="card"><h2>Demo connections</h2><p>Use the task room to test the portal, inbox and calendar with fictional data. Gmail, Google Calendar and GitHub require the hosted workspace.</p>' +
      btn("Open task room", "room") +
      "</div>"
    );
  return (
    extras() +
    '<div class="card"><h2>Connected apps</h2><p>These actions use your connected account in the hosted workspace. The onboarding exercise uses fictional data.</p><div class="source"><h3>GitHub issue</h3><label for="repo">Repository</label><input id="repo" placeholder="owner/repository"><label for="issue">Issue number</label><input id="issue" type="number" min="1" value="1"><div class="actions">' +
    btn("Read issue", "issue") +
    '</div></div><div class="source"><h3>Gmail</h3><p>Search your inbox for up to three messages with “Account Desk demo” in the subject.</p><div class="actions">' +
    btn("Find demo mail", "inbox") +
    "</div>" +
    (s.draft
      ? "<p><b>To:</b> your connected Gmail address (self-test)</p><p><b>Subject:</b> Account Desk demo · " +
        E(s.draft.subject) +
        "</p><pre>" +
        E(s.draft.body) +
        '</pre><div class="actions">' +
        btn("Create Gmail self-test draft", "live-draft") +
        btn("Send this email to myself", "live-send") +
        "</div>"
      : "<p>Prepare a demo draft to enable Gmail draft and send.</p>") +
    '</div><div class="source"><h3>Google Calendar</h3>' +
    (s.booking
      ? "<p>Private, 30 minutes on your primary calendar · " +
        E(new Date(s.booking).toUTCString()) +
        " · no guests.</p>" +
        btn("Add this follow-up to Google Calendar", "calendar-live")
      : "<p>Book a demo follow-up first to review its exact time.</p>") +
    '</div><div id="live" role="status">' +
    E(liveResult) +
    '</div></div><div class="card"><h2>Demo integrations</h2><p>Portal, mailbox, calendar, Notion, GitHub and Slack receipts are scoped to the selected client. Enable optional local connections to use Slack, Notion, and ElevenLabs with your test accounts.</p></div>'
  );
}
function render() {
  if (!desk) return;
  releaseAudio();
  if (["127.0.0.1", "localhost"].includes(location.hostname)) {
    let link = $("#assistantLink");
    if (!link) {
      link = document.createElement("a");
      link.id = "assistantLink";
      link.textContent = "AI assistant";
      link.className = "assistantLink";
      $("header").append(link);
    }
    link.href = "/assistant#" + client;
    link.onclick = () => mayLeave();
  }
  $("#crumb").textContent = labels[view];
  $("#title").textContent = labels[view];
  $("#clienttag").textContent = desk.client.name;
  $("#project").textContent = desk.client.project;
  $("#accounts").innerHTML = [
    ["acme", "AS", "Acme Studio"],
    ["north", "NL", "Northline"],
  ]
    .map(
      ([id, initial, name]) =>
        '<button data-client="' +
        id +
        '" aria-current="' +
        (id === client) +
        '"><span class="monogram ' +
        (id === "north" ? "mint" : "") +
        '">' +
        initial +
        "</span>" +
        name +
        "</button>",
    )
    .join("");
  document
    .querySelectorAll("[data-view]")
    .forEach((n) => n.setAttribute("aria-current", n.dataset.view === view));
  $("#page").innerHTML = { room, mail: mailbox, log: activity, connections }[view]();
  updateDraftButtons();
  if ($("#body")) $("#body").oninput = updateDraftButtons;
}
async function run(action, extra = {}) {
  if (locked || !desk) return;
  if (["room", "mail"].includes(action) && !mayLeave()) return;
  locked = true;
  feedback("");
  $("#page").setAttribute("aria-busy", "true");
  const selected = client;
  try {
    if (action === "room" || action === "mail") {
      view = action;
      render();
      return;
    }
    if (action === "refresh-log") {
      await refresh();
      return;
    }
    if (action === "browser") {
      const frame = $("iframe");
      const form = frame?.contentDocument?.querySelector("form");
      const expected = !desk.state.portal?.confirmed
        ? "Register"
        : !desk.state.session
          ? "Send sign-in link"
          : "Save profile";
      if (
        !form ||
        form.hidden ||
        form.querySelector("button")?.disabled ||
        expected !== form.querySelector("button")?.textContent
      )
        throw Error("Portal state changed or is loading. Refresh and review the portal before continuing.");
      form.requestSubmit();
      return;
    }
    if (["slack-read", "slack-post", "notion-read", "notion-append", "voice-generate"].includes(action)) {
      const destination = action.startsWith("slack")
        ? desk.local.channel
        : action.startsWith("notion")
          ? desk.local.page
          : desk.local.voiceId;
      const r = await request(
        "live",
        { action, revision: desk.revision, approved: true, reviewed: desk.brief, destination },
        selected,
      );
      if (client !== selected) return;
      const out = $("#provider-result");
      out.textContent = r.text || "Receipt " + r.id;
      if (r.audio) {
        const bytes = Uint8Array.from(atob(r.audio), (c) => c.charCodeAt(0)),
          player = document.createElement("audio");
        player.controls = true;
        releaseAudio();
        audioURL = URL.createObjectURL(new Blob([bytes], { type: "audio/mpeg" }));
        player.src = audioURL;
        out.append(player);
      }
      return;
    }
    if (
      action === "issue" ||
      action === "inbox" ||
      action === "calendar-live" ||
      action.startsWith("live-")
    ) {
      const payload = { action, revision: desk.revision, v: desk.state.draft?.v, approved: true };
      if (action === "calendar-live") payload.slot = desk.state.booking;
      if (action === "issue") {
        payload.repo = $("#repo").value.trim();
        payload.issue = Number($("#issue").value);
      }
      const value = await request("live", payload, selected);
      liveResult =
        action === "issue"
          ? [value.title, value.state, value.url].filter(Boolean).join(" · ")
          : action === "inbox"
            ? value.matches.map((r) => r.subject).join(" · ") || "No matching messages."
            : (action === "calendar-live" ? "Calendar receipt " : "Gmail receipt ") + value.id;
      if (selected === client) $("#live").textContent = liveResult;
      return;
    }
    if (action === "send" && $("#body")?.value !== desk.state.draft.body)
      throw Error("Save your edits before approving this version.");
    const d = { action, revision: desk.revision, ...extra };
    if (["edit", "send"].includes(action)) d.v = desk.state.draft.v;
    if (action === "edit") d.body = $("#body").value;
    if (action === "book") d.slot = $("#slot").value;
    if (action === "confirm-login") d.token = desk.state.mail.find((m) => m.kind === "login")?.token;
    if (action === "verify") d.token = desk.state.mail.find((m) => m.kind === "verification")?.token;
    await request("action", d, selected);
    if (selected === client) {
      if (["verify", "confirm-login"].includes(action)) view = "room";
      await refresh();
      if (desk)
        feedback(
          action === "edit" ? "Draft edits saved." : action === "send" ? "Delivered to the demo inbox." : "",
        );
    }
  } catch (e) {
    feedback(e.message);
    if (/workspace changed|another update|no longer available/i.test(e.message)) {
      if (dirty()) feedback("This draft changed elsewhere. Copy your unsaved text before reloading.");
      else await refresh();
    }
  } finally {
    locked = false;
    $("#page").removeAttribute("aria-busy");
  }
}
document.addEventListener("click", async (e) => {
  const b = e.target.closest("button");
  if (!b || locked) return;
  if (b.dataset.act === "reload") {
    location.reload();
    return;
  }
  if (!desk) return;
  if (b.dataset.client) {
    if (b.dataset.client === client || !mayLeave()) return;
    client = b.dataset.client;
    view = "room";
    feedback("");
    clearWorkspace();
    await refresh();
  } else if (b.dataset.view) {
    if (!mayLeave()) return;
    view = b.dataset.view;
    feedback("");
    if (view === "log") {
      locked = true;
      $("#page").textContent = "Checking receipts…";
      try {
        await refresh();
      } finally {
        locked = false;
      }
    } else render();
  } else if (b.dataset.act) await run(b.dataset.act);
});
document.addEventListener("submit", (e) => {
  if (e.target.id === "ask") {
    e.preventDefault();
    run("plan", { prompt: $("#prompt").value });
  }
});
window.addEventListener("message", (e) => {
  if (
    e.origin === location.origin &&
    e.source === $("iframe")?.contentWindow &&
    e.data?.client === client &&
    e.data?.type === "desk-portal-updated"
  )
    refresh();
});
refresh().catch((e) => feedback(e.message));
