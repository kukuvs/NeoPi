import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {createHash,randomUUID} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {readTrust,trustStatus} from './trust-profile.mjs'
import {persistentAccess,persistentAccessMap} from './persistent.mjs'
import {checkScript} from './check-script.mjs'

const PRESETS=['git-status','js-test','python-syntax']
const ID=/^[a-z][a-z0-9-]{0,47}$/
const HASH=/^[a-f0-9]{64}$/
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex')
const fail=()=>{throw Error('Execution scope denied')}
const inside=(root,p)=>{const r=path.relative(root,p);return r===''||(!path.isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+path.sep))}
function dir(p){
 if(typeof p!=='string'||!path.isAbsolute(p)||p.startsWith('\\\\')||path.resolve(p)!==p)fail()
 let cur=path.parse(p).root
 for(const part of p.slice(cur.length).split(path.sep).filter(Boolean)){
  cur=path.join(cur,part)
  const s=fs.lstatSync(cur)
  if(!s.isDirectory()||s.isSymbolicLink()||fs.realpathSync.native(cur)!==cur)fail()
 }
 if(!fs.lstatSync(p).isDirectory())fail()
 return p
}
function name(p){if(typeof p!=='string'||!path.isAbsolute(p)||p.startsWith('\\\\')||path.resolve(p)!==p)fail()}
function storeFile(profile){
 dir(profile)
 const f=path.join(profile,'execution-permissions.json')
 try{const s=fs.lstatSync(f);if(!s.isFile()||s.nlink!==1||s.size>1048576||fs.realpathSync.native(f)!==f)fail()}
 catch(e){if(e.code!=='ENOENT')throw e}
 return f
}
function store(profile){
 const f=storeFile(profile)
 let doc
 try{doc=JSON.parse(fs.readFileSync(f,'utf8'))}catch(e){if(e.code==='ENOENT')return {schema:1,workspaces:[]};throw e}
 if(doc?.schema!==1||!Array.isArray(doc.workspaces)||doc.workspaces.length>256)fail()
 const seen=new Set()
 for(const w of doc.workspaces){
  name(w.workspace)
  if(seen.has(w.workspace)||!Array.isArray(w.roles)||!w.roles.length||w.roles.length>256)fail()
  seen.add(w.workspace)
  const ids=new Set()
  for(const r of w.roles){
   if(!ID.test(r.id)||!HASH.test(r.fingerprint)||ids.has(r.id)||!Array.isArray(r.presets)||!r.presets.length||r.presets.some(p=>!PRESETS.includes(p))||new Set(r.presets).size!==r.presets.length)fail()
   ids.add(r.id)
  }
 }
 return doc
}
function update(profile,fn){
 dir(profile)
 const lock=path.join(profile,'.execution-permissions.lock')
 try{fs.mkdirSync(lock,{mode:0o700})}catch(e){if(e.code==='EEXIST')throw Error('Execution permissions busy');throw e}
 try{
  const result=fn(store(profile))
  const f=storeFile(profile),tmp=f+'.'+randomUUID()+'.tmp'
  try{fs.writeFileSync(tmp,JSON.stringify(result.doc,null,2)+'\n',{flag:'wx',mode:0o600});fs.renameSync(tmp,f)}
  finally{try{fs.unlinkSync(tmp)}catch(e){if(e.code!=='ENOENT')throw e}}
  return result.value
 }finally{fs.rmdirSync(lock)}
}
function verified(profile,workspace,role){
 if(!ID.test(role))fail()
 dir(workspace)
 const policy=readTrust(profile), entry=policy.roles.find(r=>r.id===role)
 if(!policy.configured||policy.mode!=='autonomous'||!entry) return null
 const i=entry.model.indexOf('/')
 if(i<1)return null
 const status=trustStatus(profile,role,entry.model.slice(0,i),entry.model.slice(i+1))
 if(!status.allowed)return null
 const access=persistentAccess(profile,workspace,role)
 if(!status.descriptor.categories.includes('tool_data')&&!access?.toolData)return null
 // Coordinator has its own tool-data contract and requires an enrolled workspace.
 if(!access?.tools.length && !(role==='coordinator'&&persistentAccessMap(profile,workspace).size))return null
 return status.descriptor.fingerprint
}
function selection(profile,workspace,roles,presets){
 dir(workspace)
 if(!Array.isArray(roles)||!roles.length||roles.length>256||new Set(roles).size!==roles.length||roles.some(r=>!ID.test(r)))fail()
 if(!Array.isArray(presets)||!presets.length||new Set(presets).size!==presets.length||presets.some(p=>!PRESETS.includes(p)))fail()
 return roles.slice().sort().map(id=>{
  const fingerprint=verified(profile,workspace,id)
  if(!fingerprint)throw Error('Verified persistent tool-data role required: '+id)
  return {id,fingerprint,presets:presets.slice().sort()}
 })
}
const revokeHash=(profile,workspace,prior)=>digest({action:'revoke-execution',profile,workspace,prior})
export function executionPlan(profile,workspace,roles,presets){
 const records=selection(profile,workspace,roles,presets),prior=store(profile)
 return {hash:digest({action:'allow-execution',profile,workspace,prior,roles:records}),revokeHash:revokeHash(profile,workspace,prior),workspace,
  roles:records.map(({id,presets})=>({id,presets}))}
}
export function applyExecution(profile,workspace,roles,presets,confirmation){
 return update(profile,prior=>{
  const records=selection(profile,workspace,roles,presets)
  if(confirmation!==digest({action:'allow-execution',profile,workspace,prior,roles:records}))throw Error('Execution plan changed')
  const workspaces=prior.workspaces.filter(w=>w.workspace!==workspace)
  workspaces.push({workspace,roles:records})
  if(workspaces.length>256)fail()
  return {doc:{schema:1,workspaces},value:{ok:true,workspace,roles:records.length}}
 })
}
export function revokeExecution(profile,workspace,confirmation){
 name(workspace)
 return update(profile,prior=>{
  if(confirmation!==revokeHash(profile,workspace,prior))throw Error('Execution revocation plan changed')
  return {doc:{schema:1,workspaces:prior.workspaces.filter(w=>w.workspace!==workspace)},value:{ok:true,workspace}}
 })
}
export function executionPresets(profile,workspace,role){
 try{
  dir(workspace)
  const w=store(profile).workspaces.filter(w=>inside(w.workspace,workspace)).sort((a,b)=>b.workspace.length-a.workspace.length)[0]
  if(!w)return []
  dir(w.workspace)
  const r=w.roles.find(r=>r.id===role)
  if(!r||verified(profile,workspace,role)!==r.fingerprint)return []
  return [...r.presets]
 }catch{return []}
}
const secret=/(?:\b(?:password|passwd|secret|token|credential|api[_ -]?key|client[_ -]?secret)\b\s*[:=]\s*\S+|\b[A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|API_KEY|ACCESS_KEY)[A-Z0-9_]*\s*=\s*\S+|\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[A-Z0-9]{16})\b|-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|\bBearer\s+\S{6,}|:\/\/[^\s/:]+:[^\s/@]+@)/iu
function source(root,rel,ext){
 if(typeof rel!=='string'||!rel||rel.length>512||path.isAbsolute(rel)||path.win32.isAbsolute(rel)||/[\x00-\x1f\x7f,:<>"|?*]/.test(rel))fail()
 const parts=rel.split(/[\\/]/)
 if(parts.some(p=>!p||p.startsWith('.')||/[. ]$/.test(p)||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p)||/(?:^|[._-])(?:auth|credentials?|secrets?|tokens?|passwords?|private[-_]?key|node_modules|hooks|config)(?:[._-]|$)/i.test(p))||!ext.test(parts.at(-1)))fail()
 let f=dir(root)
 for(let i=0;i<parts.length;i++){
  f=path.join(f,parts[i]);const s=fs.lstatSync(f)
  if(s.isSymbolicLink()||fs.realpathSync.native(f)!==f||(i===parts.length-1?!s.isFile()||s.nlink!==1||s.size>65536:!s.isDirectory()))fail()
 }
 const text=fs.readFileSync(f,'utf8')
 if(text.includes('\0')||secret.test(text))fail()
 return text
}
function executable(kind,workspace){
 const versions=Array.from({length:13},(_,i)=>'Python3'+(16-i))
 const pythonRoots=[process.env.SystemDrive&&process.env.SystemDrive+'\\',
  process.env.LOCALAPPDATA&&path.join(process.env.LOCALAPPDATA,'Programs','Python'),
  process.env.ProgramFiles].filter(Boolean)
 const candidates=process.platform==='win32'
  ?kind==='git'?[process.env.ProgramFiles].filter(Boolean).map(root=>path.join(root,'Git','cmd','git.exe'))
    :pythonRoots.flatMap(root=>versions.map(version=>path.join(root,version,'python.exe')))
  :kind==='git'?['/usr/bin/git','/usr/local/bin/git']:['/usr/bin/python3','/usr/local/bin/python3']
 for(const f of candidates){
  try{
   if(!path.isAbsolute(f))continue
   dir(path.dirname(f))
   const real=fs.realpathSync.native(f),s=fs.lstatSync(f)
   if(s.isFile()&&!inside(workspace,real)&&!inside(workspace,f)&&(!process.env.NEOPI_HOME||!inside(process.env.NEOPI_HOME,real)))return real
  }catch{}
 }
 throw Error('Approved runtime unavailable')
}
function child(exe,args,input,cwd,home){
 const env={PATH:path.dirname(exe),HOME:home,USERPROFILE:home,TMP:home,TEMP:home,
  GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',GIT_ATTR_NOSYSTEM:'1',
  GIT_TERMINAL_PROMPT:'0',GIT_OPTIONAL_LOCKS:'0',GIT_NO_REPLACE_OBJECTS:'1',GIT_CONFIG_COUNT:'0'}
 if(process.env.SystemRoot)env.SystemRoot=process.env.SystemRoot
 const r=spawnSync(exe,args,{cwd,env,input,encoding:'buffer',timeout:3000,maxBuffer:1024*1024,windowsHide:true,shell:false})
 if(r.error||r.status!==0)throw Error('Isolated check failed or exceeded its limit')
 return r.stdout
}
// Copy only bounded Git data into a fresh repository. Repository configuration,
// hooks, alternates, attributes and executable helpers are never copied.
function gitStatus(workspace){
 const original=path.join(dir(workspace),'.git')
 dir(original)
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'neopi-exec-'))
 let files=0,bytes=0,entries=0
 function copy(rel,optional=false){
  if(++entries>8192)fail()
  const from=path.join(original,rel),to=path.join(tmp,'repo',rel)
  let s
  try{s=fs.lstatSync(from)}catch(e){if(optional&&e.code==='ENOENT')return;throw e}
  if(s.isSymbolicLink()||fs.realpathSync.native(from)!==from)fail()
  if(s.isDirectory()){
   fs.mkdirSync(to,{recursive:true})
   for(const entry of fs.readdirSync(from)){
    if(!/^[a-zA-Z0-9._-]+$/.test(entry)||entry==='.'||entry==='..'||entry==='alternates'||entry==='http-alternates')fail()
    copy(path.join(rel,entry))
   }
  }else{
   if(!s.isFile()||s.nlink!==1||++files>4096||(bytes+=s.size)>64*1024*1024)fail()
   fs.mkdirSync(path.dirname(to),{recursive:true});fs.copyFileSync(from,to,fs.constants.COPYFILE_EXCL)
  }
 }
 try{
  const repo=path.join(tmp,'repo');fs.mkdirSync(repo)
  for(const rel of ['HEAD','index','refs','packed-refs','objects'])copy(rel,!['HEAD','objects'].includes(rel))
  fs.writeFileSync(path.join(repo,'config'),'[core]\nrepositoryformatversion = 0\nbare = false\nfilemode = false\nfsmonitor = false\n')
  const git=executable('git',workspace)
  const baseArgs=['--git-dir='+repo,'--work-tree='+workspace,'-c','core.fsmonitor=false','-c','submodule.recurse=false']
  const tracked=child(git,[...baseArgs,'ls-files','-z'],undefined,tmp,tmp).toString('utf8').split('\0').filter(Boolean)
  if(tracked.length>10000)fail()
  for(const entry of tracked){
   if(path.isAbsolute(entry)||path.win32.isAbsolute(entry)||/[\x00-\x1f:]/.test(entry))fail()
   const parts=entry.split(/[\\/]/)
   if(parts.some(p=>!p||p==='.'||p==='..'||p.toLowerCase()==='.git'))fail()
   let current=workspace
   for(const part of parts){
    current=path.join(current,part)
    try{const st=fs.lstatSync(current);if(st.isSymbolicLink()||(st.isFile()&&st.nlink!==1)||fs.realpathSync.native(current)!==current)fail()}
    catch(e){if(e.code==='ENOENT')break;throw e}
   }
  }
  const out=child(git,[...baseArgs,'status','--porcelain=v1','-z','--untracked-files=normal','--ignore-submodules=all'],undefined,tmp,tmp)
  const entries=out.toString('utf8').split('\0').filter(Boolean)
  let changed=0,untracked=0
  for(let i=0;i<entries.length;i++){
   const xy=entries[i].slice(0,2)
   if(xy==='??')untracked++;else changed++
   if(/[RC]/.test(xy))i++
  }
  return {passed:true,changed,untracked}
 }finally{fs.rmSync(tmp,{recursive:true,force:true})}
}
function normalizeJS(text){return text.replace(/^\s*export\s+(?=(?:async\s+)?function\b|(?:const|let|class)\b)/gm,'')}
export async function runExecution(profile,{workspace,role,preset,path:relative,testPath}={}){
 if(!executionPresets(profile,workspace,role).includes(preset))fail()
 if(preset==='git-status'){
  if(relative!==undefined||testPath!==undefined)fail()
  return {preset,...gitStatus(workspace)}
 }
 if(preset==='python-syntax'){
  if(testPath!==undefined)fail()
  const code=source(workspace,relative,/\.py$/i)
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'neopi-exec-'))
  try{
   child(executable('python',workspace),['-I','-S','-c','import sys; compile(sys.stdin.buffer.read(), "<source>", "exec")'],Buffer.from(code),tmp,tmp)
   return {preset,passed:true}
  }finally{fs.rmSync(tmp,{recursive:true,force:true})}
 }
 if(preset==='js-test'){
  if(!relative&&!testPath)fail()
  let code=''
  if(relative)code=normalizeJS(source(workspace,relative,/\.[cm]?js$/i))+'\n'
  if(testPath){
   let test=source(workspace,testPath,/\.[cm]?js$/i)
   if(relative){
    const relativeRef=path.relative(path.dirname(testPath),relative).split(path.sep).join('/')
    const ref=relativeRef.startsWith('../')?relativeRef:'./'+relativeRef
    test=test.replace(/^\s*import\s*\{([\w\s,]+)\}\s*from\s*(['"])([^'"]+)\2\s*;?\s*$/gm,(all,names,q,spec)=>spec===ref?';':all)
   }
   code+=normalizeJS(test)
  }
  try{await checkScript(code)}
  catch{throw Object.assign(Error('JS_CHECK_FAILED'),{code:'JS_CHECK_FAILED'})}
  return {preset,passed:true}
 }
 fail()
}
export async function executionCLI(profile,args){
 const [action,workspace,a,b,confirmation]=args
 switch(action){
 case 'plan':
  if(args.length!==4)fail()
  return executionPlan(profile,workspace,a.split(','),b.split(','))
 case 'apply':
  if(args.length!==5)fail()
  return applyExecution(profile,workspace,a.split(','),b.split(','),confirmation)
 case 'revoke':
  name(workspace)
  if(args.length===2)return {revokeHash:revokeHash(profile,workspace,store(profile)),workspace}
  if(args.length!==3)fail()
  return revokeExecution(profile,workspace,a)
 case 'run':
  if(args.length<4||args.length>6)fail()
  return runExecution(profile,{workspace,role:a,preset:b,path:args[4],testPath:args[5]})
 default:throw Error('trust exec plan|apply|revoke|run')
 }
}
export function registerExecution(pi,{profile,workspace,role}){
 const presets=executionPresets(profile,workspace,role)
 if(!presets.length)return []
 const name='neopi_exec'
 pi.registerTool({name,label:'NeoPi isolated execution',description:'Run an approved fixed check. JS requires synchronous test() returning true in isolated QuickJS. Paths are workspace-relative. No shell access.',
  parameters:{type:'object',additionalProperties:false,required:['preset'],properties:{
   preset:{type:'string',enum:presets},path:{type:'string',maxLength:512},testPath:{type:'string',maxLength:512}}},
  async execute(_call,args){
   try{
    const result=await runExecution(profile,{workspace,role,preset:args.preset,path:args.path,testPath:args.testPath})
    return {content:[{type:'text',text:JSON.stringify(result)}],details:result}
   }catch(error){
    if(error?.code==='JS_CHECK_FAILED'){
     return {content:[{type:'text',text:'JS_CHECK_FAILED. Verify the implementation and test against the specification, correct any discrepancy, then rerun the check.'}],
      details:{passed:false,reason:'JS_CHECK_FAILED'}}
    }
    return {content:[{type:'text',text:'Execution denied or unavailable.'}],details:{passed:false}}
   }
  }})
 return [name]
}
