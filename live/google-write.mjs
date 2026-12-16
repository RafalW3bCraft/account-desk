// Local-only Docs append helper. Callers must obtain explicit approval and
// recheck the document revision immediately before dispatch.
import { extractDocText, sheetRangeOk } from './google-files.mjs';
const docs = 'https://docs.googleapis.com/v1/documents';
const docId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,160}$/.test(value);
const revision = value => typeof value === 'string' && /^[\x21-\x7e]{1,512}$/.test(value);
export async function appendDoc(call, args, token) {
  if (!docId(args.id) || !docId(args.tabId) || !revision(args.revision)) throw Error('Document, tab or revision is invalid.');
  if (typeof args.text !== 'string' || !args.text.trim() || args.text.length > 6000 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(args.text))
    throw Error('Note text must be 1–6,000 characters of plain text.');
  const url=`${docs}/${args.id}?includeTabsContent=true&suggestionsViewMode=PREVIEW_WITHOUT_SUGGESTIONS`;
  const tabText = (result) => {
    if (result?.documentId!==args.id) throw Error('Document response did not match the requested file.');
    const {tabs,omitted}=extractDocText(result);
    const tab=tabs.find(item=>item.tabId===args.tabId);
    if (omitted || !tab?.text.endsWith('\n')) throw Error('This document has omitted or unsupported content and cannot be verified safely.');
    return tab.text;
  };
  const before = await call(url,token);
  if (before?.revisionId !== args.revision) throw Error('The document changed. Read it again and review a new note.');
  const beforeText=tabText(before);
  const inserted = await call(`${docs}/${args.id}:batchUpdate`, token, {
    requests: [{ insertText: { endOfSegmentLocation: { tabId:args.tabId }, text: '\n' + args.text } }],
    writeControl: { requiredRevisionId: args.revision },
  });
  if (inserted?.documentId !== args.id) throw Error('Document response did not match the requested file.');
  const after = await call(url,token);
  if (!revision(after?.revisionId) || after.revisionId===args.revision || tabText(after)!==beforeText+args.text+'\n')
    throw Error('The appended note could not be read back at the reviewed tab and location. Check the document before retrying.');
  return { id: after.revisionId, revision: after.revisionId, result: 'Document updated and read back.' };
}

