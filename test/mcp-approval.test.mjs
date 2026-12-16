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

test('named servers require owner enablement and selected credentials, and disconnect invalidates old reviews',async t=>{
  const alpha='https://alpha.example.test/rpc', beta='https://beta.example.test/rpc';
  const server=(id,url)=>({id,name:id,url,tools:['prepare'],requiresToken:true});
  const contacted=[];
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    const incoming=JSON.parse(options.body);
    contacted.push({url,method:incoming.method,auth:options.headers.authorization});
    if(incoming.method==='notifications/initialized') return new Response(null,{status:202});
    const result=incoming.method==='initialize'?{protocolVersion:'2025-06-18',capabilities:{tools:{}}}
      :incoming.method==='tools/list'?{tools:[{name:'prepare',inputSchema:good}]}
      :{content:[{type:'text',text:'fixture'}]};
    return Response.json({jsonrpc:'2.0',id:incoming.id,result});
  });
  const {call}=await liveWorker(t,{}, {DESK_LOCAL:true,DESK_MCP_SERVERS:JSON.stringify([server('alpha',alpha),server('beta',beta)])});
  const action={kind:'tool',tool:'prepare',destination:alpha,mcpServer:'alpha',key:'fictional-scope',args:{title:'Cedar'}};
  assert.equal((await call({op:'review',...action})).status,422);
  assert.equal(contacted.length,0);
  const manage=(change)=>call({op:'mcpConnection',mcpServer:'alpha',change});
  assert.equal((await manage('enable')).status,200);
  assert.equal((await call({op:'review',...action},'other-owner')).status,422);
  assert.equal((await call({op:'review',...action,mcpServer:'beta'})).status,422);
  assert.equal((await call({op:'review',...action,key:undefined})).status,422);
  assert.equal(contacted.length,0);
  const {nonce}=await (await call({op:'review',...action})).json();
  assert.ok(nonce);
  assert.ok(contacted.every(item=>item.url===alpha && item.auth==='Bearer fictional-scope'));
  assert.equal((await manage('disconnect')).status,200);
  const stale=await call({op:'approve',...action,nonce,approved:true});
  assert.equal(stale.status,422);
  assert.equal(contacted.filter(item=>item.method==='tools/call').length,0);
  assert.equal((await manage('disable')).status,200);
  const status=await (await call({op:'status',mcpServer:'alpha'})).json();
  assert.deepEqual(status.mcpServers.map(x=>[x.id,x.enabled]),[['alpha',false],['beta',false]]);
  assert.deepEqual(status.approvedTools,[]);
});
