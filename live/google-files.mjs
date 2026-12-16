const drive = 'https://www.googleapis.com/drive/v3';
const docs = 'https://docs.googleapis.com/v1/documents';
const sheets = 'https://sheets.googleapis.com/v4/spreadsheets';
const documentType = 'application/vnd.google-apps.document';
const sheetType = 'application/vnd.google-apps.spreadsheet';
export class GoogleFilesError extends Error {}
const isId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,160}$/.test(value);
const str = (value, max) => typeof value === 'string' ? value.slice(0, max) : '';
const opaque = value => typeof value === 'string' && /^[\x21-\x7e]{1,512}$/.test(value);
const queryText = value => value.replaceAll('\\', '\\\\').replaceAll("'", "\\'");
export function sheetRangeOk(value) {
  // Explicit rectangle; no named ranges, open columns, or entire sheets.
  const match = /^(?:'(?:[^'\r\n]|'')+'!|[A-Za-z0-9_]+!)?([A-Z]{1,3})([1-9]\d{0,6}):([A-Z]{1,3})([1-9]\d{0,6})$/.exec(value);
  if (!match || value.length > 180) return false;
  const col = value => [...value].reduce((n, letter) => n * 26 + letter.charCodeAt(0) - 64, 0);
  const width = col(match[3]) - col(match[1]) + 1, height = Number(match[4]) - Number(match[2]) + 1;
  return width > 0 && width <= 20 && height > 0 && height <= 100;
}
function docOutput(result) {
  let remaining = 30000, omitted = false, visited = 0;
  const tabs = [];
  function bodyText(content, depth = 0) {
    if (!Array.isArray(content) || depth > 12) { omitted = true; return ''; }
    let text = '';
    for (const item of content) {
      if (++visited > 1200 || remaining <= 0) { omitted = true; break; }
      if (item?.paragraph && Array.isArray(item.paragraph.elements)) {
        for (const element of item.paragraph.elements) {
          const part = element?.textRun?.content;
          if (typeof part !== 'string') { omitted = true; continue; }
          if (++visited > 1200 || part.length > remaining) omitted = true;
          if (visited > 1200 || remaining <= 0) break;
          text += part.slice(0, remaining);
          remaining -= Math.min(part.length, remaining);
        }
      } else if (item?.table && Array.isArray(item.table.tableRows)) {
        for (const row of item.table.tableRows) {
          if (++visited > 1200 || remaining <= 0) { omitted = true; break; }
          const columns = [];
          for (const cell of Array.isArray(row?.tableCells) ? row.tableCells : []) {
            if (++visited > 1200 || remaining <= 0) { omitted = true; break; }
            columns.push(bodyText(cell?.content, depth + 1).trimEnd());
          }
          text += columns.join('\t') + '\n';
        }
      } else if (!item?.sectionBreak) omitted = true;
    }
    return text;
  }
  function visit(children, depth = 0) {
    if (!Array.isArray(children)) return;
    if (depth > 12) { omitted = true; return; }
    for (const tab of children) {
      if (tabs.length >= 30 || remaining <= 0) { omitted = true; break; }
      const { documentTab } = tab || {};
      if (Object.keys(documentTab?.footnotes || {}).length || Object.keys(documentTab?.headers || {}).length || Object.keys(documentTab?.footers || {}).length) omitted = true;
      tabs.push({title: str(tab?.tabProperties?.title, 180), tabId: str(tab?.tabProperties?.tabId, 160), text: bodyText(documentTab?.body?.content)});
      visit(tab?.childTabs, depth + 1);
    }
  }
  visit(result.tabs);
  if (!tabs.length) omitted = true;
  return {tabs, omitted};
}
export function extractDocText(result) {
  const output = docOutput(result);
  return { text: output.tabs.map(tab => tab.text).join('\n'), omitted: output.omitted };
}
export async function readGoogleFiles(get, method, args) {
  if (method === 'drive_search') {
    if (typeof args.query !== 'string' || !args.query.trim() || args.query.length > 160 || /[\x00-\x1f]/.test(args.query)) throw new GoogleFilesError('Enter a file name prefix.');
    if (args.pageToken && !opaque(args.pageToken)) throw new GoogleFilesError('Invalid Drive page token.');
  } else {
    if (!['docs_read','sheets_read'].includes(method) || !isId(args.id) || !args.account) throw new GoogleFilesError('Select a file from the current Drive account.');
    if (method === 'sheets_read' && !sheetRangeOk(args.range)) throw new GoogleFilesError('Enter a bounded A1 rectangle (up to 100 rows and 20 columns), such as Sheet1!A1:D10.');
  }
  const identity = await get(`${drive}/about?fields=user(emailAddress)`);
  const account = identity?.user?.emailAddress;
  if (typeof account !== 'string' || !/^[^\s@]{1,120}@[^\s@]{1,120}$/.test(account)) throw new GoogleFilesError('Drive account identity is unavailable.');
  if ((args.account || args.pageToken) && args.account !== account) throw new GoogleFilesError('Drive account changed. Search again before opening more files.');
  if (method === 'drive_search') {
    const params = new URLSearchParams({
      q: `trashed = false and (mimeType = '${documentType}' or mimeType = '${sheetType}') and name contains '${queryText(args.query.trim())}'`,
      fields: 'nextPageToken,incompleteSearch,files(id,name,mimeType,modifiedTime,version)', pageSize: '15', orderBy: 'modifiedTime desc', spaces: 'drive',
    });
    if (args.pageToken) params.set('pageToken', args.pageToken);
    const data = await get(`${drive}/files?${params}`);
    const files = (Array.isArray(data?.files) ? data.files : []).slice(0, 15).filter(file => isId(file?.id) && [documentType, sheetType].includes(file.mimeType)).map(file => ({
      id: file.id, title: str(file.name, 260), kind: file.mimeType === documentType ? 'doc' : 'sheet', modified: str(file.modifiedTime, 40), version: str(file.version, 40),
    }));
    return {account, files, ...(opaque(data?.nextPageToken) ? {nextPageToken:data.nextPageToken} : {}), incomplete: data?.incompleteSearch === true};
  }
  if (method === 'docs_read') {
    const result = await get(`${docs}/${args.id}?includeTabsContent=true&suggestionsViewMode=PREVIEW_WITHOUT_SUGGESTIONS`);
    if (result?.documentId !== args.id) throw new GoogleFilesError('Document unavailable or returned an unexpected ID.');
    return {account, id:args.id, title:str(result.title,260), revision:str(result.revisionId,512), ...docOutput(result)};
  }
  const result = await get(`${sheets}/${args.id}/values/${encodeURIComponent(args.range)}?majorDimension=ROWS&valueRenderOption=FORMATTED_VALUE`);
  if (typeof result?.range !== 'string' || result.majorDimension !== 'ROWS') throw new GoogleFilesError('Unexpected spreadsheet response.');
  const rows = Array.isArray(result.values) ? result.values : [];
  let omitted = rows.length > 100, remaining = 40000;
  const values = rows.slice(0,100).map(row => {
    if (!Array.isArray(row)) { omitted = true; return []; }
    if (row.length > 20) omitted = true;
    return row.slice(0,20).map(value => {
      if (!['string','number','boolean'].includes(typeof value)) { omitted = true; return ''; }
      const text = String(value), limit = Math.min(3000, remaining);
      if (text.length > limit) omitted = true;
      const output = text.slice(0,limit);
      remaining -= output.length;
      return output;
    });
  });
  return {account,id:args.id,range:str(result.range,200),values,omitted};
}
