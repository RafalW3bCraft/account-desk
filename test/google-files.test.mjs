import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readGoogleFiles } from '../live/google-files.mjs';
const account='reader@example.test';
function provider(result) {
  const calls=[];
  return {calls,get:async url=>{calls.push(new URL(url));return calls.length===1 ? {user:{emailAddress:account}} : result;}};
}
test('Drive search escapes literal prefixes, requests read-only scoped fields, and exposes only recognized file types', async () => {
  const p=provider({nextPageToken:'NEXT',files:[{id:'document_1',name:'Cedar',mimeType:'application/vnd.google-apps.document',version:'2',webViewLink:'https://invalid.test'},{id:'file_1',mimeType:'application/pdf'}]});
  const out=await readGoogleFiles(p.get,'drive_search',{query:"Cedar' or 'x\\y",pageToken:'PAGE',account});
  assert.equal(out.files.length,1);
  assert.equal(out.files[0].version,'2');
  assert.equal(out.nextPageToken,'NEXT');
  assert.match(p.calls[1].searchParams.get('q'),/name contains 'Cedar\\' or \\'x\\\\y'/);
  assert.equal(p.calls[1].searchParams.get('pageToken'),'PAGE');
  assert.equal(out.files[0].webViewLink,undefined);
});
test('Docs traverses nested tabs and text while refusing switched accounts', async () => {
  const p=provider({documentId:'id_1',title:'Cedar',revisionId:'provider-revision',tabs:[{tabProperties:{title:'Proposal',tabId:'t1'},documentTab:{body:{content:[{paragraph:{elements:[{textRun:{content:'Renewal\n'}}]}}]}},childTabs:[{tabProperties:{title:'Appendix',tabId:'t2'},documentTab:{body:{content:[]}}}]}]});
  const out=await readGoogleFiles(p.get,'docs_read',{id:'id_1',account});
  assert.equal(out.tabs[0].text,'Renewal\n');
  assert.equal(out.tabs[1].title,'Appendix');
  assert.equal(out.revision,'provider-revision');
  assert.equal(p.calls[1].searchParams.get('includeTabsContent'),'true');
  const changed=provider({});
  await assert.rejects(readGoogleFiles(changed.get,'docs_read',{id:'id_1',account:'elsewhere@example.test'}),/account changed/);
  assert.equal(changed.calls.length,1);
});
test('Sheets rejects unrestricted ranges before any reads; accepts quoted sheet names and preserves displayed cell values', async () => {
  const p=provider({range:"'Cedar Accounts'!A1:B2",majorDimension:'ROWS',values:[['Name','Count'],['Cedar',0]]});
  await assert.rejects(readGoogleFiles(p.get,'sheets_read',{id:'id_2',account,range:'A1:Z5000'}),/bounded A1/);
  assert.equal(p.calls.length,0);
  const out=await readGoogleFiles(p.get,'sheets_read',{id:'id_2',account,range:"'Cedar Accounts'!A1:B2"});
  assert.deepEqual(out.values,[['Name','Count'],['Cedar','0']]);
  assert.equal(p.calls[1].hostname,'sheets.googleapis.com');
  assert.equal(p.calls[1].searchParams.get('valueRenderOption'),'FORMATTED_VALUE');
});
