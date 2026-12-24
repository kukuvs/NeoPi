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
const {reduce,taskState,failedExecution,validateBlocker,requireCompletedExecution}=await import('../engine/swarm/src/task-graph/graph.ts')
const {classifyLaunchFailure,capacityRecovery}=await import('../engine/swarm/src/task-graph/recovery-policy.ts')
const {LaunchFailure}=await import('../engine/swarm/src/runtime/launch-failure.ts')
const packet={id:'root',title:'Root',description:'Synthetic',goal:'Check',scope:'Text',constraints:[],inputs:[],outputs:[{id:'out',text:'Output'}],criteria:[{id:'check',text:'Check'}]}
function fixture(outcome){
 let g=reduce(undefined,{action:'open',objective:'demo',expectedRevision:0,packet,nativeCoverage:true,origin:{session:'session',opening:'00000000-0000-4000-8000-000000000001'}},()=>false)
 const append=e=>{g=reduce(g,{objective:'demo',expectedRevision:0,...e},()=>false)}
 append({action:'attempt',id:'root',attempt:'run',owner:'worker',role:'reader'})
 append({action:'dispatch',session:'session',call:'call',kind:'launch',source:'model',assistant:'assistant',toolCall:'tool',slots:[{owner:'worker',role:'reader'}]})
 const receipt='00000000-0000-4000-8000-000000000002'
 append({action:'native_result',dispatch:1,slots:[{receipt,child:'abcdef01'}]})
 if(outcome)append({action:'settle',dispatch:1,slots:[{receipt,generation:1,outcome}]})
 return {get:()=>g,append}
}
test('unfinished and failed executions cannot be accepted and failures support exact blockers',()=>{
 const pending=fixture(), failed=fixture('failed'), complete=fixture('completed')
 for(const f of [pending,failed])assert.throws(()=>requireCompletedExecution(f.get(),f.get().tasks[0]),/successful native settlement/)
 assert.equal(taskState(failed.get(),failed.get().tasks[0]),'FAILED')
 assert.equal(failedExecution(failed.get(),failed.get().tasks[0]),1)
 const blocker={kind:'execution',ref:'dispatch:1',reason:'Native worker failed',nextInput:'Inspect worker failure'}
 validateBlocker(failed.get(),blocker,()=>false)
 assert.throws(()=>validateBlocker(complete.get(),blocker,()=>false))
 requireCompletedExecution(complete.get(),complete.get().tasks[0])
 failed.append({action:'update',id:'root',artifact:'artifact',reason:'Observed artifact'})
 assert.throws(()=>requireCompletedExecution(failed.get(),failed.get().tasks[0]),/successful native settlement/)
})
test('only clean typed preflight failures are eligible for bounded read-only recovery',()=>{
 const failure=new LaunchFailure('preflight',{phase:'preflight',process:'not_started',admission:'released',sessionClaim:'released'})
 assert.equal(classifyLaunchFailure(failure).retry,true)
 assert.equal(classifyLaunchFailure(new LaunchFailure('uncertain',{phase:'preflight',process:'not_started',admission:'unknown',sessionClaim:'released'})).retry,false)
 const q={id:'root',attempt:'run',objective:'demo',taskRevision:1,annotation:{id:'root',textOnly:true}}
 const a={id:'run',withdrawn:'Not started'}
 const task={id:'root',revision:1,attempts:[a],swarm:{...q,hold:'PREFLIGHT: native preflight refused before launch.'}}
 const g={objective:'demo',swarm:{enabled:true},tasks:[task]}
 assert.ok(capacityRecovery(g,q))
 assert.equal(capacityRecovery(g,{...q,annotation:{id:'root',ownership:[{path:'x',access:'write'}]}}),undefined)
 task.attempts.push({id:'older',withdrawn:'Not started'})
 assert.equal(capacityRecovery(g,q),undefined)
})
