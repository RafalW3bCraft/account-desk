const $ = (id) => document.getElementById(id);
const put = (id, text) => {
  $(id).textContent = text;
};
let config,
  pending,
  busy = false,
  audioUrl;
$("client").value = location.hash === "#north" ? "north" : "acme";
const client = () => $("client").value;
function hidePreview() {
  pending = null;
  $("review").hidden = true;
  put("preview", "");
}
function hideResult() {
  $("result").hidden = true;
  put("output", "");
  if (audioUrl) URL.revokeObjectURL(audioUrl);
  audioUrl = null;
}
function message(who, text) {
  const block = document.createElement("div");
  block.textContent = who + " · " + text;
  $("chat").append(block);
  while ($("chat").childElementCount > 8) $("chat").firstChild.remove();
}
async function post(data) {
  const response = await fetch("/api/assistant?client=" + client(), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(60000),
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || "Could not confirm the request.");
  return result;
}
async function run(fn) {
  if (busy) return;
  busy = true;
  put("notice", "");
  const fields = document.querySelectorAll("button,select,input,textarea");
  fields.forEach((el) => (el.disabled = true));
  try {
    await fn();
  } catch (e) {
    put(
      "notice",
      e.name === "TimeoutError" ? "Request timed out. Check the destination before repeating." : e.message,
    );
    $("notice").focus();
  } finally {
    fields.forEach((el) => (el.disabled = false));
    busy = false;
  }
}
function schema() {
  const tool = config.tools.find((t) => t.name === $("tool").value);
  put("schema", tool ? JSON.stringify(tool.schema, null, 2) : "Discover tools to inspect their inputs.");
}
function status(info) {
  config = info;
  $("home").href = "/#" + client();
  put("mode", info.nim ? "NVIDIA NIM · " + info.model : "Offline planner");
  put(
    "privacy",
    info.nim
      ? "Requests, recent chat and the selected client’s sample brief go to NVIDIA. Never put credentials in chat."
      : "Local commands work without a key. Open Connections to enable NVIDIA NIM. Use sample information only.",
  );
  put(
    "services",
    ["NVIDIA NIM", "Google", "ElevenLabs", "Runway"]
      .filter((_, i) => info[["nim", "google", "voice", "runway"][i]])
      .join(", ") || "No API keys configured. The sample MCP server is available.",
  );
  $("model").value = info.model;
  $("custom").disabled = !info.remote;
  $("mcp").value = info.mcp;
  put(
    "endpoint",
    info.mcp === "custom"
      ? info.remote
      : "Read-only sample server on this computer. Select a tool to use the current client.",
  );
  put(
    "portal",
    info.portal.login || info.portal.register
      ? "Configured sites open only after review. Unconfigured actions open the included demo portal."
      : "Uses the included fictional partner portal. Its form follows the current account state.",
  );
  $("tool").replaceChildren(...info.tools.map((t) => new Option(t.name, t.name)));
  schema();
}
function showProposal(p) {
  hideResult();
  hidePreview();
  if (p.reply) message("Assistant", p.reply);
  if (p.action === "none") return;
  pending = p;
  put("title", p.title);
  put(
    "preview",
    [
      p.client,
      p.target,
      p.subject,
      p.slot,
      p.url,
      p.tool,
      p.args ? JSON.stringify(p.args, null, 2) : null,
      p.text,
    ]
      .filter(Boolean)
      .join("\n"),
  );
  put(
    "approve",
    p.demoAction ? "Approve demo form" : p.url ? "Approve and open browser" : "Approve this step",
  );
  $("review").hidden = false;
  $("title").focus();
}
function params() {
  const tool = $("tool").value;
  if (!tool) return {};
  let args;
  try {
    args = JSON.parse($("args").value);
  } catch {
    throw Error("Enter valid JSON for MCP arguments.");
  }
  return { tool, args };
}
$("ask").onsubmit = (e) => {
  e.preventDefault();
  run(async () => {
    const text = $("request").value.trim();
    if (!text) return;
    hidePreview();
    const p = await post({ op: "chat", message: text, ...params() });
    message("You", text);
    $("request").value = "";
    showProposal(p);
  });
};
$("settings").onsubmit = (e) => {
  e.preventDefault();
  run(async () => {
    hidePreview();
    hideResult();
    put("chat", "");
    const data = { op: "setup" };
    for (const id of ["nim", "model", "google", "voiceKey", "voiceId", "runway", "mcpToken", "mcp"]) {
      data[id] = $(id).value.trim();
      if ($(id).type === "password") $(id).value = "";
    }
    status(await post(data));
    $("setup").open = false;
    message(
      "Settings",
      "Stored in local server memory. A configured key is verified only when a provider confirms a request.",
    );
  });
};
$("clear").onclick = () =>
  run(async () => {
    hidePreview();
    hideResult();
    put("chat", "");
    $("settings").reset();
    $("request").value = "";
    $("content").value = "";
    $("args").value = "{}";
    status(await post({ op: "disconnect" }));
    message("Settings", "Disconnected. Revoke issued tokens with the provider if needed.");
  });
