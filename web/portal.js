const client = new URLSearchParams(location.search).get("client") || "acme";
let desk, job;
const form = document.querySelector("form"),
  summary = document.querySelector("#summary"),
  button = document.querySelector("#submit");
button.disabled = true;
async function refresh() {
  const r = await fetch("/api/state?client=" + encodeURIComponent(client));
  desk = await r.json();
  if (!r.ok) throw Error(desk.error);
  document.querySelector("#name").textContent = desk.client.name;
  const s = desk.state;
  job = s.portal?.confirmed
    ? s.session
      ? s.portal.profile
        ? "signout"
        : "profile"
      : "login"
    : s.portal?.expires > Date.now()
      ? "waiting"
      : "register";
  summary.textContent =
    job === "login"
      ? "Returning partner · sign in with your demo mailbox."
      : s.portal?.profile
        ? "Saved profile · " + s.portal.profile + " · " + s.reference
        : job === "profile"
          ? "Signed in · " + s.reference
          : job === "waiting"
            ? "Registration received. Confirm the email in your demo inbox."
            : "Register a partner account with your demo mailbox.";
  form.hidden = job === "waiting";
  button.textContent =
    { profile: "Save profile", login: "Send sign-in link", signout: "Sign out", register: "Register" }[job] ||
    "Waiting";
}
form.onsubmit = async (e) => {
  e.preventDefault();
  if (button.disabled || !desk) return;
  button.disabled = true;
  try {
    const intended = job,
      revision = desk.revision;
    await refresh();
    if (job !== intended || revision !== desk.revision)
      throw Error("Portal changed. Review the refreshed action before proceeding.");
    if (job === "waiting") return;
    const r = await fetch("/api/action?client=" + encodeURIComponent(client), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: job, revision: desk.revision }),
    });
    const v = await r.json();
    if (!r.ok) throw Error(v.error);
    await refresh();
    parent.postMessage({ type: "desk-portal-updated", client }, location.origin);
  } catch (err) {
    summary.textContent = err.message;
  } finally {
    button.disabled = false;
  }
};
refresh()
  .then(() => {
    button.disabled = false;
    if (parent !== window)
      parent.postMessage(
        { type: "desk-portal-ready", job, client, revision: desk.revision },
        location.origin,
      );
  })
  .catch((err) => (summary.textContent = err.message));
