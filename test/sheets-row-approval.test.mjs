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
  const dir = await mkdtemp(join(tmpdir(), 'desk-sheet-build-'));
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
  let account = 'owner@example.test';
  const binding = { async invoke(_id, method, args) {
    calls.push({ method, args });
    if (method === 'drive_identity') return { status: 'success', result: { structuredContent: { email: 'owner@example.test' } } };
    if (method === 'sheets_read') return { status: 'success', result: { structuredContent: { id: args.id, account, range: args.range, values: [] } } };
    if (method === 'sheets_append') return { status: 'success', result: { structuredContent: { range: "Sheet1!A3:C3", result: 'Row appended and read back.' } } };
    throw Error('unexpected ' + method);
  } };
  const base = 'http://127.0.0.1:5173';
  const call = (data) => app.fetch(new Request(base + '/api', {
    method: 'POST', headers: { origin: base, 'content-type': 'application/json', 'oai-authenticated-user-id': 'A' },
    body: JSON.stringify(data),
  }), { DB, ...runtime }, { props: { CONNECTORS: binding } });
  return { calls, call, setAccount: value => { account = value; } };
}
const row = { kind: 'sheetRow', id: 'sheet_1', range: 'Sheet1!A1:C2', row: ['Cedar', '1200', 'Confirmed'] };
test('Sheets row append binds exact range and values, rechecks sheet access, and records a receipt', async t => {
  const x = await fixture(t);
  const { nonce } = await (await x.call({ op: 'review', ...row })).json();
  const approved = await x.call({ op: 'approve', approved: true, nonce, ...row });
  assert.equal(approved.status, 200);
  assert.equal((await approved.json()).id, 'Sheet1!A3:C3');
  assert.equal(x.calls.filter(c => c.method === 'sheets_append').length, 1);
  assert.deepEqual(x.calls.find(c => c.method === 'sheets_append').args.row, row.row);
});
test('changed Sheet access holds before dispatch and changed row cannot reuse approval', async t => {
  const x = await fixture(t);
  const second = { ...row, row: ['Cedar', '1500', 'Pending'] };
  const { nonce } = await (await x.call({ op: 'review', ...second })).json();
  x.setAccount('other@example.test');
  const stale = await x.call({ op: 'approve', approved: true, nonce, ...second });
  assert.equal(stale.status, 422);
  assert.match((await stale.json()).error, /spreadsheet changed/i);
  assert.equal(x.calls.filter(c => c.method === 'sheets_append').length, 0);
  const changed = await x.call({ op: 'approve', approved: true, nonce, ...row, row: ['Other'] });
  assert.notEqual(changed.status, 200);
  assert.equal(x.calls.filter(c => c.method === 'sheets_append').length, 0);
});
test('Sheets row writes are local-only', async t => {
  const x = await fixture(t, {});
  const result = await x.call({ op: 'review', ...row });
  assert.equal(result.status, 422);
  assert.match((await result.json()).error, /local workspace/i);
});