const sheets = 'https://sheets.googleapis.com/v4/spreadsheets';
export async function appendSheetRow(call, args, token) {
  if (typeof args.id !== 'string' || !/^[a-zA-Z0-9_-]{1,160}$/.test(args.id) || !sheetRangeOk(args.range))
    throw Error('Select a valid spreadsheet range before appending.');
  if (!Array.isArray(args.row) || args.row.length < 1 || args.row.length > 20 ||
      args.row.some(value => typeof value !== 'string' || value.length > 2000 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value)))
    throw Error('Enter a row of 1–20 plain-text cell values.');
  const encoded = encodeURIComponent(args.range);
  const before = await call(`${sheets}/${args.id}/values/${encoded}?majorDimension=ROWS&valueRenderOption=FORMATTED_VALUE`, token);
  if (typeof before?.range !== 'string') throw Error('Spreadsheet range unavailable. Read the cells again.');
  const appended = await call(`${sheets}/${args.id}/values/${encoded}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, token, { values: [args.row] });
  const updatedRange = appended?.updates?.updatedRange;
  if (!sheetRangeOk(updatedRange)) throw Error('Spreadsheet append did not return a bounded updated range.');
  const verified = await call(`${sheets}/${args.id}/values/${encodeURIComponent(updatedRange)}?majorDimension=ROWS&valueRenderOption=FORMATTED_VALUE`, token);
  const values = Array.isArray(verified?.values) ? verified.values : [];
  if (values.length !== 1 || JSON.stringify(values[0]) !== JSON.stringify(args.row))
    throw Error('The appended row could not be verified. Read the sheet before retrying.');
  return { id: updatedRange, range: updatedRange, result: 'Row appended and read back.' };
}

// Exact literal text replacement in one reviewed tab. Replacement is only
// allowed when the exact text occurs once in the whole readable document.
export async function replaceDocText(call, args, token) {
  if (!docId(args.id) || !docId(args.tabId) || !revision(args.revision)) throw Error('Document, tab or revision is invalid.');
  if (typeof args.find !== 'string' || !args.find || args.find.length > 2000 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(args.find))
    throw Error('Enter 1–2,000 characters of exact text to replace.');
  if (typeof args.replace !== 'string' || args.replace.length > 2000 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(args.replace))
    throw Error('Enter up to 2,000 characters of literal replacement text.');
  const url = `${docs}/${args.id}?includeTabsContent=true&suggestionsViewMode=PREVIEW_WITHOUT_SUGGESTIONS`;
  const count = (text, needle) => text.split(needle).length - 1;
  const read = async (expectedRevision) => {
    const result = await call(url, token);
    if (result?.documentId !== args.id) throw Error('Document response did not match the requested file.');
    const { tabs, omitted } = extractDocText(result);
    if (omitted) throw Error('This document has omitted or unsupported content and cannot be verified safely.');
    const tab = tabs.find((item) => item.tabId === args.tabId);
    if (!tab) throw Error('The selected tab is unavailable. Read the document again.');
    const total = tabs.reduce((sum, item) => sum + count(item.text, args.find), 0);
    if (expectedRevision && result.revisionId !== expectedRevision) throw Error('The document changed. Read it again and review the replacement.');
    return { revision: result.revisionId, tabText: tab.text, total };
  };
  const before = await read(args.revision);
  if (before.total !== 1) throw Error('The exact text must occur once in the whole readable document. Adjust the text or edit in Google Docs.');
  const updated = await call(`${docs}/${args.id}:batchUpdate`, token, {
    requests: [{ replaceAllText: { containsText: { text: args.find, matchCase: true }, replaceText: args.replace } }],
    writeControl: { requiredRevisionId: args.revision },
  });
  if (updated?.documentId !== args.id) throw Error('Document response did not match the requested file.');
  const after = await read();
  if (!revision(after.revision) || after.revision === args.revision || after.tabText !== before.tabText.replace(args.find, args.replace))
    throw Error('The replacement could not be read back exactly. Check the document before retrying.');
  return { id: after.revision, revision: after.revision, result: 'Document text replaced and read back.' };
}

const driveApi = 'https://www.googleapis.com/drive/v3/files';
export async function createDriveDoc(call, args, token) {
  if (typeof args.title !== 'string' || !args.title.trim() || args.title.length > 200 || /[\x00-\x1f]/.test(args.title))
    throw Error('Enter a document title of 1–200 characters.');
  if (args.text !== undefined && (typeof args.text !== 'string' || args.text.length > 6000 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(args.text)))
    throw Error('Starter text must be up to 6,000 characters of plain text.');
  const created = await call(`${driveApi}?fields=id,name,mimeType`, token, { name: args.title.trim(), mimeType: 'application/vnd.google-apps.document' });
  if (!docId(created?.id) || created.name !== args.title.trim() || created.mimeType !== 'application/vnd.google-apps.document')
    throw Error('Drive did not confirm the new document.');
  if (args.text?.trim()) {
    const doc = await call(`${docs}/${created.id}?includeTabsContent=true`, token);
    const tabId = doc?.tabs?.[0]?.tabProperties?.tabId;
    if (!tabId) throw Error('The new document has no writable tab. Open it in Google Docs.');
    const inserted = await call(`${docs}/${created.id}:batchUpdate`, token, {
      requests: [{ insertText: { endOfSegmentLocation: { tabId }, text: args.text } }],
    });
    if (inserted?.documentId !== created.id) throw Error('The starter text could not be confirmed.');
    const check = await call(`${docs}/${created.id}?includeTabsContent=true`, token);
    const { tabs, omitted } = extractDocText(check);
    if (omitted || !tabs.some((tab) => tab.tabId === tabId && tab.text.includes(args.text.trim().slice(0, 80))))
      throw Error('The new document text could not be read back. Check Drive before retrying.');
  }
  const verified = await call(`${driveApi}/${created.id}?fields=id,name,mimeType`, token);
  if (verified?.id !== created.id || verified.name !== args.title.trim()) throw Error('The created file could not be verified.');
  return { id: created.id, result: 'Google Doc created and verified.' };
}

const calendarApi = 'https://www.googleapis.com/calendar/v3';
const eventIdOk = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(value);
const isoMinute = (value) => typeof value === 'string' && /^20\d\d-\d\d-\d\dT\d\d:\d\d:00\.000Z$/.test(value);
export async function updateCalendarEvent(call, args, token) {
  if (!eventIdOk(args.eventId) || !args.calendar_id || !isoMinute(args.start) || !isoMinute(args.end))
    throw Error('Select a valid event and future UTC interval.');
  const url = `${calendarApi}/calendars/${encodeURIComponent(args.calendar_id)}/events/${encodeURIComponent(args.eventId)}`;
  const updated = await call(url, token, { summary: args.title, start: { dateTime: args.start }, end: { dateTime: args.end } }, 'PATCH');
  if (updated?.id !== args.eventId) throw Error('Calendar did not confirm the updated event.');
  const verified = await call(url, token);
  if (verified?.id !== args.eventId || verified.summary !== args.title ||
      Date.parse(verified.start?.dateTime) !== Date.parse(args.start) || Date.parse(verified.end?.dateTime) !== Date.parse(args.end))
    throw Error('The updated event could not be read back exactly. Check Calendar before retrying.');
  return { id: args.eventId, result: 'Event updated and read back.' };
}
export async function deleteCalendarEvent(call, args, token) {
  if (!eventIdOk(args.eventId) || !args.calendar_id) throw Error('Select a valid event to cancel.');
  const url = `${calendarApi}/calendars/${encodeURIComponent(args.calendar_id)}/events/${encodeURIComponent(args.eventId)}`;
  let alreadyAbsent = false;
  try { await call(url, token, undefined, 'DELETE'); }
  catch (error) { if (error?.status === 404 || error?.status === 410) alreadyAbsent = true; else throw error; }
  let absent = alreadyAbsent;
  if (!absent) {
    try { await call(url, token); }
    catch (error) { if (error?.status === 404 || error?.status === 410) absent = true; }
  }
  if (!absent) throw Error('The cancellation could not be confirmed. Check Calendar before retrying.');
  return { id: args.eventId, result: alreadyAbsent ? 'Event was already cancelled or absent; confirmed absent.' : 'Event cancelled and confirmed absent.' };
}

const driveShareApi = 'https://www.googleapis.com/drive/v3/files';
export async function readDriveMeta(call, args, token) {
  if (!docId(args.id)) throw Error('Select a valid Drive file.');
  const meta = await call(`${driveShareApi}/${args.id}?fields=id,name,mimeType`, token);
  if (meta?.id !== args.id) throw Error('Drive file unavailable. Search again.');
  return { id: meta.id, name: String(meta.name || '').slice(0, 260), mimeType: String(meta.mimeType || '').slice(0, 160) };
}
export async function shareDriveFile(call, args, token) {
  if (!docId(args.fileId)) throw Error('Select a valid Drive file.');
  if (typeof args.email !== 'string' || !/^[a-z0-9_.+%-]{1,64}@[a-z0-9.-]+\.[a-z]{2,}$/i.test(args.email) || args.email.length > 254)
    throw Error('Enter one recipient email address.');
  if (!['reader', 'commenter', 'writer'].includes(args.role)) throw Error('Choose reader, commenter or writer access.');
  const created = await call(`${driveShareApi}/${args.fileId}/permissions?sendNotificationEmail=false&fields=id,emailAddress,role,type`, token, { type: 'user', role: args.role, emailAddress: args.email });
  if (!docId(created?.id) || created.emailAddress !== args.email || created.role !== args.role || created.type !== 'user')
    throw Error('Drive did not confirm the sharing permission.');
  const verified = await call(`${driveShareApi}/${args.fileId}/permissions/${created.id}?fields=id,emailAddress,role,type`, token);
  if (verified?.id !== created.id || verified.emailAddress !== args.email || verified.role !== args.role)
    throw Error('The sharing permission could not be verified. Check Drive before retrying.');
  return { id: created.id, result: 'Sharing permission added and verified. No email invitation was sent.' };
}
