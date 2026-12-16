import test from 'node:test';
import assert from 'node:assert/strict';
import {calendarFormatter,calendarInstants,calendarWeekEnd,calendarSlots,calendarConflict} from '../live/calendar.js';
const ny=calendarFormatter('America/New_York');
const ms=Date.parse;

test('rejects missing spring-forward wall time and identifies both fall-back instants',()=>{
  assert.deepEqual(calendarInstants(ny,'2027-03-14T02:30'),[]);
  assert.deepEqual(calendarInstants(ny,'2027-11-07T01:30'),[ms('2027-11-07T05:30Z'),ms('2027-11-07T06:30Z')]);
  assert.deepEqual(calendarInstants(ny,'2027-02-30T09:00'),[]);
  const half=calendarFormatter('Australia/Lord_Howe');
  const choices=calendarInstants(half,'2027-04-04T01:45');
  assert.equal(choices[1]-choices[0],1800000);
});
test('search windows span seven local days, not always 168 hours',()=>{
  assert.equal(calendarWeekEnd(ny,ms('2027-03-12T14:00Z')),ms('2027-03-19T13:00Z'));
  assert.equal(calendarWeekEnd(ny,ms('2027-11-05T13:00Z')),ms('2027-11-12T14:00Z'));
  assert.equal(calendarWeekEnd(ny,ms('2027-03-07T07:30Z')),ms('2027-03-14T07:00Z'));
});
test('working slots align to local half hours and preserve adjacent free time after conflicts',()=>{
  const first=ms('2027-03-12T21:40Z');
  const busy=[[ms('2027-03-15T13:00Z'),ms('2027-03-15T13:30Z')]];
  const slots=calendarSlots({formatter:ny,first,end:calendarWeekEnd(ny,first),busy,limit:2});
  assert.deepEqual(slots,['2027-03-15T13:30:00.000Z','2027-03-15T14:00:00.000Z']);
  assert.equal(calendarConflict(busy,ms('2027-03-15T13:30Z'),ms('2027-03-15T14:00Z')),false);
});

test('compiled Calendar binds selected account, validates zone before calls, and holds occupied events before dispatch',async t=>{
  const {liveWorker}=await import('./helpers/live-worker.mjs');
  const calls=[];
  let account='organizer@example.test', busy=[];
  const ok = structuredContent => ({status:'success',result:{structuredContent}});
  const {call}=await liveWorker(t,{async invoke(_id,method,args){
    calls.push({method,args});
    if(method==='list_calendars') return ok({calendars:[{primary:true,id:account,access_role:'owner'}]});
    if(method==='get_availability') return ok({calendars:[{busy}]});
    if(method==='create_event') return ok({id:'event-1'});
    throw new Error(`Unexpected ${method}`);
  }});
  const start=new Date(Math.ceil((Date.now()+3600000)/60000)*60000).toISOString();
  const invalid=await call({op:'free',start,zone:'invalid/zone'});
  assert.equal(invalid.status,422);
  assert.equal(calls.length,0);
  const found=await call({op:'free',start,zone:'America/New_York',any:true});
  assert.equal(found.status,200);
  const {slots,calendarAccount}=await found.json();
  assert.equal(calendarAccount,account);
  assert.deepEqual(calls[1].args.calendar_ids,[account]);
  const event={kind:'event',title:'Fixture meeting',start:slots[0],calendarAccount};
  const {nonce}=await (await call({op:'review',...event})).json();
  account='switched@example.test';
  const switched=await call({op:'approve',approved:true,nonce,...event});
  assert.equal(switched.status,422);
  assert.match((await switched.json()).error,/account changed/i);
  account=calendarAccount;
  busy=[{start:slots[0],end:new Date(ms(slots[0])+60000).toISOString()}];
  const held=await call({op:'approve',approved:true,nonce,...event});
  assert.equal(held.status,422);
  assert.match((await held.json()).error,/occupied/i);
  assert.equal(calls.filter(c=>c.method==='create_event').length,0);
});
