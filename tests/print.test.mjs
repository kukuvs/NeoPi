import {test} from 'node:test'
import assert from 'node:assert/strict'
import {printState} from '../engine/runtime/print.mjs'
const end={type:'agent_end'}
const tool=(toolName,details)=>({type:'tool_execution_end',toolName,result:{details}})
const text=value=>({type:'message_end',message:{role:'assistant',content:[{type:'text',text:value}]}})
test('print waits beyond the acknowledgement for the reviewed team result',()=>{
 const next=printState()
 next(tool('team_execute',{scheduled:true}))
 next(text('working'))
 assert.equal(next(end),undefined)
 next(tool('team_review',{accepted:true}))
 assert.equal(next(end),undefined)
 next(tool('team_finish',{accepted:'SUCCESS',summary:'checked'}))
 assert.deepEqual(next(end),{text:'checked'})
})
test('plain responses finish at idle and failed requests never return stale text',()=>{
 const next=printState()
 next(text('hello'))
 assert.deepEqual(next(end),{text:'hello'})
 next({type:'message_end',message:{role:'assistant',stopReason:'error'}})
 assert.ok(next(end).error)
})
test('refused finish with settled work fails at idle instead of waiting indefinitely',()=>{
 const next=printState()
 next(tool('team_execute',{scheduled:true}))
 next({...tool('team_finish',{denied:'open_work',active:0,unresolved:[],unresolvedMore:0,pendingChecks:false,complete:false}),isError:true})
 assert.match(next(end).error,/unfinished objective/)
})
test('refused finish waits when work or delivery is still outstanding',()=>{
 for(const extra of [{active:1},{unresolved:[1]},{unresolvedMore:1},{pendingChecks:true},{swarm:{unsettled:1}},{outstanding:1}]){
  const next=printState()
  next(tool('team_execute',{scheduled:true}))
  next({...tool('team_finish',{denied:'open_work',active:0,unresolved:[],unresolvedMore:0,pendingChecks:false,...extra}),isError:true})
  assert.equal(next(end),undefined)
 }
})
test('recovery after refused finish is allowed to continue and finish',()=>{
 const next=printState()
 next(tool('team_execute',{scheduled:true}))
 next({...tool('team_finish',{denied:'open_work',active:0,unresolved:[],unresolvedMore:0,pendingChecks:false}),isError:true})
 next({type:'tool_execution_start',toolName:'task_graph'})
 next(tool('task_graph',{revision:2}))
 assert.equal(next(end),undefined)
 next(tool('team_finish',{accepted:'PARTIAL',summary:'partial result'}))
 assert.deepEqual(next(end),{error:'PARTIAL — partial result'})
})
test('confirmed worker settlement without a finish reports incomplete at idle',()=>{
 const next=printState()
 next(tool('team_execute',{scheduled:true}))
 next(tool('team_status',{active:0,unresolved:[],unresolvedMore:0,pendingChecks:false,complete:false,
  swarm:{active:0,unsettled:0,ready:0,waiting:0}}))
 assert.match(next(end).error,/without a recorded final outcome/)
})
test('unsettled or unconfirmed status does not end a scheduled run',()=>{
 for(const data of [{active:0},{active:0,unresolved:[],unresolvedMore:0,pendingChecks:false,complete:false,swarm:{unsettled:1}}]){
  const next=printState()
  next(tool('team_execute',{scheduled:true}))
  next(tool('team_status',data))
  assert.equal(next(end),undefined)
 }
})
test('a refused finish with live work never returns stale assistant text',()=>{
 const next=printState()
 next(text('premature'))
 next({...tool('task_graph',{denied:'open_work',active:1,unresolved:[1],unresolvedMore:0,pendingChecks:false}),isError:true})
 assert.equal(next(end),undefined)
})
test('idle held queue after read-only inspection is terminal unless dispatch rearmed',()=>{
 for(const rearm of [true,false]){
  const next=printState()
  next(tool('team_execute',{scheduled:true}))
  next(tool('team_status',{complete:false,active:0,unresolved:[],unresolvedMore:0,pendingChecks:false,swarm:{held:1,scheduled:0,active:0,ready:0,waiting:0}}))
  next({type:'tool_execution_start',toolName:'task_graph',args:{request:{action:rearm?'schedule':'get'}}})
  next(tool('task_graph',{}))
  next({...tool('team_finish',{}),isError:true})
  if(rearm)assert.equal(next(end),undefined)
  else assert.match(next(end).error,/held tasks/)
 }
})

