// Local-only Docs append helper. Callers must obtain explicit approval and
// recheck the document revision immediately before dispatch.
import { extractDocText } from './google-files.mjs';
const docs = 'https://docs.googleapis.com/v1/documents';
const docId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,160}$/.test(value);
const revision = value => typeof value === 'string' && /^[\x21-\x7e]{1,512}$/.test(value);
export async function appendDoc(call, args, token) {
  if (!docId(args.id) || !revision(args.revision)) throw Error('Document or revision is invalid.');
  if (typeof args.text !== 'string' || !args.text.trim() || args.text.length > 6000 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(args.text))
    throw Error('Note text must be 1–6,000 characters of plain text.');
  const before = await call(`${docs}/${args.id}?fields=revisionId`, token);
  if (before?.revisionId !== args.revision) throw Error('The document changed. Read it again and review a new note.');
  const inserted = await call(`${docs}/${args.id}:batchUpdate`, token, {
    requests: [{ insertText: { endOfSegmentLocation: { segmentId: '' }, text: '\n' + args.text } }],
    writeControl: { requiredRevisionId: args.revision },
  });
  if (inserted?.documentId && inserted.documentId !== args.id) throw Error('Document response did not match the requested file.');
  const after = await call(`${docs}/${args.id}?includeTabsContent=true`, token);
  if (!after || after.revisionId === args.revision) throw Error('Document revision did not change. Check the file before retrying.');
  const extracted = extractDocText(after);
  if (!extracted.text.includes(args.text)) throw Error('The appended note could not be read back from the document.');
  return { id: after.revisionId, revision: after.revisionId, result: 'Document updated and read back.' };
}
