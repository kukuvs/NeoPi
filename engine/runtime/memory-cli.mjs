import fs from 'node:fs'
import {join,resolve} from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {studio} from './studio.mjs'
import {safeText} from './memory-editor.mjs'
import {openBank} from './bank.mjs'

export const digest=x=>createHash('sha256').update(x).digest('hex')
export function context(o,branch='owner'){
 assert(fs.realpathSync.native(o.workspace)===o.workspace,'workspace_changed')
 return {profile:o.profile,project:digest(o.workspace),role:o.role,branch,session:o.session}
}
export function memoryDir(dir){
 if(!fs.existsSync(dir)){
  assert(fs.realpathSync.native(resolve(dir,'..'))===resolve(dir,'..'))
  fs.mkdirSync(dir,{mode:0o700})
 }
 assert(fs.realpathSync.native(dir)===dir&&fs.lstatSync(dir).isDirectory())
 return dir
}
export function fileVersion(workspace,file){
 assert(/^[\p{L}\p{N}_. -]{1,150}$/u.test(file)&&!file.startsWith('.'))
 const path=join(workspace,file),st=fs.lstatSync(path)
 assert(st.isFile()&&st.nlink===1&&st.size<=8388608&&fs.realpathSync.native(path)===path)
 return digest(fs.readFileSync(path))
}
export function note(o,scope,role,keywords,text,source='owner',file){
 assert(['user','project','agent','failure','knowledge','procedure','session'].includes(scope),'unknown_scope')
 assert(role==='coordinator'||Object.hasOwn(o.versions||{},role),'unknown_role')
 assert(scope!=='session'||o.session!=='maintenance','session_requires_interactive_run')
 assert(role==='coordinator'||['project','knowledge','agent','session','failure'].includes(scope),'coordinator_only')
 assert(typeof text==='string'&&text.trim()&&text.length<=1500&&safeText(text),'unsafe_text')
 const keys=[...new Set(keywords.toLowerCase().split(',').map(k=>k.trim()))]
 assert(keys.length<=16&&keys.every(k=>/^[\p{L}\p{N}_-]{2,64}$/u.test(k)),'invalid_keys')
 const op={scope,text,source,keys}
 if(file)Object.assign(op,{file,fileHash:fileVersion(o.workspace,file)})
 if(['project','knowledge'].includes(scope)&&role!=='coordinator')op.roles=[role]
 if(['agent','failure'].includes(scope))op.roleVersion=o.versions?.[role]||o.version
 return op
}
export function manage(o,c,args,db){
 assert(c.role==='coordinator')
 const [action='status',a,b,d,...rest]=args
 const queue=()=>db.adminPending(c)
 const list=()=>db.adminList(c)
 if(action==='status')return {version:db.version(c),records:list().length,pending:queue().map(({id,attempts,code,draft})=>({id,attempts,code:code??(draft?'awaiting_approval':'awaiting_review'),drafts:draft?.length})),auto:!!o.auto}
 if(action==='list')return list()
 if(action==='history')return db.history(c)
 if(action==='revoke'){assert(list().some(r=>r.id===a),'unknown_record');db.revoke(c,a);return {revoked:a}}
 if(['draft','approve','reject'].includes(action)){
  const job=queue().find(j=>j.id===a)
  assert(job,'unknown_batch')
  if(action==='draft')return job.draft??[]
  if(action==='reject'){db.discard(job.ctx,a);return {discarded:a}}
  assert(job.draft?.length&&job.draft.every(op=>safeText(op.text)),'review_required')
  assert(job.version===db.version(job.ctx)||b==='confirm-current','version_changed_review_again')
  const batch=job.version===db.version(job.ctx)?job:db.rebase(job.ctx,job)
  return db.commit(job.ctx,batch,job.draft)
 }
 if(action==='add'||action==='bind'){
  const file=action==='bind'?rest.shift():undefined
  if(action==='bind')assert(file&&a!=='user','project_source_required')
  const op=note(o,a,b,d,rest.join(' '),'owner',file)
  const old=db.history(c).findLast(x=>x.text===op.text&&x.scope===a&&x.role===(op.roles?'coordinator':b)&&
   JSON.stringify(x.roles)===JSON.stringify(op.roles)&&JSON.stringify(x.keys)===JSON.stringify(op.keys)&&
   x.file===op.file&&x.fileHash===op.fileHash&&String(x.source).startsWith('owner'))
  if(old)op.source=old.revokedAt?'owner-'+randomUUID():old.source
  return db.localWrite({...c,role:op.roles?'coordinator':b},randomUUID(),[op])
 }
 if(action==='promote'){
  const row=list().find(r=>r.id===a&&r.scope==='procedure')
  assert(row&&safeText(row.text)&&o.studioDir&&/^[a-z][a-z0-9-]{0,38}$/.test(d),'invalid_procedure')
  // Only an inert reference is added to role knowledge. The body stays a draft.
  const source='candidate-'+digest(row.id).slice(0,16)
  try{studio(o.studioDir,{action:'learn',name:b,source,text:'Candidate reference '+source})}
  catch(e){if(!/duplicate/.test(e.message))throw e}
  return studio(o.studioDir,{action:'propose_skill',name:b,source,skill:d,text:row.text})
 }
 if(action==='preview'||action==='import'){
  assert(o.legacy&&fs.realpathSync.native(o.legacy)===o.legacy&&fs.lstatSync(o.legacy).isFile(),'no_legacy_file')
  const raw=fs.readFileSync(o.legacy,'utf8'),rows=JSON.parse(raw)
  const version=db.version(c),items=[],skipped=[],before=db.history(c)
  rows.forEach((r,index)=>{
   if(!r||typeof r.workspace!=='string'){skipped.push(index);return}
   if(r.workspace!==o.workspace)return
   try{
    const source='legacy-'+digest(JSON.stringify(r))
    const op=note(o,'agent',r.role,r.keys.join(','),r.text,source)
    if(before.some(x=>x.source===source)||items.some(x=>x.op.source===source))return
    items.push({role:r.role,op})
   }catch{skipped.push(index)}
  })
  const token=digest(JSON.stringify([c.project,version,digest(raw),items]))
  if(action==='preview')return {token,items,skipped}
  assert(a===token,'preview_required')
  db.importNotes(c,items.map(item=>({...item,id:randomUUID()})),version)
  const current=list()
  assert(items.every(({op})=>current.some(r=>r.source===op.source&&r.text===op.text)))
  return {imported:items.length,skipped}
 }
 throw Error('status | list | history | add SCOPE ROLE KEYS TEXT | bind SCOPE ROLE KEYS FILE TEXT | draft ID | approve ID | reject ID | revoke ID | promote ID ROLE SKILL | preview | import DIGEST')
}
export function cliMemory(o,args){
 const db=openBank(memoryDir(o.dir))
 try{return manage(o,context(o),args,db)}finally{db.close()}
}
