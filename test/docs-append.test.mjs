import test from 'node:test';
import assert from 'node:assert/strict';
import { appendDoc } from '../live/google-write.mjs';
const tab = (id,text) => ({
  tabProperties:{title:id,tabId:id},
  documentTab:{body:{content:[{paragraph:{elements:[{textRun:{content:text}}]}}]}},
});
const doc=(revision,text)=>({documentId:'doc_1',revisionId:revision,title:'Cedar renewal',tabs:[tab('t1','Other tab\n'),tab('t2',text)]});
const input={id:'doc_1',revision:'rev_1',tabId:'t2',text:'Meeting note'};

test('Docs append checks revision and tab, sends writeControl, and verifies exact appended text', async () => {
  const calls=[];
  const call=async (url, _token, body) => {
    calls.push({url,body});
    if(url.includes(':batchUpdate')) return {documentId:'doc_1'};
    return calls.length===1 ? doc('rev_1','Existing note\n') : doc('rev_2','Existing note\nMeeting note\n');
  };
  const out=await appendDoc(call,input,'fixture');
  assert.equal(out.revision,'rev_2');
  assert.equal(calls.length,3);
  assert.deepEqual(calls[1].body.writeControl,{requiredRevisionId:'rev_1'});
  assert.deepEqual(calls[1].body.requests[0].insertText,{endOfSegmentLocation:{tabId:'t2'},text:'\nMeeting note'});
});
test('Docs rejects stale, preexisting or different-tab text instead of claiming verification', async () => {
  await assert.rejects(appendDoc(async()=>doc('other','Existing note\n'),input,'fixture'),/changed/);
  let count=0;
  const unchanged=async url=> {
    count++;
    return url.includes(':batchUpdate') ? {documentId:'doc_1'} : doc(count===1?'rev_1':'rev_2','Existing note\nMeeting note\n');
  };
  await assert.rejects(appendDoc(unchanged,input,'fixture'),/could not be read back/);
  assert.equal(count,3);
});
