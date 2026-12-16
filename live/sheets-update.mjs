// Local adapter for one exact cell or contiguous row segment. The write uses
// the numeric tab ID (not the mutable title) and only changes userEnteredValue.
const sheetApi = 'https://sheets.googleapis.com/v4/spreadsheets';
const idOk = id => typeof id==='string' && /^[a-zA-Z0-9_-]{1,160}$/.test(id);
function column(value) {return [...value].reduce((n,c)=>n*26+c.charCodeAt(0)-64,0)-1;}
export function parseSheetRow(range) {
  if(typeof range!=='string' || range.length>180) throw Error('Enter an explicit sheet and a single A1 row segment.');
  const match=/^(?:'((?:[^'\x00-\x1f]|'')+)'|([A-Za-z0-9_]+))!([A-Z]{1,3})([1-9]\d{0,6})(?::([A-Z]{1,3})([1-9]\d{0,6}))?$/.exec(range);
  if(!match) throw Error('Enter an explicit sheet and a single A1 row segment, such as Sheet1!A4:C4.');
  const startColumn=column(match[3]), endColumn=column(match[5]||match[3]);
  const row=Number(match[4])-1, width=endColumn-startColumn+1;
  if(width<1 || width>20 || match[6] && match[6]!==match[4]) throw Error('Select one row of up to 20 cells.');
  return {title:match[2] || match[1].replaceAll("''","'"),row,startColumn,width};
}
function cellValue(cell) {
  const v=cell?.userEnteredValue;
  if (v==null || Object.keys(v).length===0) return ['empty'];
  if (Object.keys(v).length===1) {
    if (typeof v.stringValue==='string') return ['text',v.stringValue];
    if (typeof v.formulaValue==='string') return ['formula',v.formulaValue];
    if (typeof v.boolValue==='boolean') return ['boolean',v.boolValue];
    if (Number.isFinite(v.numberValue)) return ['number',v.numberValue];
  }
  throw Error('The sheet contains an unsupported cell value.');
}
export async function readSheetSnapshot(call,token,{id,range}) {
  if(!idOk(id)) throw Error('Invalid spreadsheet ID.');
  const target=parseSheetRow(range);
  const query=new URLSearchParams({ranges:range,fields:'spreadsheetId,sheets(properties(sheetId,title),data(startRow,startColumn,rowData(values(userEnteredValue)))'});
  const result=await call(`${sheetApi}/${id}?${query}`,token);
  const sheet=Array.isArray(result?.sheets) && result.sheets.length===1 ? result.sheets[0] : null;
  const grid=sheet?.data?.length===1 ? sheet.data[0] : null;
  const cells=grid?.rowData?.[0]?.values || [];
  if(result?.spreadsheetId!==id || sheet?.properties?.title!==target.title ||
      !Number.isSafeInteger(sheet?.properties?.sheetId) || sheet.properties.sheetId<0 || !grid ||
      (grid.startRow??0)!==target.row || (grid.startColumn??0)!==target.startColumn ||
      !Array.isArray(cells) || cells.length>target.width || (grid.rowData?.length??0)>1)
    throw Error('Spreadsheet response did not match the reviewed location.');
  const before=Array.from({length:target.width},(_,index)=>cellValue(cells[index]));
  if(JSON.stringify(before).length>20000) throw Error('Existing cell values are too large to review safely.');
  return {id,range,sheetId:sheet.properties.sheetId,width:target.width,before};
}
export async function updateSheetRow(call,token,args) {
  const target=parseSheetRow(args.range);
  if(!Array.isArray(args.row) || args.row.length!==target.width ||
      args.row.some(value=>typeof value!=='string' || !value.length || value.length>1500 || /[\x00-\x1f]/.test(value)))
    throw Error('Enter a non-empty literal string for each cell of the range.');
  const current=await readSheetSnapshot(call,token,args);
  if(current.sheetId!==args.sheetId || JSON.stringify(current.before)!==JSON.stringify(args.before) || current.before.some(([type])=>type==='formula'))
    throw Error('The reviewed Sheet cells changed or contain formulas. No write was attempted.');
  const out=await call(`${sheetApi}/${args.id}:batchUpdate`,token,{
    requests:[{updateCells:{
      start:{sheetId:current.sheetId,rowIndex:target.row,columnIndex:target.startColumn},
      rows:[{values:args.row.map(stringValue=>({userEnteredValue:{stringValue}}))}],
      fields:'userEnteredValue',
    }}],
  });
  if(out?.spreadsheetId!==args.id) throw Error('No matching spreadsheet receipt.');
  const verified=await readSheetSnapshot(call,token,args);
  if(verified.sheetId!==args.sheetId || JSON.stringify(verified.before)!==JSON.stringify(args.row.map(value=>['text',value])))
    throw Error('Could not verify the exact written cells. Check the spreadsheet before retrying.');
  return {range:args.range,result:'Literal cells updated and read back.'};
}
