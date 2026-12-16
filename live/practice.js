// This adapter has no network access or live account identifiers. A fixture write
// and its approval consumption are one SQLite statement, not a provider call.
const practiceKinds = Object.freeze({draft:['mail','proposal','calendar'], note:['mail','proposal']});
const practiceZone = 'America/New_York';
const practiceClock = new Intl.DateTimeFormat('en-US', {
  timeZone: practiceZone, year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23',
});
const practiceLabel = new Intl.DateTimeFormat('en-US', {
  timeZone: practiceZone, weekday:'long', month:'short', day:'numeric', hour:'numeric', minute:'2-digit', timeZoneName:'short',
});
const practiceParts = (ms) => Object.fromEntries(practiceClock.formatToParts(ms).map(({type,value}) => [type,Number(value)]));
function practiceSlots(anchor, changed) {
  const {year,month,day} = practiceParts(anchor);
  const date = new Date(Date.UTC(year,month-1,day));
  date.setUTCDate(day + (8-date.getUTCDay())%7 + (date.getUTCDay()===1 ? 7 : 0));
  const starts = [[1,10],[2,14],[3,11]].map(([offset,hour]) => {
    const wall = Date.UTC(date.getUTCFullYear(),date.getUTCMonth(),date.getUTCDate()+offset,hour);
    const p = practiceParts(wall);
    const delta = Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute)-wall;
    return new Date(wall-delta).toISOString();
  });
  return starts.slice(changed ? 1 : 0,changed ? 3 : 2);
}
function practiceSources(anchor) {
  return {
    mail:{id:'cedar-renewal-thread', revision:1, title:'Cedar renewal · latest message', sender:'mira@cedar.example', subject:'Re: Cedar renewal', detail:'Mira asks whether rollout training remains included and requests two 30-minute call options. No attendee availability was provided.'},
    proposal:{id:'cedar-renewal-proposal', revision:1, title:'Cedar renewal proposal', detail:'Offer valid through March 24. Rollout training scope is not confirmed.'},
    calendar:{id:'cedar-practice-calendar', revision:1, title:'Organizer practice calendar', zone:practiceZone, durationMinutes:30, slots:practiceSlots(anchor,false), detail:'Organizer availability only. No guest availability or invitation is implied.'},
  };
}
function practicePreview(action, sources, revision) {
  const {mail,proposal,calendar} = sources;
  const times = calendar.slots.map(time => practiceLabel.format(new Date(time))).join(' or ');
  return {revision, state:'ready', dependencies:Object.fromEntries(practiceKinds[action].map(k => [k,sources[k].revision])),
    target: action==='draft' ? `Practice Gmail / thread ${mail.id} / ${mail.sender}` : 'Practice Notes / Cedar renewal meeting note',
    subject: action==='draft' ? mail.subject : 'Cedar renewal meeting note',
    body: action==='draft' ? `Hi Mira,\n\n${proposal.detail} Can we review the training scope together? I can offer ${times} for 30 minutes. Do either work for you?\n\nThanks` : `Cedar renewal\n\nOpen question: Is rollout training included, and what is its scope?\nProposal: ${proposal.detail}\nNext step: Confirm scope and the client's preferred meeting time.`,
  };
}
const practiceError = (status,error,task) => ({status,error,...(task ? {task} : {})});
const practiceView = (t) => ({id:t.id,expires:t.expires,evidence:t.sources, actions:Object.fromEntries(Object.entries(t.actions).map(([kind,{approval,...action}]) => [kind,action]))});
const practiceStale = (t,a) => Object.entries(a.dependencies).some(([k,v]) => t.sources[k].revision!==v);
const practiceFormat = /^[a-f0-9-]{36}$/;
const practiceFields = {
  start:['goal'], list:[], get:['id'], artifact:['id','action'], change:['id','source'], refresh:['id'], delete:['id'],
  edit:['id','action','revision','body'], review:['id','action','revision'], approve:['id','action','revision','nonce'], decline:['id','action','revision','nonce'],
};
export async function practice(db, owner, d, now = Date.now()) {
  const op = d.op.slice(9);
  if (!Object.hasOwn(practiceFields,op) || Object.keys(d).some(k => k!=='op' && !practiceFields[op].includes(k)))
    return practiceError(422,'Invalid practice operation or fields.');
  const query = (sql,...args) => db.prepare(sql).bind(...args);
  if (op==='start' || op==='list') {
    await query('DELETE FROM practice_tasks WHERE owner=? AND expires<=?',owner,now).run();
    if (op==='list') {
      const row = await query("SELECT json_group_array(id) AS ids FROM (SELECT id FROM practice_tasks WHERE owner=? ORDER BY expires DESC, id)",owner).first();
      return {ids:JSON.parse(row.ids)};
    }
    if (typeof d.goal!=='string' || d.goal.length>3000 || !/\bcedar\b/i.test(d.goal) || !/\brenewal\b/i.test(d.goal) || !/\b(reply|follow.?up|proposal|draft)\b/i.test(d.goal))
      return practiceError(422,'Practice mode supports the fictional Cedar renewal follow-up. For other tasks use the regular assistant or workspace tools.');
    const id = crypto.randomUUID(), expires = now+86400000, sources = practiceSources(now);
    const t = {id,expires,anchor:now,sources,actions:Object.fromEntries(Object.keys(practiceKinds).map(k => [k,practicePreview(k,sources,1)])),artifacts:{}};
    const insert = await query('INSERT INTO practice_tasks(owner,id,version,expires,payload) SELECT ?,?,1,?,? WHERE (SELECT count(*) FROM practice_tasks WHERE owner=?)<20',owner,id,expires,JSON.stringify(t),owner).run();
    return insert.meta.changes ? {task:practiceView(t)} : practiceError(429,'Delete an old practice task to start another (limit: 20).');
  }
  if (typeof d.id!=='string' || !practiceFormat.test(d.id)) return practiceError(422,'Invalid practice task ID.');
  if (practiceFields[op].includes('action') && !Object.hasOwn(practiceKinds,d.action)) return practiceError(422,'Select a draft or note.');
  const load = () => query('SELECT version,payload FROM practice_tasks WHERE owner=? AND id=? AND expires>?',owner,d.id,now).first();
  const row = await load();
  if (!row) return practiceError(404,'Practice task not found or expired.');
  const t = JSON.parse(row.payload), a = t.actions[d.action];
  const success = () => ({task:practiceView(t)});
  const held = message => practiceError(409,message,practiceView(t));
  if (op==='get') return success();
  if (op==='artifact') return Object.hasOwn(t.artifacts,d.action) ? {artifact:t.artifacts[d.action]} : practiceError(404,'No saved artifact for this action.');
  if (op==='delete') {
    const removed = await query('DELETE FROM practice_tasks WHERE owner=? AND id=? AND version=?',owner,d.id,row.version).run();
    return removed.meta.changes ? {deleted:true} : held('Task changed. Reload before deleting.');
  }
  if (practiceFields[op].includes('revision') && (!Number.isSafeInteger(d.revision) || d.revision!==a.revision || a.state==='verified'))
    return held('Preview changed or was already saved. Check the current task.');
  let reply = success, written;
  if (op==='change') {
    if (!['calendar','proposal'].includes(d.source)) return practiceError(422,'Choose proposal or calendar.');
    const source = t.sources[d.source];
    if (source.revision!==1) return held('This fixture change was already applied.');
    source.revision++;
    if (d.source==='calendar') source.slots=practiceSlots(t.anchor,true);
    else source.detail='Offer valid through March 31. Rollout training scope is not confirmed.';
    for (const item of Object.values(t.actions)) if (item.state!=='verified' && practiceStale(t,item)) {
      item.state='stale';
      delete item.approval;
    }
  } else if (op==='refresh') {
    for (const [kind,item] of Object.entries(t.actions)) if (item.state==='stale')
      t.actions[kind]=practicePreview(kind,t.sources,item.revision+1);
  } else {
    if (practiceStale(t,a)) return held('A required source changed. Refresh affected previews, then review them again.');
    if (op==='edit') {
      if (typeof d.body!=='string' || !d.body.trim() || d.body.length>4000 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(d.body))
        return practiceError(422,'Enter 1–4,000 characters of plain text.');
      a.body=d.body;
      a.revision++;
      a.state='ready';
      delete a.approval;
    } else if (op==='review') {
      a.approval={nonce:crypto.randomUUID(),expires:now+300000};
      reply=() => ({...success(),approval:{action:d.action,revision:a.revision,...a.approval}});
    } else {
      if (!a.approval || a.approval.expires<=now || d.nonce!==a.approval.nonce)
        return held('Approval expired, changed, was declined, or was already used.');
      delete a.approval;
      if (op==='approve') {
        const receipt=crypto.randomUUID();
        written={receipt, savedAt:new Date(now).toISOString(),target:a.target, subject:a.subject,body:a.body,dependencies:a.dependencies};
        t.artifacts[d.action]=written;
        a.state='verified';
        a.receipt=receipt;
      } else {
        a.state='declined';
      }
    }
  }
  const saved = await query('UPDATE practice_tasks SET version=version+1,payload=? WHERE owner=? AND id=? AND version=? AND expires>?',JSON.stringify(t),owner,d.id,row.version,now).run();
  if (!saved.meta.changes) return practiceError(409,'The task changed in another request. Reload and check its receipts.');
  if (written) {
    const persisted = await load();
    if (JSON.stringify(persisted && JSON.parse(persisted.payload).artifacts[d.action])!==JSON.stringify(written))
      return practiceError(409,'Could not confirm the saved fixture. Reopen the task to inspect its receipt.');
  }
  return reply();
}
