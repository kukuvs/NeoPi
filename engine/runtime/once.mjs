import fs from 'node:fs'
import path from 'node:path'
import {createHash,randomBytes,randomUUID,timingSafeEqual} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {readTrust,trustStatus} from './trust-profile.mjs'
import {isOutboundAllowed,resolveOutboundInstructions} from '../outbound.mjs'

const engine=path.resolve(fileURLToPath(new URL('..',import.meta.url)))
const id=/^[a-z][a-z0-9-]{0,47}$/
const tokenPattern=/^([a-f0-9-]{36})\.([a-f0-9]{64})$/
const digest=x=>createHash('sha256').update(x).digest('hex')
const fail=()=>{throw Error('One-shot assignment denied')}
function inside(base,file){
  const rel=path.relative(base,file)
  return rel===''||(!path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep))
}
function directory(dir){
  if(typeof dir!=='string'||!path.isAbsolute(dir)||dir.startsWith('\\\\')||path.resolve(dir)!==dir)fail()
  try{
    const stat=fs.lstatSync(dir)
    if(!stat.isDirectory()||stat.isSymbolicLink()||fs.realpathSync.native(dir)!==dir)fail()
  }catch{fail()}
  return dir
}
function targetFor(profile,root,relative){
  directory(profile);directory(root)
  const protectedDirectory=dir=>dir.split(/[\\/]/).some(part=>/^(?:\.git|\.pi|\.neopi|\.ssh|\.aws|\.codex|\.env)(?:\.|$)/i.test(part))
  const install=path.dirname(profile)
  const installed=path.basename(profile).toLowerCase()==='profile'&&fs.existsSync(path.join(install,'active.json'))&&fs.existsSync(path.join(install,'releases'))
  if(root===path.parse(root).root||protectedDirectory(root)||inside(profile,root)||inside(engine,root)||(installed&&inside(install,root)))fail()
  if(typeof relative!=='string'||relative.length>512||!relative.endsWith('.mjs')||
    path.isAbsolute(relative)||path.win32.isAbsolute(relative)||/[\x00-\x1f\x7f,:<>"|?*]/.test(relative))fail()
  const parts=relative.split(/[\\/]/)
  if(parts.some(p=>!p||p==='.'||p==='..'||p.startsWith('.')||/[. ]$/.test(p)||
    /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p)||
    /(?:^|[._-])(?:auth|credentials?|secrets?|tokens?|passwords?|private[-_]?key)(?:[._-]|$)/i.test(p)))fail()
  const dest=path.join(root,...parts)
  if(fs.existsSync(path.join(path.dirname(profile),'active.json'))&&inside(path.dirname(profile),dest))fail()
  if(!inside(root,dest)||inside(profile,dest)||inside(engine,dest)||(installed&&inside(install,dest)))fail()
  let dir=root
  for(const part of parts.slice(0,-1)){dir=path.join(dir,part);directory(dir)}
  try{fs.lstatSync(dest);throw Error('exists')}catch(e){if(e.code!=='ENOENT')fail()}
  return dest
}
function authorization(profile,role,model){
  if(typeof role!=='string'||!id.test(role))fail()
  const policy=readTrust(profile)
  if(!policy.configured||policy.mode!=='autonomous')fail()
  const entry=policy.roles.find(r=>r.id===role)
  if(!entry||model&&entry.model!==model)fail()
  const slash=entry.model.indexOf('/')
  if(slash<1)fail()
  const provider=entry.model.slice(0,slash),modelId=entry.model.slice(slash+1)
  const status=trustStatus(profile,role,provider,modelId)
  if(!status.allowed||!status.contract.categories.includes('tool_data')||
    !status.descriptor.scope.requested.includes('workspace.write'))fail()
  let instructions
  try{instructions=resolveOutboundInstructions(profile,role)}catch{fail()}
  if(!isOutboundAllowed({toolResults:[]},{profile,role,provider,model:modelId,instructions}).ok)fail()
  return {model:entry.model,fingerprint:status.contract.fingerprint}
}
function storage(profile,create=false){
  directory(profile)
  const dir=path.join(profile,'once-assignments')
  if(create)try{fs.mkdirSync(dir,{mode:0o700})}catch(e){if(e.code!=='EEXIST')fail()}
  return directory(dir)
}
function record(profile,token){
  const match=typeof token==='string'&&tokenPattern.exec(token)
  if(!match)fail()
  const file=path.join(storage(profile),match[1]+'.json')
  try{
    const stat=fs.lstatSync(file)
    if(!stat.isFile()||stat.nlink!==1||stat.size>4096||fs.realpathSync.native(file)!==file)fail()
    const data=JSON.parse(fs.readFileSync(file,'utf8'))
    const actual=Buffer.from(digest(match[2]),'hex'),expected=Buffer.from(data.tokenHash,'hex')
    if(actual.length!==expected.length||!timingSafeEqual(actual,expected)||data.schema!==1)fail()
    return {file,data}
  }catch{fail()}
}
export function createOnce({profile,role,root,path:relative,model}){
  targetFor(profile,root,relative)
  const auth=authorization(profile,role,model),nonce=randomBytes(32).toString('hex'),name=randomUUID()
  const data={schema:1,role,root,path:relative,...auth,tokenHash:digest(nonce),expires:Date.now()+900000}
  const file=path.join(storage(profile,true),name+'.json')
  fs.writeFileSync(file,JSON.stringify(data),{flag:'wx',mode:0o600})
  return name+'.'+nonce
}
function active({profile,role,root},token=process.env.NEOPI_ONCE_TOKEN){
  const rec=record(profile,token),d=rec.data
  if(d.role!==role||d.root!==root||!Number.isSafeInteger(d.expires)||d.expires<=Date.now())fail()
  const auth=authorization(profile,role,d.model)
  if(auth.fingerprint!==d.fingerprint)fail()
  targetFor(profile,root,d.path)
  return rec
}
export function getOnce(context){
  try{const {data}=active(context);return {path:data.path}}catch{return null}
}
export function closeOnce(profile,token){
  try{const {file}=record(profile,token);fs.unlinkSync(file)}catch{}
}
export function writeOnce({profile,role,root,path:relative,content}){
  const {file,data}=active({profile,role,root})
  if(relative!==data.path||typeof content!=='string'||Buffer.byteLength(content,'utf8')>65536)fail()
  // Parse as an ES module without evaluating it. Suppress parser output, which
  // can contain source text and local paths.
  const check=spawnSync(process.execPath,['--check','--input-type=module'],{
    input:content,encoding:'utf8',timeout:5000,windowsHide:true,env:{},maxBuffer:65536
  })
  if(check.error||check.status!==0)throw Error('JavaScript syntax check failed')
  const dest=targetFor(profile,root,relative)
  // Rename consumes the grant atomically before opening the new file.
  const used=file+'.used-'+randomUUID()
  try{fs.renameSync(file,used)}catch{fail()}
  try{
    const fd=fs.openSync(dest,'wx+',0o600)
    try{
      const stat=fs.fstatSync(fd)
      if(!stat.isFile()||stat.nlink!==1||fs.realpathSync.native(dest)!==dest)fail()
      const bytes=Buffer.from(content,'utf8')
      fs.writeFileSync(fd,bytes)
      fs.fsyncSync(fd)
      const actual=Buffer.alloc(bytes.length)
      if(fs.readSync(fd,actual,0,bytes.length,0)!==bytes.length||!actual.equals(bytes)||
          fs.fstatSync(fd).size!==bytes.length||fs.realpathSync.native(dest)!==dest)fail()
      return {written:true,path:relative,sha256:digest(actual),bytes:actual.length,verified:true}
    }finally{fs.closeSync(fd)}
  }catch{throw Error('One-shot file creation failed')}
  finally{try{fs.unlinkSync(used)}catch{}}
}
