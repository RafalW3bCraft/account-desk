import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { cp, readdir, readFile, mkdtemp, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'desk-thread-build-'));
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
  let latestMessage = 'msg_1';
  const binding = { async invoke(_id, method, args) {
    calls.push({ method, args });
    if (method === 'get_profile') return { status: 'success', result: { structuredContent: { email: 'owner@example.test' } } };
    if (method === 'get_thread') return { status: 'success', result: { structuredContent: { id: args.id, account: args.account, messages: [{ id: latestMessage, reply:{address:"client@example.test",subject:"Re: Cedar renewal"} }] } } };
    if (method === 'create_draft') return { status: 'success', result: { structuredContent: { id: 'draft_1' } } };
    throw Error('unexpected ' + method);
  } };
  const base = 'http://127.0.0.1:5173';
  const call = (data) => app.fetch(new Request(base + '/api', {
    method: 'POST', headers: { origin: base, 'content-type': 'application/json', 'oai-authenticated-user-id': 'A' },
    body: JSON.stringify(data),
  }), { DB, DESK_LOCAL: true }, { props: { CONNECTORS: binding } });
  return { app, DB, calls, call, setLatest: value => { latestMessage = value; } };
}
const draft = { kind: 'draft', to: 'client@example.test', subject: 'Re: Cedar renewal', body: 'Hello', threadId: 'thread_1', inReplyTo: 'msg_1' };
test('thread-aware draft approval binds the source message and rechecks the thread before dispatch', async t => {
  const x = await fixture(t);
  const review = await x.call({ op: 'review', ...draft });
  assert.equal(review.status, 200);
  const { nonce } = await review.json();
  const approved = await x.call({ op: 'approve', approved: true, nonce, ...draft });
  assert.equal(approved.status, 200);
  assert.equal((await approved.json()).id, 'draft_1');
  assert.equal(x.calls.filter(c => c.method === 'create_draft').length, 1);
  assert.equal(x.calls.find(c => c.method === 'create_draft').args.thread_id, 'thread_1');
  assert.equal(x.calls.find(c => c.method === 'create_draft').args.in_reply_to, 'msg_1');
  // A changed thread holds a new approval before any write.
  const secondDraft = { ...draft, body: 'Second' };
  const second = await x.call({ op: 'review', ...secondDraft });
  const secondNonce = (await second.json()).nonce;
  x.setLatest('msg_2');
  const stale = await x.call({ op: 'approve', approved: true, nonce: secondNonce, ...secondDraft });
  assert.equal(stale.status, 422);
  assert.match((await stale.json()).error, /thread changed/i);
  assert.equal(x.calls.filter(c => c.method === 'create_draft').length, 1);
});
test('approval for one thread cannot be reused for another', async t => {
  const x = await fixture(t);
  const { nonce } = await (await x.call({ op: 'review', ...draft })).json();
  const changed = await x.call({ op: 'approve', approved: true, nonce, ...draft, threadId: 'thread_2' });
  assert.notEqual(changed.status, 200);
  assert.equal(x.calls.filter(c => c.method === 'create_draft').length, 0);
});
