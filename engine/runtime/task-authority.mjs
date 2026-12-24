import {createHash,randomUUID} from 'node:crypto'
import {resolve,relative,isAbsolute,sep,dirname} from 'node:path'
import {checkLease,openLease,closeLease,validateLease} from './trust-lease.mjs'
import {readTrust} from './trust-profile.mjs'
import {persistentAccess} from './persistent.mjs'
import {executionPresets} from './execution.mjs'

const supported=new Set(['neopi_read','neopi_grep','neopi_find','neopi_ls','neopi_code_search','neopi_git_read','neopi_write','neopi_edit','neopi_exec','ctx_execute','ctx_search','neopi_role_memory'])
function inside(base,file){
 const rel=relative(base,file)
 return !isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+sep)
}
// One worker process is one dispatch. No lease material is placed in the
// prompt, environment, journal or arguments controlled by the model.
export function taskAuthority({profile,role,scope,tools,baseTools=tools,connectors,taskName,readerFile}){
 const workspace=process.env.NEOPI_LAUNCH_CWD
 // Persistent grants apply only to the explicitly selected workspace. A
 // different child cwd (including a worktree) cannot inherit this grant.
 const persistent=()=>!process.env.NEOPI_ONCE_TOKEN&&!process.env.NEOPI_READER_FILE&&workspace&&resolve(workspace)===resolve(scope)&&resolve(process.cwd())===resolve(workspace)?persistentAccess(profile,workspace,role):null
 const initialPersistent=persistent()
 const persistentBinding=JSON.stringify(initialPersistent)
 const presets=()=>initialPersistent&&tools.includes('neopi_exec')?executionPresets(profile,workspace,role):[]
 const initialPresets=JSON.stringify(presets())
 const mapping={read:'neopi_read',grep:'neopi_grep',find:'neopi_find',ls:'neopi_ls',write:'neopi_write',edit:'neopi_edit'}
 const enrolled=new Set([...baseTools,...(initialPersistent?.tools??[]).map(t=>mapping[t]).filter(t=>t&&!(role==='reader'&&['neopi_write','neopi_edit'].includes(t)))])
 if(initialPersistent&&presets().length)enrolled.add('neopi_exec')
 else enrolled.delete('neopi_exec')
 const operations=[...new Set(tools.filter(k=>supported.has(k)&&enrolled.has(k)))]
 for(const [name,target] of connectors)if(tools.includes(name))operations.push({operation:'connector.execute',target})
 let lease,execution,task
 function end(){
   const current=lease
   lease=undefined
   if(current)closeLease(profile,current)
 }
 function begin(){
   end()
   execution=randomUUID()
   task=createHash('sha256').update(taskName||execution).digest('hex')
   const trust=readTrust(profile)
   if(JSON.stringify(persistent())!==persistentBinding)throw Error('Persistent permissions changed; start a new dispatch')
   if(JSON.stringify(presets())!==initialPresets)throw Error('Execution permissions changed; start a new dispatch')
   lease=openLease(profile,{role,task,execution,scope,operations,mode:trust.configured?trust.mode:'balanced',ttlMs:900000})
 }
 function validate(){
   if(!lease)throw Error('Missing active dispatch')
   if(JSON.stringify(persistent())!==persistentBinding)throw Error('Persistent permissions changed; start a new dispatch')
   if(JSON.stringify(presets())!==initialPresets)throw Error('Execution permissions changed; start a new dispatch')
   const result=validateLease(profile,lease)
   if(!result.allowed)throw Error('Dispatch authorization denied: '+result.reason)
 }
 function guard(name,args={}){
   validate()
   const connector=connectors.get(name)
   const operation=connector?'connector.execute':name
   const target=connector??(name==='ctx_execute'?args.file:args.path)??'.'
   if(!connector&&typeof target==='string'){
     const dest=resolve(scope,target)
     const installation=dirname(profile)
     if((inside(installation,dest)&&!inside(resolve(profile,'work'),dest))||
         (inside(dest,installation)&&['neopi_find','neopi_code_search'].includes(name)))
       throw Error('NeoPi installation is outside the task scope')
     if(role==='reader'&&readerFile&&name==='neopi_read'&&target!==readerFile)throw Error('Reader file mismatch')
   }
   const result=checkLease(profile,lease,{role,task,execution,operation,target})
   if(!result.allowed)throw Error('Operation denied: '+result.reason)
 }
 return {begin,end,validate,guard}
}
