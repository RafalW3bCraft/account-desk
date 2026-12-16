// Reviewed manifests only. This module never executes a manifest or installs
// scripts; it stores owner-scoped metadata and presents requested permissions.
const builtinSkills = Object.freeze([
  {
    id: 'client-followup', name: 'Client follow-up', publisher: 'Account Desk', version: '1.0.0',
    description: 'Find a client thread and proposal, check availability, then stage a reply and meeting note for review.',
    permissions: ['read:gmail', 'read:drive', 'read:calendar', 'draft:gmail', 'draft:notes'],
    tools: ['gmail.search', 'gmail.thread', 'drive.search', 'docs.read', 'calendar.freebusy'],
    destinations: ['Gmail', 'Google Drive', 'Google Calendar', 'Notes'],
    examples: ['Find the latest message about the Cedar renewal and prepare a reply and meeting note.'],
  },
  {
    id: 'meeting-brief', name: 'Meeting brief', publisher: 'Account Desk', version: '1.0.0',
    description: 'Collect recent thread and file evidence into a short brief for a meeting you will attend.',
    permissions: ['read:gmail', 'read:drive', 'read:calendar'],
    tools: ['gmail.search', 'gmail.thread', 'drive.search', 'calendar.freebusy'],
    destinations: ['Gmail', 'Google Drive', 'Google Calendar'],
    examples: ['Summarize the latest Cedar renewal thread and proposal for tomorrow’s call.'],
  },
  {
    id: 'inbox-triage', name: 'Inbox triage', publisher: 'Account Desk', version: '1.0.0',
    description: 'Search recent mail, identify unresolved questions and suggest a reviewed next step.',
    permissions: ['read:gmail'],
    tools: ['gmail.search', 'gmail.thread'],
    destinations: ['Gmail'],
    examples: ['Show unresolved client questions from this week.'],
  },
  {
    id: 'project-handoff', name: 'Public project handoff', publisher: 'Account Desk', version: '1.0.0',
    description: 'Read a public GitHub repository and prepare a source-linked project handoff.',
    permissions: ['read:public-github'],
    tools: ['github.project_handoff', 'github.open_issues'],
    destinations: ['Public GitHub'],
    examples: ['Prepare a handoff for owner/repository.'],
  },
]);
const skillOps = ['catalog', 'save', 'install', 'update', 'enable', 'disable', 'pin', 'unpin', 'remove'];
const skillFields = {
  catalog: ['query'], save: ['name', 'description', 'permissions', 'tools', 'destinations', 'examples'],
  install: ['id'], update: ['id'], enable: ['id'], disable: ['id'], pin: ['id'], unpin: ['id'], remove: ['id'],
};
const skillError = (status, error) => ({ status, error });
const textOk = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max &&
  ![...value].some(c => c.charCodeAt(0) < 32);
const listOk = (value, maxItems, maxLength) => Array.isArray(value) && value.length <= maxItems &&
  value.every(item => typeof item === 'string' && item.trim().length > 0 && item.length <= maxLength &&
    ![...item].some(c => c.charCodeAt(0) < 32));
