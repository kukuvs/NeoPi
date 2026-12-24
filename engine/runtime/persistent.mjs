import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {createHash,randomUUID} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {readTrust,trustStatus,trustedInventory} from './trust-profile.mjs'

const engine=path.resolve(fileURLToPath(new URL('..',import.meta.url)))
const ID=/^[a-z][a-z0-9-]{0,47}$/
const HASH=/^[a-f0-9]{64}$/
const TOOLS=[
 ['workspace.read','read'],['workspace.grep','grep'],['workspace.find','find'],
 ['workspace.list','ls'],['workspace.write','write'],['workspace.edit','edit']
]
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex')
const fail=()=>{throw Error('Unsafe persistent permission scope')}
function inside(base,target){
 const rel=path.relative(base,target)
 return rel===''||(!path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep))
}
function protectedPart(part){
 return part.startsWith('.')||/[\x00-\x1f:]/.test(part)||
  /^(?:auth|credentials?|secrets?|tokens?|passwords?|private[-_]?key)(?:[._-]|$)/i.test(part)||
  /^(?:id_(?:rsa|dsa|ecdsa|ed25519)|authorized_keys|known_hosts)(?:\.|$)/i.test(part)||
  /\.(?:pem|key|p12|pfx|kdbx|jks|env)$/i.test(part)
}
// Check every component, including Windows junctions. The caller must pass the
// canonical spelling and an existing directory.
function directory(dir){
 if(typeof dir!=='string'||!path.isAbsolute(dir)||dir.startsWith('\\\\')||path.resolve(dir)!==dir)fail()
 const root=path.parse(dir).root
 let current=root
 try{
  for(const part of dir.slice(root.length).split(path.sep).filter(Boolean)){
   current=path.join(current,part)
   const st=fs.lstatSync(current)
   if(!st.isDirectory()||st.isSymbolicLink()||fs.realpathSync.native(current)!==current)fail()
  }
  if(!fs.lstatSync(dir).isDirectory()||fs.realpathSync.native(dir)!==dir)fail()
 }catch{fail()}
 return dir
}
function workspaceRoot(profile,workspace){
 directory(profile);directory(workspace)
 const home=path.resolve(os.homedir())
 const root=path.parse(workspace).root
 if(workspace===root||inside(workspace,home)||inside(workspace,profile)||inside(profile,workspace)||
   inside(workspace,engine)||inside(engine,workspace)||
   workspace.slice(root.length).split(path.sep).some(protectedPart))fail()
 // Never authorize a parent containing an installed NeoPi profile or release.
 const install=path.dirname(profile)
 if(path.basename(profile).toLowerCase()==='profile'&&fs.existsSync(path.join(install,'active.json'))&&
   (inside(install,workspace)||inside(workspace,install)))fail()
 return workspace
}
function storeFile(profile){
 directory(profile)
 const file=path.join(profile,'persistent-permissions.json')
 try{
  const st=fs.lstatSync(file)
  if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>4*1024*1024||fs.realpathSync.native(file)!==file)fail()
 }catch(e){if(e.code!=='ENOENT')throw e}
 return file
}
function readStore(profile){
 const file=storeFile(profile)
 let doc
 try{doc=JSON.parse(fs.readFileSync(file,'utf8'))}catch(e){if(e.code==='ENOENT')return {schema:1,workspaces:[]};throw e}
 if(doc?.schema!==1||!Array.isArray(doc.workspaces)||doc.workspaces.length>256)fail()
 const roots=new Set()
 for(const w of doc.workspaces){
  if(!w||typeof w.workspace!=='string'||!path.isAbsolute(w.workspace)||path.resolve(w.workspace)!==w.workspace||
    roots.has(w.workspace)||!Array.isArray(w.roles)||w.roles.length>1024)fail()
  roots.add(w.workspace)
  const ids=new Set()
  for(const r of w.roles){
   if(!r||!ID.test(r.id)||!HASH.test(r.fingerprint)||ids.has(r.id)||
     typeof r.toolData!=='boolean'||!Array.isArray(r.tools)||r.tools.some(t=>!TOOLS.some(([,name])=>name===t))||
     !['developer','admin','auditor','reader','none'].includes(r.preset))fail()
   ids.add(r.id)
  }
 }
 return doc
}
function writeStore(profile,doc){
 const file=storeFile(profile),tmp=file+'.'+randomUUID()+'.tmp'
 try{
  fs.writeFileSync(tmp,JSON.stringify(doc,null,2)+'\n',{flag:'wx',mode:0o600})
  fs.renameSync(tmp,file)
 }finally{try{fs.unlinkSync(tmp)}catch(e){if(e.code!=='ENOENT')throw e}}
}
function locked(profile,fn){
 directory(profile)
 const lock=path.join(profile,'.persistent-permissions.lock')
 try{fs.mkdirSync(lock,{mode:0o700})}catch(e){if(e.code==='EEXIST')throw Error('Persistent permissions busy');throw e}
 try{return fn()}finally{fs.rmdirSync(lock)}
}
function presetFor(id,tools){
 if(!tools.length)return 'none'
 if(/(?:^|-)(?:admin|administrator)(?:-|$)/.test(id))return 'admin'
 if(/(?:^|-)(?:audit|auditor|review|reviewer|verify|verifier|inspector)(?:-|$)/.test(id))return 'auditor'
 if(tools.includes('write')||tools.includes('edit'))return 'developer'
 return 'reader'
}
function roleRecord(d,mode,includeToolData){
 let tools=TOOLS.filter(([cap])=>d.scope.requested.includes(cap)).map(([,name])=>name)
 let reason=null
 if(!tools.length)reason='no-declared-workspace-tools'
 else if(!d.categories.includes('tool_data')&&!includeToolData){tools=[];reason='tool-data-not-approved'}
 else if(d.readerFile){tools=[];reason='fixed-reader-file'}
 else if(mode==='safe'){
  tools=tools.filter(t=>t!=='write'&&t!=='edit')
  if(!tools.length)reason='safe-mode'
 }
 if(d.id==='reader'||/(?:^|-)(?:audit|auditor|review|reviewer|verify|verifier|inspector)(?:-|$)/.test(d.id)){
  tools=tools.filter(t=>t!=='write'&&t!=='edit')
  if(!tools.length&&!reason)reason='read-only-role'
 }
 const toolData=tools.length>0&&!d.categories.includes('tool_data')
 return {id:d.id,preset:presetFor(d.id,tools),tools,toolData,fingerprint:d.fingerprint,...(reason?{reason}:{})}
}
function selectRoles(profile,roles,includeToolData){
 if(typeof includeToolData!=='boolean')throw Error('Invalid tool data consent')
 if(roles!==undefined&&(!Array.isArray(roles)||roles.some(r=>typeof r!=='string'||!ID.test(r))||
   new Set(roles).size!==roles.length))throw Error('Invalid persistent roles')
 const policy=readTrust(profile)
 if(!policy.configured||policy.mode!=='autonomous')throw Error('Autonomous trust required')
 const mode=policy.mode,all=trustedInventory(profile)
 const byId=new Map(all.map(d=>[d.id,d]))
 if(roles?.some(id=>!byId.has(id)))throw Error('Unverified or unavailable role')
 return (roles??[...byId.keys()]).slice().sort().map(id=>roleRecord(byId.get(id),mode,includeToolData))
}
function revokeHash(profile,workspace,store){
 return hash({action:'revoke-persistent',profile,workspace,prior:store})
}
function workspaceName(workspace){
 if(typeof workspace!=='string'||!path.isAbsolute(workspace)||workspace.startsWith('\\\\')||path.resolve(workspace)!==workspace)fail()
}
// Revocation must remain possible when the workspace has been removed or
// redirected, or when the underlying trust policy has changed.
export function persistentRevokePlan(profile,workspace){
 workspaceName(workspace)
 const prior=readStore(profile)
 return {revokeHash:revokeHash(profile,workspace,prior),workspace}
}
export function persistentPlan(profile,workspace,roles,includeToolData=false){
 workspaceRoot(profile,workspace)
 const prior=readStore(profile),records=selectRoles(profile,roles,includeToolData)
 const confirmation=hash({action:'allow-persistent',profile,workspace,prior,includeToolData,roles:records})
 return {hash:confirmation,revokeHash:revokeHash(profile,workspace,prior),workspace,
  roles:records.map(({id,preset,tools,toolData,reason})=>({id,preset,tools,toolData,...(reason?{reason}:{})}))}
}
export function applyPersistent(profile,workspace,confirmation,roles,includeToolData=false){
 return locked(profile,()=>{
  workspaceRoot(profile,workspace)
  const prior=readStore(profile),records=selectRoles(profile,roles,includeToolData)
  if(confirmation!==hash({action:'allow-persistent',profile,workspace,prior,includeToolData,roles:records}))throw Error('Persistent plan changed; review a new plan')
  const workspaces=prior.workspaces.filter(w=>w.workspace!==workspace)
  workspaces.push({workspace,roles:records})
  if(workspaces.length>256)throw Error('Too many workspace grants')
  writeStore(profile,{schema:1,workspaces})
  return {ok:true,workspace,roles:records.length}
 })
}
export function revokePersistent(profile,workspace,confirmation){
 workspaceName(workspace)
 return locked(profile,()=>{
  const prior=readStore(profile)
  if(confirmation!==revokeHash(profile,workspace,prior))throw Error('Persistent revocation plan changed')
  writeStore(profile,{schema:1,workspaces:prior.workspaces.filter(w=>w.workspace!==workspace)})
  return {ok:true,workspace}
 })
}
function grantFor(profile,workspace){
 directory(workspace)
 const store=readStore(profile)
 const grant=store.workspaces.filter(w=>inside(w.workspace,workspace)).sort((a,b)=>b.workspace.length-a.workspace.length)[0]
 if(!grant)return null
 workspaceRoot(profile,grant.workspace)
 const rel=path.relative(grant.workspace,workspace)
 if(rel.split(path.sep).filter(Boolean).some(protectedPart))return null
 return grant
}
// A single inventory scan validates all roles for rendering.
export function persistentAccessMap(profile,workspace){
 try{
  const grant=grantFor(profile,workspace),policy=readTrust(profile),out=new Map()
  if(!grant||!policy.configured||policy.mode!=='autonomous')return out
  const current=new Map(trustedInventory(profile).map(d=>[d.id,d]))
  for(const saved of grant.roles){
   const d=current.get(saved.id)
   if(!d)continue
   const record=roleRecord(d,policy.mode,saved.toolData)
   if(hash(saved)!==hash(record)||!record.tools.length)continue
   out.set(saved.id,{tools:[...record.tools],preset:record.preset,toolData:record.toolData})
  }
  return out
 }catch{return new Map()}
}
export function persistentAccess(profile,workspace,role){
 try{
  if(typeof role!=='string'||!ID.test(role))return null
  const grant=grantFor(profile,workspace)
  if(!grant)return null
  const saved=grant.roles.find(r=>r.id===role)
  if(!saved)return null
  const policy=readTrust(profile)
  if(!policy.configured||policy.mode!=='autonomous')return null
  const entry=policy.roles.find(r=>r.id===role)
  if(!entry||typeof entry.model!=='string')return null
  const slash=entry.model.indexOf('/')
  if(slash<1)return null
  const status=trustStatus(profile,role,entry.model.slice(0,slash),entry.model.slice(slash+1))
  if(!status.allowed)return null
  const current=roleRecord(status.descriptor,policy.mode,saved.toolData)
  if(hash(saved)!==hash(current))return null
  return {tools:[...current.tools],preset:current.preset,toolData:current.toolData}
 }catch{return null}
}
