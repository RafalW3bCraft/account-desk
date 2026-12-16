import test from 'node:test';
import assert from 'node:assert/strict';
import { appendDoc } from '../live/google-write.mjs';
const encoded = text => Buffer.from(text).toString('base64url');
const doc = revision => ({documentId:'doc_1',revisionId:revision,title:'Cedar renewal',tabs:[{tabProperties:{title:'Notes',tabId:'t1'},documentTab:{body:{content:[{paragraph:{elements:[{textRun:{content:'Existing note\n' + (revision === 'rev_2' ? 'Meeting note' : '')}}]}}]}}}]});
function fake() {
  const calls=[];
  const call=async (url, token, body) => {
    calls.push({url,body});
    if (url.includes(':batchUpdate')) return {documentId:'doc_1'};
    if (url.includes('fields=revisionId')) return {revisionId:'rev_1'};
    return doc(url.includes('includeTabsContent') ? 'rev_2' : 'rev_1');
  };
  return {calls,call};
}
test('Docs append checks revision, sends writeControl, and verifies read-back text', async () => {
  const {calls,call}=fake();
  const out=await appendDoc(call,{id:'doc_1',revision:'rev_1',text:'Meeting note'},'token');
  assert.equal(out.revision,'rev_2');
  assert.equal(calls.length,3);
  assert.equal(calls[1].url,'https://docs.googleapis.com/v1/documents/doc_1:batchUpdate');
  assert.deepEqual(calls[1].body.writeControl,{requiredRevisionId:'rev_1'});
  assert.equal(calls[1].body.requests[0].insertText.text,'\nMeeting note');
});
test('Docs append refuses a changed revision before any write and refuses unverified read-back', async () => {
  const changed={call:async url=>url.includes('fields=revisionId')?{revisionId:'rev_other'}:{}};
  await assert.rejects(appendDoc(changed.call,{id:'doc_1',revision:'rev_1',text:'Note'},'token'),/changed/);
  let count=0;
  const unverified={call:async url=>{count++;if(url.includes(':batchUpdate'))return {documentId:'doc_1'};if(url.includes('fields=revisionId'))return {revisionId:'rev_1'};return doc('rev_2');}};
  await assert.rejects(appendDoc(unverified.call,{id:'doc_1',revision:'rev_1',text:'Missing text'},'token'),/read back/);
  assert.equal(count,3);
});
