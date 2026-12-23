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
