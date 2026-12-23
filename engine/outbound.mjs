import {consentSuffix,readMode} from './core/prompt.mjs'
import {roleRoot} from './runtime/generated.mjs'
import { createHash } from 'node:crypto'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { profileInstructions } from './profile.mjs'
import { instructions } from './runtime/studio.mjs'
import {effectivePackage,resourceDigest} from './runtime/packages.mjs'

import {memoryEditorPrompt} from './runtime/memory-prompt.mjs'
export const coordinatorInstructions=readFileSync(new URL('./agents/coordinator/INSTRUCTIONS.md',import.meta.url),'utf8').trim()
export function coordinatorBody(profile){
  return effectivePackage(profile,'coordinator')?.instructions.trim()??coordinatorInstructions
}

const secret = /(?:\b(?:password|passwd|secret|token|credential|api[_ -]?key|client[_ -]?secret)\b\s*[:=]\s*\S+|\b[A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|API_KEY|ACCESS_KEY)[A-Z0-9_]*\s*=\s*\S+|\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[A-Z0-9]{16})\b|-----BEGIN [^-]+ PRIVATE KEY-----|\bBearer\s+\S{6,}|:\/\/[^\s/:]+:[^\s/@]+@)/iu
const local = /(?:\b[A-Z]:\\[^\s"'<>]+|\\\\[A-Za-z0-9._-]+\\[A-Za-z0-9$._-]+(?:\\[^\s"']*)?|(?:^|[\s"'=])\/(?:home|Users|root|tmp|private|var|etc|opt|mnt|Volumes|workspace)\/[^\s"']+|(?:^|[\s"'=])\\(?:Users|home|root|tmp|private|var|etc|opt|mnt|Volumes|workspace)\\[^\s"']+|\b~\/[^\s"']+)/iu

export function instructionHash(text) { return createHash('sha256').update(String(text)).digest('hex') }

export function resolveOutboundInstructions(profile, role) {
  if(role==='memory-editor')return memoryEditorPrompt
  const agent=join(profile,'agent')
  let body
  if(role==='coordinator')body=coordinatorBody(profile)
  else if(role.startsWith('user-')&&!effectivePackage(profile,role))body=instructions(agent,role)
  else {
    const source=readFileSync(join(roleRoot(agent),'agents',role+'.md'),'utf8')
    body=source.match(/^---\s*\r?\n[\s\S]*?\r?\n---\s*(?:\r?\n|$)([\s\S]*)$/)?.[1]?.trim()
  }
  if(!body)throw new Error('Role instructions are unavailable')
  const personal=profileInstructions(profile,role).trim()
  return bindInstructions(profile,role,body+(personal?'\n[Personal instructions within role policy]\n'+personal:''))
}

// Bind consent to the applicable user rules and the shipped instruction set,
// not to the changing user request, raw memory or the release version.
const policyFingerprint=instructionHash(['rules.ru.json','policies.json'].map(f=>readFileSync(new URL('./core/'+f,import.meta.url),'utf8').replaceAll('\r\n','\n')).join('\n'))
export function bindInstructions(profile,role,text){
  const pkg=effectivePackage(profile,role)
  const suffix=consentSuffix({profile,role})+(pkg?resourceDigest(pkg,profile):'')
  return text+'\n[policy '+policyFingerprint+' '+instructionHash(suffix)+' '+(role==='coordinator'?readMode(profile):'worker')+']'
}

const windowsPath=/\b[A-Z]:\\[^\s"'<>]+/giu
const unixPath=/(?:^|[\s"'=])\/(?:home|Users|root|tmp|private|var|etc|opt|mnt|Volumes|workspace)\/[^\s"']+/giu
export function sanitizeOutboundPayload(payload){
  const redactSystem=text=>text.replace(/\[NEOPI_STUDIO\]/gu,'').replace(windowsPath,'[local path]').replace(unixPath,' [local path]')
  if(!payload||typeof payload!=='object'||Array.isArray(payload))return payload
  const clean={...payload}
  function redactContent(value){
    if(typeof value==='string')return redactSystem(value)
    if(!Array.isArray(value))return value
    return value.map(part=>typeof part?.text==='string'&&['text','input_text'].includes(part.type)?{...part,text:redactSystem(part.text)}:part)
  }
  for(const key of ['system','systemPrompt','instructions'])if(Object.hasOwn(clean,key))clean[key]=redactContent(clean[key])
  for(const key of ['messages','input']){
    if(Array.isArray(clean[key]))clean[key]=clean[key].map(item=>
      ['system','developer'].includes(item?.role)&&(!item.type||item.type==='message')
        ?{...item,content:redactContent(item.content)}:item)
  }
  return clean
}

export function outboundPlanHash({action,role,provider,model,instructionHash:hash}) {
  return createHash('sha256').update(JSON.stringify({schema:1,action,role,provider,model,instructionHash:hash})).digest('hex')
}

export function inspectOutbound(payload) {
  let data
  try { data = JSON.stringify(payload) } catch { return { ok:false, reason:'unserializable' } }
  if (data === undefined) return { ok:false, reason:'empty' }
  const scan=(value)=>{
    if(typeof value==='string')return secret.test(value)?'secret':local.test(value)?'local_detail':null
    if(Array.isArray(value)){for(const item of value){const result=scan(item);if(result)return result}return null}
    if(value&&typeof value==='object'){
      for(const [key,item] of Object.entries(value)){
        const keyResult=scan(key);if(keyResult)return keyResult
        const result=scan(item);if(result)return result
      }
    }
    return null
  }
  const reason=scan(payload)
  if(reason)return {ok:false,reason}
  return { ok:true }
}

export function isOutboundAllowed(payload, { profile, role, instructions, provider, model } = {}) {
  const scan = inspectOutbound(payload)
  if (!scan.ok) return scan
  if (!profile || !role || !instructions || !provider || !model) return { ok:false, reason:'no_consent' }
  const path = join(profile, 'outbound-policy.json')
  if (!existsSync(path)) return { ok:false, reason:'no_consent' }
  try {
    const policy = JSON.parse(readFileSync(path, 'utf8'))
    const entry = policy?.roles?.[role]
    if (policy.schema !== 1 || !entry?.allow || entry.instructionHash !== instructionHash(instructions) || entry.provider !== provider || entry.model !== model) return { ok:false, reason:'no_consent' }
    return { ok:true }
  } catch { return { ok:false, reason:'invalid_policy' } }
}

export function assertOutboundAllowed(payload, options) {
  const clean=sanitizeOutboundPayload(payload)
  const result = isOutboundAllowed(clean, options)
  if (!result.ok) {
    let detail=''
    if(result.reason==='no_consent'&&options?.profile){
      try{
        const entry=JSON.parse(readFileSync(join(options.profile,'outbound-policy.json'),'utf8')).roles?.[options.role]
        detail=!entry?.allow?'role':entry.provider!==options.provider?'provider':entry.model!==options.model?'model':entry.instructionHash!==instructionHash(options.instructions)?'instructions':'binding'
      }catch(err){detail=err.code==='ENOENT'?'missing-policy (open /permissions)':'unreadable-policy'}
    }
    const error = new Error(`Outbound request blocked (${result.reason})`+(detail?' mismatch: '+detail:'')); error.code='NEOPI_OUTBOUND_BLOCKED'; error.reason=result.reason; throw error }
  return clean
}

// An asynchronous worker receipt can trigger another turn without before_agent_start.
// Restore only the cached policy from the current session, before the final scan.
export function withSessionInstructions(payload,block){
  if(!block?.startsWith('[NEOPI_STUDIO]\n')||!payload||typeof payload!=='object')throw Error('Missing NeoPi instructions')
  for(const key of ['instructions','systemPrompt','system']){
    const value=payload[key]
    if(typeof value==='string')return value.includes(block)?payload:{...payload,[key]:value+'\n'+block}
  }
  for(const key of ['input','messages']){
    if(!Array.isArray(payload[key]))continue
    const entries=payload[key]
    // Pi can emit developer additional_tools frames before the actual policy.
    let index=0
    while(entries[index]?.type==='additional_tools'&&entries[index].role==='developer')index++
    const first=entries[index]
    const dev=['system','developer'].includes(first?.role)&&(!first.type||first.type==='message')
    if(dev){
      const parts=Array.isArray(first.content)?first.content:[first.content]
      if(parts.some(part=>{
        const text=typeof part==='string'?part:['text','input_text'].includes(part?.type)?part.text:null
        return typeof text==='string'&&text.includes(block)
      }))return payload
    }
    if(key==='input'&&!dev)return {...payload,instructions:block}
    return {...payload,[key]:[...entries.slice(0,index),{role:dev?first.role:'system',content:block},...entries.slice(index)]}
  }
  throw Error('Missing NeoPi instructions')
}
