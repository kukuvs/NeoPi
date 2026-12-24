import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {createOnce,getOnce,writeOnce,closeOnce} from '../engine/runtime/once.mjs'
import {trustPlan,applyTrust,revokeTrustPlan,revokeTrust} from '../engine/runtime/trust-profile.mjs'

const sha=x=>createHash('sha256').update(x).digest('hex')
function fixture(t){
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'neopi-once-')),profile=path.join(base,'profile'),root=path.join(base,'work')
 fs.mkdirSync(profile);fs.mkdirSync(root)
 const saved=process.env.NEOPI_ONCE_TOKEN
 t.after(()=>{if(saved===undefined)delete process.env.NEOPI_ONCE_TOKEN;else process.env.NEOPI_ONCE_TOKEN=saved;fs.rmSync(base,{recursive:true,force:true})})
 const put=(name,data)=>{const f=path.join(profile,name);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,typeof data==='string'?data:JSON.stringify(data));return f}
 const role='legacy-example',file='agents/legacy/'+role+'.md',requests=['workspace.read','workspace.write']
 const row={id:role,sourceName:'Example',model:'p/m',thinking:'off',requests,file}
 const manifest=JSON.stringify({schemaVersion:1,planHash:sha('plan'),roles:[row]})
 const body='---\nname: legacy-example\n---\n\nWrite the requested file.\n'
 put('agents/legacy/manifest.json',manifest);put(file,body)
 put('migrations/legacy/manifest.json',{schema:1,planHash:sha('plan'),sourceHash:sha('source'),roles:[row],
   snapshot:{[path.join('agents','legacy','manifest.json')]:sha(manifest),[path.join('agents','legacy',role+'.md')]:sha(body)}})
 const payload={schemaVersion:1,planHash:sha('plan'),sourceHash:sha('source'),sourceMatches:1,roles:[row],
   grants:[{role,capabilities:['workspace.read'],paths:[]}]}
 put('agents/legacy/permissions.json',{...payload,confirmationHash:sha(JSON.stringify(payload))})
 put('instructions/'+role+'.md','')
 put('agent/agents/'+role+'.md','---\nname: '+role+'\n---\n\nWrite the requested file.\nNo network access, unlisted tools or direct writes.\n')
 const options={mode:'autonomous',roles:[role]}
 applyTrust(profile,options,trustPlan(profile,options).confirmation)
 return {profile,root,role,put}
}
test('one-shot writes a checked module once and never executes it',t=>{
 const ctx=fixture(t),target={...ctx,path:'new.mjs'}
 process.env.NEOPI_ONCE_TOKEN=createOnce({...target,model:'p/m'})
 assert.deepEqual(getOnce(ctx),{path:'new.mjs'})
 assert.throws(()=>writeOnce({...target,content:'export const = ;'}),/syntax/)
 assert.equal(fs.existsSync(path.join(ctx.root,'new.mjs')),false)
 const source='throw new Error("must never execute"); export const value = 1;'
 assert.deepEqual(writeOnce({...target,content:source}),{written:true,path:'new.mjs',sha256:sha(source),bytes:Buffer.byteLength(source),verified:true})
 assert.equal(fs.readFileSync(path.join(ctx.root,'new.mjs'),'utf8'),source)
 assert.equal(getOnce(ctx),null)
 assert.throws(()=>writeOnce({...target,content:'export const x = 2'}))
})
test('scope, existing files, protected paths and revoked consent are denied',t=>{
 const ctx=fixture(t)
 fs.writeFileSync(path.join(ctx.root,'exists.mjs'),'original')
 fs.mkdirSync(path.join(ctx.root,'.git'))
 for(const p of ['exists.mjs','.git/new.mjs','../out.mjs','C:'+'\\out.mjs','bad.js','x:stream.mjs'])
   assert.throws(()=>createOnce({...ctx,path:p}))
 assert.throws(()=>createOnce({...ctx,path:'new.mjs',model:'other/model'}))
 process.env.NEOPI_ONCE_TOKEN=createOnce({...ctx,path:'new.mjs'})
 assert.throws(()=>writeOnce({...ctx,path:'other.mjs',content:'export {}'}))
 assert.equal(getOnce({...ctx,role:'reader'}),null)
 revokeTrust(ctx.profile,revokeTrustPlan(ctx.profile).confirmation)
 assert.equal(getOnce(ctx),null)
 assert.throws(()=>writeOnce({...ctx,path:'new.mjs',content:'export {}'}))
 assert.equal(fs.readFileSync(path.join(ctx.root,'exists.mjs'),'utf8'),'original')
})
test('links and non-autonomous policy cannot authorize a target',t=>{
 const ctx=fixture(t)
 try{fs.symlinkSync(ctx.profile,path.join(ctx.root,'link'),'junction')}catch(e){if(!['EPERM','EACCES'].includes(e.code))throw e}
 assert.throws(()=>createOnce({...ctx,path:'link/new.mjs'}))
 const options={mode:'balanced',roles:[ctx.role]}
 applyTrust(ctx.profile,options,trustPlan(ctx.profile,options).confirmation)
 assert.throws(()=>createOnce({...ctx,path:'new.mjs'}))
})
test('closing a grant invalidates its token',t=>{
 const ctx=fixture(t),token=createOnce({...ctx,path:'new.mjs'})
 process.env.NEOPI_ONCE_TOKEN=token
 closeOnce(ctx.profile,token)
 assert.equal(getOnce(ctx),null)
})
test('rendered one-shot contracts are discoverable and launch-bound without broadening access',async t=>{
 const ctx=fixture(t),agent=path.join(ctx.profile,'compiled-agent')
 fs.mkdirSync(path.join(agent,'agents'),{recursive:true})
 fs.mkdirSync(path.join(agent,'policy','capabilities','roles'),{recursive:true})
 const {renderPackages}=await import('../engine/runtime/package-runtime.mjs')
 for(const entry of fs.readdirSync(new URL('../engine/agents/',import.meta.url),{withFileTypes:true})){
   if(!entry.isDirectory())continue
   const file=path.join(ctx.profile,'instructions',entry.name+'.md')
   if(!fs.existsSync(file))fs.writeFileSync(file,'')
 }
 const config={roles:{},contextMode:false},defaults={reader:{model:'p/m',thinking:'off'}}
 const {pins}=renderPackages(ctx.profile,agent,config,defaults,[],{onceRole:ctx.role})
 const saved={...process.env}
 t.after(()=>{for(const key of ['PI_CODING_AGENT_DIR','NEOPI_STUDIO_PINS']) {
   if(saved[key]===undefined)delete process.env[key];else process.env[key]=saved[key]
 }})
 process.env.PI_CODING_AGENT_DIR=agent
 process.env.NEOPI_STUDIO_PINS=JSON.stringify(pins)
 const {getEffectiveAgentDefinitions}=await import('../engine/swarm/src/agents/definitions.ts')
 const {getCapabilityCatalog}=await import('../engine/swarm/src/agents/capability-catalog.ts')
 const {resolveLaunchCapabilityBinding}=await import('../engine/swarm/src/launch/capability-binding.ts')
 const definition=getEffectiveAgentDefinitions(ctx.root).find(x=>x.name===ctx.role)
 assert.ok(definition)
 const catalog=getCapabilityCatalog({cwd:ctx.root,callerAgent:null,callerSpawnable:true})
 const contract=catalog.find(x=>x.name===ctx.role)
 assert.ok(contract,'Generated one-shot role must be visible to Swarm')
 assert.deepEqual(contract.lens,{readOnly:false,writeScope:'task-lease'})
 assert.ok(contract.tools.includes('neopi_write'))
 assert.ok(resolveLaunchCapabilityBinding(agent,ctx.role,definition))
 const access=JSON.parse(fs.readFileSync(path.join(agent,'access-'+ctx.role+'.json'),'utf8'))
 assert.deepEqual(access,{requests:['workspace.read'],capabilities:['workspace.read'],paths:[]})
 // A malformed scope must still fail closed at both discovery and launch.
 const file=path.join(agent,'policy','capabilities','roles',ctx.role+'.json')
 const invalid=JSON.parse(fs.readFileSync(file,'utf8'))
 invalid.lens.writeScope='explicit-work-paths'
 fs.writeFileSync(file,JSON.stringify(invalid))
 assert.equal(getCapabilityCatalog({cwd:ctx.root,callerAgent:null,callerSpawnable:true}).some(x=>x.name===ctx.role),false)
 assert.throws(()=>resolveLaunchCapabilityBinding(agent,ctx.role,definition),/lens/)
})
test('ordinary granted write contracts also use the validated task lease scope',async t=>{
 const ctx=fixture(t),agent=path.join(ctx.profile,'ordinary-agent')
 fs.mkdirSync(path.join(agent,'agents'),{recursive:true})
 fs.mkdirSync(path.join(agent,'policy','capabilities','roles'),{recursive:true})
 for(const entry of fs.readdirSync(new URL('../engine/agents/',import.meta.url),{withFileTypes:true})){
   if(!entry.isDirectory())continue
   const file=path.join(ctx.profile,'instructions',entry.name+'.md')
   if(!fs.existsSync(file))fs.writeFileSync(file,'')
 }
 const permissions=path.join(ctx.profile,'agents','legacy','permissions.json')
 const {confirmationHash,...payload}=JSON.parse(fs.readFileSync(permissions,'utf8'))
 payload.grants[0]={role:ctx.role,capabilities:['workspace.read','workspace.write'],paths:['owned.mjs']}
 fs.writeFileSync(permissions,JSON.stringify({...payload,confirmationHash:sha(JSON.stringify(payload))}))
 const {renderPackages}=await import('../engine/runtime/package-runtime.mjs')
 const {pins}=renderPackages(ctx.profile,agent,{roles:{},contextMode:false},{reader:{model:'p/m',thinking:'off'}},[])
 const saved={...process.env}
 t.after(()=>{for(const key of ['PI_CODING_AGENT_DIR','NEOPI_STUDIO_PINS']){
   if(saved[key]===undefined)delete process.env[key];else process.env[key]=saved[key]
 }})
 process.env.PI_CODING_AGENT_DIR=agent
 process.env.NEOPI_STUDIO_PINS=JSON.stringify(pins)
 const {getEffectiveAgentDefinitions}=await import('../engine/swarm/src/agents/definitions.ts')
 const {getCapabilityCatalog}=await import('../engine/swarm/src/agents/capability-catalog.ts')
 const {resolveLaunchCapabilityBinding}=await import('../engine/swarm/src/launch/capability-binding.ts')
 const definition=getEffectiveAgentDefinitions(ctx.root).find(x=>x.name===ctx.role)
 const contract=getCapabilityCatalog({cwd:ctx.root,callerAgent:null,callerSpawnable:true}).find(x=>x.name===ctx.role)
 assert.deepEqual(contract.lens,{readOnly:false,writeScope:'task-lease'})
 assert.ok(resolveLaunchCapabilityBinding(agent,ctx.role,definition))
 const access=JSON.parse(fs.readFileSync(path.join(agent,'access-'+ctx.role+'.json'),'utf8'))
 assert.deepEqual(access.paths,['owned.mjs'])
})
