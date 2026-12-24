import fs from 'node:fs'
import path from 'node:path'
import {createHash,randomUUID} from 'node:crypto'

const digest=bytes=>createHash('sha256').update(bytes).digest('hex')
const denied=()=>{throw Error('Unsafe workspace code operation')}
const secret=/(?:\b(?:password|passwd|secret|token|credential|api[_ -]?key|client[_ -]?secret)\b\s*[:=]\s*\S+|\b[A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|API_KEY|ACCESS_KEY)[A-Z0-9_]*\s*=\s*\S+|\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[A-Z0-9]{16})\b|-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|\bBearer\s+\S{6,}|:\/\/[^\s/:]+:[^\s/@]+@)/iu
const extension=/\.(?:[cm]?[jt]sx?|py|rs|go|java|cs|cpp|cc|c|hpp|h|css|scss|html|sql)$/i
const reserved=/(?:^|[._-])(?:hooks?|config(?:uration)?|settings|auth|credentials?|secrets?|tokens?|passwords?|private[-_]?key|install|deploy|setup)(?:[._-]|$)/i

function target(root,relative){
  if(typeof relative!=='string'||!relative||relative.length>512||path.isAbsolute(relative)||path.win32.isAbsolute(relative)||/[\x00-\x1f\x7f,:<>"|?*]/.test(relative))denied()
  const parts=relative.split(/[\\/]/)
  if(parts.some(p=>!p||p.startsWith('.')||/[. ]$/.test(p)||reserved.test(p)||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p)||/^(?:node_modules|vendor|config|hooks|scripts|bin)$/i.test(p))||!extension.test(parts.at(-1)))denied()
  if(typeof root!=='string'||!path.isAbsolute(root)||fs.realpathSync.native(root)!==root||!fs.lstatSync(root).isDirectory())denied()
  let current=root
  for(let i=0;i<parts.length;i++){
    current=path.join(current,parts[i])
    try{
      const st=fs.lstatSync(current)
      if(st.isSymbolicLink()||fs.realpathSync.native(current)!==current||
        (i<parts.length-1?!st.isDirectory():!st.isFile()||st.nlink!==1||st.size>65536))denied()
    }catch(e){if(e.code==='ENOENT'&&i===parts.length-1)return current;throw e}
  }
  return current
}
function bytesOf(content){
  if(typeof content!=='string'||Buffer.byteLength(content,'utf8')>65536||content.includes('\0')||secret.test(content))denied()
  return Buffer.from(content,'utf8')
}

// A read receipt is held only in this worker. Edits require the exact bytes
// previously observed by that worker, including when a file changes externally.
export function codeWorkspace(root){
  const observed=new Map()
  const key=f=>path.relative(root,f)
  function observe(relative,content){
    if(typeof content!=='string'||secret.test(content))denied()
    // Non-code files can be read but never acquire an edit receipt.
    let f
    try{f=target(root,relative)}catch{return}
    const data=Buffer.from(content,'utf8')
    if(fs.readFileSync(f).equals(data))observed.set(key(f),digest(data))
  }
  function read(relative){
    const f=target(root,relative),data=fs.readFileSync(f)
    if(data.length>65536||secret.test(data.toString('utf8')))denied()
    observed.set(key(f),digest(data))
    return data.toString('utf8')
  }
  function write(relative,content){
    const data=bytesOf(content),f=target(root,relative)
    const fd=fs.openSync(f,'wx',0o600)
    try{fs.writeFileSync(fd,data);fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
    if(target(root,relative)!==f||!fs.readFileSync(f).equals(data))denied()
    return {written:true,path:relative,sha256:digest(data),bytes:data.length,verified:true}
  }
  function edit(relative,find,replace){
    if(typeof find!=='string'||!find||find.length>4096||typeof replace!=='string'||replace.length>8192)denied()
    const f=target(root,relative),expected=observed.get(key(f))
    if(!expected)throw Error('Read the original file before editing')
    const fd=fs.openSync(f,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0))
    let st,current
    try{
      st=fs.fstatSync(fd)
      if(!st.isFile()||st.nlink!==1||st.size>65536||target(root,relative)!==f)denied()
      current=Buffer.alloc(st.size)
      if(fs.readSync(fd,current,0,current.length,0)!==current.length||digest(current)!==expected)throw Error('Original file changed; read it again')
    }finally{fs.closeSync(fd)}
    const old=current.toString('utf8')
    if(secret.test(old)||old.split(find).length!==2)throw Error('Edit must match exactly once')
    const next=bytesOf(old.replace(find,()=>replace)),tmp=path.join(path.dirname(f),'.neopi-stage-'+randomUUID())
    try{
      const stage=fs.openSync(tmp,'wx',st.mode&0o777)
      try{fs.writeFileSync(stage,next);fs.fsyncSync(stage)}finally{fs.closeSync(stage)}
      if(target(root,relative)!==f)denied()
      const latest=fs.lstatSync(f)
      if(latest.dev!==st.dev||latest.ino!==st.ino||latest.size!==st.size||
        !fs.readFileSync(f).equals(current))throw Error('Original file changed; read it again')
      fs.renameSync(tmp,f)
      if(target(root,relative)!==f||!fs.readFileSync(f).equals(next))denied()
      observed.set(key(f),digest(next))
      return {edited:true,path:relative,sha256:digest(next),bytes:next.length,verified:true}
    }finally{try{fs.unlinkSync(tmp)}catch(e){if(e.code!=='ENOENT')throw e}}
  }
  function inspect(value){
    if(secret.test(typeof value==='string'?value:JSON.stringify(value)))denied()
    return value
  }
  return {read,observe,write,edit,inspect}
}
