import test from 'node:test';
import assert from 'node:assert/strict';
import { appendSheetRow } from '../live/google-write.mjs';
function fake() {
  const calls=[];
  const call=async (url, token, body) => {
    calls.push({url,body});
    if (url.includes(':append')) return {updates:{updatedRange:"'Cedar Accounts'!A3:C3"}};
    if (url.includes('A3%3AC3')) return {range:"'Cedar Accounts'!A3:C3",values:[['Cedar','1200','Confirmed']]};
    return {range:"'Cedar Accounts'!A1:C2",values:[]};
  };
  return {calls,call};
}
test('Sheets append uses RAW literal values, bounds the range, and verifies read-back', async () => {
  const {calls,call}=fake();
  const out=await appendSheetRow(call,{id:'sheet_1',range:"'Cedar Accounts'!A1:C2",row:['Cedar','1200','Confirmed']},'token');
  assert.equal(out.range,"'Cedar Accounts'!A3:C3");
  assert.equal(calls.length,3);
  assert.match(calls[1].url,/valueInputOption=RAW/);
  assert.deepEqual(calls[1].body,{values:[['Cedar','1200','Confirmed']]});
});
test('Sheets append rejects bad ranges and unverified rows before claiming success', async () => {
  await assert.rejects(appendSheetRow(async()=>({}),{id:'sheet_1',range:'A1:Z5000',row:['x']},'token'),/bounded|valid/);
  const wrong={call:async url=>{if(url.includes(':append'))return {updates:{updatedRange:'Sheet1!A3:A3'}};if(url.includes('A3'))return {values:[['different']]};return {range:'Sheet1!A1:A2',values:[]};}};
  await assert.rejects(appendSheetRow(wrong.call,{id:'sheet_1',range:'Sheet1!A1:A2',row:['x']},'token'),/verified/);
});
