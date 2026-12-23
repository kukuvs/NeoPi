import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {join,resolve} from 'node:path'
import {randomUUID} from 'node:crypto'
import {profileRoot,profileInstructions,modelPin} from '../engine/profile.mjs'
import {memoryBinding,resolveMemoryStatus} from '../engine/memory-binding.mjs'
import {buildParentEnvSnapshot} from '../engine/swarm/src/launch/child-env.ts'
import {context} from '../engine/runtime/memory-cli.mjs'
import {recall} from '../engine/runtime/memory-engine.mjs'
import {openBank} from '../engine/runtime/bank.mjs'

function fixture(t){
  const qa=resolve(import.meta.dirname,'../.qa')
  fs.mkdirSync(qa,{recursive:true})
  assert.equal(fs.realpathSync.native(qa),qa)
  const profile=fs.mkdtempSync(join(qa,'profile-'))
  t.after(()=>{
    assert.equal(fs.realpathSync.native(profile),profile)
    fs.rmSync(profile,{recursive:true,maxRetries:3})
  })
  for(const name of ['instructions','work','agent/agents','memory','studio']){
    fs.mkdirSync(join(profile,name),{recursive:true})
  }
  return profile
}

test('instructions are role-local and exclusive on creation',t=>{
  const profile=fixture(t)
  const env={NEOPI_PROFILE_DIR:profile}
  assert.equal(profileRoot(env),profile)
  assert.throws(()=>profileRoot({NEOPI_PROFILE_DIR:'relative'}))
  assert.throws(()=>profileRoot(env,profile))
  assert.throws(()=>profileInstructions(profile,'../reader',true))
  for(const role of ['reader','user-helper','coordinator']){
    assert.equal(profileInstructions(profile,role,true),'')
    fs.writeFileSync(join(profile,'instructions',role+'.md'),'Only for '+role)
    assert.equal(profileInstructions(profile,role,true),'Only for '+role)
  }
  fs.linkSync(join(profile,'instructions','reader.md'),join(profile,'instructions','writer.md'))
  assert.throws(()=>profileInstructions(profile,'writer',true))
})

test('child env and role-bound recall survive a release path change',t=>{
  const profile=fixture(t)
  const role='mini-analyst'
  const env={
    NEOPI_PROFILE_DIR:profile,
    NEOPI_WORK:join(profile,'work'),
    PI_CODING_AGENT_DIR:join(profile,'agent'),
    NEOPI_MEMORY_SESSION:randomUUID(),
    NEOPI_MEMORY_MODEL:'example/assistant-v1',
    NEOPI_STUDIO_ROLES:JSON.stringify(['coordinator',role]),
    NEOPI_STUDIO_AUTO:'1'
  }
  fs.writeFileSync(join(profile,'agent','settings.json'),'{}')
  function launch(release){
    const home=resolve(profile,'..',release)
    const ext=join(home,'selective.ts').replaceAll('\\','/')
    fs.writeFileSync(join(profile,'agent','agents',role+'.md'),'extensions: '+ext+'\n')
    const child={...buildParentEnvSnapshot(env),PI_SUBAGENT_AGENT:role}
    const coordinator=memoryBinding(env,env.NEOPI_WORK,home)
    const worker=memoryBinding(child,env.NEOPI_WORK,home)
    const project=fs.mkdtempSync(join(profile,'project with spaces-'))
    const scoped={...child,NEOPI_WORK:project,NEOPI_LAUNCH_CWD:project}
    assert.equal(memoryBinding(scoped,project,home).workspace,project)
    assert.throws(()=>memoryBinding(scoped,env.NEOPI_WORK,home))
    assert.throws(()=>memoryBinding({...child,NEOPI_WORK:project},project,home))
    assert.equal(worker.version,coordinator.versions[role])
    assert.equal(worker.auto,false)
    assert.equal(worker.editorModel,env.NEOPI_MEMORY_MODEL)
    assert.throws(()=>memoryBinding(child,profile,home))
    assert.throws(()=>memoryBinding({...child,PI_SUBAGENT_AGENT:'other'},env.NEOPI_WORK,home))
    return worker
  }
  const before=launch('release-1')
  const db=openBank(before.dir)
  try{
    db.localWrite(context(before),'entry',[{source:'owner',scope:'agent',text:'Orchid sample',keys:['orchid'],roleVersion:before.version}])
    env.NEOPI_MEMORY_SESSION=randomUUID()
    const after=launch('release-2')
    assert.equal(recall(db,context(after),after,'orchid').data[0].text,'Orchid sample')
    assert.equal(recall(db,context(after),{...after,version:'different'},'orchid').stale,1)
  }finally{db.close()}
})

test('pins accept another provider and reject directives',()=>{
  const pin={model:'example/assistant-v1',thinking:'off'}
  assert.deepEqual(modelPin(pin),pin)
  assert.equal(modelPin({...pin,model:'ollama/qwen3:14b'}).model,'ollama/qwen3:14b')
  for(const model of ['*','provider/model:high','provider/model\ntools: bash','one/two,three/four']){
    assert.throws(()=>modelPin({...pin,model}))
  }
})

test('memory footer status distinguishes disabled, consent-gated, and active watching states',()=>{
  assert.equal(resolveMemoryStatus({memoryAuto:false},false,false),'off')
  assert.equal(resolveMemoryStatus({memoryAuto:true},false,false),'needs-permission')
  assert.equal(resolveMemoryStatus({memoryAuto:true},false,true),'needs-permission')
  assert.equal(resolveMemoryStatus({memoryAuto:true},true,false),'inactive')
  assert.equal(resolveMemoryStatus({memoryAuto:true},true,true),'watching')
})
import {splitModelRef} from '../engine/swarm/src/agents/model-refs.ts'
test('model tags survive separate thinking suffixes',()=>{
  assert.deepEqual(splitModelRef('ollama/qwen3:14b'),{model:'ollama/qwen3:14b'})
  assert.deepEqual(splitModelRef('ollama/qwen3:14b:off'),{model:'ollama/qwen3:14b',thinking:'off'})
})
