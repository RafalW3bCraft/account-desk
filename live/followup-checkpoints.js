export function followupTaskId(value) {
  return typeof value==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
}
const checkpointText = (value,size) => typeof value==='string' && value.trim().length>0 && value.length<=size && !/[\x00-\x1f]/.test(value);
const checkpointAccount = value => checkpointText(value,254) && /^[^\s@]+@[^\s@]+$/.test(value);
const checkpointResource = (value,size) => checkpointText(value,size) && /^[a-zA-Z0-9_-]+$/.test(value);
export async function followupCheckpoint(db,owner,id,now) {
  if (!followupTaskId(id)) return null;
  return await db.prepare('SELECT * FROM followup_checkpoints WHERE owner=? AND id=? AND expires>?').bind(owner,id,now).first() || null;
}
export async function followupCheckpointReceipts(db,owner,id) {
  return (await db.prepare(`SELECT kind,state,updated,receipt FROM live_receipts
    WHERE owner=? AND followup_id=? AND state!='review' ORDER BY updated DESC LIMIT 10`).bind(owner,id).all()).results;
}
export async function followupCheckpointAPI(db,owner,data,now) {
  const q=(sql,...args)=>db.prepare(sql).bind(...args);
  const op=data.op.slice(9);
  const allowed={list:[],save:['name','threadId','documentId','mailAccount','driveAccount','zone'],get:['id'],delete:['id']};
  if (!Object.hasOwn(allowed,op) || Object.keys(data).some(k=>k!=='op'&&!allowed[op].includes(k)))
    return {status:422,error:'Invalid checkpoint operation or fields.'};
  if (op==='list' || op==='save')
    await q('DELETE FROM followup_checkpoints WHERE owner=? AND expires<=?',owner,now).run();
  if (op==='list') return {tasks:(await q('SELECT id,name,created,expires FROM followup_checkpoints WHERE owner=? ORDER BY expires DESC,id',owner).all()).results};
  if (op==='save') {
    if (!checkpointText(data.name,100) || !checkpointResource(data.threadId,128) || !checkpointResource(data.documentId,160) ||
        !checkpointAccount(data.mailAccount) || !checkpointAccount(data.driveAccount) || !checkpointText(data.zone,80))
      return {status:422,error:'Provide a name and the selected evidence references.'};
    try {new Intl.DateTimeFormat('en',{timeZone:data.zone});}
    catch {return {status:422,error:'Unsupported time zone.'};}
    const id=crypto.randomUUID(), name=data.name.trim(), expires=now+30*86400000;
    const result=await q(`INSERT INTO followup_checkpoints(owner,id,name,thread_id,document_id,gmail_account,drive_account,zone,created,expires)
      SELECT ?,?,?,?,?,?,?,?,?,? WHERE (SELECT count(*) FROM followup_checkpoints WHERE owner=?)<25`,
      owner,id,name,data.threadId,data.documentId,data.mailAccount,data.driveAccount,data.zone,now,expires,owner).run();
    return result.meta.changes ? {task:{id,name,expires}} : {status:409,error:'Saved follow-up limit reached. Delete one before saving another.'};
  }
  const row=await followupCheckpoint(db,owner,data.id,now);
  if (!row) return {status:404,error:'Saved follow-up not found or expired.'};
  if (op==='delete') {
    await q('DELETE FROM followup_checkpoints WHERE owner=? AND id=?',owner,data.id).run();
    return {deleted:true};
  }
  return {task:{id:row.id,name:row.name,zone:row.zone,expires:row.expires},receipts:await followupCheckpointReceipts(db,owner,row.id)};
}
