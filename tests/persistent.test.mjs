import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {trustPlan,applyTrust,revokeTrustPlan,revokeTrust} from '../engine/runtime/trust-profile.mjs'
import {grantCommand} from '../engine/runtime/package-grants.mjs'
import {persistentPlan,applyPersistent,revokePersistent,persistentRevokePlan,persistentAccess,persistentAccessMap} from '../engine/runtime/persistent.mjs'

const sha=x=>createHash('sha256').update(x).digest('hex')
function fixture(t){
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'neopi-persistent-'))
 const profile=path.join(base,'profile'),workspace=path.join(base,'workspace')
 fs.mkdirSync(profile);fs.mkdirSync(workspace)
 t.after(()=>fs.rmSync(base,{recursive:true,force:true}))
 const put=(rel,data)=>{const file=path.join(profile,...rel.split('/'));fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof data==='string'?data:JSON.stringify(data));return file}
 return {base,profile,workspace,put}
}
function trust(profile,mode='autonomous',roles=['reader']){
 const opts={mode,roles}
 applyTrust(profile,opts,trustPlan(profile,opts).confirmation)
}
function grantReader(profile){
 const opts=['--tools','read']
 const plan=grantCommand(profile,['plan','reader',...opts])
 assert.equal(plan.ok,true)
 assert.equal(grantCommand(profile,['allow','reader',...opts,'--plan',plan.allowPlan]).ok,true)
}
function legacyDeveloper({put}){
 const id='legacy-developer',requests=['workspace.read','workspace.write','workspace.edit']
 const row={id,sourceName:'Developer',model:'p/m',thinking:'off',requests,file:'agents/legacy/'+id+'.md'}
 const manifest=JSON.stringify({schemaVersion:1,roles:[row]})
 const body='---\nname: legacy-developer\nmodel: p/m\n---\n\nImplement assigned changes.\n'
 put('agents/legacy/manifest.json',manifest);put(row.file,body)
 const planHash=sha('plan')
 put('migrations/legacy/manifest.json',{schema:1,planHash,sourceHash:sha('source'),roles:[row],
  snapshot:{[path.join('agents','legacy','manifest.json')]:sha(manifest),[path.join('agents','legacy',id+'.md')]:sha(body)}})
 const payload={schemaVersion:1,planHash,sourceHash:sha('source'),sourceMatches:1,roles:[row],
  grants:[{role:id,capabilities:requests,paths:['src/main.mjs']}]}
 put('agents/legacy/permissions.json',{...payload,confirmationHash:sha(JSON.stringify(payload))})
 return id
}
test('autonomous workspace plans bind exact trust and survive fresh reads',t=>{
 const f=fixture(t),{profile,workspace}=f,id=legacyDeveloper(f)
 trust(profile,'autonomous',[id])
 const plan=persistentPlan(profile,workspace,[id])
 assert.deepEqual(plan.roles,[{id,preset:'developer',tools:['read','write','edit'],toolData:false}])
 assert.equal(persistentAccess(profile,workspace,id),null)
 assert.throws(()=>applyPersistent(profile,workspace,'wrong',[id]),/changed/)
 applyPersistent(profile,workspace,plan.hash,[id])
 assert.deepEqual(persistentAccess(profile,workspace,id),{preset:'developer',tools:['read','write','edit'],toolData:false})
 assert.deepEqual(persistentAccessMap(profile,workspace).get(id),persistentAccess(profile,workspace,id))
 const child=path.join(workspace,'src');fs.mkdirSync(child)
 assert.deepEqual(persistentAccess(profile,child,id),persistentAccess(profile,workspace,id))
 const privateDir=path.join(workspace,'.git');fs.mkdirSync(privateDir)
 assert.equal(persistentAccess(profile,privateDir,id),null)
 f.put('instructions/'+id+'.md','Changed instructions')
 assert.equal(persistentAccess(profile,workspace,id),null)
 assert.equal(persistentAccessMap(profile,workspace).size,0)
})
test('no undeclared tools or extra data boundary, and safe mode is rejected',t=>{
 const {profile,workspace}=fixture(t)
 trust(profile,'safe')
 assert.throws(()=>persistentPlan(profile,workspace),/Autonomous/)
 trust(profile,'autonomous')
 const plan=persistentPlan(profile,workspace,['reader'])
 assert.deepEqual(plan.roles[0],{id:'reader',preset:'none',tools:[],toolData:false,reason:'tool-data-not-approved'})
 const extra=persistentPlan(profile,workspace,['reader'],true)
 assert.deepEqual(extra.roles[0],{id:'reader',preset:'reader',tools:['read'],toolData:true})
 assert.throws(()=>applyPersistent(profile,workspace,extra.hash,['reader']),/changed/)
 applyPersistent(profile,workspace,extra.hash,['reader'],true)
 assert.deepEqual(persistentAccess(profile,workspace,'reader'),{tools:['read'],preset:'reader',toolData:true})
 grantReader(profile)
 assert.throws(()=>applyPersistent(profile,workspace,plan.hash,['reader']),/Unverified|changed/)
 trust(profile,'autonomous')
 const next=persistentPlan(profile,workspace,['reader'])
 applyPersistent(profile,workspace,next.hash,['reader'])
 assert.deepEqual(persistentAccess(profile,workspace,'reader'),{tools:['read'],preset:'reader',toolData:false})
 assert.throws(()=>persistentPlan(profile,workspace,['missing']),/Unverified/)
})
test('revoke works after trust changes and workspace removal',t=>{
 const f=fixture(t),{profile,workspace}=f,id=legacyDeveloper(f)
 trust(profile,'autonomous',[id])
 const plan=persistentPlan(profile,workspace,[id])
 applyPersistent(profile,workspace,plan.hash,[id])
 revokeTrust(profile,revokeTrustPlan(profile).confirmation)
 fs.rmdirSync(workspace)
 const rev=persistentRevokePlan(profile,workspace)
 assert.throws(()=>revokePersistent(profile,workspace,'wrong'),/changed/)
 revokePersistent(profile,workspace,rev.revokeHash)
 assert.deepEqual(JSON.parse(fs.readFileSync(path.join(profile,'persistent-permissions.json'))).workspaces,[])
})
test('reject broad, private, overlapping and redirected directories',t=>{
 const {base,profile,workspace}=fixture(t)
 trust(profile)
 for(const dir of [path.parse(base).root,os.homedir(),base,profile,path.join(workspace,'..')]){
  assert.throws(()=>persistentPlan(profile,dir))
 }
 const priv=path.join(workspace,'.ssh');fs.mkdirSync(priv)
 assert.throws(()=>persistentPlan(profile,priv))
 const linked=path.join(base,'linked')
 try{fs.symlinkSync(workspace,linked,'junction')}catch(e){if(e.code==='EPERM')return;throw e}
 assert.throws(()=>persistentPlan(profile,linked))
})
test('separate workspace grants survive updates and stale plans fail',t=>{
 const f=fixture(t),{profile,workspace}=f,id=legacyDeveloper(f)
 trust(profile,'autonomous',[id])
 const another=path.join(f.base,'another');fs.mkdirSync(another)
 const first=persistentPlan(profile,workspace,[id]),stale=persistentPlan(profile,another,[id])
 applyPersistent(profile,workspace,first.hash,[id])
 assert.throws(()=>applyPersistent(profile,another,stale.hash,[id]),/changed/)
 const next=persistentPlan(profile,another,[id]);applyPersistent(profile,another,next.hash,[id])
 assert.ok(persistentAccess(profile,workspace,id));assert.ok(persistentAccess(profile,another,id))
 revokePersistent(profile,workspace,persistentRevokePlan(profile,workspace).revokeHash)
 assert.equal(persistentAccess(profile,workspace,id),null);assert.ok(persistentAccess(profile,another,id))
})
