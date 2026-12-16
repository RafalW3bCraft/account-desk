import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGmailMessage } from '../live/gmail-reply.mjs';
const decode = raw => Buffer.from(raw, 'base64url').toString('utf8');
test('threaded reply carries In-Reply-To and References with Unicode subject/body', () => {
  const raw = buildGmailMessage({ from: 'owner@example.test', to: 'client@example.test', subject: 'Re: Cèdar renewal', body: 'Résumé — merci', threadId: 'thread_1', inReplyTo: '<abc@example.test>' });
  const text = decode(raw);
  assert.match(text, /^From: owner@example\.test/m);
  assert.match(text, /^To: client@example\.test/m);
  assert.match(text, /^In-Reply-To: <abc@example\.test>/m);
  assert.match(text, /^References: <abc@example\.test>/m);
  const body = text.split('\r\n\r\n')[1].replaceAll('\r\n', '');
  assert.equal(Buffer.from(body, 'base64').toString('utf8'), 'Résumé — merci');
  assert.match(text, /Subject: =\?UTF-8\?B\?/);
});
test('reply builder rejects header injection and invalid thread or source IDs', () => {
  const base = { from: 'owner@example.test', to: 'client@example.test', subject: 'Hi', body: 'Body' };
  assert.throws(() => buildGmailMessage({ ...base, subject: 'Hi\r\nBcc: x@example.test' }), /incomplete/);
  assert.throws(() => buildGmailMessage({ ...base, threadId: '../thread' }), /thread/);
  assert.throws(() => buildGmailMessage({ ...base, inReplyTo: '<a@example.test>\r\nBcc: x' }), /source/);
});

test('threaded draft is verified by separate raw read and rejects wrong destination or changed stored bytes', async () => {
  const {writeGmailReply} = await import('../live/gmail-reply.mjs');
  const input={from:'owner@example.test',to:'reply@example.test',subject:'Re: Cedar',body:'a reviewed reply',threadId:'thread_1',sourceId:'msg_1'};
  const original={id:'msg_1',threadId:'thread_1',payload:{headers:[{name:'From',value:'Sender <sender@example.test>'},{name:'Reply-To',value:'reply@example.test'},{name:'Subject',value:'Cedar'},{name:'Message-ID',value:'<id+thread@example.test>'}]}};
  let saved, writes=0, changed=false;
  const call=async (url,_token,data)=>{
    if(url.includes('/messages/msg_1')) return original;
    if(url.endsWith('/drafts')) {writes++;saved=data.message;return {id:'d1',message:{id:'dmsg'}};}
    if(url.endsWith('/drafts/d1?format=raw')) return {id:'d1',message:{id:'dmsg',threadId:'thread_1',raw:changed?'eA':saved.raw}};
    throw Error('Unexpected request');
  };
  await assert.rejects(writeGmailReply(call,'mock','create_draft',{...input,to:'sender@example.test'}),/destination/);
  assert.equal(writes,0);
  assert.equal((await writeGmailReply(call,'mock','create_draft',input)).id,'d1');
  assert.equal(writes,1);
  changed=true;
  await assert.rejects(writeGmailReply(call,'mock','create_draft',input),/could not be verified/);
});
