import { DatabaseSync } from 'node:sqlite';
import { cp, readdir, readFile, mkdtemp, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export async function liveWorker(t, binding, runtime = { DESK_LOCAL: true }, persistent = false) {
  const dir = await mkdtemp(join(tmpdir(),'desk-worker-'));
  const database = persistent ? join(dir,'worker.sqlite') : ':memory:';
  let db = new DatabaseSync(database);
  t.after(async () => { db.close(); await rm(dir,{recursive:true,force:true}); });
  for (const path of ['live','drizzle','.openai','package.json'])
    await cp(new URL(`../../${path}`,import.meta.url),join(dir,path),{recursive:true});
  await promisify(execFile)(process.execPath,['live/build.mjs'],{cwd:dir});
  const moduleUrl=pathToFileURL(join(dir,'dist/server/index.js'));
  let {default:app} = await import(moduleUrl);
  let generation=0;
  for (const file of (await readdir(join(dir,'drizzle'))).sort()) db.exec(await readFile(join(dir,'drizzle',file),'utf8'));
  const DB={prepare(sql){return {bind(...args){return {
    first:()=>db.prepare(sql).get(...args), all:()=>({results:db.prepare(sql).all(...args)}), run:()=>({meta:db.prepare(sql).run(...args)}),
  };}};}};
  const base='http://127.0.0.1:5173';
  return { get db(){return db;}, async restart(){
    if(!persistent) throw Error('A disk-backed fixture is required for restart.');
    db.close();
    db=new DatabaseSync(database);
    ({default:app}=await import(`${moduleUrl.href}?restart=${++generation}`));
  }, call: (data,owner='A') => app.fetch(new Request(`${base}/api`,{
    method:'POST',headers:{origin:base,'content-type':'application/json','oai-authenticated-user-id':owner},body:JSON.stringify(data),
  }),{DB,...runtime},{props:{CONNECTORS:binding}}) };
}
