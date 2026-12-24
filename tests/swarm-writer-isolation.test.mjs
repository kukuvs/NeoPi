import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

test('managed test-writer uses the selected workspace without an automatic worktree',async t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'neopi-writer-launch-'))
 const agent=path.join(base,'profile','agent')
 const role='test-writer',model='openai/gpt-6-luna',tools=['neopi_read','neopi_write','neopi_edit']
 const keys=['PI_CODING_AGENT_DIR','NEOPI_STUDIO_ROLES','NEOPI_STUDIO_PINS']
 const prior=Object.fromEntries(keys.map(k=>[k,process.env[k]]))
 try{
  fs.mkdirSync(path.join(agent,'agents'),{recursive:true})
  fs.mkdirSync(path.join(agent,'policy','capabilities','roles'),{recursive:true})
  fs.writeFileSync(path.join(agent,'agents',role+'.md'),[
   '---','name: '+role,'description: Test writer','model: '+model,'thinking: off',
   'allowed-models: '+model,'allow-model-override: false','tools: '+tools.join(', '),'---','','Write tests.',''
  ].join('\n'))
  fs.writeFileSync(path.join(agent,'policy','capabilities','roles',role+'.json'),JSON.stringify({
   schemaVersion:1,name:role,purpose:'Test writer',competencies:['testing'],taskTypes:['testing'],
   defaultModel:model,defaultThinking:'off',allowedModels:[model],tools,extensions:[],
   mcp:{servers:[],operations:{}},authority:{environmentProfiles:['local'],shell:'none'},
   restrictions:[],completionCriteria:['Tests'],fallbackRoles:[],lens:{readOnly:false,writeScope:'task-lease'}
  }))
  Object.assign(process.env,{PI_CODING_AGENT_DIR:agent,NEOPI_STUDIO_ROLES:JSON.stringify([role]),
   NEOPI_STUDIO_PINS:JSON.stringify({[role]:{model,thinking:'off'}})})
  const {resolveWriterProfileKind,resolveSubagentIsolation}=await import('../engine/swarm/src/launch/worktree-isolation.ts')
  assert.equal(resolveWriterProfileKind(role),'direct')
  assert.equal(resolveSubagentIsolation(role,undefined,undefined),undefined)
  assert.equal(resolveSubagentIsolation(role,'worktree',undefined),'worktree')
 }finally{
  for(const key of keys)if(prior[key]===undefined)delete process.env[key];else process.env[key]=prior[key]
  fs.rmSync(base,{recursive:true,force:true})
 }
})