$("client").onchange = () =>
  run(async () => {
    hidePreview();
    hideResult();
    put("chat", "");
    $("content").value = "";
    $("request").value = "";
    $("args").value = "{}";
    status(await post({ op: "status" }));
  });
$("discover").onclick = () =>
  run(async () => {
    hidePreview();
    status(await post({ op: "discover" }));
    message("MCP", config.tools.length + " approved tools discovered.");
  });
$("tool").onchange = () => {
  hidePreview();
  schema();
};
for (const id of ["request", "content", "args", "settings"]) $(id).addEventListener("input", hidePreview);
document.querySelectorAll("[data-action]").forEach(
  (button) =>
    (button.onclick = () =>
      run(async () => {
        hidePreview();
        const action = button.dataset.action;
        showProposal(
          await post({
            op: "propose",
            action,
            text: $("content").value,
            ...(action === "mcp" ? params() : {}),
          }),
        );
      })),
);
$("cancel").onclick = () =>
  run(async () => {
    const id = pending?.id;
    hidePreview();
    await post({ op: "cancel", id });
    message("Assistant", "Proposal cancelled.");
  });
async function plan(action, revision) {
  const r = await fetch("/api/action?client=" + client(), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      action: "plan",
      revision,
      prompt: action === "followup" ? "Schedule a follow-up" : "Onboard a partner",
    }),
  });
  if (!r.ok) throw Error("The workspace changed. Review the task room.");
}
function portalForm(result) {
  const selected = client();
  const frame = document.createElement("iframe");
  frame.title = "Included demo partner portal";
  frame.src = result.url;
  const timer = setTimeout(stop, 12000);
  function stop() {
    clearTimeout(timer);
    window.removeEventListener("message", ready);
  }
  function ready(e) {
    if (
      e.source !== frame.contentWindow ||
      e.origin !== location.origin ||
      e.data?.type !== "desk-portal-ready"
    )
      return;
    stop();
    if (
      client() !== selected ||
      e.data.client !== selected ||
      e.data.job !== result.demoAction ||
      e.data.revision !== result.revision + 1
    ) {
      put("notice", "Portal changed. Review the current form in the task room.");
      return;
    }
    frame.contentDocument.querySelector("form").requestSubmit();
  }
  window.addEventListener("message", ready);
  $("output").append(frame);
  const inbox = document.createElement("a");
  inbox.href = "/#" + selected + "-mail";
  inbox.textContent = "Open demo mailbox";
  $("output").append(inbox);
}
$("approve").onclick = () =>
  run(async () => {
    const p = pending;
    if (!p) return;
    hidePreview();
    const tab = p.url && !p.demoAction ? window.open("about:blank", "_blank") : null;
    if (tab) tab.opener = null;
    try {
      const result = await post({ op: "approve", approved: true, id: p.id });
      if (result.plan) {
        await plan(result.plan, result.revision);
        location.assign("/#" + client());
        return;
      }
      if (result.demoAction) await plan("onboard", result.revision);
      hideResult();
      $("result").hidden = false;
      const text = document.createElement("pre");
      text.textContent = result.text;
      $("output").append(text);
      if (result.demoAction) portalForm(result);
      else if (result.url || result.output) {
        const link = document.createElement("a");
        link.href = result.url || result.output;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = result.url ? "Open approved destination" : "Open generated video";
        $("output").append(link);
        if (result.url && tab) tab.location.replace(result.url);
      }
      if (result.audio) {
        const bytes = Uint8Array.from(atob(result.audio), (x) => x.charCodeAt(0));
        const player = document.createElement("audio");
        player.controls = true;
        audioUrl = URL.createObjectURL(new Blob([bytes], { type: "audio/mpeg" }));
        player.src = audioUrl;
        $("output").append(player);
      }
      $("resultTitle").focus();
    } catch (e) {
      tab?.close();
      throw e;
    }
  });
run(async () => status(await post({ op: "status" })));
