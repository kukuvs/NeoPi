import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

test('managed native-shell-free roles use their validated lens and explicit isolation',async t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'neopi-isolation-'))
 const agent=path.join(base,'agent'),work=path.join(base,'work')
 fs.mkdirSync(path.join(agent,'agents'),{recursive:true})
 fs.mkdirSync(path.join(agent,'policy','capabilities','roles'),{recursive:true})
 fs.mkdirSync(work)
 const saved={...process.env}
 t.after(()=>{
   for(const key of ['PI_CODING_AGENT_DIR','NEOPI_STUDIO_ROLES','NEOPI_STUDIO_PINS']){
     if(saved[key]===undefined)delete process.env[key];else process.env[key]=saved[key]
   }
   fs.rmSync(base,{recursive:true,force:true})
 })
 Object.assign(process.env,{PI_CODING_AGENT_DIR:agent,NEOPI_STUDIO_ROLES:JSON.stringify(['test-writer']),
   NEOPI_STUDIO_PINS:JSON.stringify({'test-writer':{model:'p/m',thinking:'off'}})})
 function role(tools,lens,isolation){
   const name='test-writer'
   const definition=['---','name: '+name,'description: Test role','model: p/m','thinking: off',
     'allowed-models: p/m','allow-model-override: false','tools: '+tools.join(', '),
     ...(isolation?['isolation: '+isolation]:[]),'---','','Test role.',''].join('\n')
   fs.writeFileSync(path.join(agent,'agents',name+'.md'),definition)
   const contract={schemaVersion:1,name,purpose:'Test role',competencies:['test'],taskTypes:['test'],
     defaultModel:'p/m',defaultThinking:'off',allowedModels:['p/m'],tools,extensions:[],
     mcp:{servers:[],operations:{}},authority:{environmentProfiles:['local'],shell:'none'},
     restrictions:['Test only'],completionCriteria:['Return result'],fallbackRoles:[],lens}
   fs.writeFileSync(path.join(agent,'policy','capabilities','roles',name+'.json'),JSON.stringify(contract))
 }
 role(['neopi_read'],{readOnly:true,writeScope:'none'})
 const {resolveWriterProfileKind,resolveSubagentIsolation}=await import('../engine/swarm/src/launch/worktree-isolation.ts')
 const {assertLaunchPreflight}=await import('../engine/swarm/src/launch/launch-preflight.ts')
 assert.equal(resolveWriterProfileKind('test-writer'),undefined)
 assert.equal(resolveSubagentIsolation('test-writer',undefined,undefined),undefined)
 assert.doesNotThrow(()=>assertLaunchPreflight({agent:'test-writer'},null,work))
 assert.equal(resolveSubagentIsolation('test-writer','worktree',undefined),'worktree')
 role(['neopi_write'],{readOnly:false,writeScope:'task-lease'})
 assert.equal(resolveWriterProfileKind('test-writer'),'direct')
 assert.doesNotThrow(()=>assertLaunchPreflight({agent:'test-writer'},null,work))
 assert.throws(()=>assertLaunchPreflight({agent:'test-writer',isolation:'worktree'},null,work),/Direct writer/)
 role(['neopi_write'],{readOnly:false,writeScope:'task-lease'},'worktree')
 assert.equal(resolveWriterProfileKind('test-writer'),'worktree')
 assert.equal(resolveSubagentIsolation('test-writer',undefined,'worktree'),'worktree')
 // Unmanaged upstream names keep their defaults without requiring a contract.
 assert.equal(resolveWriterProfileKind('coder'),'worktree')
 assert.equal(resolveWriterProfileKind('executor'),'direct')
 // A mismatched managed definition must never fall back to a name default.
 fs.appendFileSync(path.join(agent,'agents','test-writer.md'),'')
 role(['neopi_read'],{readOnly:true,writeScope:'none'})
 const file=path.join(agent,'agents','test-writer.md')
 fs.writeFileSync(file,fs.readFileSync(file,'utf8').replace('neopi_read','neopi_write'))
 assert.throws(()=>resolveWriterProfileKind('test-writer'),/tools\/extensions/)
})
