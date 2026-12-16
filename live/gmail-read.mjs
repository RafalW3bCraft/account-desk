// Local-only, read-only Gmail adapter. It never fetches attachment URLs or
// renders HTML. MIME alternatives are selected rather than duplicated.
export class GmailReadError extends Error {}
const gmail = 'https://gmail.googleapis.com/gmail/v1/users/me';
const idOk = value => typeof value==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
const short = (value,n) => typeof value==='string' ? value.slice(0,n) : '';
const headers = (part,name) => Array.isArray(part?.headers) ? short(part.headers.find(h => h?.name?.toLowerCase?.()===name)?.value,1000) : '';
// Conservative single-mailbox subset: no guessing from a list, group, comment
// or malformed address. Prefer an explicit Reply-To over From.
export function gmailReplyContext(part, account) {
  const explicit = headers(part,'reply-to');
  const field = (explicit || headers(part,'from')).trim();
  const bracket = /^(?:"[^"\r\n]*"|[^<>,"\r\n]*)\s*<([^<>]+)>$/.exec(field);
  const address = bracket ? bracket[1].trim() : field;
  const subject = headers(part,'subject').trim();
  if (!/^[a-z0-9_.+%-]{1,64}@[a-z0-9.-]+\.[a-z]{2,}$/i.test(address) || address.length>254 || address.toLowerCase()===account.toLowerCase() || !subject || /[\x00-\x1f]/.test(subject)) return null;
  const replySubject = /^re:\s*/i.test(subject) ? subject : 'Re: '+subject;
  return replySubject.length<=180 ? {address,subject:replySubject} : null;
}
const entities = {amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '};
function plainHtml(text) {
  return text.replace(/<!--[\s\S]*?(?:-->|$)/g,'')
    .replace(/<(script|style|head|template)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi,'')
    .replace(/<(?:br\b|\/(?:p|div|li|tr|h[1-6])\b)[^>]*>/gi,'\n')
    .replace(/<[^<>]*>/g,'').replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|amp|lt|gt|quot|apos|nbsp);/gi,(match,key)=>{
      const k=key.toLowerCase();
      if (Object.hasOwn(entities,k)) return entities[k];
      const n=k.startsWith('#x') ? parseInt(k.slice(2),16) : Number(k.slice(1));
      return n>0 && n<=0x10ffff && !(n>=0xd800 && n<=0xdfff) ? String.fromCodePoint(n) : match;
    }).trim();
}
function mimeText(root) {
  const attachments=[];
  let incomplete=false, count=0;
  function walk(part,depth) {
    if (!part || depth>12 || ++count>120) {incomplete=true; return {body:'',plain:false};}
    const mime=short(part.mimeType,100).toLowerCase();
    const filename=short(part.filename,240);
    if (filename || /^attachment\b/i.test(headers(part,'content-disposition'))) {
      attachments.push({filename:filename || '(unnamed attachment)', size:Number.isSafeInteger(part.body?.size) ? part.body.size : null, mimeType:mime, attachmentId:short(part.body?.attachmentId,500)});
      return {body:'',plain:false};
    }
    if (Array.isArray(part.parts) && part.parts.length) {
      if (part.parts.length>120) incomplete=true;
      const parts=part.parts.slice(0,120).map(child=>walk(child,depth+1));
      if (mime==='multipart/alternative') return parts.find(p=>p.plain && p.body) || parts.find(p=>p.body) || {body:'',plain:false};
      return {body:parts.map(p=>p.body).filter(Boolean).join('\n\n'),plain:parts.some(p=>p.plain)};
    }
    if (!['text/plain','text/html'].includes(mime) || part.body?.attachmentId) {
      if (mime || part.body?.attachmentId) incomplete=true;
      return {body:'',plain:false};
    }
    if (part.body?.size===0 && !part.body?.data) return {body:'',plain:mime==='text/plain'};
    const data=part.body?.data;
    if (typeof data!=='string' || data.length>180000 || !/^[a-zA-Z0-9_-]*={0,2}$/.test(data)) {
      incomplete=true;
      return {body:'',plain:false};
    }
    const charset=/\bcharset\s*=\s*"?([a-z0-9_-]+)/i.exec(headers(part,'content-type'))?.[1] || 'utf-8';
    let decoded;
    try {decoded=new TextDecoder(charset,{fatal:true}).decode(Buffer.from(data,'base64url'));}
    catch {incomplete=true; return {body:'',plain:false};}
    if (decoded.length>24000) incomplete=true;
    const text=decoded.slice(0,24000);
    return {body:mime==='text/plain' ? text : plainHtml(text),plain:mime==='text/plain'};
  }
  const result=walk(root,0);
  return {body:result.body.slice(0,24000),attachments,incomplete:incomplete || result.body.length>24000};
}
export async function readGmail(get,method,args) {
  const profile=await get(`${gmail}/profile?fields=emailAddress`);
  const account=profile?.emailAddress;
  if (typeof account!=='string' || !/^[^\s@]{1,120}@[^\s@]{1,120}$/.test(account)) throw new GmailReadError('Mailbox identity is unavailable.');
  if (args.account && account!==args.account) throw new GmailReadError('Mailbox account changed. Search again before opening more mail.');
  if (method==='search_emails') {
    const params=new URLSearchParams({maxResults:'5',q:args.query});
    if (args.pageToken) params.set('pageToken',args.pageToken);
    const page=await get(`${gmail}/messages?${params}`);
    const seen=new Set();
    const entries=(Array.isArray(page?.messages) ? page.messages.slice(0,5) : []).filter(m => {
      if (!idOk(m?.id) || !idOk(m?.threadId) || seen.has(m.threadId)) return false;
      seen.add(m.threadId);
      return true;
    });
    const emails=await Promise.all(entries.map(async m => {
      const item=await get(`${gmail}/messages/${m.id}?format=metadata&metadataHeaders=Subject`);
      if (item?.id!==m.id || item.threadId!==m.threadId) throw new GmailReadError('Message changed. Search again.');
      return {subject:headers(item.payload,'subject'), snippet:short(item.snippet,400), threadId:m.threadId};
    }));
    const nextPageToken=typeof page?.nextPageToken==='string' && /^[\x21-\x7e]{1,512}$/.test(page.nextPageToken) ? page.nextPageToken : undefined;
    return {account,emails,nextPageToken};
  }
  if (method!=='get_thread' || !idOk(args.id) || account!==args.account) throw new GmailReadError('Select a thread from the active mailbox.');
  const thread=await get(`${gmail}/threads/${args.id}?format=full`);
  if (thread?.id!==args.id || !Array.isArray(thread.messages)) throw new GmailReadError('Thread unavailable.');
  const messages=thread.messages.slice(-10).map(m => {
    if (!idOk(m?.id) || m.threadId!==args.id) throw new GmailReadError('Provider returned a mismatched thread message.');
    const date=Number(m.internalDate);
    const content=mimeText(m.payload);
    return {id:m.id,subject:headers(m.payload,'subject'),from:headers(m.payload,'from'),reply:gmailReplyContext(m.payload,account), date:Number.isFinite(date) && date>0 && date<8.64e15 ? new Date(date).toISOString() : null,...content,attachments:content.attachments.map(file=>({...file,messageId:m.id}))};
  });
  return {account,id:args.id,messages,incomplete:thread.messages.length>10 || messages.some(m=>m.incomplete)};
}
