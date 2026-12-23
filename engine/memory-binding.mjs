import {roleRoot} from './runtime/generated.mjs'
import {readFileSync,realpathSync} from 'node:fs'
import {join,dirname,isAbsolute} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createHash} from 'node:crypto'
import {isOutboundAllowed,resolveOutboundInstructions} from './outbound.mjs'
import {profileRoot,modelName} from './profile.mjs'
import assert from 'node:assert/strict'

export function resolveMemoryStatus(config,consent,active){
  if(config?.memoryAuto!==true)return 'off'
  if(!consent)return 'needs-permission'
  return active?'watching':'inactive'
}

// Bind to the installation, never to a path or role supplied in a prompt.
export function memoryBinding(env=process.env,cwd=process.cwd(),home=dirname(fileURLToPath(import.meta.url))){
  const local=profileRoot(env,home)
  const agent=join(local,'agent')
  const workspace=env.NEOPI_LAUNCH_CWD||join(local,'work')
  assert(isAbsolute(workspace)&&!workspace.startsWith('\\\\'),'Expected a local workspace')
  const dir=join(local,'memory'),studioDir=join(local,'studio')
  const role=env.PI_SUBAGENT_AGENT||'coordinator'
  const session=env.NEOPI_MEMORY_SESSION
  assert.equal(env.PI_CODING_AGENT_DIR,agent)
  assert.equal(env.NEOPI_WORK,workspace)
  for(const path of [agent,workspace,dir,studioDir])assert.equal(realpathSync.native(path),path)
  assert.equal(realpathSync.native(cwd),workspace,'Memory cannot follow a different workspace')
  assert.match(session,/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
  assert.match(role,/^[a-z][a-z0-9-]*$/)
  const installed=JSON.parse(env.NEOPI_STUDIO_ROLES)
  assert(Array.isArray(installed)&&installed.includes(role))
  const versions=Object.fromEntries((role==='coordinator'?installed:[role]).map(name=>{
    assert.match(name,/^[a-z][a-z0-9-]*$/)
    const definition=name==='coordinator'?join(agent,'settings.json'):join(roleRoot(agent),'agents',name+'.md')
    assert.equal(realpathSync.native(definition),definition)
    // Cache keys track the role contract, not the versioned executable path.
    const extension=join(home,'selective.ts').replaceAll('\\','/')
    const text=readFileSync(definition,'utf8').replaceAll(extension,'<context-mode>')
    return [name,createHash('sha256').update(text).digest('hex')]
  }))
  let memoryStatus='unknown'
  if(role==='coordinator'){
    try{
      const config=JSON.parse(readFileSync(join(local,'assignments.json'),'utf8'))
      if(config.memoryAuto!==true)memoryStatus='off'
      else{
        const [provider,model]=modelName(config.memoryModel??env.NEOPI_MEMORY_MODEL).split('/')
        const consent=isOutboundAllowed({}, {profile:local,role:'memory-editor',instructions:resolveOutboundInstructions(local,'memory-editor'),provider,model}).ok
        memoryStatus=resolveMemoryStatus(config,consent,env.NEOPI_STUDIO_AUTO==='1')
      }
    }catch{memoryStatus='unknown'}
  }
  return {editorModel:modelName(env.NEOPI_MEMORY_MODEL),dir,studioDir,workspace,role,session,profile:'studio',version:versions[role],versions,
    auto:role==='coordinator'&&env.NEOPI_STUDIO_AUTO==='1',memoryStatus}
}
