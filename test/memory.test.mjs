import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFile } from 'node:fs/promises';
import { memory } from '../live/memory.js';

const schema = await readFile(new URL('../drizzle/0007_memories.sql', import.meta.url),'utf8');
function setup() {
  const db = new DatabaseSync(':memory:'); db.exec(schema);
  const call = (op,data={},owner='A',time=1000000) => memory({prepare(sql){return {bind(...args){return {
    first:()=>db.prepare(sql).get(...args), run:()=>({meta:db.prepare(sql).run(...args)}), all:()=>({results:db.prepare(sql).all(...args)}),
  };}};}},owner,{op:`memory:${op}`,...data},time);
  return {db,call};
}
test('memory is explicit, searchable, editable, exportable, expiring and isolated by owner', async () => {
  const {call}=setup();
  const {memory:saved}=await call('save',{content:'Cedar prefers Tuesday mornings',label:'Client preference'});
  await call('save',{content:'Weekly report uses PDF',label:'Workspace',expires:new Date(1000000+3600000).toISOString()});
  assert.equal((await call('save',{content:'   '})).status,422);
  assert.equal((await call('save',{content:'test',expires:'2000-01-01'})).status,422);
  assert.equal((await call('list',{query:'cedar'})).memories.length,1);
  assert.equal((await call('list',{query:'%'})).memories.length,0);
  assert.equal((await call('list',{},'B')).memories.length,0);
  assert.equal((await call('update',{id:saved.id,content:'Updated',label:'New'},'B')).status,404);
  const {memory:edited}=await call('update',{id:saved.id,content:'Updated preference',label:'Client'});
  assert.equal(edited.content,'Updated preference');
  const {memories}=await call('preview',{ids:[saved.id]});
  assert.equal(memories.length,1);
  assert.equal((await call('preview',{ids:['00000000-0000-0000-0000-000000000000']})).status,409);
  const exported=await call('export');
  assert.equal(exported.memories.length,2);
  assert.ok(exported.memories.some(m => m.content==='Weekly report uses PDF'));
  assert.ok(exported.memories.some(m => m.content==='Updated preference'));
  const {memories:after}=await call('list',{},'A',1000000+3600001);
  assert.equal(after.length,1);
  assert.equal((await call('delete',{id:saved.id})).deleted,true);
  await call('save',{content:'Clear me'});
  assert.equal((await call('clear')).cleared,1);
  assert.equal((await call('list')).memories.length,0);
});
test('memory save enforces the per-owner limit and expires old rows before counting', async () => {
  const {call}=setup();
  for(let i=0;i<50;i++) assert.ok((await call('save',{content:`Entry ${i}`,expires:1000000+3600000})).memory);
  assert.equal((await call('save',{content:'Over limit'})).status,409);
  assert.ok((await call('save',{content:'After expiry'},'A',1000000+3600001)).memory);
});

test('compiled Worker exposes explicit memory, enforces ownership, and blocks it in practice', async t => {
  const { cp, readdir } = await import('node:fs/promises');
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { pathToFileURL } = await import('node:url');
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'desk-memory-build-'));
  const db = new DatabaseSync(':memory:');
  t.after(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });
  for (const path of ['live', 'drizzle', '.openai', 'package.json'])
    await cp(new URL(`../${path}`, import.meta.url), join(dir, path), { recursive: true });
  await promisify(execFile)(process.execPath, ['live/build.mjs'], { cwd: dir });
  const { default: app } = await import(pathToFileURL(join(dir, 'dist/server/index.js')));
  for (const path of (await readdir(join(dir, 'drizzle'))).sort())
    db.exec(await readFile(join(dir, 'drizzle', path), 'utf8'));
  const DB = { prepare(sql) { return { bind(...args) { return {
    first: () => db.prepare(sql).get(...args),
    all: () => ({ results: db.prepare(sql).all(...args) }),
    run: () => ({ meta: db.prepare(sql).run(...args) }),
  }; } }; } };
  const base = 'http://127.0.0.1:5173';
  const call = (op, data = {}, owner = 'A', runtime = { DB }) => app.fetch(new Request(base + '/api', {
    method: 'POST', headers: { origin: base, 'content-type': 'application/json', 'oai-authenticated-user-id': owner },
    body: JSON.stringify({ op, ...data }),
  }), runtime);
  assert.equal((await call('memory:save', { content: 'Cedar prefers Tuesday' }, 'A')).status, 200);
  assert.equal((await (await call('memory:list', {}, 'B')).json()).memories.length, 0);
  assert.equal((await call('memory:list', {}, 'A', { DB, DESK_LOCAL: true, DESK_PRACTICE: true })).status, 403);
  assert.equal((await call('memory:delete', {}, 'A')).status, 422);
  assert.equal((await (await call('status', {}, 'A')).json()).memory, true);
});
