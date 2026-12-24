import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {pathToFileURL} from 'node:url'
import {resolve} from 'node:path'
const deps=process.env.NEOPI_TEST_NODE_MODULES??resolve('.qa/deps/node_modules')
registerHooks({resolve(name,context,next){
 if(name.startsWith('.')||name.startsWith('node:'))return next(name,context)
 try{return next(name,context)}catch{return next(name,{...context,parentURL:pathToFileURL(resolve(deps,'..','package.json')).href})}
}})
const { reduce } = await import('../engine/swarm/src/task-graph/graph.ts')
const { createSwarmPump } = await import('../engine/swarm/src/task-graph/scheduler.ts')
const { normalizeEnqueueRequest } = await import('../engine/swarm/src/task-graph/time-budget.ts')
const { classifyLaunchFailure, capacityRecovery } = await import('../engine/swarm/src/task-graph/recovery-policy.ts')
const { AdmissionRefusedError } = await import('../engine/swarm/src/runtime/admission-refusal.ts')
const { LaunchFailure } = await import('../engine/swarm/src/runtime/launch-failure.ts')

const packet = id => ({ id, title: id, description: id, goal: id, scope: 'Synthetic text only', constraints: [], inputs: [], outputs: [{id:'result',text:'Result'}], criteria: [{id:'check',text:'Check'}] })
function fixture() {
  let g = reduce(undefined, {action:'open', objective:'demo', expectedRevision:0, packet:packet('root'), nativeCoverage:true, origin:{session:'session',opening:'00000000-0000-4000-8000-000000000001'}}, ()=>false)
  const append = e => { g = reduce(g, {...e, expectedRevision:0}, ()=>false) }
  for (const id of ['first','second']) {
    append({action:'create',objective:'demo',packet:{...packet(id),parent:'root',dependencies:[],required:true,reason:'Independent work'}})
    append(normalizeEnqueueRequest({action:'enqueue',objective:'demo',expectedRevision:0,id,taskRevision:1,attempt:`run-${id}`,owner:`owner-${id}`,role:'reader',title:id,prompt:'Read text',annotation:{id,complexity:'T1',textOnly:true,workUnits:[{id:'unit',dependsOn:[]}]},review:'Independent text review.'}))
  }
  append({action:'schedule',objective:'demo',enabled:true,width:2})
  return {get:()=>g,append}
}

test('native failure classification fails closed on uncertain cleanup and text errors', () => {
  assert.equal(classifyLaunchFailure(new AdmissionRefusedError('full','capacity')).retry,true)
  for (const e of [new AdmissionRefusedError('deny','model_policy'),new AdmissionRefusedError('conflict','writer_conflict'),Error('capacity'),new LaunchFailure('uncertain',{process:'not_started',admission:'unknown',sessionClaim:'released'})]) assert.equal(classifyLaunchFailure(e).retry,false)
})

test('real scheduler retries only a proven capacity refusal and continues independent work', async t => {
  const f=fixture(), launches=[], faults=[]
  const pump=createSwarmPump({...f,capacity:()=>2,cwd:()=>'.',fault:e=>faults.push(e),launch:async q=>{
    launches.push([q.id,q.attempt])
    if(q.id==='first') throw new AdmissionRefusedError('busy','capacity')
    throw Error('unknown process state')
  }})
  t.after(()=>pump.close()); pump.request()
  await new Promise(resolve=>setTimeout(resolve,2200))
  assert.equal(launches.filter(([id])=>id==='first').length,3)
  assert.equal(launches.filter(([id])=>id==='second').length,1)
  assert.equal(new Set(launches.filter(([id])=>id==='first').map(([,a])=>a)).size,3)
  assert.equal(f.get().tasks.find(t=>t.id==='second').swarm.hold,'UNCERTAIN: inspect native state before recovery.')
  assert.equal(capacityRecovery(f.get(),f.get().tasks.find(t=>t.id==='first').swarm),undefined)
  assert.equal(faults.length,4)
})

test('recovery cannot rearm paused or superseded work', () => {
  const f=fixture(), q=f.get().tasks.find(t=>t.id==='first').swarm
  f.append({action:'attempt',objective:'demo',id:'first',attempt:q.attempt,owner:q.owner,role:q.role})
  f.append({action:'withdraw',objective:'demo',id:'first',attempt:q.attempt,reason:'Not started'})
  f.append({action:'swarm_hold',id:'first',attempt:q.attempt,reason:'CAPACITY: native admission refused before launch.'})
  assert.ok(capacityRecovery(f.get(),q))
  f.append({action:'owner',operation:'pause'})
  assert.equal(capacityRecovery(f.get(),q),undefined)
})
