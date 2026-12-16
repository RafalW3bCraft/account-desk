import test from 'node:test';
import assert from 'node:assert/strict';
import {liveWorker} from './helpers/live-worker.mjs';
import {parseSheetRow,updateSheetRow} from '../live/sheets-update.mjs';

const range="'Cedar Accounts'!B4:C4";
const id='doc_1', account='owner@example.test';
const args={id,range,sheetId:2,before:[['number',42],['empty']],row:['=1+2','Confirmed']};
const grid=(values)=>({spreadsheetId:id,sheets:[{properties:{sheetId:2,title:'Cedar Accounts'},data:[{startRow:3,startColumn:1,rowData:[{values}]}]}]});
const value=(userEnteredValue)=>({userEnteredValue});

test('exact row replacement uses literal stringValue and verifies the numeric tab and cells',async()=>{
  assert.deepEqual(parseSheetRow(range),{title:'Cedar Accounts',row:3,startColumn:1,width:2});
  assert.throws(()=>parseSheetRow('Sheet1!A1:A2'),/one row/);
  let write;
  const call=async(url,_token,body)=>{
    if(url.endsWith(':batchUpdate')) {write=body.requests[0].updateCells;return {spreadsheetId:id};}
    return write ? grid([value({stringValue:'=1+2'}),value({stringValue:'Confirmed'})]) : grid([value({numberValue:42})]);
  };
  assert.equal((await updateSheetRow(call,'fixture',args)).range,range);
  assert.deepEqual(write.start,{sheetId:2,rowIndex:3,columnIndex:1});
  assert.equal(write.fields,'userEnteredValue');
  assert.deepEqual(write.rows[0].values,[value({stringValue:'=1+2'}),value({stringValue:'Confirmed'})]);
  await assert.rejects(updateSheetRow(async()=>grid([value({formulaValue:'=1+2'})]),'fixture',args),/changed or contain formulas/);
});
test('compiled Worker previews old and new values, rejects changed cells, and dispatches one exact update',async t=>{
  const ok=structuredContent=>({status:'success',result:{structuredContent}});
  let before=args.before, writes=0;
  const {call}=await liveWorker(t,{async invoke(_id,method,input){
    if(method==='drive_identity') return ok({email:account});
    if(method==='sheets_snapshot') return ok({id,range,sheetId:2,width:2,before});
    if(method==='sheets_update') {
      writes++;
      assert.deepEqual(input.before,before);
      assert.deepEqual(input.row,args.row);
      return ok({range,result:'fixture verified'});
    }
    throw Error('Unexpected provider operation');
  }});
  const action={kind:'sheetUpdate',account,id,range,row:args.row};
  const reviewed=await (await call({op:'review',...action})).json();
  assert.deepEqual(reviewed.review['existing cell values'],args.before);
  assert.deepEqual(reviewed.review.row,args.row);
  before=[['number',41],['empty']];
  const stale=await call({op:'approve',approved:true,nonce:reviewed.nonce,...action});
  assert.equal(stale.status,422);
  assert.match((await stale.json()).error,/cells.*changed/);
  assert.equal(writes,0);
  const {nonce}=await (await call({op:'review',...action})).json();
  assert.equal((await call({op:'approve',approved:true,nonce,...action})).status,200);
  assert.equal((await call({op:'approve',approved:true,nonce,...action})).status,422);
  assert.equal(writes,1);
});
