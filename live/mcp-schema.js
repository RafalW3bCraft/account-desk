import { AssistantError } from "./providers.js";
// Fail-closed subset of JSON Schema for external tool parameters. Do not resolve
// references or execute schema-supplied regexes. Unsupported assertions stop the call.
const mcpSchemaAnnotations = new Set(['$schema','title','description','default','examples','deprecated','readOnly','writeOnly','$comment']);
const mcpSchemaAssertions = new Set(['type','enum','const','properties','required','additionalProperties','items','minItems','maxItems','minLength','maxLength','minimum','maximum']);
const mcpSchemaTypes = new Set(['object','array','string','number','integer','boolean','null']);
const mcpSchemaObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const mcpSchemaKey = key => !['__proto__','constructor','prototype'].includes(key);
function mcpCanonical(value) {
  if (Array.isArray(value)) return '['+value.map(mcpCanonical).join(',')+']';
  if (mcpSchemaObject(value)) return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+mcpCanonical(value[k])).join(',')+'}';
  return JSON.stringify(value);
}
export function validateMcpInput(schema,args) {
  let visited=0;
  function inspect(node,depth) {
    if (++visited>180 || depth>12 || !mcpSchemaObject(node)) throw new AssistantError('Unsupported or oversized MCP argument schema.');
    for (const key of Object.keys(node))
      if (!mcpSchemaAnnotations.has(key) && !mcpSchemaAssertions.has(key)) throw new AssistantError('This MCP tool uses unsupported schema constraints. No call was made.');
    if (Object.hasOwn(node,'type') && !mcpSchemaTypes.has(node.type)) throw new AssistantError('Unsupported MCP schema type.');
    if (Object.hasOwn(node,'properties')) {
      if (!mcpSchemaObject(node.properties)) throw new AssistantError('Invalid MCP properties.');
      for (const [name,child] of Object.entries(node.properties)) {
        if (!mcpSchemaKey(name) || name.length>100 || /[\x00-\x1f]/.test(name)) throw new AssistantError('Invalid MCP argument name.');
        inspect(child,depth+1);
      }
    }
    if (Object.hasOwn(node,'additionalProperties') && typeof node.additionalProperties!=='boolean') inspect(node.additionalProperties,depth+1);
    if (Object.hasOwn(node,'items')) inspect(node.items,depth+1);
    if (Object.hasOwn(node,'required') && (!Array.isArray(node.required) || node.required.length>100 || node.required.some(k=>typeof k!=='string'||!mcpSchemaKey(k)) || new Set(node.required).size!==node.required.length)) throw new AssistantError('Invalid MCP required arguments.');
    if (Object.hasOwn(node,'enum') && (!Array.isArray(node.enum) || !node.enum.length || node.enum.length>50 || node.enum.some(v=>v!==null && !['string','number','boolean'].includes(typeof v)))) throw new AssistantError('Unsupported MCP enum.');
    if (Object.hasOwn(node,'const') && node.const!==null && !['string','number','boolean'].includes(typeof node.const)) throw new AssistantError('Unsupported MCP constant.');
    for (const key of ['minItems','maxItems','minLength','maxLength'])
      if (Object.hasOwn(node,key) && (!Number.isSafeInteger(node[key]) || node[key]<0)) throw new AssistantError('Invalid MCP schema limit.');
    for (const key of ['minimum','maximum'])
      if (Object.hasOwn(node,key) && !Number.isFinite(node[key])) throw new AssistantError('Invalid MCP numeric limit.');
    for (const [min,max] of [['minimum','maximum'],['minLength','maxLength'],['minItems','maxItems']])
      if (node[min]>node[max]) throw new AssistantError('Invalid MCP schema bounds.');
  }
  function match(node,value) {
    const kind=value===null?'null':Array.isArray(value)?'array':typeof value;
    if (node.type==='integer' ? !Number.isSafeInteger(value) : node.type && node.type!==kind) return false;
    if (kind==='number' && (!Number.isFinite(value) || value<node.minimum || value>node.maximum)) return false;
    if (Object.hasOwn(node,'const') && node.const!==value || node.enum && !node.enum.includes(value)) return false;
    if (kind==='string') {
      const length=[...value].length;
      if(length<node.minLength || length>node.maxLength) return false;
    }
    if (kind==='array') {
      if (value.length<node.minItems || value.length>node.maxItems || node.items && !value.every(v=>match(node.items,v))) return false;
    }
    if (kind==='object') {
      if (node.required?.some(k=>!Object.hasOwn(value,k))) return false;
      for(const [key,v] of Object.entries(value)) {
        if (!mcpSchemaKey(key)) return false;
        if (node.properties && Object.hasOwn(node.properties,key)) {if (!match(node.properties[key],v)) return false;}
        else if (node.additionalProperties===false || mcpSchemaObject(node.additionalProperties) && !match(node.additionalProperties,v)) return false;
      }
    }
    return true;
  }
  inspect(schema,0);
  if (schema.type!=='object' || !match(schema,args)) throw new AssistantError('Arguments do not match the discovered MCP tool schema. No call was made.');
}
export async function mcpSchemaDigest(schema) {
  const bytes = new TextEncoder().encode(mcpCanonical(schema));
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(byte=>byte.toString(16).padStart(2,'0')).join('');
}
