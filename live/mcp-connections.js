import { AssistantError } from "./providers.js";
export function configuredMcpServers(env, safeEndpoint) {
  const result=new Map(), urls=new Set();
  function add(id,name,url,tools,protocol,requiresToken,enabled) {
    if (!/^[a-z][a-z0-9-]{0,39}$/.test(id) || result.has(id) || typeof name!=='string' || !name.trim() || name.length>80 || /[\x00-\x1f]/.test(name)) return false;
    const server=typeof url==='string' && safeEndpoint(url);
    if (!server || urls.has(server) || !Array.isArray(tools) || !tools.length || tools.length>40 || tools.some(tool=>typeof tool!=='string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(tool))) return false;
    if (!['legacy','2026-07-28'].includes(protocol)) return false;
    urls.add(server);
    result.set(id,{id,name:name.trim(),server,tools:[...new Set(tools)],protocol,requiresToken:requiresToken===true || new URL(server).origin==='https://api.githubcopilot.com',enabled});
    return true;
  }
  if(env.DESK_MCP_URL) add('default','Default MCP server',env.DESK_MCP_URL,(env.DESK_MCP_TOOLS||'').split(',').map(value=>value.trim()).filter(Boolean),env.DESK_MCP_PROTOCOL==='2026-07-28'?'2026-07-28':'legacy',false,true);
  if (env.DESK_MCP_SERVERS) {
    let entries;
    try {entries=JSON.parse(env.DESK_MCP_SERVERS);} catch {throw new AssistantError('Invalid MCP server configuration. Ask the workspace administrator.');}
    if (!Array.isArray(entries) || entries.length>10 || entries.some(entry=>!entry || typeof entry.id!=='string' || !add(entry.id,entry.name,entry.url,entry.tools,entry.protocol??'legacy',entry.requiresToken,false)))
      throw new AssistantError('Invalid or duplicate MCP server configuration. Ask the workspace administrator.');
  }
  return [...result.values()];
}
export async function mcpConnectionState(db,owner,servers) {
  const stored=(await db.prepare('SELECT server_id,enabled,revision FROM mcp_connection_state WHERE owner=?').bind(owner).all()).results;
  const byId=new Map(stored.map(row=>[row.server_id,row]));
  const admin=servers.map(server=>{
    const state=byId.get(server.id);
    return {...server,enabled:state?Boolean(state.enabled):server.enabled,revision:state?.revision || 'initial',source:'admin'};
  });
  const own=(await db.prepare('SELECT * FROM mcp_servers WHERE owner=? ORDER BY created,id').bind(owner).all()).results.map(row=>({
    id:row.id,name:row.name,server:row.url,tools:JSON.parse(row.tools),protocol:row.protocol,
    requiresToken:Boolean(row.requires_token),enabled:Boolean(row.enabled),revision:row.revision,source:'owner',
  }));
  return [...admin,...own];
}
