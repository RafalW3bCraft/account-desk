import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFile } from 'node:fs/promises';
import { skills } from '../live/skills.js';

const schema = await readFile(new URL('../drizzle/0008_skills.sql', import.meta.url), 'utf8');
function setup() {
  const db = new DatabaseSync(':memory:'); db.exec(schema);
  const call = (op, data = {}, owner = 'A', time = 1000000) => skills({ prepare(sql) { return { bind(...args) { return {
    first: () => db.prepare(sql).get(...args),
    run: () => ({ meta: db.prepare(sql).run(...args) }),
    all: () => ({ results: db.prepare(sql).all(...args) }),
  }; } }; } }, owner, { op: 'skills:' + op, ...data }, time);
  return { db, call };
}
test('catalog installs reviewed builtins, pins, updates, disables and removes with owner isolation', async () => {
  const { call } = setup();
  const first = await call('catalog', { query: 'Cedar' });
  assert.ok(first.skills.some(s => s.id === 'client-followup' && s.installed === false));
  assert.equal((await call('install', { id: 'client-followup' })).skill.enabled, true);
  assert.equal((await call('install', { id: 'client-followup' })).skill.enabled, true);
  assert.equal((await call('pin', { id: 'client-followup' })).skill.pinned, true);
  assert.equal((await call('disable', { id: 'client-followup' })).skill.enabled, false);
  assert.equal((await call('install', { id: 'client-followup' })).skill.enabled, true);
  assert.equal((await call('update', { id: 'client-followup' })).skill.version, '1.0.0');
  assert.equal((await call('catalog', {}, 'B')).skills.find(s => s.id === 'client-followup').installed, false);
  assert.equal((await call('remove', { id: 'client-followup' })).removed, true);
  assert.equal((await call('catalog')).skills.find(s => s.id === 'client-followup').installed, false);
});
test('personal templates are data only, searchable, and reject malformed manifests or scripts', async () => {
  const { call } = setup();
  const template = {
    name: 'Cedar follow-up', description: 'Stage a reviewed reply.',
    permissions: ['read:gmail'], tools: ['gmail.search'], destinations: ['Gmail'], examples: ['Find the Cedar thread'],
  };
  const { skill } = await call('save', template);
  assert.match(skill.id, /^personal-/);
  assert.equal(skill.builtin, false);
  assert.equal((await call('catalog', { query: 'cedar' })).skills.some(s => s.id === skill.id), true);
  assert.equal((await call('save', { ...template, script: 'process.exit()' })).status, 422);
  assert.equal((await call('save', { ...template, permissions: [{}] })).status, 422);
  assert.equal((await call('disable', { id: skill.id })).skill.enabled, false);
  assert.equal((await call('install', { id: skill.id })).skill.enabled, true);
  assert.equal((await call('remove', { id: skill.id })).removed, true);
});
test('skill limits are per owner', async () => {
  const { call } = setup();
  const template = { name: 'Template', description: 'Description', permissions: ['read:gmail'], tools: [], destinations: [], examples: [] };
  for (let i = 0; i < 20; i++) assert.ok((await call('save', { ...template, name: 'Template ' + i })).skill);
  assert.equal((await call('save', template)).status, 409);
  assert.ok((await call('save', template, 'B')).skill);
});

test('compiled Worker keeps skill state owner-scoped and blocks skills in practice', async t => {
  const { cp, readdir, mkdtemp, rm } = await import('node:fs/promises');
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { pathToFileURL } = await import('node:url');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'desk-skills-build-'));
  const db = new DatabaseSync(':memory:');
  t.after(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });
  for (const path of ['live', 'drizzle', '.openai', 'package.json'])
    await cp(new URL(`../${path}`, import.meta.url), join(dir, path), { recursive: true });
  await promisify(execFile)(process.execPath, ['live/build.mjs'], { cwd: dir });
  const { default: app } = await import(pathToFileURL(join(dir, 'dist/server/index.js')));
  for (const path of (await readdir(join(dir, 'drizzle'))).sort()) db.exec(await readFile(join(dir, 'drizzle', path), 'utf8'));
  const DB = { prepare(sql) { return { bind(...args) { return {
    first: () => db.prepare(sql).get(...args), all: () => ({ results: db.prepare(sql).all(...args) }),
    run: () => ({ meta: db.prepare(sql).run(...args) }),
  }; } }; } };
  const base = 'http://127.0.0.1:5173';
  const call = (op, data = {}, owner = 'A', runtime = { DB }) => app.fetch(new Request(base + '/api', {
    method: 'POST', headers: { origin: base, 'content-type': 'application/json', 'oai-authenticated-user-id': owner },
    body: JSON.stringify({ op, ...data }),
  }), runtime);
  assert.equal((await call('skills:install', { id: 'meeting-brief' })).status, 200);
  const other = await (await call('skills:catalog', {}, 'B')).json();
  assert.equal(other.skills.find(s => s.id === 'meeting-brief').installed, false);
  assert.equal((await call('skills:save', { name: 'X', description: 'Y', permissions: [], tools: [], destinations: [], examples: [], script: 'x' })).status, 422);
  assert.equal((await call('skills:catalog', {}, 'A', { DB, DESK_LOCAL: true, DESK_PRACTICE: true })).status, 403);
  assert.equal((await (await call('status', {}, 'A')).json()).skills, true);
});
