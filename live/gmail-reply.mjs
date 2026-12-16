// Build a UTF-8 text/plain reply message for Gmail. Header values must be
// validated by the caller; this helper rejects line breaks to prevent injection.
import { gmailReplyContext } from './gmail-read.mjs';
const noBreak = value => typeof value === 'string' && value.length > 0 && !/[\r\n]/.test(value);
function encodeSubject(subject) {
  const parts = [];
  let piece = '';
  for (const character of subject) {
    if (Buffer.byteLength(piece + character) > 42) { parts.push(piece); piece = ''; }
    piece += character;
  }
  parts.push(piece);
  return parts.map(part => '=?UTF-8?B?' + Buffer.from(part, 'utf8').toString('base64') + '?=').join('\r\n ');
}
function messageId(value) {
  if (!noBreak(value)) throw Error('Reply source message ID is unavailable.');
  return value.startsWith('<') && value.endsWith('>') ? value : `<${value}>`;
}
export function buildGmailMessage({ from, to, subject, body, threadId, inReplyTo }) {
  if (![from, to, subject].every(noBreak) || typeof body !== 'string' || !body.trim())
    throw Error('Reply fields are incomplete.');
  if (threadId && !/^[a-zA-Z0-9_-]{1,128}$/.test(threadId)) throw Error('Invalid thread ID.');
  if (inReplyTo && !/^[a-zA-Z0-9_@.+%<>-]{1,512}$/.test(inReplyTo)) throw Error('Invalid reply source.');
  const headers = [
    'From: ' + from,
    'To: ' + to,
    'Subject: ' + encodeSubject(subject),
  ];
  if (inReplyTo) {
    const id = messageId(inReplyTo);
    headers.push('In-Reply-To: ' + id, 'References: ' + id);
  }
  headers.push(
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
  );
  const encodedBody = Buffer.from(body, 'utf8').toString('base64').match(/.{1,76}/g).join('\r\n');
  return Buffer.from(headers.concat('', encodedBody).join('\r\n'), 'utf8').toString('base64url');
}

const replyMail = 'https://gmail.googleapis.com/gmail/v1/users/me';
const validId = value => typeof value==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
export async function writeGmailReply(call, token, method, args) {
  if (!validId(args.threadId) || !validId(args.sourceId)) throw Error('Invalid Gmail thread or source.');
  const params = new URLSearchParams();
  params.set('format','metadata');
  for(const key of ['Message-ID','From','Reply-To','Subject']) params.append('metadataHeaders',key);
  const original=await call(`${replyMail}/messages/${args.sourceId}?${params}`,token);
  const context=gmailReplyContext(original?.payload,args.from);
  if (original?.id!==args.sourceId || original?.threadId!==args.threadId || context?.address!==args.to || context.subject!==args.subject)
    throw Error('The reviewed reply destination or source changed.');
  const inReplyTo=original.payload.headers.find(h=>h.name.toLowerCase()==='message-id')?.value;
  if (!inReplyTo || !/^<[a-zA-Z0-9_@.+%-]{1,510}>$/.test(inReplyTo)) throw Error('A supported Message-ID is required for this reply.');
  const raw=buildGmailMessage({...args,inReplyTo});
  const message={raw,threadId:args.threadId};
  if (method==='send_email') {
    const sent=await call(`${replyMail}/messages/send`,token,message);
    if (!validId(sent?.id) || sent.threadId!==args.threadId) throw Error('Could not confirm the sent message was threaded.');
    return sent;
  }
  if (method!=='create_draft') throw Error('Invalid Gmail write.');
  const saved=await call(`${replyMail}/drafts`,token,{message});
  if (!validId(saved?.id) || !validId(saved.message?.id)) throw Error('Draft identifier unavailable.');
  const verified=await call(`${replyMail}/drafts/${saved.id}?format=raw`,token);
  if (verified?.id!==saved.id || verified.message?.id!==saved.message.id || verified.message.threadId!==args.threadId ||
      typeof verified.message.raw!=='string' || !Buffer.from(verified.message.raw,'base64url').equals(Buffer.from(raw,'base64url')))
    throw Error('The draft changed or could not be verified byte for byte. Check Gmail before retrying.');
  return {id:saved.id,result:'Gmail draft saved in the reviewed thread and read back.'};
}
