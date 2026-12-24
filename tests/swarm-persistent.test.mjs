import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {trustPlan,applyTrust} from '../engine/runtime/trust-profile.mjs'
import {persistentPlan,applyPersistent,persistentRevokePlan,revokePersistent} from '../engine/runtime/persistent.mjs'
import {taskAuthority} from '../engine/runtime/task-authority.mjs'
import {persistentWorkerTools} from '../engine/swarm/src/launch/persistent-tools.ts'

const sha=x=>createHash('sha256').update(x).digest('hex')

test('selected workspace tools reach the worker lease and revocation stops it',async t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'neopi-worker-'))
 const profile=path.join(base,'install','profile'), workspace=path.join(base,'workspace')
 fs.mkdirSync(profile,{recursive:true});fs.mkdirSync(workspace)
 const put=(rel,data)=>{
  const file=path.join(profile,...rel.split('/'))
  fs.mkdirSync(path.dirname(file),{recursive:true})
  fs.writeFileSync(file,typeof data==='string'?data:JSON.stringify(data))
 }
 const role='legacy-test-writer', requests=['workspace.read','workspace.write','workspace.edit']
 const row={id:role,sourceName:'Test writer',model:'p/m',thinking:'off',requests,file:'agents/legacy/'+role+'.md'}
 const manifest=JSON.stringify({schemaVersion:1,roles:[row]})
 const body='---\nname: '+role+'\nmodel: p/m\n---\n\nImplement assigned tests.\n'
 put('agents/legacy/manifest.json',manifest);put(row.file,body)
 const planHash=sha('plan')
 put('migrations/legacy/manifest.json',{schema:1,planHash,sourceHash:sha('source'),roles:[row],
  snapshot:{[path.join('agents','legacy','manifest.json')]:sha(manifest),[path.join('agents','legacy',role+'.md')]:sha(body)}})
 const payload={schemaVersion:1,planHash,sourceHash:sha('source'),sourceMatches:1,roles:[row],
  grants:[{role,capabilities:['workspace.read'],paths:[]}]}
 put('agents/legacy/permissions.json',{...payload,confirmationHash:sha(JSON.stringify(payload))})
 const opts={mode:'autonomous',roles:[role]}
 applyTrust(profile,opts,trustPlan(profile,opts).confirmation)
 const plan=persistentPlan(profile,workspace,[role],true)
 applyPersistent(profile,workspace,plan.hash,[role],true)
 const cwd=process.cwd(), keys=['NEOPI_PROFILE_DIR','NEOPI_LAUNCH_CWD','NEOPI_WORK','PI_CODING_AGENT_DIR','NEOPI_STUDIO_ROLES','NEOPI_STUDIO_PINS','PI_SUBAGENT_AGENT','PI_SUBAGENT_CAPABILITY_HASH']
 const prior=Object.fromEntries(keys.map(k=>[k,process.env[k]]))
 let authority
 try{
  Object.assign(process.env,{NEOPI_PROFILE_DIR:profile,NEOPI_LAUNCH_CWD:workspace,NEOPI_WORK:workspace})
  process.chdir(workspace)
  const tools=persistentWorkerTools(role,workspace)
  assert.deepEqual(tools,['neopi_read','neopi_write','neopi_edit'])
  // A persistent grant can add tools beyond the immutable generated contract.
  // Planning must validate that base contract and retain the effective tools.
  const agent=path.join(profile,'agent')
  fs.mkdirSync(path.join(agent,'agents'),{recursive:true})
  fs.mkdirSync(path.join(agent,'policy','capabilities','roles'),{recursive:true})
  fs.mkdirSync(path.join(profile,'instructions'),{recursive:true})
  for(const entry of fs.readdirSync(new URL('../engine/agents/',import.meta.url),{withFileTypes:true}))
   if(entry.isDirectory())fs.writeFileSync(path.join(profile,'instructions',entry.name+'.md'),'')
  const {renderPackages}=await import('../engine/runtime/package-runtime.mjs')
  const {pins}=renderPackages(profile,agent,{roles:{},contextMode:false},{reader:{model:'p/m',thinking:'off'}},[])
  Object.assign(process.env,{PI_CODING_AGENT_DIR:agent,NEOPI_STUDIO_ROLES:JSON.stringify(Object.keys(pins)),NEOPI_STUDIO_PINS:JSON.stringify(pins)})
  const {readPlanningCatalog}=await import('../engine/swarm/src/agents/capability-catalog.ts')
  const ctx={cwd:workspace,modelRegistry:{getAvailable:()=>[{provider:'p',id:'m'}]}}
  const roles=await readPlanningCatalog(ctx,[role])
  assert.equal(roles.length,1,'persistent writer must be available to planning')
  assert.ok(roles[0].tools.includes('neopi_write'))
  const baseContract=JSON.parse(fs.readFileSync(path.join(agent,'policy','capabilities','roles',role+'.json'),'utf8'))
  assert.ok(!baseContract.tools.includes('neopi_write'),'fixture must exercise the overlay')
  assert.ok(!baseContract.tools.includes('neopi_edit'),'fixture must exercise the overlay')
  const contractFile=path.join(agent,'policy','capabilities','roles',role+'.json')
  Object.assign(process.env,{PI_SUBAGENT_AGENT:role,PI_SUBAGENT_CAPABILITY_HASH:sha(fs.readFileSync(contractFile))})
  const {loadChildCapabilityGuard,authorizeBoundTool}=await import('../engine/swarm/src/capabilities/child-guard.ts')
  const guard=loadChildCapabilityGuard()
  assert.ok(guard)
  assert.equal(guard.contract.tools.includes('neopi_edit'),false)
  assert.equal(authorizeBoundTool(guard,'neopi_write',{path:'sample.mjs'}).allowed,true)
  assert.equal(authorizeBoundTool(guard,'neopi_edit',{path:'sample.mjs'}).allowed,true)
  assert.equal(authorizeBoundTool(guard,'bash',{}).allowed,false)
  const validHash=process.env.PI_SUBAGENT_CAPABILITY_HASH
  process.env.PI_SUBAGENT_CAPABILITY_HASH='0'.repeat(64)
  assert.throws(()=>loadChildCapabilityGuard(),/hash/)
  assert.equal(authorizeBoundTool(guard,'neopi_edit',{path:'sample.mjs'}).allowed,false)
  process.env.PI_SUBAGENT_CAPABILITY_HASH=validHash
  const {registerCapabilities}=await import('../engine/capabilities.mjs')
  const registered=new Map(), caps=['workspace.read','workspace.write','workspace.edit']
  registerCapabilities({registerTool:t=>registered.set(t.name,t)},{role,workRoot:workspace,requested:caps,installed:caps,policy:caps,approved:caps,persistent:caps})
  const call=async(name,args)=>{
   assert.equal(authorizeBoundTool(guard,name,args).allowed,true)
   return registered.get(name).execute('call',args)
  }
  await call('neopi_write',{path:'sample.mjs',content:'export const value = 1;\n'})
  assert.equal(fs.readFileSync(path.join(workspace,'sample.mjs'),'utf8'),'export const value = 1;\n')
  await call('neopi_read',{path:'sample.mjs'})
  await call('neopi_edit',{path:'sample.mjs',find:'1',replace:'2'})
  assert.equal(fs.readFileSync(path.join(workspace,'sample.mjs'),'utf8'),'export const value = 2;\n')
  assert.deepEqual(persistentWorkerTools(role,base),[])
  assert.deepEqual(persistentWorkerTools('reader',workspace,{tools:['read','write','edit']}),['neopi_read'])
  authority=taskAuthority({profile,scope:workspace,role,tools,baseTools:[],connectors:new Map(),taskName:'task'})
  authority.begin()
  authority.guard('neopi_write',{path:'test.mjs'})
  assert.throws(()=>authority.guard('neopi_write',{path:'../outside.mjs'}),/denied/)
  revokePersistent(profile,workspace,persistentRevokePlan(profile,workspace).revokeHash)
  assert.equal(authorizeBoundTool(guard,'neopi_write',{path:'another.mjs'}).allowed,false)
  assert.equal(authorizeBoundTool(guard,'neopi_edit',{path:'sample.mjs'}).allowed,false)
  assert.throws(()=>authority.guard('neopi_write',{path:'another.mjs'}),/permissions changed/)
 }finally{
  authority?.end()
  process.chdir(cwd)
  for(const key of keys)if(prior[key]===undefined)delete process.env[key];else process.env[key]=prior[key]
  fs.rmSync(base,{recursive:true,force:true})
 }
})
