import fs from 'node:fs'
import {join,dirname,basename,resolve} from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'

const engine=dirname(dirname(fileURLToPath(import.meta.url)))
const digest=data=>createHash('sha256').update(data).digest('hex')
const verifiedRoots=new Set()
function location(agent){
  const profile=dirname(agent)
  if(basename(agent)!=='agent'||basename(profile)!=='profile'||basename(dirname(engine))!=='releases')return null
  for(const dir of [profile,agent]){
    const st=fs.lstatSync(dir)
    assert(st.isDirectory()&&!st.isSymbolicLink()&&fs.realpathSync.native(dir)===dir,'Unsafe NeoPi role root')
  }
  return join(dirname(profile),'generated',basename(engine))
}
export function roleRoot(agent){
  const target=location(agent)
  if(!target)return agent
  assert(fs.realpathSync.native(target)===target,'Generated roles unavailable; run doctor')
  if(!verifiedRoots.has(target)){verify(target);verifiedRoots.add(target)}
  return target
}
function checked(file){
  const st=fs.lstatSync(file)
  assert((st.isDirectory()||st.isFile()&&st.nlink===1)&&fs.realpathSync.native(file)===file,'Unsafe generated entry')
  return st
}
function inventory(root){
  const files={}
  function scan(dir,key){
    assert(checked(dir).isDirectory())
    for(const entry of fs.readdirSync(dir).sort()){
      const p=join(dir,entry),name=key+entry
      if(checked(p).isDirectory())scan(p,name+'/')
      else if(name!=='.inventory.json')files[name]=digest(fs.readFileSync(p))
    }
  }
  scan(root,'')
  return files
}
function verify(root){
  const files=inventory(root)
  assert.deepEqual(files,JSON.parse(fs.readFileSync(join(root,'.inventory.json'),'utf8')),'Generated files edited. Preserve your edits and use profile/instructions before regeneration.')
  return files
}
export function materialize(agent,render){
  const target=location(agent)
  if(!target)return render(agent)
  const base=dirname(target), prior=target+'.previous'
  if(!fs.existsSync(base))fs.mkdirSync(base)
  checked(base)
  if(fs.existsSync(prior)){
    verify(prior)
    if(!fs.existsSync(target))fs.renameSync(prior,target)
    else {verify(target);fs.rmSync(prior,{recursive:true})}
  }
  const old=fs.existsSync(target)?verify(target):null
  const tmp=join(base,'.stage-'+randomUUID())
  fs.mkdirSync(tmp)
  try {
    for(const dir of ['agents','policy/capabilities/roles'])fs.mkdirSync(join(tmp,dir),{recursive:true})
    const result=render(tmp), files=inventory(tmp)
    if(JSON.stringify(old)===JSON.stringify(files))return result
    fs.writeFileSync(join(tmp,'.inventory.json'),JSON.stringify(files),{flag:'wx',flush:true})
    if(old){verify(target);fs.renameSync(target,prior)}
    try{fs.renameSync(tmp,target)}catch(e){if(old)fs.renameSync(prior,target);throw e}
    if(old){verify(prior);fs.rmSync(prior,{recursive:true})}
    verifiedRoots.add(target)
    return result
  }finally{if(fs.existsSync(tmp))fs.rmSync(tmp,{recursive:true})}
}

// Old files are never executed or overwritten. Only the instruction body may be adopted.
export function adopt(profile,role,plan){
  assert(/^[a-z][a-z0-9-]{0,47}$/.test(role),'Invalid role')
  const src=join(profile,'agent','agents',role+'.md'), dst=join(profile,'instructions',role+'.md')
  assert(checked(src).isFile()&&checked(dst).isFile()&&fs.statSync(src).size<=65536)
  const body=fs.readFileSync(src,'utf8').replace(/^---\s*\r?\n[\s\S]*?\r?\n---\s*(?:\r?\n|$)/,'').trim()
  const original=fs.readFileSync(dst,'utf8')
  assert(body&&!original.includes(body),'No new text')
  const next=(original.trimEnd()+'\n\n'+body).trimStart()+'\n'
  assert(Buffer.byteLength(next)<=65536,'Instructions too large')
  const confirmation=digest(JSON.stringify([resolve(profile),role,original,body]))
  if(!plan)return {role,confirmation,bytes:Buffer.byteLength(body),source:'agent/agents/'+role+'.md',instructionOnly:true,requiresConsent:true}
  assert.equal(confirmation,plan,'Source or instructions changed; request another plan')
  const tmp=dst+'.'+randomUUID()
  fs.writeFileSync(tmp,next,{flag:'wx',flush:true})
  fs.renameSync(tmp,dst)
  return {role,adopted:true,requiresConsent:true}
}
