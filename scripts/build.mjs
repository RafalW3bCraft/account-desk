import {readFile,mkdir,writeFile,cp} from "node:fs/promises";
const map={};
for(const [path,name,type] of [["/","index.html","text/html"],["/app.js","app.js","text/javascript"],["/styles.css","styles.css","text/css"],["/portal","portal.html","text/html"],["/portal.js","portal.js","text/javascript"]])map[path]=[await readFile("web/"+name,"utf8"),type+"; charset=utf-8"];
const assets="const assets = "+JSON.stringify(map)+";\n";
const model=await readFile("src/agent.mjs","utf8"),server=await readFile("src/server.mjs","utf8");
await mkdir("dist/server",{recursive:true});await mkdir("dist/.openai",{recursive:true});
await writeFile("dist/server/index.js",assets+model.replace(/^export /gm,"")+"\n"+server.replace(/^import .*;$/gm,""));
await cp(".openai/hosting.json","dist/.openai/hosting.json");
await cp("drizzle","dist/drizzle",{recursive:true});
