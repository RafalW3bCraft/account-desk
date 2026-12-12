import "./build.mjs";
import {createServer} from "node:http";
import {DatabaseSync} from "node:sqlite";
import {randomUUID} from "node:crypto";
import {mkdirSync,readFileSync,readdirSync} from "node:fs";
import {localProviders} from "./local-providers.mjs";
import app from "../dist/server/index.js";
mkdirSync(".local",{recursive:true});
const db=new DatabaseSync(process.env.DESK_DB||".local/desk.sqlite");
db.exec("CREATE TABLE IF NOT EXISTS migrations(name TEXT PRIMARY KEY)");
for(const f of readdirSync("drizzle").sort()){if(db.prepare("select 1 from migrations where name=?").get(f))continue;db.exec("BEGIN");try{db.exec(readFileSync("drizzle/"+f,"utf8"));db.prepare("insert into migrations values(?)").run(f);db.exec("COMMIT");}catch(e){db.exec("ROLLBACK");throw e;}}
const DB={prepare(sql){const st=db.prepare(sql);return {bind(...args){return {first:()=>st.get(...args),all:()=>({results:st.all(...args)}),run:()=>({meta:{changes:st.run(...args).changes}})};}};}};
const port=Number(process.env.PORT||process.argv.find((_,i,a)=>a[i-1]==="--port")||5173);
const extras=process.env.DESK_LOCAL_INTEGRATIONS==="1"?localProviders(process.env):null;
if(extras && process.env.DESK_HOST && process.env.DESK_HOST!=="127.0.0.1")throw Error("Local provider mode requires loopback.");
const server=createServer(async(req,res)=>{
 try{if(extras && !["127.0.0.1:"+port,"localhost:"+port].includes(req.headers.host)){res.writeHead(403);res.end();return;}
 const cookies=req.headers.cookie||"",match=cookies.match(/(?:^|; )desk_local=([\da-f-]{36})(?:;|$)/);
 const owner=match?.[1]||randomUUID();if(!match)res.setHeader("set-cookie","desk_local="+owner+"; Path=/; HttpOnly; SameSite=Lax");
 const h=new Headers();for(const [k,v] of Object.entries(req.headers))if(typeof v==="string")h.set(k,v);
 h.set("oai-authenticated-user-id",owner);
 let body="";for await(const chunk of req){body+=chunk;if(body.length>12000){res.writeHead(413);res.end();return;}}
 const url=new URL(req.url,"http://"+req.headers.host);
 // Managed preview proxy supplies the browser's HTTPS origin.
 if(h.get("x-forwarded-proto")==="https")url.protocol="https:";
 const response=await app.fetch(new Request(url,{method:req.method,headers:h,body:["GET","HEAD"].includes(req.method)?undefined:body}),{DB,extras},{});
 res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));
 }catch{res.writeHead(500);res.end("Local server error");}
});
server.listen(port,process.env.DESK_HOST||"127.0.0.1",()=>console.log("Account Desk on port "+port));
