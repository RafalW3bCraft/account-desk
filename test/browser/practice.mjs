import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const engine = process.env.DESK_BROWSER || 'chromium';
const mode = process.env.DESK_BROWSER_SCENARIO || 'practice';
if (!['practice','connected'].includes(mode)) throw Error('Choose the practice or connected browser scenario.');
if (!['chromium','firefox'].includes(engine)) throw Error('Choose chromium or firefox.');
const temp = await mkdtemp(join(tmpdir(),'desk-browser-'));
let child, browser;
async function stop() {
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited=once(child,'exit');
    child.kill();
    await exited;
  }
}
const probe=createServer();
try {
  for (const file of ['live','drizzle','.openai','package.json'])
    await cp(new URL(`../../${file}`,import.meta.url),join(temp,file),{recursive:true});
  probe.listen(0,'127.0.0.1');
  await once(probe,'listening');
  const port=probe.address().port;
  const closed=once(probe,'close');
  probe.close();
  await closed;
  const {chromium,firefox}=await import('playwright').catch(error=>{
    if(error.code==='ERR_MODULE_NOT_FOUND') throw Error('Install Playwright and its browsers before running this browser test.');
    throw error;
  });
  const statePath=join(temp,'fixture.json');
  if(mode==='connected') {
    await cp(new URL('./google-fixture.mjs',import.meta.url),join(temp,'google-fixture.mjs'));
    await writeFile(statePath,JSON.stringify({revision:'rev_initial',drafts:[]}),{mode:0o600});
  }
  const base=`http://127.0.0.1:${port}`;
  async function start() {
    const connected=mode==='connected';
    child=spawn(process.execPath,connected ? ['--import','./google-fixture.mjs','live/start.mjs'] : ['live/start.mjs','--practice'],{
      cwd:temp,env:{PATH:process.env.PATH,PORT:String(port),...(connected ? {DESK_BROWSER_FIXTURE:statePath,DESK_GOOGLE_TOKEN:'fictional-local-test-token'} : {})},stdio:['ignore','pipe','pipe'],
    });
    const current=child;
    let diagnostic='';
    current.stderr.on('data',bytes => { diagnostic=(diagnostic+bytes).slice(-3000); });
    for(let i=0;i<100;i++) {
      if (current.exitCode!==null) throw Error(`Account Desk fixture server failed: ${diagnostic}`);
      if (await fetch(base,{signal:AbortSignal.timeout(500)}).then(res=>res.ok,()=>false)) return;
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    throw Error(`Account Desk fixture server did not start: ${diagnostic}`);
  }
  await start();
  browser=await ({chromium,firefox})[engine].launch({
    headless:process.env.DESK_HEADED!=='1', ...(engine==='chromium' ? {chromiumSandbox:true} : {}),
  });
  const context=await browser.newContext({reducedMotion:'reduce',acceptDownloads:true});
  const page=await context.newPage();
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const click=(name)=>page.getByRole('button',{name,exact:true}).click();
  const visible=(text)=>page.getByText(text,{exact:false}).first().waitFor({state:'visible'});
  await context.route('**/*',route=>new URL(route.request().url()).origin===base ? route.continue() : route.abort());
  await page.goto(base);
  if(mode==='connected') {
    const state=async()=>JSON.parse(await readFile(statePath,'utf8'));
    await page.getByText('Prepare a connected client follow-up',{exact:true}).click();
    await page.getByLabel('Gmail query',{exact:true}).fill('Cedar renewal');
    await page.getByLabel('Proposal title prefix',{exact:true}).fill('Cedar');
    await click('Search for follow-up evidence');
    await page.getByLabel('Gmail thread',{exact:true}).selectOption('cedar_thread');
    await page.getByLabel('Google proposal',{exact:true}).selectOption('cedar_doc');
    await click('Read selected sources and availability');
    await visible('Follow-up evidence and previews');
    await click('Save follow-up references');
    await visible('Saved as Cedar renewal proposal');
    await click('Stage reply in Compose');
    await click('Review draft');
    await page.getByRole('button',{name:'Save Gmail draft',exact:true}).waitFor({state:'visible'});
    await writeFile(statePath,JSON.stringify({...await state(),revision:'rev_changed'}));
    await click('Save Gmail draft');
    await visible('The proposal changed');
    assert.equal((await state()).drafts.length,0);
    await page.getByRole('link',{name:'Assistant',exact:true}).click();
    await click('Find saved follow-ups');
    await click('Cedar renewal proposal');
    await click('Reopen and recheck sources');
    await visible('revision rev_changed');
    page.once('dialog',dialog=>dialog.accept());
    await click('Stage reply in Compose');
    await click('Review draft');
    await click('Save Gmail draft');
    await visible('read back');
    assert.equal((await state()).drafts.length,1);
    await stop();
    await start();
    await page.goto(base);
    await page.getByText('Prepare a connected client follow-up',{exact:true}).click();
    await click('Find saved follow-ups');
    await click('Cedar renewal proposal');
    await visible('draft: confirmed');
    await click('Reopen and recheck sources');
    await visible('Follow-up evidence and previews');
    assert.equal(await page.getByRole('button',{name:'Stage reply in Compose',exact:true}).count(),0);
    assert.equal((await state()).drafts.length,1);
  } else {
    await click('Use Cedar example');
    await click('Prepare fictional follow-up');
    await visible('Evidence read. Review each output separately.');
    for (const width of [320,375,768,1024,1366]) {
      await page.setViewportSize({width,height:800});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth), `horizontal overflow at ${width}px`);
    }
    await click('Review draft for approval');
    await click('Simulate occupied slot');
    await visible('Held because the cited evidence changed.');
    assert.equal(await page.getByRole('button',{name:'Approve and save practice draft',exact:true}).count(),0);
    await click('Refresh affected previews');
    await click('Review draft for approval');
    await click('Decline draft');
    await visible('Approval declined. Nothing was saved.');
    await click('Review draft for approval');
    await click('Approve and save practice draft');
    await visible('Verified practice receipt:');
    const receipt=await page.getByText('Verified practice receipt:',{exact:false}).textContent();
    const downloadPromise=page.waitForEvent('download');
    await click('Download verified draft');
    const download=await downloadPromise;
    const chunks=[];
    for await(const chunk of await download.createReadStream()) chunks.push(chunk);
    assert.match(Buffer.concat(chunks).toString(),/cedar-renewal-thread/);
    await stop();
    await start();
    await page.reload();
    await click('Find saved practice tasks');
    await page.getByRole('button',{name:/Open Cedar task /}).click();
    await visible(receipt);
    assert.equal(await page.getByRole('button',{name:'Approve and save practice draft',exact:true}).count(),0);
  }
  assert.deepEqual(errors,[]);
  console.log(`Account Desk ${mode} browser workflow passed (${engine}).`);
} finally {
  try {await browser?.close();}
  finally { await stop(); await rm(temp,{recursive:true,force:true}); }
}
