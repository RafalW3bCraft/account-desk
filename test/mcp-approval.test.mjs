import test from 'node:test';
import assert from 'node:assert/strict';
import {liveWorker} from './helpers/live-worker.mjs';
import {validateMcpInput,mcpSchemaDigest} from '../live/mcp-schema.js';

const good = {type:'object',properties:{title:{type:'string',minLength:1},count:{type:'integer',minimum:0}},required:['title'],additionalProperties:false};
const queue = 'https://mcp.example.test/desk';
test('schema checks supported assertions, rejects unsupported assertions, and hashes key-order independently', async()=>{
  validateMcpInput(good,{title:'Cedar',count:0});
  assert.throws(()=>validateMcpInput(good,{title:'',count:1}),/do not match/);
  assert.throws(()=>validateMcpInput(good,{title:'Cedar',count:1.5}),/do not match/);
  assert.throws(()=>validateMcpInput(good,{title:'Cedar',undeclared:true}),/do not match/);
  assert.throws(()=>validateMcpInput({...good,properties:{title:{$ref:'https://untrusted.test'}}},{title:'Cedar'}),/unsupported/);
  assert.equal(await mcpSchemaDigest(good),await mcpSchemaDigest({additionalProperties:false,required:['title'],properties:{count:good.properties.count,title:good.properties.title},type:'object'}));
});

test('configured MCP review binds discovered schema and refuses stale, wrong-server or replayed authorization',async t=>{
  let schema=good;
  const requests=[];
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    assert.equal(url,queue);
    const incoming=JSON.parse(options.body);
    requests.push(incoming.method);
    if(incoming.method==='notifications/initialized') return new Response(null,{status:202});
    const result = incoming.method==='initialize' ? {protocolVersion:'2025-06-18',capabilities:{tools:{}}}
      : incoming.method==='tools/list' ? {tools:[{name:'prepare',inputSchema:schema}]}
      : {content:[{type:'text',text:'Fixture only'}]};
    return Response.json({jsonrpc:'2.0',id:incoming.id,result});
  });
  const {call}=await liveWorker(t,{}, {DESK_LOCAL:true,DESK_MCP_URL:queue,DESK_MCP_TOOLS:'prepare'});
  const action={kind:'tool',tool:'prepare',destination:queue,args:{title:'Cedar'}};
  assert.equal((await call({op:'review',...action,destination:'https://wrong.example.test/'})).status,422);
  assert.equal(requests.length,0);
  assert.equal((await call({op:'review',...action,args:{title:123}})).status,422);
  const review=await (await call({op:'review',...action})).json();
  assert.match(review.review['schema revision'],/^[a-f0-9]{64}$/);
  schema={...good,description:'Changed after the first review'};
  const stale=await call({op:'approve',approved:true,nonce:review.nonce,...action});
  assert.equal(stale.status,422);
  assert.match((await stale.json()).error,/schema.*changed/i);
  assert.equal(requests.filter(method=>method==='tools/call').length,0);
  const {nonce}=await (await call({op:'review',...action})).json();
  assert.equal((await call({op:'approve',approved:true,nonce,...action})).status,200);
  assert.equal((await call({op:'approve',approved:true,nonce,...action})).status,422);
  assert.equal(requests.filter(method=>method==='tools/call').length,1);
});
