// User-entered, owner-scoped memory. Expiry is enforced on every read/write.
const memoryOps = ['list','save','update','delete','clear','export','preview'];
const memoryLimit = 50;
const memoryFields = {
  list:['query'], save:['content','label','expires'], update:['id','content','label','expires'],
  delete:['id'], clear:[], export:[], preview:['query','ids'],
};
const memoryError = (status,error) => ({status,error});
const cleanText = (value,max,multi=false) => typeof value==='string' && value.trim().length>0 && value.length<=max &&
  ![...value].some(c => c.charCodeAt(0)<32 && !(multi && '\n\r\t'.includes(c)));
function memorySearch(value) {
  return typeof value==='string' ? value.trim().slice(0,120) : '';
}
const memoryLike = value => value.replaceAll('\\','\\\\').replaceAll('%','\\%').replaceAll('_','\\_');
function memoryExpiry(value, now) {
  if (value === null || value === undefined || value === '') return null;
  const time = typeof value==='number' ? value : Date.parse(value);
  if (!Number.isFinite(time) || time<=now || time>now+365*86400000) return NaN;
  return Math.floor(time);
}
const memoryView = row => ({id:row.id, content:row.content, label:row.label, created:row.created, updated:row.updated, expires:row.expires});
const memoryIsId = value => typeof value==='string' && /^[a-f0-9-]{36}$/.test(value);
export async function memory(db, owner, d, now = Date.now()) {
  const op = d.op.slice(7);
  if (!memoryOps.includes(op) || Object.keys(d).some(k => k!=='op' && !memoryFields[op].includes(k)))
    return memoryError(422,'Invalid memory operation or fields.');
  const q = (sql,...args) => db.prepare(sql).bind(...args);
  await q('DELETE FROM memories WHERE owner=? AND expires IS NOT NULL AND expires<=?',owner,now).run();
  const readAll = async () => (await q('SELECT id,content,label,created,updated,expires FROM memories WHERE owner=? ORDER BY updated DESC,id',owner).all()).results.map(memoryView);
  if (op==='list' || op==='preview' || op==='export') {
    let rows = await readAll();
    if (op==='export') return {exportedAt:new Date(now).toISOString(), version:1, memories:rows};
    const query = memorySearch(d.query);
    if (query) {
      const pattern = '%'+memoryLike(query)+'%';
      rows = rows.filter(row => row.content.toLowerCase().includes(query.toLowerCase()) || row.label.toLowerCase().includes(query.toLowerCase()));
      if (rows.length===0) rows = [];
    }
    if (op==='preview') {
      const chosen = Array.isArray(d.ids) ? d.ids : [];
      if (chosen.length>10 || chosen.some(id => !memoryIsId(id))) return memoryError(422,'Choose up to ten valid memory entries.');
      if (chosen.length) {
        const set = new Set(chosen);
        rows = rows.filter(row => set.has(row.id));
        if (rows.length!==set.size) return memoryError(409,'One or more selected memories expired or were deleted. Refresh the list.');
      } else rows = rows.slice(0,5);
      return {query, memories:rows, note:'Only these selected entries are previewed. Nothing has been sent to a model or added to a prompt.'};
    }
    return {memories:rows, total:rows.length};
  }
  if (op==='clear') {
    const result = await q('DELETE FROM memories WHERE owner=?',owner).run();
    return {cleared:result.meta.changes};
  }
  if (op==='save') {
    if (!cleanText(d.content,2000,true)) return memoryError(422,'Enter memory text of 1–2,000 characters.');
    const label = d.label === undefined ? '' : d.label;
    if (typeof label!=='string' || label.length>120 || [...label].some(c => c.charCodeAt(0)<32)) return memoryError(422,'Label must be at most 120 characters.');
    const expires = memoryExpiry(d.expires,now);
    if (Number.isNaN(expires)) return memoryError(422,'Choose an expiry in the future within one year, or no expiry.');
    const count = await q('SELECT count(*) AS total FROM memories WHERE owner=?',owner).first();
    if (count.total>=memoryLimit) return memoryError(409,'Memory limit reached. Delete an entry before saving another (limit: 50).');
    const id = crypto.randomUUID();
    await q('INSERT INTO memories(owner,id,content,label,created,updated,expires) VALUES(?,?,?,?,?,?,?)',owner,id,d.content.trim(),label.trim(),now,now,expires).run();
    return {memory:{id,content:d.content.trim(),label:label.trim(),created:now,updated:now,expires}};
  }
  if (!memoryIsId(d.id)) return memoryError(422,'Choose a valid memory entry.');
  if (op==='delete') {
    const result = await q('DELETE FROM memories WHERE owner=? AND id=?',owner,d.id).run();
    return result.meta.changes ? {deleted:true} : memoryError(404,'Memory entry not found or expired.');
  }
  // update
  if (!cleanText(d.content,2000,true)) return memoryError(422,'Enter memory text of 1–2,000 characters.');
  const label = d.label === undefined ? '' : d.label;
  if (typeof label!=='string' || label.length>120 || [...label].some(c => c.charCodeAt(0)<32)) return memoryError(422,'Label must be at most 120 characters.');
  const expires = memoryExpiry(d.expires,now);
  if (Number.isNaN(expires)) return memoryError(422,'Choose an expiry in the future within one year, or no expiry.');
  const result = await q('UPDATE memories SET content=?,label=?,updated=?,expires=? WHERE owner=? AND id=?',d.content.trim(),label.trim(),now,expires,owner,d.id).run();
  if (!result.meta.changes) return memoryError(404,'Memory entry not found or expired.');
  const row = await q('SELECT id,content,label,created,updated,expires FROM memories WHERE owner=? AND id=?',owner,d.id).first();
  return {memory:memoryView(row)};
}
