// Bounded owner-scoped audit trail. Callers must never pass credentials,
// message bodies, prompts or provider payloads in the detail field.
const auditOutcomes = new Set(["success", "failure", "denied", "held"]);
const clean = (value, max) => typeof value === "string" ? value.replace(/[\x00-\x1f]/g, " ").slice(0, max) : "";
export async function recordAudit(db, owner, action, outcome, subject = "", detail = "", now = Date.now()) {
  if (!auditOutcomes.has(outcome)) return;
  const id = crypto.randomUUID();
  const q = (sql, ...args) => db.prepare(sql).bind(...args);
  await q("INSERT INTO audit_events(owner,id,action,subject,outcome,detail,created) VALUES(?,?,?,?,?,?,?)",
    owner, id, clean(action, 80) || "unknown", clean(subject, 120), outcome, clean(detail, 300), now).run();
  // Retention: keep the most recent 500 events per owner.
  await q("DELETE FROM audit_events WHERE owner=? AND id NOT IN (SELECT id FROM audit_events WHERE owner=? ORDER BY created DESC, id DESC LIMIT 500)", owner, owner).run();
}
export async function auditAPI(db, owner, data, now = Date.now()) {
  const op = typeof data.op === "string" ? data.op.slice("audit:".length) : "";
  if (op !== "list" || Object.keys(data).some((key) => key !== "op" && key !== "before" && key !== "limit"))
    return { status: 422, error: "Invalid audit operation or fields." };
  const limit = Number.isSafeInteger(data.limit) ? Math.min(Math.max(data.limit, 1), 100) : 50;
  const q = (sql, ...args) => db.prepare(sql).bind(...args);
  let before = "";
  const args = [owner];
  if (data.before) {
    if (!Number.isSafeInteger(data.before.created) || typeof data.before.id !== "string" || data.before.id.length > 64)
      return { status: 422, error: "Invalid audit cursor." };
    before = " AND (created,id)<(?,?)";
    args.push(data.before.created, data.before.id);
  }
  const rows = (await q("SELECT id,action,subject,outcome,detail,created FROM audit_events WHERE owner=?" + before + " ORDER BY created DESC,id DESC LIMIT ?", ...args, limit + 1).all()).results;
  return { events: rows.slice(0, limit), hasMore: rows.length > limit };
}
