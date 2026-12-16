// Optional saved conversation history. Temporary chats stay in the browser;
// nothing is stored here until the owner explicitly saves a transcript.
const conversationId = (value) => typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const cleanTitle = (value) => typeof value === "string" && value.trim().length > 0 && value.length <= 120 && !/[\x00-\x1f]/.test(value);
const cleanMessage = (item) =>
  item && typeof item === "object" && !Array.isArray(item) &&
  ["user", "assistant"].includes(item.role) &&
  typeof item.content === "string" && item.content.trim().length > 0 && item.content.length <= 12000 &&
  Object.keys(item).every((key) => ["role", "content"].includes(key));
const error = (status, message) => ({ status, error: message });

export async function conversationAPI(db, owner, data, now = Date.now()) {
  const op = typeof data.op === "string" ? data.op.slice("conversation:".length) : "";
  const allowed = {
    list: ["query"],
    get: ["id"],
    save: ["id", "title", "messages"],
    rename: ["id", "title"],
    delete: ["id"],
    clear: [],
  };
  if (!Object.hasOwn(allowed, op) || Object.keys(data).some((key) => key !== "op" && !allowed[op].includes(key)))
    return error(422, "Invalid conversation operation or fields.");
  const q = (sql, ...args) => db.prepare(sql).bind(...args);
  await q("DELETE FROM conversation_messages WHERE owner=? AND conversation_id IN (SELECT id FROM conversations WHERE owner=? AND updated<?)", owner, owner, now - 90 * 86400000).run();
  await q("DELETE FROM conversations WHERE owner=? AND updated<?", owner, now - 90 * 86400000).run();
  if (op === "list") {
    const query = typeof data.query === "string" ? data.query.trim().slice(0, 120) : "";
    let rows = (await q("SELECT id,title,message_count,created,updated FROM conversations WHERE owner=? ORDER BY updated DESC, id LIMIT 100", owner).all()).results;
    if (query) {
      const needle = query.toLowerCase();
      const ids = new Set(rows.filter((row) => row.title.toLowerCase().includes(needle)).map((row) => row.id));
      const matches = (await q("SELECT DISTINCT conversation_id FROM conversation_messages WHERE owner=? AND lower(content) LIKE ? ESCAPE '\\' LIMIT 100", owner, "%" + query.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_").toLowerCase() + "%").all()).results;
      for (const row of matches) ids.add(row.conversation_id);
      rows = rows.filter((row) => ids.has(row.id));
    }
    return { conversations: rows.map((row) => ({ id: row.id, title: row.title, messages: row.message_count, created: row.created, updated: row.updated })), query };
  }
  if (op === "clear") {
    await q("DELETE FROM conversation_messages WHERE owner=?", owner).run();
    const result = await q("DELETE FROM conversations WHERE owner=?", owner).run();
    return { cleared: result.meta.changes };
  }
  if (op === "save") {
    if (!cleanTitle(data.title)) return error(422, "Enter a conversation title of 1–120 characters.");
    if (!Array.isArray(data.messages) || data.messages.length < 1 || data.messages.length > 100 || !data.messages.every(cleanMessage))
      return error(422, "Save 1–100 user or assistant messages of up to 12,000 characters each.");
    if (data.id !== undefined && !conversationId(data.id)) return error(422, "Choose a valid conversation.");
    const title = data.title.trim();
    const messages = data.messages.map((item) => ({ role: item.role, content: item.content.trim() }));
    if (data.id) {
      const existing = await q("SELECT updated FROM conversations WHERE owner=? AND id=?", owner, data.id).first();
      if (!existing) return error(404, "Conversation not found.");
      const update = await q("UPDATE conversations SET title=?,message_count=-1,updated=? WHERE owner=? AND id=? AND updated=?", title, now, owner, data.id, existing.updated).run();
      if (!update.meta.changes) return error(409, "Conversation changed in another request. Reload before saving.");
      await q("DELETE FROM conversation_messages WHERE owner=? AND conversation_id=?", owner, data.id).run();
      for (let index = 0; index < messages.length; index++)
        await q("INSERT INTO conversation_messages(owner,conversation_id,position,role,content,created) VALUES(?,?,?,?,?,?)", owner, data.id, index, messages[index].role, messages[index].content, now).run();
      await q("UPDATE conversations SET message_count=? WHERE owner=? AND id=?", messages.length, owner, data.id).run();
      return { conversation: { id: data.id, title, messages: messages.length, updated: now } };
    }
    const count = await q("SELECT count(*) AS total FROM conversations WHERE owner=?", owner).first();
    if (count.total >= 100) return error(409, "Saved conversation limit reached. Delete one before saving another (limit: 100).");
    const id = crypto.randomUUID();
    await q("INSERT INTO conversations(owner,id,title,message_count,created,updated) VALUES(?,?,?,?,?,?)", owner, id, title, messages.length, now, now).run();
    for (let index = 0; index < messages.length; index++)
      await q("INSERT INTO conversation_messages(owner,conversation_id,position,role,content,created) VALUES(?,?,?,?,?,?)", owner, id, index, messages[index].role, messages[index].content, now).run();
    return { conversation: { id, title, messages: messages.length, created: now, updated: now } };
  }
  if (!conversationId(data.id)) return error(422, "Choose a valid conversation.");
  const row = await q("SELECT id,title,message_count,created,updated FROM conversations WHERE owner=? AND id=?", owner, data.id).first();
  if (!row) return error(404, "Conversation not found.");
  if (op === "get") {
    const messages = (await q("SELECT position,role,content,created FROM conversation_messages WHERE owner=? AND conversation_id=? ORDER BY position", owner, data.id).all()).results;
    if (row.message_count < 0 || messages.length !== row.message_count)
      return error(409, "This saved conversation is incomplete. Save it again from the workspace.");
    return { conversation: { ...row, messages } };
  }
  if (op === "rename") {
    if (!cleanTitle(data.title)) return error(422, "Enter a conversation title of 1–120 characters.");
    const result = await q("UPDATE conversations SET title=?,updated=? WHERE owner=? AND id=?", data.title.trim(), now, owner, data.id).run();
    return result.meta.changes ? { conversation: { id: row.id, title: data.title.trim(), updated: now } } : error(404, "Conversation not found.");
  }
  if (op === "delete") {
    await q("DELETE FROM conversation_messages WHERE owner=? AND conversation_id=?", owner, data.id).run();
    await q("DELETE FROM conversations WHERE owner=? AND id=?", owner, data.id).run();
    return { deleted: true };
  }
  return error(422, "Unsupported conversation operation.");
}
