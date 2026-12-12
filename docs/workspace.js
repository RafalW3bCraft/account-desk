import { initial, act, slots, clients } from "./agent.js?v=4";

export function empty() {
  return { client: "acme", accounts: { acme: initial(), north: initial() } };
}
export const occupied = (db) =>
  Object.values(db.accounts)
    .map((s) => s.booking)
    .filter(Boolean);
export const available = (db) => slots(new Date(), occupied(db));

// Commit the whole action group together. A failed step leaves the previous view intact.
export function transition(db, steps) {
  const candidate = structuredClone(db);
  const id = candidate.client;
  if (!Object.hasOwn(clients, id)) throw Error("Unknown client");
  for (const [action, data] of steps) {
    const state = candidate.accounts[id];
    if (action === "book" && state.booking && state.booking !== data.slot)
      throw Error("Follow-up already booked.");
    act(state, id, action, data, occupied(candidate));
  }
  return candidate;
}

// Session storage can be unavailable, corrupted or left over from an older build.
export function restore(raw) {
  if (!raw) return empty();
  const db = JSON.parse(raw);
  const valid =
    Object.hasOwn(clients, db?.client) &&
    Object.keys(clients).every((id) => {
      const s = db.accounts?.[id];
      return (
        s &&
        ["activity", "receipts", "mail"].every(
          (name) => Array.isArray(s[name]) && s[name].every((x) => x && typeof x === "object"),
        ) &&
        s.activity.every((x) => typeof x.time === "string") &&
        (!s.draft ||
          (s.draft.to === clients[id].email &&
            Number.isSafeInteger(s.draft.v) &&
            typeof s.draft.body === "string" &&
            (!s.draft.sent || s.mail.some((m) => m.kind === "delivery" && m.id === s.draft.sent)))) &&
        (!s.booking || Number.isFinite(Date.parse(s.booking)))
      );
    });
  if (!valid) throw Error("Incompatible demo data");
  return db;
}

// Calculate the next step from receipts and current state, never from the prompt.
/** @returns {[number,string]} */
function nextStep(s) {
  const synced = s.receipts.some((r) => r.tool === "Slack");
  if (!s.intent) return [5, "Start a request"];
  if (s.portal?.confirmed && !s.session) return [1, "Sign back in"];
  if (s.slackFailed && !synced) return [0, "Retry Slack only"];
  if (s.draft && !s.draft.sent) return [1, "Review the email"];
  if (s.draft?.sent && !synced) return [1, "Approve team updates"];
  if (s.portal && !s.portal.confirmed)
    return [1, s.portal.expires > Date.now() ? "Verify access" : "Renew expired link"];
  if (s.portal?.confirmed && !s.draft) return [2, "Save profile and draft"];
  if (synced && s.booking) return [6, "Onboarding complete"];
  if (synced) return [2, "Book a follow-up"];
  if (s.intent === "brief") return [3, "Call brief ready"];
  if (s.intent === "followup") return s.booking ? [6, "Follow-up booked"] : [2, "Book a follow-up"];
  return [2, "Approve registration"];
}

export function overview(db) {
  return Object.keys(clients)
    .map((id) => {
      const [priority, label] = nextStep(db.accounts[id]);
      return { id, priority, label, name: clients[id].name };
    })
    .sort((a, b) => a.priority - b.priority);
}

// Exports deliberately omit drafts, mailbox contents, user input and tokens.
export function handoff(db) {
  const c = clients[db.client],
    s = db.accounts[db.client];
  const [, label] = nextStep(s);
  const confirmed = ["Portal", "Mail", "Notion", "GitHub", "Slack", "Calendar"].filter((tool) =>
    s.receipts.some((r) => r.tool === tool),
  );
  return [
    "Account Desk | Fictional client summary",
    c.name + " / " + c.project,
    "Status — " + label,
    "Commitment — " + c.note,
    "Open issue — " + c.issue + " " + c.issueTitle,
    "Team update — " + c.update,
    "Confirmed steps — " + (confirmed.join(", ") || "None yet"),
    "Follow-up — " + (s.booking ? new Date(s.booking).toISOString() : "Not booked"),
  ].join("\n");
}

export function calendarFile(db) {
  const s = db.accounts[db.client],
    c = clients[db.client];
  if (!s.booking) throw Error("Book a follow-up first.");
  const r = s.receipts.find((item) => item.tool === "Calendar");
  if (
    !r ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(r.id) ||
    !Number.isFinite(Date.parse(r.time)) ||
    !Number.isFinite(Date.parse(s.booking))
  )
    throw Error("Calendar receipt unavailable. Check the booking.");
  const stamp = (value) =>
    new Date(value)
      .toISOString()
      .replace(/[-:]/g, "")
      .replace(/\.\d{3}Z$/, "Z");
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Account Desk//Demo//EN",
    "BEGIN:VEVENT",
    "UID:" + r.id + "@account-desk.example",
    "DTSTAMP:" + stamp(r.time),
    "DTSTART:" + stamp(s.booking),
    "DTEND:" + stamp(Date.parse(s.booking) + 1800000),
    "SUMMARY:Demo - " + c.name + " follow-up",
    "CLASS:PRIVATE",
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");
}
