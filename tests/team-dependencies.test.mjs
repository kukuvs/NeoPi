import test from 'node:test'
import assert from 'node:assert/strict'
import {taskDependencies} from '../engine/team-tools.mjs'

test('named and positional dependencies refer to generated graph ids',()=>{
 const tasks=[{role:'reader',owner:'source'},{role:'writer',dependencies:['reader','source','task-1']}]
 assert.deepEqual(taskDependencies(tasks,0),[])
 assert.deepEqual(taskDependencies(tasks,1),['task-1'])
 for(const name of ['writer','task-3','missing']){
   tasks[1].dependencies=[name]
   assert.throws(()=>taskDependencies(tasks,1),/dependency/)
 }
 tasks.push({role:'reader'})
 tasks[1].dependencies=['reader']
 assert.throws(()=>taskDependencies(tasks,1),/ambiguous/)
})

import {withSessionInstructions,inspectOutbound} from '../engine/outbound.mjs'
test('worker receipts recover trusted instructions before outbound validation',()=>{
 const block='[NEOPI_STUDIO]\ntrusted instructions'
 const event={input:[{role:'user',content:block}],instructions:'base'}
 assert.throws(()=>withSessionInstructions(event,''),/Missing/)
 const restored=withSessionInstructions(event,block)
 assert.equal(restored.instructions,'base\n'+block)
 assert.equal(withSessionInstructions(restored,block),restored)
 assert.equal(event.instructions,'base')
 assert.equal(inspectOutbound(withSessionInstructions({input:[],metadata:'Bearer '+'x'.repeat(32)},block)).ok,false)
})
