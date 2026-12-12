import test from "node:test";
import assert from "node:assert/strict";
import {initial,act,classify,slots} from "../src/agent.mjs";

const onboard=()=>{const state=initial();const step=(name,data)=>act(state,"acme",name,data);
 step("plan",{prompt:"Onboard Acme Studio and prepare a follow-up email"});step("register");return {state,step};};
function draft(){const run=onboard();run.step("verify",{token:run.state.portal.token});run.step("profile");run.step("draft");return run;}

test("routes the three supported intents and asks about unknown requests",()=>{
 for(const [text,intent] of [["Onboard a partner","onboard"],["prepare a call briefing","brief"],["book a calendar slot","followup"],["xyzzy",null]])assert.equal(classify(text),intent);
});
test("registration retry keeps one verification email",()=>{const {state,step}=onboard();const first=state.portal.token;step("register");assert.equal(state.mail.length,1);assert.equal(state.portal.token,first);});
test("expired link cannot verify and a fresh registration can resume",()=>{const {state,step}=onboard();state.portal.expires=0;const old=state.portal.token;assert.throws(()=>step("verify",{token:old}),/expired/);step("register");assert.notEqual(state.portal.token,old);assert.throws(()=>step("verify",{token:old}),/match/);step("verify",{token:state.portal.token});assert.ok(state.reference);});
test("returning sign-in preserves the original portal reference",()=>{const {state,step}=draft();const ref=state.reference;step("signout");assert.throws(()=>step("profile"),/Sign into/);step("login");step("login");const links=state.mail.filter(x=>x.kind==="login");assert.equal(links.length,1);step("confirm-login",{token:links[0].token});assert.equal(state.reference,ref);assert.ok(state.session);});
test("changed drafts need a new approval and repeated sends produce one receipt",()=>{const {state,step}=draft();step("edit",{v:1,body:"Revised text"});assert.throws(()=>step("send",{v:1}),/latest/);step("send",{v:2});step("send",{v:2});assert.equal(state.mail.filter(m=>m.kind==="delivery").length,1);assert.equal(state.mail[0].body,"Revised text");assert.throws(()=>step("edit",{v:2,body:"late"}));});
test("Slack recovery preserves completed mail, Notion and GitHub steps",()=>{const {state,step}=draft();step("send",{v:1});step("sync");assert.equal(state.slackFailed,true);assert.equal(state.receipts.filter(r=>r.tool==="Slack").length,0);step("sync");step("sync");for(const tool of ["Mail","Notion","GitHub","Slack"])assert.equal(state.receipts.filter(r=>r.tool===tool).length,1);});
test("calendar respects working hours, weekends, and occupied slots",()=>{const start=new Date("2026-12-11T16:05:00Z");const available=slots(start);assert.equal(available[0],"2026-12-14T09:00:00.000Z");assert.ok(!slots(start,[available[0]]).includes(available[0]));});
