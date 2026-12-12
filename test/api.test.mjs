import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync,readdirSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import "../scripts/build.mjs";
const {default:app}=await import("../dist/server/index.js");
function fixture(binding){
 const db=new DatabaseSync(":memory:");for(const f of readdirSync("drizzle").sort())db.exec(readFileSync("drizzle/"+f,"utf8"));
 const DB={prepare(sql){const st=db.prepare(sql);return {bind(...args){return {run:()=>({meta:{changes:st.run(...args).changes}}),first:()=>st.get(...args),all:()=>({results:st.all(...args)})};}};}};
 async function call(owner,client,path,data,origin="https://example.test"){
  const headers={"content-type":"application/json",origin};if(owner)headers["oai-authenticated-user-id"]=owner;
  const req=new Request("https://example.test/api/"+path+"?client="+client,{method:data?"POST":"GET",headers,body:data?JSON.stringify(data):undefined});
  const r=await app.fetch(req,{DB},{props:{CONNECTORS:binding}});return {code:r.status,...await r.json()};
 }
 async function act(action,fields={},owner="A",client="acme"){const {revision}=await call(owner,client,"state");return call(owner,client,"action",{action,revision,...fields});}
 async function setup(){await act("plan",{prompt:"onboard"});await act("register");const {state}=await call("A","acme","state");await act("verify",{token:state.portal.token});await act("profile");await act("draft");}
 return {call,act,setup};
}
test("separates workspace state across users and clients",async()=>{const x=fixture();await x.act("plan",{prompt:"onboard"});await x.act("register");const a=await x.call("A","acme","state");for(const [owner,client] of [["B","acme"],["A","north"]]){const o=await x.call(owner,client,"state");assert.equal(o.state.portal,null);assert.deepEqual(o.state.mail,[]);}assert.ok(a.state.portal.token);assert.equal((await x.call("","acme","state")).code,401);});
test("rejects outdated edits and cross-origin actions",async()=>{const x=fixture();const d={action:"plan",prompt:"onboard",revision:0};assert.equal((await x.call("A","acme","action",d,"https://other.example")).code,403);assert.equal((await x.call("A","acme","action",d)).code,200);assert.equal((await x.call("A","acme","action",d)).code,409);});
test("cannot double book between clients for the same user",async()=>{const x=fixture();await x.act("plan",{prompt:"schedule"}, "A","acme");await x.act("plan",{prompt:"schedule"},"A","north");const {slots}=await x.call("A","acme","state");assert.equal((await x.act("book",{slot:slots[0]})).code,200);assert.equal((await x.act("book",{slot:slots[0]},"A","north")).code,409);});
test("Gmail live self-test uses reviewed body, fixed recipient, and one invocation",async()=>{const calls=[];const x=fixture({invoke:async(...args)=>{calls.push(args);return {status:"success",result:{structuredContent:{id:"test-id"}}};}});await x.setup();const {revision}=await x.call("A","acme","state");const d={action:"live-send",revision,v:1,approved:true,to:"elsewhere@example.org"};for(let i=0;i<2;i++)assert.equal((await x.call("A","acme","live",d)).id,"test-id");assert.equal(calls.length,1);assert.equal(calls[0][2].to,"me");});
test("unknown live send outcome is held for reconciliation",async()=>{let calls=0;const x=fixture({invoke:async()=>{calls++;throw Error("connection dropped");}});await x.setup();const {revision}=await x.call("A","acme","state");const d={action:"live-send",revision,v:1,approved:true};assert.equal((await x.call("A","acme","live",d)).code,500);assert.equal((await x.call("A","acme","live",d)).code,409);assert.equal(calls,1);});
test("changed draft cannot be sent using previous review",async()=>{const x=fixture();await x.setup();await x.act("edit",{v:1,body:"Changed"});const {revision}=await x.call("A","acme","state");const r=await x.call("A","acme","live",{action:"live-send",revision,v:1,approved:true});assert.notEqual(r.code,200);});
test("live calendar conflict produces no external write",async()=>{const calls=[];const x=fixture({invoke:async(id,action)=>{calls.push(action);return {status:"success",result:{structuredContent:{events:[{id:"busy"}]}}};}});await x.act("plan",{prompt:"schedule"});const {slots}=await x.call("A","acme","state");await x.act("book",{slot:slots[0]});const {revision}=await x.call("A","acme","state");assert.equal((await x.call("A","acme","live",{action:"calendar-live",slot:slots[0],approved:true,revision})).code,409);assert.deepEqual(calls,["search_events"]);});
