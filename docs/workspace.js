import { initial, act, slots, clients } from "./agent.js";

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
