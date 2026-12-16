import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { cp, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { applyMigrations } from '../live/database.mjs';

const source=new URL('../drizzle/',import.meta.url);
async function temp(t) {
  const root=await mkdtemp(join(tmpdir(),'desk-migrations-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  return root;
}
test('populated baseline migrates without loss, supports restart and restoration from a disposable backup',async t=>{
  const root=await temp(t), dir=join(root,'migrations'), path=join(root,'live.sqlite'), copy=join(root,'restored.sqlite');
  await cp(source,dir,{recursive:true,filter:path=>!path.endsWith('.sql') || Number(basename(path).slice(0,4))<=5});
  let db=new DatabaseSync(path);
  applyMigrations(db,dir);
  assert.equal(db.prepare('SELECT count(*) AS n FROM migrations').get().n,6);
  db.prepare('INSERT INTO desks(owner,client,payload) VALUES(?,?,?)').run('A','Cedar','{"fixture":true}');
  db.prepare('INSERT INTO live_receipts(owner,fingerprint,kind,nonce,updated,state,receipt) VALUES(?,?,?,?,?,?,?)').run('A','f','draft','n',1,'uncertain',null);
  await cp(source,dir,{recursive:true});
  applyMigrations(db,dir);
  db.prepare('INSERT INTO memories(owner,id,content,created,updated) VALUES(?,?,?,?,?)').run('A','memo','Fixture',1,1);
  db.prepare('VACUUM INTO ?').run(copy);
  db.close();
  db=new DatabaseSync(copy);
  try {
    applyMigrations(db,dir);
    assert.equal(db.prepare('SELECT count(*) AS n FROM migrations').get().n,(await readdir(source)).length);
    assert.equal(db.prepare('SELECT payload FROM desks WHERE owner=?').get('A').payload,'{"fixture":true}');
    assert.equal(db.prepare('SELECT state FROM live_receipts WHERE owner=?').get('A').state,'uncertain');
    assert.equal(db.prepare('SELECT id FROM memories WHERE owner=?').get('A').id,'memo');
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  } finally {db.close();}
});
test('a failing migration rolls back both DDL and version, then retries safely',async t=>{
  const root=await temp(t);
  await cp(source,root,{recursive:true});
  await writeFile(join(root,'9999_test.sql'),'CREATE TABLE partial_fixture (id INT); INSERT INTO missing_table VALUES (1);');
  const db=new DatabaseSync(':memory:');
  try {
    assert.throws(()=>applyMigrations(db,root),/9999_test.sql rolled back/);
    assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name='partial_fixture'").get(),undefined);
    assert.equal(db.prepare("SELECT name FROM migrations WHERE name='9999_test.sql'").get(),undefined);
    await writeFile(join(root,'9999_test.sql'),'CREATE TABLE partial_fixture (id INT);');
    applyMigrations(db,root);
    assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE name='partial_fixture'").get());
    await rm(join(root,'9999_test.sql'));
    assert.throws(()=>applyMigrations(db,root),/Do not downgrade/);
  } finally {db.close();}
});

test('process exit during a write rolls back and two starters can migrate one disposable database',async t=>{
  const root=await temp(t), path=join(root,'concurrent.sqlite');
  const run=promisify(execFile);
  const module=new URL('../live/database.mjs',import.meta.url).href;
  const directory=new URL('../drizzle',import.meta.url).pathname;
  const script=`import {DatabaseSync} from 'node:sqlite'; import {applyMigrations} from ${JSON.stringify(module)};
    const db=new DatabaseSync(process.argv[1]); applyMigrations(db,process.argv[2]); db.close();`;
  const args=['--input-type=module','-e',script,path,directory];
  await Promise.all([run(process.execPath,args),run(process.execPath,args)]);
  const interrupted=`import {DatabaseSync} from 'node:sqlite';
    const db=new DatabaseSync(process.argv[1]); db.exec('BEGIN IMMEDIATE; CREATE TABLE interrupted(id INTEGER);'); process.exit(13);`;
  await assert.rejects(run(process.execPath,['--input-type=module','-e',interrupted,path]),{code:13});
  const db=new DatabaseSync(path);
  try {
    applyMigrations(db,directory);
    assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name='interrupted'").get(),undefined);
    assert.equal(db.prepare('SELECT count(*) AS n FROM migrations').get().n,(await readdir(source)).filter(file=>file.endsWith('.sql')).length);
  } finally {db.close();}
});
