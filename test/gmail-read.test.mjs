import assert from 'node:assert/strict';
import test from 'node:test';
import { readGmail } from '../live/gmail-read.mjs';
const encoded = text => Buffer.from(text).toString('base64url');
const callFixture = (overrides={}) => {
  const urls=[];
  const call=async (url) => {
    const path=new URL(url).pathname.split('/').slice(-2).join('/');
    urls.push(url);
    return ({
      'me/profile':{emailAddress:'owner@example.test'},
      'me/messages':{messages:[{id:'a1',threadId:'t1'},{id:'a2',threadId:'t1'}],nextPageToken:'NEXT_1'},
      'messages/a1':{id:'a1',threadId:'t1',snippet:'example',payload:{headers:[{name:'Subject',value:'Cèdar'}]}},
      'threads/t1':{id:'t1',messages:[{id:'a1',threadId:'t1',internalDate:'1765120000000',payload:{mimeType:'multipart/mixed',parts:[
        {mimeType:'multipart/alternative',parts:[{mimeType:'text/plain',body:{data:encoded('Résumé — Cedar')}},{mimeType:'text/html',body:{data:encoded('<b>Duplicate</b>')}}]},
        {mimeType:'application/pdf',filename:'proposal.pdf',body:{attachmentId:'x',size:4234}},
      ]}},{id:'a2',threadId:'t1',payload:{mimeType:'text/html',body:{data:encoded('<p>Hello &amp; bye</p><script>do not show</script><img src="https://invalid">')}}}]},
      ...overrides,
    })[path];
  };
  return {urls,call};
};

test('Gmail search encodes query and page cursor, de-duplicates threads and returns actual identifiers', async () => {
  const {urls,call}=callFixture();
  const result=await readGmail(call,'search_emails',{query:'Cèdar & from:example.test',pageToken:'NEXT_0',account:'owner@example.test'});
  assert.equal(result.emails.length,1);
  assert.equal(result.emails[0].threadId,'t1');
  assert.equal(result.emails[0].subject,'Cèdar');
  assert.equal(result.nextPageToken,'NEXT_1');
  const url=new URL(urls[1]);
  assert.equal(url.searchParams.get('q'),'Cèdar & from:example.test');
  assert.equal(url.searchParams.get('pageToken'),'NEXT_0');
});

test('full thread reads multipart text and Unicode, with inert HTML fallback and metadata-only attachments', async () => {
  const {urls,call}=callFixture();
  const result=await readGmail(call,'get_thread',{id:'t1',account:'owner@example.test'});
  assert.equal(result.messages[0].body,'Résumé — Cedar');
  assert.deepEqual(result.messages[0].attachments,[{filename:'proposal.pdf',size:4234,mimeType:'application/pdf',attachmentId:'x',messageId:'a1'}]);
  assert.equal(result.messages[1].body,'Hello & bye');
  assert.equal(urls.length,2);
  assert.equal(new URL(urls[1]).searchParams.get('format'),'full');
  const other=callFixture();
  await assert.rejects(readGmail(other.call,'get_thread',{id:'t1',account:'other@example.test'}),/account changed/i);
  assert.equal(other.urls.length,1);
});

test('thread returns bounded excerpts and marks skipped content', async () => {
  const messages=Array.from({length:11},(_,i)=>({id:`m${i}`,threadId:'t1',payload:{mimeType:'text/plain',body:{data:encoded('x'.repeat(25000))}}}));
  const {call}=callFixture({'threads/t1':{id:'t1',messages}});
  const result=await readGmail(call,'get_thread',{id:'t1',account:'owner@example.test'});
  assert.equal(result.messages.length,10);
  assert.equal(result.messages[0].id,'m1');
  assert.equal(result.messages[0].body.length,24000);
  assert.equal(result.incomplete,true);
  assert.equal(result.messages[0].incomplete,true);
});
