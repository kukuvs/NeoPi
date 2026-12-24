import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'
import { resolve, join } from 'node:path'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { registerTeamTools, teamOwnerName, taskDependencies } from '../engine/team-tools.mjs'
import { resolveOutboundInstructions, instructionHash } from '../engine/outbound.mjs'

const deps = process.env.NEOPI_TEST_NODE_MODULES ?? resolve('.qa/deps/node_modules')
registerHooks({resolve(name,context,next) {
  try { return next(name,context) } catch (error) {
    if(name.startsWith('.') || name.startsWith('node:')) throw error
    return next(name,{...context,parentURL:pathToFileURL(resolve(deps,'..','__test__.mjs')).href})
  }
}})
const previousAgentDir = process.env.PI_CODING_AGENT_DIR
process.env.PI_CODING_AGENT_DIR = join(tmpdir(), 'neopi-name-validator-unused', 'agent')
const { getSubagentNameError } = await import('../engine/swarm/src/tools/subagent-tools.ts')
if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR
else process.env.PI_CODING_AGENT_DIR = previousAgentDir

test('all generated owners pass the actual native launch name validator', () => {
  const tasks = ['correctness','debugger','security','same-name','same-name','a-b-c-d-e','a'.repeat(32),''].map(owner=>({owner,role:'reader'}))
  const names = tasks.map(teamOwnerName)
  assert.equal(new Set(names).size,tasks.length)
  for(const name of names) {
    assert.equal(getSubagentNameError(name),null,name)
    assert(name.length<=32)
    assert(name.split('-').length>=2 && name.split('-').length<=4)
  }
  assert(getSubagentNameError('correctness'))
})

test('dependencies resolve original aliases, normalized names and numbered IDs', () => {
  const tasks=[{role:'reader',owner:'correctness'},{role:'reviewer',owner:'security'},
    {role:'analyst',dependencies:['correctness',teamOwnerName({role:'reviewer',owner:'security'},1),'task-1']}]
  assert.deepEqual(taskDependencies(tasks,2),['task-1','task-2'])
  const duplicate=[{role:'reader',owner:'same'},{role:'reader',owner:'same'},{role:'analyst',dependencies:['same']}]
  assert.throws(()=>taskDependencies(duplicate,2),/ambiguous/)
  duplicate[2].dependencies=['task-1','task-2']
  assert.deepEqual(taskDependencies(duplicate,2),['task-1','task-2'])
  assert.throws(()=>taskDependencies([{role:'reader',dependencies:['task-1']}],0),/self/)
})

test('team enqueue sends valid unique native owners for one-word and repeated aliases',async t=>{
  const root=fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(),'neopi-owners-')))
  const old=process.env.NEOPI_PROFILE_DIR
  t.after(()=>{if(old===undefined)delete process.env.NEOPI_PROFILE_DIR;else process.env.NEOPI_PROFILE_DIR=old;fs.rmSync(root,{recursive:true,force:true})})
  fs.mkdirSync(join(root,'agent','agents'),{recursive:true})
  fs.mkdirSync(join(root,'instructions'))
  fs.writeFileSync(join(root,'instructions','reader.md'),'')
  fs.writeFileSync(join(root,'agent','agents','reader.md'),'---\nname: reader\n---\nRead evidence.\n')
  fs.writeFileSync(join(root,'assignments.json'),JSON.stringify({roles:{reader:{model:'openai/test-model'}}}))
  const instructions=resolveOutboundInstructions(root,'reader')
  fs.writeFileSync(join(root,'outbound-policy.json'),JSON.stringify({schema:1,roles:{reader:{allow:true,provider:'openai',model:'test-model',instructionHash:instructionHash(instructions)}}}))
  process.env.NEOPI_PROFILE_DIR=root
  const tools=new Map(),calls=[]
  registerTeamTools({registerTool(x){tools.set(x.name,x)}},async(_call,{request:r})=>{
    calls.push(r)
    if(r.action==='get')return {details:{packet:{revision:1}}}
    return {details:{revision:calls.length}}
  })
  const result=await tools.get('team_execute').execute('call',{objective:'review',goal:'Check results',
    tasks:['correctness','debugger','security','security'].map((owner,i)=>({owner,role:'reader',prompt:'Check '+i}))},
    null,null,{modelRegistry:{getAvailable:()=>[{provider:'openai',id:'test-model'}]}})
  assert.equal(result.details.scheduled,true)
  const owners=calls.filter(r=>r.action==='enqueue').map(r=>r.owner)
  assert.equal(new Set(owners).size,4)
  owners.forEach(name=>assert.equal(getSubagentNameError(name),null,name))
})
