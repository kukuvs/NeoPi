import test from 'node:test'
import assert from 'node:assert/strict'
import { registerTeamTools } from '../engine/team-tools.mjs'

const root = {id:'goal', revision:3, state:'READY',
  outputs:[{id:'decision',text:'Combined result'}], criteria:[{id:'coverage',text:'Check all sources'}]}
function harness(status, packet = root, getError) {
  const calls=[], tools=new Map()
  registerTeamTools({registerTool(tool){tools.set(tool.name,tool)}}, async (_call,{request:r})=>{
    calls.push(r)
    if(r.action==='status')return {details:status}
    if(r.action==='get')return getError ? {isError:true,details:{error:'unavailable'}} : {details:{revision:status.revision,packet}}
    return {details:{accepted:r.outcome}}
  })
  const finish = outcome => tools.get('team_finish').execute('call',{objective:'goal',outcome,summary:'Combined result.'},null,null,{})
  return {calls,finish}
}
test('SUCCESS requests an explicit root review after children have been accepted', async ()=>{
  const {calls,finish}=harness({revision:17,complete:false,open:[{id:'goal',state:'READY',waitingFor:[]}]})
  const result=await finish('SUCCESS')
  assert.deepEqual(calls.map(c=>c.action),['status','get'])
  assert.deepEqual(calls[1],{action:'get',objective:'goal',id:'goal'})
  assert.equal(result.details.status,'root_review_required')
  assert.equal(result.details.finished,false)
  assert.deepEqual(result.details.root,{id:'goal',taskRevision:3,artifact:undefined,outputs:root.outputs,criteria:root.criteria})
  assert.match(result.details.next,/team_review/)
})
test('unsettled prerequisites are reported without premature review or finish', async ()=>{
  const {calls,finish}=harness({revision:9,complete:false,open:[{id:'goal',state:'PENDING',waitingFor:['child']}]},{...root,state:'PENDING'})
  const result=await finish('SUCCESS')
  assert.equal(result.details.status,'open_work')
  assert.deepEqual(result.details.waitingFor,['child'])
  assert.deepEqual(calls.map(c=>c.action),['status','get'])
})
test('active or unresolved dispatches do not trigger root review or finish', async ()=>{
  const {calls,finish}=harness({revision:11,complete:false,active:1,unresolved:[2],open:[{id:'goal'}]})
  const result=await finish('SUCCESS')
  assert.equal(result.details.status,'executions_unresolved')
  assert.deepEqual(calls.map(c=>c.action),['status'])
})
test('bound artifacts use manual evidence and acceptance guidance', async ()=>{
  const {finish}=harness({revision:10,complete:false,open:[{id:'goal',state:'VERIFYING'}]},
    {...root,state:'VERIFYING',artifact:'observed-summary',evidence:[{taskRevision:3,artifact:'observed-summary',status:'pass'}]})
  const result=await finish('SUCCESS')
  assert.match(result.details.next,/task_graph evidence/)
  assert.equal(result.details.root.artifact,'observed-summary')
  assert.equal(result.details.evidence.length,1)
})
test('complete success and non-success outcomes keep their native finish semantics', async ()=>{
  for(const [status,outcome] of [[{revision:22,complete:true},'SUCCESS'],[{revision:23,complete:false},'PARTIAL']]){
    const {calls,finish}=harness(status)
    await finish(outcome)
    assert.deepEqual(calls.map(c=>c.action),['status','finish'])
    assert.equal(calls[1].expectedRevision,status.revision)
  }
})
test('failed root reads never finish', async ()=>{
  const {calls,finish}=harness({revision:12,complete:false,open:[{id:'goal'}]},root,true)
  assert.equal((await finish('SUCCESS')).isError,true)
  assert.deepEqual(calls.map(c=>c.action),['status','get'])
})
