import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {materialize,roleRoot} from '../engine/runtime/generated.mjs'

const contract={schemaVersion:1,name:'reader',purpose:'Read supplied data',competencies:['read'],taskTypes:['read'],defaultModel:'openai/test-model',defaultThinking:'low',allowedModels:['openai/test-model'],tools:['none'],extensions:[],mcp:{servers:[],operations:{}},authority:{environmentProfiles:['local'],shell:'none'},restrictions:['Supplied data only'],completionCriteria:['Return evidence'],fallbackRoles:[],lens:{readOnly:true,writeScope:'none'}}
test('generated role ownership and contracts resolve through one trusted root under TS imports',async t=>{
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'neopi-generated-root-')),version='fixture-v1',release=path.join(home,'releases',version)
 const profile=path.join(home,'profile'),agent=path.join(profile,'agent'),runtime=path.join(release,'runtime'),capabilityDir=path.join(release,'swarm','src','capabilities')
 fs.mkdirSync(runtime,{recursive:true});fs.mkdirSync(capabilityDir,{recursive:true});fs.mkdirSync(agent,{recursive:true})
 fs.copyFileSync(new URL('../engine/runtime/generated.mjs',import.meta.url),path.join(runtime,'generated.mjs'))
 fs.copyFileSync(new URL('../engine/swarm/src/capabilities/contracts.ts',import.meta.url),path.join(capabilityDir,'contracts.ts'))
 t.after(()=>fs.rmSync(home,{recursive:true,force:true}))
 const moduleUrl=pathToFileURL(path.join(runtime,'generated.mjs')).href,{materialize:installedMaterialize,roleRoot:installedRoleRoot}=await import(moduleUrl)
 const namedFile=path.join(capabilityDir,'contracts.ts')
 const prior=process.env.PI_CODING_AGENT_DIR;process.env.PI_CODING_AGENT_DIR=agent
 const priorPins=process.env.NEOPI_STUDIO_PINS;process.env.NEOPI_STUDIO_PINS=JSON.stringify({reader:{model:'openai/test-model',thinking:'low'}})
 try{
  const contracts=await import(pathToFileURL(namedFile).href)
  installedMaterialize(agent,out=>{
   fs.writeFileSync(path.join(out,'agents','reader.md'),'---\nname: reader\n---\nRead supplied data.\n')
   fs.writeFileSync(path.join(out,'policy','capabilities','roles','reader.json'),JSON.stringify(contract)+'\n')
   return true
  })
  const trusted=installedRoleRoot(agent)
  assert.equal(trusted,path.join(home,'generated',version))
  const loaded=contracts.loadCurrentCapabilityContract('reader')
  assert.equal(loaded.contract.name,'reader')
  assert.equal(loaded.sha256.length,64)
  assert.equal(installedRoleRoot(agent),trusted)
  fs.appendFileSync(path.join(trusted,'policy','capabilities','roles','reader.json'),' ')
  assert.throws(()=>installedMaterialize(agent,()=>true),/Generated files edited/)
 }finally{if(prior===undefined)delete process.env.PI_CODING_AGENT_DIR;else process.env.PI_CODING_AGENT_DIR=prior;if(priorPins===undefined)delete process.env.NEOPI_STUDIO_PINS;else process.env.NEOPI_STUDIO_PINS=priorPins}
})
test('source checkout paths retain their existing direct role root',()=>{
 const profile=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'neopi-source-root-'))),agent=path.join(profile,'agent')
 fs.mkdirSync(agent);try{assert.equal(roleRoot(agent),agent)}finally{fs.rmSync(profile,{recursive:true,force:true})}
})
