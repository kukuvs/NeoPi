import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {getEffectiveAgentDefinitions,setAgentEnabled,isAgentEnabled} from '../engine/swarm/src/agents/definitions.ts'
import {resolveLaunchCapabilityBinding} from '../engine/swarm/src/launch/capability-binding.ts'

test('role toggles persist in the selected profile without editing the generated definition',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'neopi-role-override-')),profile=path.join(root,'profile'),agent=path.join(profile,'agent'),work=path.join(root,'work')
 fs.mkdirSync(path.join(agent,'agents'),{recursive:true});fs.mkdirSync(work)
 const file=path.join(agent,'agents','reader.md'),definition='---\nname: reader\nmodel: openai/test-model\nthinking: low\nallowed-models: openai/test-model\ntools: none\nspawning: false\n---\nRead supplied data.\n'
 fs.writeFileSync(file,definition)
 const previous=process.env.PI_CODING_AGENT_DIR;process.env.PI_CODING_AGENT_DIR=agent
 t.after(()=>{if(previous===undefined)delete process.env.PI_CODING_AGENT_DIR;else process.env.PI_CODING_AGENT_DIR=previous;fs.rmSync(root,{recursive:true,force:true})})
 const role=getEffectiveAgentDefinitions(work).find(x=>x.name==='reader');assert.ok(role);assert.equal(role.enabled,undefined)
 setAgentEnabled(role.path,false)
 assert.equal(fs.readFileSync(file,'utf8'),definition)
 assert.deepEqual(JSON.parse(fs.readFileSync(path.join(profile,'role-overrides.json'),'utf8')),{schemaVersion:1,enabled:{reader:false}})
 assert.equal(getEffectiveAgentDefinitions(work).some(x=>x.name==='reader'),false)
 const disabled=getEffectiveAgentDefinitions(work,{includeDisabled:true}).find(x=>x.name==='reader')
 assert.equal(disabled.enabled,false);assert.equal(isAgentEnabled('reader',agent),false)
 assert.equal(resolveLaunchCapabilityBinding(agent,'reader',disabled),undefined)
 setAgentEnabled(disabled.path,true)
 assert.equal(isAgentEnabled('reader',agent),true)
 assert.equal(getEffectiveAgentDefinitions(work).some(x=>x.name==='reader'),true)
})

test('invalid override files and non-profile destinations fail closed',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'neopi-role-override-')),profile=path.join(root,'profile'),agent=path.join(profile,'agent'),work=path.join(root,'work')
 fs.mkdirSync(path.join(agent,'agents'),{recursive:true});fs.mkdirSync(work)
 fs.writeFileSync(path.join(agent,'agents','reader.md'),'---\nname: reader\n---\nRead.\n')
 const previous=process.env.PI_CODING_AGENT_DIR;process.env.PI_CODING_AGENT_DIR=agent
 t.after(()=>{if(previous===undefined)delete process.env.PI_CODING_AGENT_DIR;else process.env.PI_CODING_AGENT_DIR=previous;fs.rmSync(root,{recursive:true,force:true})})
 fs.writeFileSync(path.join(profile,'role-overrides.json'),JSON.stringify({schemaVersion:1,enabled:{reader:'false'}}))
 assert.throws(()=>getEffectiveAgentDefinitions(work),/Invalid NeoPi role override file/)
 process.env.PI_CODING_AGENT_DIR=path.join(root,'outside-agent')
 assert.throws(()=>setAgentEnabled('anything.md',false),/selected installed role|profile\/agent/i)
})
