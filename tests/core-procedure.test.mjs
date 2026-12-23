import test from 'node:test'
import assert from 'node:assert/strict'
import {authorize,runProcedure} from '../engine/core/runtime.mjs'

test('authorization binds general role instructions and rejects unknown operation',()=>{
 const a=authorize({role:'reader',action:'infer',target:'provided-data'})
 assert.match(a.prompt,/разрешённ/)
 assert.match(a.prompt,/Используй только явно переданные/)
 assert.equal(a.hash.length,64)
 assert.throws(()=>authorize({role:'reader',action:'write',target:'provided-data'}))
 const generic=authorize({role:'user-specialist',action:'infer',target:'provided-data'})
 assert.match(generic.prompt,/полномочий/)
})

test('authorization assembles active context scopes into the policy binding',()=>{
 const policy=authorize({role:'coordinator',action:'infer',target:'provided-data',scopes:['core','development','local-files']})
 assert.match(policy.prompt,/\[development\]/)
 assert.match(policy.prompt,/\[local-files\]/)
 assert.equal(policy.rules[0],'base')
})

test('dynamic procedure validates each result before passing it to the next role',async()=>{
 const calls=[]
 const procedure={steps:[
  {role:'reader',from:'input',saveAs:'facts',outputSchema:{type:'object',required:['facts'],properties:{facts:{type:'array',items:{type:'string'}}},additionalProperties:false}},
  {role:'writer',from:'context',key:'facts',saveAs:'draft',outputSchema:{type:'object',required:['text'],properties:{text:{type:'string',maxLength:80}},additionalProperties:false}}
 ]}
 const result=await runProcedure(procedure,'source text',async(role,value)=>{
  calls.push([role,value])
  return role==='reader'?{facts:['fact'] }:{text:'Draft from facts'}
 })
 assert.deepEqual(result,{facts:{facts:['fact']},draft:{text:'Draft from facts'}})
 assert.deepEqual(calls,[['reader','source text'],['writer',{facts:['fact']} ]])
 await assert.rejects(runProcedure(procedure,'source',async role=>role==='reader'?{facts:['ok'],extra:true}:{text:'draft'}),/Unexpected/)
})

test('dynamic procedure rejects unsupported schema, invalid source and duplicate output key',async()=>{
 const base={role:'reader',from:'input',saveAs:'result',outputSchema:{type:'string'}}
 await assert.rejects(runProcedure({steps:[{...base,from:'arbitrary'}]},'x',()=> 'ok'),/Invalid step source/)
 await assert.rejects(runProcedure({steps:[base,{...base,from:'context',key:'result'}]},'x',(_r,v)=>v==='x'?'first':'second'),/Duplicate output key/)
 await assert.rejects(runProcedure({steps:[{...base,outputSchema:{type:'custom'}}]},'x',()=> 'ok'),/Unsupported schema type/)
})
