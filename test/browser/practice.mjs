import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, firefox } from 'playwright';

const engine = process.env.DESK_BROWSER || 'chromium';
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
  const base=`http://127.0.0.1:${port}`;
  async function start() {
    child=spawn(process.execPath,['live/start.mjs','--practice'],{
      cwd:temp,env:{PATH:process.env.PATH,PORT:String(port)},stdio:['ignore','pipe','pipe'],
    });
    const current=child;
    let diagnostic='';
    current.stderr.on('data',bytes => { diagnostic=(diagnostic+bytes).slice(-3000); });
    for(let i=0;i<100;i++) {
      if (current.exitCode!==null) throw Error(`Practice server failed: ${diagnostic}`);
      if (await fetch(base,{signal:AbortSignal.timeout(500)}).then(res=>res.ok,()=>false)) return;
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    throw Error(`Practice server did not start: ${diagnostic}`);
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
  await page.goto(base);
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
  assert.deepEqual(errors,[]);
  console.log(`Practice browser workflow passed (${engine}).`);
} finally {
  try {await browser?.close();}
  finally { await stop(); await rm(temp,{recursive:true,force:true}); }
}
