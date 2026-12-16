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

test('fresh install creates all required owner-scoped tables and indexes', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  applyMigrations(db, source.pathname);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map((row) => row.name);
  for (const name of ['agent_artifacts','agent_evidence','agent_steps','agent_tasks','audit_events','connector_meta','conversations','conversation_messages','live_receipts','mcp_servers','memories','skills','practice_tasks','followup_checkpoints','mcp_connection_state'])
    assert.ok(tables.includes(name), 'missing table ' + name);
  const indexes = db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map((row) => row.name);
  for (const name of ['conversations_recent','agent_tasks_recent','agent_steps_order','audit_recent','live_recent','memories_recent','skills_recent','followup_recent'])
    assert.ok(indexes.includes(name), 'missing index ' + name);
  assert.equal(db.prepare('SELECT count(*) AS n FROM migrations').get().n, (await readdir(source)).filter((file) => file.endsWith('.sql')).length);
});

test('new tables survive backup, restore and restart without cross-owner loss', async t => {
  const root = await temp(t), path = join(root, 'backup.sqlite'), copy = join(root, 'restored.sqlite');
  let db = new DatabaseSync(path);
  applyMigrations(db, source.pathname);
  const now = Date.now();
  db.prepare('INSERT INTO conversations(owner,id,title,message_count,created,updated) VALUES(?,?,?,?,?,?)').run('A','c1','Cedar chat',1,now,now);
  db.prepare('INSERT INTO conversation_messages(owner,conversation_id,position,role,content,created) VALUES(?,?,?,?,?,?)').run('A','c1',0,'user','Cedar renewal',now);
  db.prepare('INSERT INTO agent_tasks(owner,id,title,goal,intent,status,plan,state,created,updated,expires) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run('A','t1','Follow-up','Find Cedar','client_followup','waiting_approval','{}','{}',now,now,now+1000);
  db.prepare('INSERT INTO agent_steps(owner,task_id,id,position,tool,title,status,depends_on,input,output) VALUES(?,?,?,?,?,?,?,?,?,?)').run('A','t1','s1',0,'gmail.search','Search','completed','[]','{}','{}');
  db.prepare('INSERT INTO agent_evidence(owner,task_id,id,step_id,source_type,source_id,retrieved) VALUES(?,?,?,?,?,?,?)').run('A','t1','e1','s1','gmail','thread_1',now);
  db.prepare('INSERT INTO agent_artifacts(owner,task_id,id,step_id,kind,title,content,created) VALUES(?,?,?,?,?,?,?,?)').run('A','t1','a1','s1','draft','Draft','Hello',now);
  db.prepare('INSERT INTO mcp_servers(owner,id,name,url,tools,protocol,requires_token,enabled,revision,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run('A','srv-0123456789ab','Tools','https://mcp.example.test/rpc','["read"]','legacy',0,0,'r1',now,now);
  db.prepare('INSERT INTO connector_meta(owner,provider,account,status,scopes,updated) VALUES(?,?,?,?,?,?)').run('A','google','a@example.test','connected','["gmail.readonly"]',now);
  db.prepare('INSERT INTO audit_events(owner,id,action,subject,outcome,detail,created) VALUES(?,?,?,?,?,?,?)').run('A','ev1','agent.create','client_followup','success','',now);
  db.prepare('VACUUM INTO ?').run(copy);
  db.close();
  db = new DatabaseSync(copy);
  try {
    applyMigrations(db, source.pathname);
    assert.equal(db.prepare('SELECT title FROM conversations WHERE owner=?').get('A').title, 'Cedar chat');
    assert.equal(db.prepare('SELECT count(*) AS n FROM conversation_messages WHERE owner=?').get('A').n, 1);
    assert.equal(db.prepare('SELECT status FROM agent_tasks WHERE owner=?').get('A').status, 'waiting_approval');
    assert.equal(db.prepare('SELECT count(*) AS n FROM agent_evidence WHERE owner=?').get('A').n, 1);
    assert.equal(db.prepare('SELECT count(*) AS n FROM agent_artifacts WHERE owner=?').get('A').n, 1);
    assert.equal(db.prepare('SELECT name FROM mcp_servers WHERE owner=?').get('A').name, 'Tools');
    assert.equal(db.prepare('SELECT count(*) AS n FROM connector_meta WHERE owner=?').get('A').n, 1);
    assert.equal(db.prepare('SELECT count(*) AS n FROM audit_events WHERE owner=?').get('A').n, 1);
    assert.equal(db.prepare('SELECT count(*) AS n FROM conversations WHERE owner=?').get('other').n, 0);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  } finally { db.close(); }
});
