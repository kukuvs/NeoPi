import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {registerHooks} from 'node:module'

const engine=resolve(import.meta.dirname,'../engine')
const bridgeUrl=pathToFileURL(join(engine,'bridge.ts')).href

function fixture(){
  const qa=resolve(import.meta.dirname,'../.qa')
  fs.mkdirSync(qa,{recursive:true})
  assert.equal(fs.realpathSync.native(qa),qa)
  const profile=fs.mkdtempSync(join(qa,'bridge-profile-'))
  for(const name of ['instructions','agent/agents','work','memory','studio'])fs.mkdirSync(join(profile,name),{recursive:true})
  const agent=join(profile,'agent')
  fs.writeFileSync(join(agent,'settings.json'),'{}')
  fs.writeFileSync(join(agent,'agents','reader.md'),'---\nname: reader\n---\nRead supplied text.')
  return {profile,agent,cleanup:()=>fs.rmSync(profile,{recursive:true,force:true,maxRetries:3})}
}

test('before_agent_start adds distinct coordinator and reader instructions',async t=>{
  const {profile,agent,cleanup}=fixture()
  const oldCwd=process.cwd()
  process.chdir(join(profile,'work'))
  t.after(()=>{process.chdir(oldCwd);cleanup()})
  const hook=registerHooks({
    resolve(specifier,context,nextResolve){
      if(specifier==='./swarm/src/task-graph/journal.ts'&&context.parentURL===bridgeUrl){
        return {url:'data:text/javascript,export%20function%20readJournal()%7Breturn%20null%7D',shortCircuit:true}
      }
      return nextResolve(specifier,context)
    }
  })
  t.after(()=>hook.deregister())
  const old={...process.env}
  t.after(()=>{for(const key of ['NEOPI_PROFILE_DIR','PI_CODING_AGENT_DIR','PI_SUBAGENT_AGENT','NEOPI_WORK','PI_ARTIFACT_PROJECT_ROOT','CONTEXT_MODE_DATA_DIR','NEOPI_BRIDGE','NEOPI_MEMORY_SESSION','NEOPI_MEMORY_MODEL','NEOPI_STUDIO_ROLES','NEOPI_STUDIO_AUTO']){
    if(old[key]===undefined)delete process.env[key]
    else process.env[key]=old[key]
  }})
  process.env.NEOPI_PROFILE_DIR=profile
  process.env.PI_CODING_AGENT_DIR=agent
  process.env.NEOPI_WORK=join(profile,'work')
  process.env.PI_ARTIFACT_PROJECT_ROOT=join(profile,'history')
  process.env.CONTEXT_MODE_DATA_DIR=join(profile,'context-mode')
  process.env.NEOPI_BRIDGE=join(engine,'bridge.ts')
  process.env.NEOPI_MEMORY_SESSION='123e4567-e89b-42d3-a456-426614174000'
  process.env.NEOPI_MEMORY_MODEL='test/provider-model'
  process.env.NEOPI_STUDIO_ROLES='["coordinator","reader"]'
  fs.mkdirSync(join(profile,'history'))
  fs.mkdirSync(join(profile,'context-mode'))

  const callbacks={}
  const pi={
    on:(name,fn)=>{callbacks[name]=fn},
    registerTool:()=>{},
    registerCommand:()=>{},
    getActiveTools:()=>[],
    setActiveTools:()=>{}
  }
  const {default:neoPiBridge}=await import(bridgeUrl)

  const coordinatorNote='Coordinator instruction: summarize decisions.'
  fs.writeFileSync(join(profile,'instructions','coordinator.md'),coordinatorNote)
  delete process.env.PI_SUBAGENT_AGENT
  neoPiBridge(pi)
  const coordinator=callbacks.before_agent_start({prompt:'example',systemPrompt:'base'}).systemPrompt
  assert.ok(coordinator.includes(coordinatorNote))

  const readerNote='Reader instruction: preserve every source label.'
  fs.writeFileSync(join(profile,'instructions','reader.md'),readerNote)
  process.env.PI_SUBAGENT_AGENT='reader'
  neoPiBridge(pi)
  const reader=callbacks.before_agent_start({prompt:'example',systemPrompt:'base'}).systemPrompt
  assert.ok(reader.includes(readerNote))
  assert.ok(!reader.includes(coordinatorNote))
  assert.ok(reader.includes('Read supplied text.'))
  const remote=callbacks.before_agent_start({prompt:'Проверь кластер Kubernetes через SSH',systemPrompt:'base'}).systemPrompt
  assert(remote.includes('[ssh]')&&remote.includes('[kubernetes]')&&remote.includes('[remote]'))
  assert(!reader.includes('[kubernetes]')&&!reader.includes('[ssh]'))
})
