import fs from 'node:fs'
import {join,dirname} from 'node:path'
import assert from 'node:assert/strict'
import {discoverPackages,resolvePackage,presentSkills,resourceDigest,loadContext} from './packages.mjs'
import {projectedPackages} from './package-migration.mjs'
import {legacyRoleAccess} from './import-grants.mjs'
import {packageGrants} from './package-grants.mjs'
import {bindInstructions,isOutboundAllowed,resolveOutboundInstructions} from '../outbound.mjs'
import {modelPin,profileInstructions} from '../profile.mjs'
import {connectorRoleBindings} from './connectors.mjs'
import {studio,instructions} from './studio.mjs'

const map={
 'workspace.read':['read','neopi_read'],'workspace.grep':['grep','neopi_grep'],
 'workspace.list':['ls','neopi_ls'],'workspace.find':['find','neopi_find'],
 'workspace.write':['write','neopi_write'],'workspace.edit':['edit','neopi_edit'],
 'context.search':['ctx_search','ctx_search'],'git.read':['git_read','neopi_git_read'],
 'code.search':['code_search','neopi_code_search'],'memory.role.read':['role_memory','neopi_role_memory']
}
function settings(profile,id){
 const file=join(profile,'package-settings',id+'.json')
 if(!fs.existsSync(file))return {}
 const st=fs.lstatSync(file)
 assert(st.isFile()&&st.nlink===1&&fs.realpathSync.native(file)===file,'Unsafe agent settings')
 return JSON.parse(fs.readFileSync(file,'utf8'))
}
function available(profile){
 const result=discoverPackages(profile)
 const ids=new Set(result.map(p=>p.id))
 const agent=join(profile,'agent')
 // Read pre-conversion definitions only until local packages have been committed.
 const old=join(profile,'agents','legacy','manifest.json')
 if(fs.existsSync(old)&&!fs.existsSync(join(profile,'package-settings','migration.complete'))){
  for(const p of projectedPackages(profile)){
   if(ids.has(p.id))continue
   result.push({...p,id:p.previousId,origin:'migration',knowledge:[]})
  }
 }
 for(const s of studio(join(profile,'studio'),{action:'list'}).agents){
  if(ids.has(s.name)||!s.enabled)continue
  const empty={required:[],optional:[]}
  result.push({id:s.name,version:'1.0.0',category:'studio',origin:'studio',model:{class:'worker'},
   description:s.purpose,competencies:[s.purpose],tools:empty,mcp:empty,skills:empty,policies:[],knowledge:[],
   instructions:instructions(agent,s.name)})
 }
 return result
}
function importAccess(profile,pkg,local){
 const old=local.previousId??pkg.previousId
 if(!old?.startsWith('legacy-'))return {capabilities:[],paths:[]}
 // A package cannot claim an unrelated predecessor's local permissions.
 const src=projectedPackagesCached(profile).get(old)
 if(!src||![old,src.id].includes(pkg.id)||src.instructions.trim()!==pkg.instructions.trim())return {capabilities:[],paths:[]}
 return legacyRoleAccess(join(profile,'agent'),old)
}
let projections
function projectedPackagesCached(profile){return projections??=new Map(projectedPackages(profile).map(p=>[p.previousId,p]))}
export function renderPackages(profile,output,config,defaults,grants,{onceRole}={}){
 projections=undefined
 const rows=[],pins={}
 const write=(file,value)=>{
  const destination=join(output,file)
  const data=typeof value==='string'?value:JSON.stringify(value,null,2)+'\n'
  // Doctor and RPC smoke share a fresh probe. Never replace a differing file.
  if(fs.existsSync(destination)){
   const st=fs.lstatSync(destination)
   assert(st.isFile()&&st.nlink===1&&fs.realpathSync.native(destination)===destination&&fs.readFileSync(destination,'utf8')===data,'Conflicting agent output')
   return
  }
  fs.writeFileSync(destination,data,{flag:'wx'})
 }
 for(const p of available(profile)){
  const id=p.id
  if(p.status==='INVALID'){rows.push({id,status:'INVALID'});continue}
  const state=settings(profile,id), previousId=state.previousId??p.previousId
  const isService=['coordinator','memory-editor'].includes(id)
  const pin=state.model?{model:state.model,thinking:state.thinking??'off'}:
   config.roles[id]??p.pin??defaults[id]??config.classes?.[p.model.class]??config.roles.reader??defaults.reader
  const {model,thinking}=modelPin(pin)
  const requested=[...p.tools.required,...p.tools.optional]
  const inherited=importAccess(profile,p,state), own=p.dir?packageGrants(profile,p):{capabilities:[],paths:[]}
  const paths=[...new Set([...own.paths,...inherited.paths])]
  const capabilities=[...new Set([...own.capabilities,...inherited.capabilities])].filter(c=>map[c]&&c!=='git.read'&&requested.some(t=>t===c||map[c].includes(t))&&(!['workspace.write','workspace.edit'].includes(c)||paths.length))
  const ops=connectorRoleBindings(id,grants)
  const tools=capabilities.map(c=>map[c][1])
  if(id==='mini-analyst'&&config.contextMode)tools.push('ctx_execute','ctx_search')
  if(id==='reader'&&process.env.NEOPI_READER_FILE)tools.push('neopi_read')
  // Session-only tool exposure. The access record below remains unchanged.
  if(id===onceRole&&requested.some(t=>t==='write'||t==='workspace.write'))tools.push('neopi_write')
  tools.push(...ops.tools)
  const ctx=tools.includes('ctx_search')
  const extensions=ctx?[join(process.env.NEOPI_BRIDGE,'..','selective.ts').replaceAll('\\','/')]:[]
  const skills=p.dir?presentSkills(p,profile):[]
  const resolved=resolvePackage(p,profile,{model,consent:true,tools:[...tools,...capabilities,...capabilities.map(c=>map[c][0]),...ops.entries.map(e=>e.connector),...(id===onceRole?['write','workspace.write']:[]),...(id==='coordinator'?requested:[])],skills,mcp:ops.entries.filter(e=>e.connector==='mcp').map(e=>e.server).filter(Boolean),disabled:state.disabled,quarantined:state.quarantined})
  const row={id,previousId,origin:p.origin,description:p.description,version:p.version,thinking,tools:[...new Set(tools)],skills,requested,...resolved}
  rows.push(row)
  if(!['READY','DEGRADED'].includes(resolved.status)){assert(!isService,'Unavailable service package');continue}
  const [provider,modelId]=model.split('/')
  const consent=text=>isOutboundAllowed({},{profile,role:id,instructions:text,provider,model:modelId})
  if(isService){
   row.outboundConsent=consent(resolveOutboundInstructions(profile,id))
   if(!row.outboundConsent.ok)row.status='PENDING_APPROVAL'
   continue
  }
  const scope=ops.tools.length?'Use only individually approved connector operations. No broader commands or destinations.':'No network access, unlisted tools or direct writes.'
  const body=[p.instructions.trim(),...(ctx&&id==='mini-analyst'?['Context Mode is limited to analysis of explicitly assigned local files in the work folder.']:[]),scope].join('\n')
  const personal=profileInstructions(profile,id,true).trim()
  const text=(p.origin==='studio'?p.instructions:body)+(personal?'\n[Personal instructions within role policy]\n'+personal:'')
  row.outboundConsent=consent(bindInstructions(profile,id,text))
  if(!row.outboundConsent.ok)row.status='PENDING_APPROVAL'
  const purpose=p.description, actual=row.tools.length?row.tools:['none']
  const definition=['---','name: '+id,'description: '+JSON.stringify(purpose),'model: '+model,'thinking: '+thinking,
   'allowed-models: '+model,'allow-model-override: false','tools: '+actual.join(', '),
   ...(ctx?['extensions: '+extensions.join(', ')]:[]),'skills: none','spawning: false','no-context-files: true','visible-to: root',
   'mode: background','async: true','auto-exit: true','system-prompt: replace','session-mode: standalone',
   'parent-close-policy: terminate','timeout: 300','---','',body,''].join('\n')
  const writable=tools.includes('neopi_write')||tools.includes('neopi_edit')||capabilities.some(c=>['workspace.write','workspace.edit'].includes(c))
  write('agents/'+id+'.md',definition)
  write('policy/capabilities/roles/'+id+'.json',{schemaVersion:1,name:id,purpose,competencies:p.competencies.length?p.competencies:[purpose],taskTypes:[purpose],
   defaultModel:model,defaultThinking:thinking,allowedModels:[model],tools:actual,extensions,mcp:{servers:[],operations:{}},
   authority:{environmentProfiles:['local'],shell:ops.shell},restrictions:[scope],completionCriteria:['Return evidence, result and limitations to the coordinator.'],fallbackRoles:[],
   lens:{readOnly:!writable&&ops.shell==='none',writeScope:writable?'task-lease':'none'}})
  write('access-'+id+'.json',{requests:capabilities,capabilities,paths})
  pins[id]={model,thinking}
 }
 write('registry.json',rows)
 return {rows,pins}
}
