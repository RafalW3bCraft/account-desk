// Build a UTF-8 text/plain reply message for Gmail. Header values must be
// validated by the caller; this helper rejects line breaks to prevent injection.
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
  if (inReplyTo && !/^[a-zA-Z0-9_@.<>.-]{1,512}$/.test(inReplyTo)) throw Error('Invalid reply source.');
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
