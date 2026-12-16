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
