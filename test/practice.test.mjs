import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { practice } from '../live/practice.js';

const goal = 'Find the latest message about the Cedar renewal, check the proposal in Drive, find two times next week, prepare my reply and meeting note';
const request = ({expires, ...approval}, id) => ({...approval, id});
const now = Date.parse('2026-03-04T12:00:00Z'); // Next week crosses US DST.
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'desk-practice-'));
  const path = join(dir, 'practice.sqlite');
  const migration = await readFile(new URL('../drizzle/0006_practice_tasks.sql', import.meta.url), 'utf8');
  let db = new DatabaseSync(path);
  db.exec(migration);
  t.after(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });
  function api(op, data = {}, owner = 'owner-a', time = now) {
    return practice({prepare(sql) { return {bind(...values) {
      return {first: () => db.prepare(sql).get(...values), run: () => ({meta: db.prepare(sql).run(...values)})};
    }}; }}, owner, {op: `practice:${op}`, ...data}, time);
  }
  const restart = () => {db.close(); db = new DatabaseSync(path);};
  return {api, restart};
}

test('Cedar approval binds exact content and stale sources; unaffected note and verified receipt survive restart', async t => {
  const {api, restart} = await fixture(t);
  assert.equal((await api('start', {goal:'Write a poem'})).status, 422);
  const {task} = await api('start', {goal});
  const {id} = task;
  assert.equal(task.evidence.calendar.slots[0], '2026-03-10T14:00:00.000Z');
  const {approval:draft} = await api('review', {id, action:'draft', revision:1});
  const {approval:note} = await api('review', {id, action:'note', revision:1});
  assert.equal((await api('get', {id}, 'other')).status, 404);
  assert.equal((await api('approve', {...request(draft,id), body:'forged'})).status, 422);
  await api('change', {id, source:'calendar'});
  const stale = await api('approve', request(draft,id));
  assert.equal(stale.status, 409);
  assert.equal(stale.task.actions.draft.state, 'stale');
  const noteDone = await api('approve', request(note,id));
  assert.equal(noteDone.task.actions.note.state, 'verified');
  const replanned = await api('refresh', {id});
  assert.equal(replanned.task.actions.draft.revision, 2);
  assert.equal(replanned.task.actions.note.revision, 1);
  assert.notEqual(replanned.task.actions.draft.body, task.actions.draft.body);
  assert.equal((await api('approve', request(draft,id))).status, 409);
  const {approval:revised} = await api('review', {id, action:'draft', revision:2});
  const raced = await Promise.all([api('approve', request(revised,id)), api('approve', request(revised,id))]);
  assert.equal(raced.filter(result => !result.status).length, 1);
  const receipt = raced.find(result => !result.status).task.actions.draft.receipt;
  restart();
  assert.equal((await api('approve', request(revised,id))).status, 409);
  const results = await api('get', {id});
  assert.equal(results.task.actions.draft.receipt, receipt);
  const result = await api('artifact', {id, action:'draft'});
  assert.equal(result.artifact.body, replanned.task.actions.draft.body);
  assert.equal(result.artifact.receipt, receipt);
});

test('proposal change holds both outputs; cancelled, edited and expired approvals cannot write', async t => {
  const {api} = await fixture(t);
  const {task:{id}} = await api('start',{goal});
  const {approval:old} = await api('review',{id, action:'draft', revision:1});
  await api('edit',{id, action:'draft', revision:1, body:'Edited reply'});
  assert.equal((await api('approve',request(old,id))).status,409);
  const {approval:current} = await api('review',{id, action:'draft', revision:2});
  await api('decline',request(current,id));
  assert.equal((await api('approve',request(current,id))).status,409);
  const {approval:note} = await api('review',{id, action:'note', revision:1});
  assert.equal((await api('approve',request(note,id),'owner-a',now+301000)).status,409);
  assert.equal((await api('artifact',{id,action:'draft'})).status,404);
  await api('change',{id,source:'proposal'});
  const refreshed = await api('refresh',{id});
  assert.ok(refreshed.task.actions.draft.body.includes('March 31'));
  assert.equal(refreshed.task.actions.draft.revision,3);
  assert.equal(refreshed.task.actions.note.revision,2);
});

test('compiled live Worker denies hosted practice, enforces origin and owner, and can resume a fixture', async t => {
  const { cp, readdir } = await import('node:fs/promises');
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { pathToFileURL } = await import('node:url');
  const dir = await mkdtemp(join(tmpdir(), 'desk-practice-build-'));
  const db = new DatabaseSync(':memory:');
  t.after(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });
  for (const path of ['live', 'drizzle', '.openai', 'package.json'])
    await cp(new URL(`../${path}`, import.meta.url), join(dir,path), {recursive:true});
  await promisify(execFile)(process.execPath, ['live/build.mjs'], {cwd:dir});
  const {default: app} = await import(pathToFileURL(join(dir,'dist/server/index.js')));
  for (const path of (await readdir(join(dir,'drizzle'))).sort()) {
    db.exec(await readFile(join(dir,'drizzle',path),'utf8'));
    if (path.startsWith('0005')) db.exec("INSERT INTO desks(owner,client,payload) VALUES('existing','synthetic','{}')");
  }
  assert.equal(db.prepare('SELECT count(*) AS n FROM desks').get().n,1);
  const DB = {prepare(sql) { return {bind(...args) {
    return {first:() => db.prepare(sql).get(...args), all:() => ({results:db.prepare(sql).all(...args)}), run:() => ({meta:db.prepare(sql).run(...args)})};
  }}; }};
  const base = 'http://127.0.0.1:5173';
  const env = {DB,DESK_LOCAL:true,DESK_PRACTICE:true};
  const requestApi = (op, data={}, owner='owner', origin=base, runtime=env) => app.fetch(new Request(`${base}/api`, {
    method:'POST', headers:{origin,'content-type':'application/json',...(owner ? {'oai-authenticated-user-id':owner} : {})}, body:JSON.stringify({op,...data}),
  }),runtime);
  const html = await app.fetch(new Request(base),env);
  assert.match(await html.text(), /Prepare fictional follow-up/);
  assert.equal((await requestApi('practice:start',{goal},'')).status,401);
  assert.equal((await requestApi('practice:start',{goal},'owner','https://outside.example')).status,403);
  assert.equal((await requestApi('practice:start',{goal},'owner',base,{DB,DESK_PRACTICE:true})).status,404);
  assert.equal((await requestApi('practice:start',{goal},'owner',base,{DB,DESK_LOCAL:true})).status,404);
  for (const op of ['ask','mail','mailThread','files','fileRead','builtin','approve','agent:start','conversation:save','codelab:run','browser:open']) assert.equal((await requestApi(op)).status,403);
  assert.equal((await requestApi('codelab:list')).status,403);
  assert.equal((await requestApi('browser:status')).status,403);
  assert.equal((await requestApi('codelab:list',{},'owner',base,{DB})).status,422);
  assert.equal((await requestApi('browser:status',{},'owner',base,{DB})).status,422);
  assert.equal((await (await requestApi('status')).json()).practice,true);
  const {task:{id}} = await (await requestApi('practice:start',{goal})).json();
  assert.deepEqual((await (await requestApi('practice:list')).json()).ids,[id]);
  assert.equal((await requestApi('practice:get',{id},'another-owner')).status,404);
  assert.equal((await requestApi('practice:delete',{id})).status,200);
  assert.equal((await requestApi('practice:get',{id})).status,404);
});
