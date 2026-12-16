import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { cp, readdir, readFile, mkdtemp, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function fixture(t, runtime = { DESK_LOCAL: true }) {
  const dir = await mkdtemp(join(tmpdir(), 'desk-doc-build-'));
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
  const calls = [];
  let revision = 'rev_1';
  const binding = { async invoke(_id, method, args) {
    calls.push({ method, args });
    if (method === 'drive_identity') return { status: 'success', result: { structuredContent: { email: 'owner@example.test' } } };
    if (method === 'docs_read') return { status: 'success', result: { structuredContent: { id: args.id, account: args.account, revision, tabs: [{tabId:"t1",text:"Existing\n"}] } } };
    if (method === 'docs_append') return { status: 'success', result: { structuredContent: { revision: 'rev_2', result: 'Document updated and read back.' } } };
    throw Error('unexpected ' + method);
  } };
  const base = 'http://127.0.0.1:5173';
  const call = (data) => app.fetch(new Request(base + '/api', {
    method: 'POST', headers: { origin: base, 'content-type': 'application/json', 'oai-authenticated-user-id': 'A' },
    body: JSON.stringify(data),
  }), { DB, ...runtime }, { props: { CONNECTORS: binding } });
  return { calls, call, setRevision: value => { revision = value; } };
}
const note = { kind: 'docNote', id: 'doc_1', revision: 'rev_1', tabId:'t1', account:'owner@example.test', text: 'Meeting note' };
test('Docs note approval binds revision, rechecks before dispatch, and verifies read-back receipt', async t => {
  const x = await fixture(t);
  const review = await x.call({ op: 'review', ...note });
  assert.equal(review.status, 200);
  const { nonce } = await review.json();
  const approved = await x.call({ op: 'approve', approved: true, nonce, ...note });
  assert.equal(approved.status, 200);
  assert.equal((await approved.json()).id, 'rev_2');
  assert.equal(x.calls.filter(c => c.method === 'docs_append').length, 1);
  assert.equal(x.calls.find(c => c.method === 'docs_append').args.revision, 'rev_1');
});
test('changed Doc revision holds before dispatch and changed approval fields are rejected', async t => {
  const x = await fixture(t);
  const second = { ...note, text: 'Second note' };
  const { nonce } = await (await x.call({ op: 'review', ...second })).json();
  x.setRevision('rev_other');
  const stale = await x.call({ op: 'approve', approved: true, nonce, ...second });
  assert.equal(stale.status, 422);
  assert.match((await stale.json()).error, /document changed/i);
  assert.equal(x.calls.filter(c => c.method === 'docs_append').length, 0);
  const mismatch = await x.call({ op: 'approve', approved: true, nonce, ...note, revision: 'rev_2' });
  assert.notEqual(mismatch.status, 200);
  assert.equal(x.calls.filter(c => c.method === 'docs_append').length, 0);
});
test('Docs note writes are local-only', async t => {
  const x = await fixture(t, {});
  const result = await x.call({ op: 'review', ...note });
  assert.equal(result.status, 422);
  assert.match((await result.json()).error, /local workspace/i);
});
