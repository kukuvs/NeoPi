import assert from 'node:assert/strict'
import fs from 'node:fs'
import {homedir} from 'node:os'
import {isAbsolute,join,relative,resolve,sep} from 'node:path'

function inside(dir,file){
  const rel=relative(dir,file)
  return !isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+sep)
}

// The launcher chooses an existing profile, never a path from a task or extension.
export function profileRoot(env=process.env,engine=import.meta.dirname){
  const dir=env.NEOPI_PROFILE_DIR
  assert(dir&&isAbsolute(dir)&&resolve(dir)===dir,'Expected an absolute NEOPI_PROFILE_DIR')
  assert(!inside(engine,dir)&&!inside(dir,engine)&&!inside(join(homedir(),'.pi'),dir),'Unsafe profile location')
  assert(fs.realpathSync.native(dir)===dir&&fs.lstatSync(dir).isDirectory(),'Unsafe profile root')
  return dir
}

export function profileInstructions(dir,role,create=false){
  assert(/^[a-z][a-z0-9-]{0,47}$/.test(role))
  const folder=join(dir,'instructions')
  assert(fs.realpathSync.native(folder)===folder&&fs.lstatSync(folder).isDirectory())
  const file=join(folder,role+'.md')
  if(create){
    try{fs.writeFileSync(file,'',{flag:'wx',mode:0o600})}
    catch(error){if(error.code!=='EEXIST')throw error}
  }
  const stat=fs.lstatSync(file)
  assert(stat.isFile()&&stat.nlink===1&&stat.size<=65536&&fs.realpathSync.native(file)===file,'Unsafe or oversized role instructions')
  return fs.readFileSync(file,'utf8')
}

export function modelName(value){
  assert(typeof value==='string'&&value.length<=160&&/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+(?::[a-zA-Z0-9_.-]+)?$/.test(value)&&value.split(/[/:]/).every(part=>part!=='.'&&part!=='..'),'Expected provider/model')
  assert(!/:(?:off|minimal|low|medium|high|xhigh|max|ultra)$/i.test(value),'Set thinking separately')
  return value
}

export function modelPin(pair){
  const model=modelName(pair?.model)
  const thinking=pair.thinking
  assert(['off','minimal','low','medium','high','xhigh'].includes(thinking),'Invalid thinking level')
  return {model,thinking}
}