test('provider retry preserves completed work until a verified finish',()=>{
 const next=printState()
 next(tool('team_execute',{scheduled:true}))
 next(tool('team_review',{accepted:true}))
 next(text('acknowledged'))
 next({type:'message_end',message:{role:'assistant',stopReason:'error'}})
 assert.equal(next({...end,willRetry:true}),undefined)
 next({type:'auto_retry_start',attempt:1})
 next({type:'agent_start'})
 next(text('resumed'))
 next({type:'auto_retry_end',success:true})
 assert.equal(next(end),undefined)
 next(tool('team_finish',{accepted:'SUCCESS',summary:'verified'}))
 assert.deepEqual(next(end),{text:'verified'})
})
test('retry does not mask cancellation, exhaustion or an explicit blocked result',()=>{
 for(const failure of ['aborted','error']){
  const next=printState()
  next(text('stale'))
  next({type:'message_end',message:{role:'assistant',stopReason:failure}})
  assert.ok(next({...end,willRetry:failure==='aborted'}).error)
 }
 const stop=printState()
 stop({type:'auto_retry_start'})
 assert.ok(stop({type:'auto_retry_end',success:false}).error)
 const blocked=printState()
 blocked(tool('team_finish',{accepted:'BLOCKED',summary:'needs approval'}))
 assert.match(blocked({...end,willRetry:true}).error,/BLOCKED/)
})
test('successful provider retry returns fresh text only',()=>{
 const next=printState()
 next(text('partial'))
 next({type:'message_end',message:{role:'assistant',stopReason:'error'}})
 assert.equal(next({...end,willRetry:true}),undefined)
 next({type:'auto_retry_start'})
 next(text('recovered'))
 assert.deepEqual(next(end),{text:'recovered'})
})

const settled={authoritative:true,active:0,outstanding:0,unresolved:[],unresolvedMore:0,pendingChecks:false,
 swarm:{active:0,ready:0,waiting:0,scheduled:0,held:0}}
const refused=(settlement,toolName='team_finish')=>({...tool(toolName,{error:'Non-success requires unresolved work and a typed blocker.',
 recovery:{code:'OBSERVATION_REQUIRED',open:[],remaining:2,revision:29},settlement}),isError:true})

test('refused non-success finish reports unaccepted final text at idle and permits session continuation',()=>{
 for(const name of ['team_finish','task_graph']){
  const next=printState()
  next(tool('team_execute',{scheduled:true}))
  next(text('stale acknowledgement'))
  next(refused(settled,name))
  next({type:'agent_start'})
  next(text('Final explanation'))
  next(tool('team_status',{complete:false,...settled}))
  const result=next(end)
  assert.match(result.error,/unaccepted objective/)
  assert.match(result.error,/Unaccepted assistant text:\nFinal explanation/)
  assert.match(result.error,/Resume this session/)
  assert.doesNotMatch(result.error,/stale acknowledgement/)
  assert.equal(result.text,undefined)
 }
})

test('refused finish never declares idle with native work or unknown settlement',()=>{
 for(const state of [undefined,{...settled,authoritative:false},{...settled,active:1},{...settled,outstanding:1},
  {...settled,unresolved:[1]},{...settled,pendingChecks:true},{...settled,swarm:{...settled.swarm,scheduled:1}},
  {...settled,swarm:{...settled.swarm,ready:1}}]){
  const next=printState()
  next(tool('team_execute',{scheduled:true}))
  next(refused(state))
  next({type:'agent_start'})
  next(text('not accepted'))
  assert.equal(next(end),undefined)
 }
})

test('new work or a recorded finish supersedes a refused finish',()=>{
 const next=printState()
 next(refused(settled))
 next({type:'tool_execution_start',toolName:'team_review'})
 next(tool('team_review',{accepted:true}))
 assert.equal(next(end),undefined)
 next(tool('team_finish',{accepted:'SUCCESS',summary:'verified'}))
 assert.deepEqual(next(end),{text:'verified'})
})

test('graph scheduling waits even before workers become active',()=>{
 for(const swarm of [{ready:2,active:0,scheduled:2},{ready:0,active:1,scheduled:0}]){
  const next=printState()
  next({type:'tool_execution_start',toolName:'task_graph',args:{request:{action:'schedule',enabled:true}}})
  next(tool('task_graph',{objective:'demo',revision:4,swarm}))
  next(text('Working on it'))
  assert.equal(next(end),undefined)
  next(tool('team_finish',{accepted:'SUCCESS',summary:'Verified result'}))
  assert.deepEqual(next(end),{text:'Verified result'})
 }
})

test('enqueue with ready work alone is not a launch or a successful result',()=>{
 const next=printState()
 next({type:'tool_execution_start',toolName:'task_graph',args:{request:{action:'enqueue'}}})
 next(tool('task_graph',{objective:'demo',revision:3,swarm:{ready:2,active:0,scheduled:0}}))
 next(text('Prepared'))
 assert.match(next(end).error,/ready tasks that were not scheduled/)
 const plain=printState()
 plain(tool('task_graph',{complete:false,swarm:{ready:2,active:0,scheduled:0}}))
 plain(text('Read-only status'))
 assert.deepEqual(plain(end),{text:'Read-only status'})
})
