import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { initNeoPiPackages } from '../engine/extensions/neopi-packages.ts'

function setup(t, trust) {
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'neopi-drafts-'))
  t.after(()=>fs.rmSync(profile,{recursive:true,force:true}))
  let tool
  initNeoPiPackages({registerTool(x){tool=x},registerCommand(){}},profile,undefined,()=>trust)
  return {profile,invoke:async a=>JSON.parse((await tool.execute('call',a)).content[0].text)}
}
const agent={action:'create',id:'user-reviewer',description:'Reviews text',instructions:'Review the supplied text and report findings.'}
const skill={action:'create_skill',id:'user-review',description:'Review text',instructions:'Identify claims and compare them with the supplied evidence.'}

test('configured autonomous profile creates only new restricted text drafts',async t=>{
  const {profile,invoke}=setup(t,{configured:true,mode:'autonomous'})
  assert.equal((await invoke(agent)).ok,true)
  assert.equal((await invoke(skill)).ok,true)
  assert.equal((await invoke(agent)).ok,false)
  assert.equal((await invoke(skill)).ok,false)
  const manifest=JSON.parse(fs.readFileSync(path.join(profile,'packages',agent.id,'agent.yaml'),'utf8'))
  assert.deepEqual(manifest.tools,{required:[],optional:[]})
  assert.deepEqual(manifest.skills,{required:[],optional:[]})
  assert.deepEqual(manifest.mcp,{required:[],optional:[]})
  assert.match(fs.readFileSync(path.join(profile,'skills',skill.id,'SKILL.md'),'utf8'),/^---/)
  assert.equal(JSON.parse(fs.readFileSync(path.join(profile,'generated-provenance','agent-user-reviewer.json'))).origin,'generated')
  for(const name of ['package-grants','outbound-policy.json','assignments.json']) assert.equal(fs.existsSync(path.join(profile,name)),false)
})

test('unconfigured modes, tools, foreign IDs and secret content cannot bypass confirmation',async t=>{
  for(const trust of [{configured:false,mode:'autonomous'},{configured:true,mode:'balanced'}]) {
    const {invoke}=setup(t,trust)
    assert.equal((await invoke(agent)).ok,false)
    assert.equal((await invoke(skill)).ok,false)
  }
  const {invoke}=setup(t,{configured:true,mode:'autonomous'})
  for(const a of [{...agent,tools:['shell']},{...agent,id:'admin'},{...agent,instructions:'password=secret'}, {...skill,instructions:'```code```'}]) assert.equal((await invoke(a)).ok,false)
})
