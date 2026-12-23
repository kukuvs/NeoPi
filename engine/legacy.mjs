const safeName = /^[a-zA-Z][a-zA-Z0-9 _.-]{0,79}$/
const modelPattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/
const thinkingLevels = new Set(['off','minimal','low','medium','high','xhigh'])

function scalar(value) {
  const v=value.trim()
  if ((v.startsWith('"')&&v.endsWith('"'))||(v.startsWith("'")&&v.endsWith("'"))) return v.slice(1,-1)
  return v
}

// Parse inert text only. This intentionally supports the scalar/list subset used
// by Pi agent definitions and never interprets YAML tags, aliases, or code.
export function parseLegacy(source) {
  if (typeof source!=='string' || source.length>262144) throw new TypeError('Legacy agent source must be text under 256 KiB')
  const match=source.match(/^---\s*\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)([\s\S]*)$/)
  if (!match) return {roles:[],warnings:[],rejected:[{reason:'missing-frontmatter'}]}
  const fields={}; let currentList=null
  for (const line of match[1].split(/\r?\n/)) {
    if (/^\s*(?:#|$)/.test(line)) continue
    const item=line.match(/^\s+-\s+(.+)$/)
    if (item&&currentList) { fields[currentList].push(scalar(item[1])); continue }
    const pair=line.match(/^([A-Za-z][A-Za-z0-9_-]*):(?:\s*(.*))?$/)
    if (!pair) { currentList=null; continue }
    const [,key,raw='']=pair
    if (!raw.trim()) { fields[key]=[]; currentList=key }
    else { fields[key]=scalar(raw); currentList=null }
  }
  const sourceName=typeof fields.name==='string'?fields.name:''
  if (!safeName.test(sourceName) || /(?:https?:|file:|\\\\|\.\.)/i.test(sourceName))
    return {roles:[],warnings:[],rejected:[{name:sourceName,reason:'unsafe-name'}]}
  const id='legacy-'+sourceName.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,40)
  const warnings=[]
  const model=typeof fields.model==='string'&&modelPattern.test(fields.model)&&fields.model.split('/').every(part=>part!=='.'&&part!=='..')?fields.model:undefined
  if (fields.model!==undefined&&!model) warnings.push('invalid-model-assignment')
  const thinking=typeof fields.thinking==='string'&&thinkingLevels.has(fields.thinking)?fields.thinking:undefined
  if (fields.thinking!==undefined&&!thinking) warnings.push('invalid-thinking-level')
  for (const key of ['tools','tool','permissions','network','extensions']) if (fields[key]!==undefined) warnings.push('inert-privilege-field:'+key)
  const requestAllow=new Set(['workspace.read','workspace.grep','workspace.find','workspace.list','workspace.write','workspace.edit','context.search'])
  const legacyToolMap={read:'workspace.read',grep:'workspace.grep',find:'workspace.find',ls:'workspace.list',write:'workspace.write',edit:'workspace.edit',code_search:'code.search',role_memory:'memory.role.read',ctx_search:'context.search'}
  const declaredTools=[...(Array.isArray(fields.tools)?fields.tools:typeof fields.tools==='string'?fields.tools.replace(/[\[\]]/g,'').split(',').map(x=>x.trim()):[])]
  const requests=[...new Set([...(Array.isArray(fields.requests)?fields.requests:[]).filter(x=>requestAllow.has(x)),...declaredTools.map(x=>legacyToolMap[x.toLowerCase()]).filter(Boolean)])]
  if((fields.requests!==undefined&&(!Array.isArray(fields.requests)||fields.requests.some(x=>!requestAllow.has(x))))||declaredTools.some(x=>!legacyToolMap[x.toLowerCase()])) warnings.push('unsupported-privilege-request')
  const instructions=match[2].trim()
  // Links stay as inert prose: they are never opened or resolved. Refuse text
  // that looks like a copied credential so it cannot enter the public profile.
  if (/(?:\bsk-[A-Za-z0-9_-]{20,}|\bgh[pousr]_[A-Za-z0-9]{20,}|\bAKIA[0-9A-Z]{16}\b|\bBearer\s+[A-Za-z0-9._~-]{20,})/.test(instructions))
    return {roles:[],warnings,rejected:[{name:sourceName,reason:'credential-like-text'}]}
  return {roles:[{name:sourceName,id,model,thinking,instructions,sourceName,requests,warnings}],warnings,rejected:[]}
}