const skillIdOk = value => typeof value === 'string' && /^[a-z0-9][a-z0-9-]{1,60}$/.test(value);
const parseList = value => { try { const parsed = JSON.parse(value); return Array.isArray(parsed) ? parsed : []; } catch { return []; } };
const skillView = row => ({
  id: row.id, name: row.name, publisher: row.publisher, version: row.version, description: row.description,
  permissions: parseList(row.permissions), tools: parseList(row.tools), destinations: parseList(row.destinations),
  examples: parseList(row.examples), builtin: Boolean(row.builtin), enabled: Boolean(row.enabled),
  pinned: Boolean(row.pinned), created: row.created, updated: row.updated, installed: true,
});
function validateManifest(d) {
  if (!textOk(d.name, 100) || !textOk(d.description, 600)) return 'Enter a skill name and description (up to 100 and 600 characters).';
  for (const [key, maxItems, maxLength] of [['permissions', 20, 80], ['tools', 20, 100], ['destinations', 20, 100], ['examples', 5, 300]])
    if (!listOk(d[key], maxItems, maxLength)) return `Check the ${key} list (up to ${maxItems} entries of ${maxLength} characters).`;
  return '';
}
export async function skills(db, owner, d, now = Date.now()) {
  const op = d.op.slice(7);
  if (!skillOps.includes(op) || Object.keys(d).some(k => k !== 'op' && !skillFields[op].includes(k)))
    return skillError(422, 'Invalid skill operation or fields.');
  const q = (sql, ...args) => db.prepare(sql).bind(...args);
  const rows = (await q('SELECT * FROM skills WHERE owner=? ORDER BY pinned DESC, updated DESC, id', owner).all()).results;
  const byId = new Map(rows.map(row => [row.id, skillView(row)]));
  if (op === 'catalog') {
    const query = typeof d.query === 'string' ? d.query.trim().toLowerCase().slice(0, 120) : '';
    const catalog = builtinSkills.map(base => {
      const stored = byId.get(base.id);
      return stored ? { ...stored, builtin: true, installed: true } : { ...base, builtin: true, enabled: false, pinned: false, installed: false, created: null, updated: null };
    }).concat(rows.filter(row => !row.builtin).map(skillView));
    const filtered = query ? catalog.filter(item => [item.name, item.publisher, item.description, ...item.permissions, ...item.tools, ...item.destinations, ...item.examples]
      .join(' ').toLowerCase().includes(query)) : catalog;
    return { skills: filtered.sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.name.localeCompare(b.name)), query };
  }
  if (op === 'save') {
    const invalid = validateManifest(d);
    if (invalid) return skillError(422, invalid);
    const id = 'personal-' + crypto.randomUUID();
    const existing = await q('SELECT count(*) AS total FROM skills WHERE owner=? AND builtin=0', owner).first();
    if (existing.total >= 20) return skillError(409, 'Personal skill limit reached. Remove one before saving another (limit: 20).');
    const stamp = now;
    await q(`INSERT INTO skills(owner,id,name,publisher,version,description,permissions,tools,destinations,examples,builtin,enabled,pinned,created,updated)
      VALUES(?,?,?,?,?,?,?,?,?,?,0,1,0,?,?)`, owner, id, d.name.trim(), 'You', '1.0.0', d.description.trim(),
      JSON.stringify(d.permissions.map(x => x.trim())), JSON.stringify(d.tools.map(x => x.trim())), JSON.stringify(d.destinations.map(x => x.trim())),
      JSON.stringify(d.examples.map(x => x.trim())), stamp, stamp).run();
    return { skill: skillView((await q('SELECT * FROM skills WHERE owner=? AND id=?', owner, id).first())) };
  }
  if (!skillIdOk(d.id)) return skillError(422, 'Choose a valid skill.');
  const stored = byId.get(d.id);
  const base = builtinSkill(d.id);
  if (!stored && !base) return skillError(404, 'Skill not found.');
  if (op === 'install') {
    if (stored) {
      const result = await q('UPDATE skills SET enabled=1,updated=? WHERE owner=? AND id=?', now, owner, d.id).run();
      return result.meta.changes ? { skill: skillView((await q('SELECT * FROM skills WHERE owner=? AND id=?', owner, d.id).first())) } : skillError(409, 'Skill changed. Reload the catalog.');
    }
    if (!base) return skillError(404, 'Only reviewed catalog skills or personal templates can be installed.');
    await q(`INSERT INTO skills(owner,id,name,publisher,version,description,permissions,tools,destinations,examples,builtin,enabled,pinned,created,updated)
      VALUES(?,?,?,?,?,?,?,?,?,?,1,1,0,?,?)`, owner, base.id, base.name, base.publisher, base.version, base.description,
      JSON.stringify(base.permissions), JSON.stringify(base.tools), JSON.stringify(base.destinations), JSON.stringify(base.examples), now, now).run();
    return { skill: skillView((await q('SELECT * FROM skills WHERE owner=? AND id=?', owner, d.id).first())) };
  }
  if (!stored && op !== 'remove') return skillError(404, 'Install this skill before changing it.');
  if (op === 'remove') {
    const result = await q('DELETE FROM skills WHERE owner=? AND id=?', owner, d.id).run();
    return result.meta.changes ? { removed: true } : skillError(404, 'Skill not found.');
  }
  if (op === 'update') {
    if (!base) return skillError(422, 'Personal templates are updated by creating a new template.');
    const result = await q(`UPDATE skills SET name=?,publisher=?,version=?,description=?,permissions=?,tools=?,destinations=?,examples=?,updated=? WHERE owner=? AND id=?`,
      base.name, base.publisher, base.version, base.description, JSON.stringify(base.permissions), JSON.stringify(base.tools),
      JSON.stringify(base.destinations), JSON.stringify(base.examples), now, owner, d.id).run();
    return result.meta.changes ? { skill: skillView((await q('SELECT * FROM skills WHERE owner=? AND id=?', owner, d.id).first())) } : skillError(409, 'Skill changed. Reload the catalog.');
  }
  const column = op === 'enable' || op === 'disable' ? 'enabled' : 'pinned';
  const value = op === 'enable' || op === 'pin' ? 1 : 0;
  const result = await q(`UPDATE skills SET ${column}=?,updated=? WHERE owner=? AND id=?`, value, now, owner, d.id).run();
  if (!result.meta.changes) return skillError(409, 'Skill changed. Reload the catalog.');
  return { skill: skillView((await q('SELECT * FROM skills WHERE owner=? AND id=?', owner, d.id).first())) };
}
function builtinSkill(id) { return builtinSkills.find(skill => skill.id === id); }
