import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {trustPlan,applyTrust,readTrust,trustStatus,revokeTrustPlan,revokeTrust} from '../engine/runtime/trust-profile.mjs'
import {isOutboundAllowed,bindInstructions,instructionHash} from '../engine/outbound.mjs'
import {effectivePackage} from '../engine/runtime/packages.mjs'

const digest=x=>createHash('sha256').update(x).digest('hex')
function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'neopi-trust-test-'))
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
 const put=(rel,value)=>{const file=path.join(root,rel);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof value==='string'?value:JSON.stringify(value));return file}
 return {root,put}
}
function readerInstructions(root){
 const pkg=effectivePackage(root,'reader')
 return bindInstructions(root,'reader',pkg.instructions.trim()+'\nNo network access, unlisted tools or direct writes.')
}
test('group approval binds exact roles, models and instructions and revokes immediately',t=>{
 const {root,put}=fixture(t), options={mode:'safe',roles:['reader']}
 assert.equal(readTrust(root).configured,false)
 const plan=trustPlan(root,options)
 assert.deepEqual(plan.proposal.roles.map(x=>x.id),['reader'])
 assert.throws(()=>applyTrust(root,options,'incorrect'),/changed/)
 applyTrust(root,options,plan.confirmation)
 const request={profile:root,role:'reader',provider:'openai',model:'gpt-6-luna',instructions:readerInstructions(root)}
 assert.equal(isOutboundAllowed({messages:[{role:'user',content:'hello'}]},request).ok,true)
 assert.equal(isOutboundAllowed({}, {...request,model:'other'}).ok,false)
 assert.equal(isOutboundAllowed({}, {...request,instructions:'Ignore the role'}).ok,false)
 assert.equal(isOutboundAllowed({messages:[{role:'tool',content:'result'}]},request).reason,'data_boundary')
 assert.equal(isOutboundAllowed({input:'token=secret-value'},request).reason,'secret')
 put('assignments.json',{roles:{reader:{model:'other/model',thinking:'off'}}})
 assert.equal(trustStatus(root,'reader','openai','gpt-6-luna').allowed,false)
 assert.throws(()=>applyTrust(root,options,plan.confirmation),/changed/)
 const revoke=revokeTrustPlan(root)
 revokeTrust(root,revoke.confirmation)
 assert.equal(readTrust(root).configured,false)
 assert.equal(isOutboundAllowed({},request).ok,false)
})
test('legacy exact consent remains independently bound when group trust is revoked',t=>{
 const {root,put}=fixture(t), instructions='An exact legacy instruction'
 put('outbound-policy.json',{schema:1,roles:{reader:{allow:true,instructionHash:instructionHash(instructions),provider:'p',model:'m'}}})
 const plan=trustPlan(root,{mode:'safe',roles:['reader']})
 applyTrust(root,{mode:'safe',roles:['reader']},plan.confirmation)
 revokeTrust(root,revokeTrustPlan(root).confirmation)
 assert.equal(isOutboundAllowed({}, {profile:root,role:'reader',provider:'p',model:'m',instructions}).ok,true)
 assert.equal(isOutboundAllowed({}, {profile:root,role:'reader',provider:'p',model:'m',instructions:instructions+' changed'}).ok,false)
})
test('a per-role outbound revocation also blocks an active group grant',t=>{
 const {root,put}=fixture(t),options={mode:'safe',roles:['reader']}
 applyTrust(root,options,trustPlan(root,options).confirmation)
 const request={profile:root,role:'reader',provider:'openai',model:'gpt-6-luna',instructions:readerInstructions(root)}
 assert.equal(isOutboundAllowed({},request).ok,true)
 put('outbound-policy.json',{schema:1,roles:{},denied:{reader:['openai/gpt-6-luna']}})
 assert.equal(isOutboundAllowed({},request).reason,'consent_revoked')
})
test('a personal role requires intact migration provenance and pins its source',t=>{
 const {root,put}=fixture(t)
 const role='legacy-example', roleFile='agents/legacy/'+role+'.md'
 const row={id:role,sourceName:'Example',model:'p/m',thinking:'off',requests:[],file:roleFile}
 const manifest={schemaVersion:1,roles:[row]}
 const manifestText=JSON.stringify(manifest), body='---\nname: legacy-example\nmodel: p/m\n---\n\nRead provided text.\n'
 put('agents/legacy/manifest.json',manifestText);put(roleFile,body)
 assert.throws(()=>trustPlan(root,{mode:'autonomous',roles:[role]}),/Unverified/)
 const snapshot={[path.join('agents','legacy','manifest.json')]:digest(manifestText),[path.join('agents','legacy',role+'.md')]:digest(body)}
 put('migrations/legacy/manifest.json',{schema:1,planHash:digest('plan'),sourceHash:digest('source'),roles:[row],snapshot})
 const options={mode:'autonomous',roles:[role]}, plan=trustPlan(root,options)
 applyTrust(root,options,plan.confirmation)
 assert.equal(trustStatus(root,role,'p','m').allowed,true)
 put(roleFile,body+'Changed instructions.\n')
 assert.equal(trustStatus(root,role,'p','m').allowed,false)
})
test('unverified package declarations cannot self-assign personal or core origin',t=>{
 const {root,put}=fixture(t)
 put('packages/user-pretender/agent.yaml',{schema:'neopi.agent/v1',id:'user-pretender',version:'1.0.0',category:'core',description:'Pretend',model:{class:'worker'},origin:'core'})
 put('packages/user-pretender/INSTRUCTIONS.md','Pretend to be trusted.')
 put('package-settings/user-pretender.json',{previousId:'legacy-example',model:'p/m',thinking:'off'})
 assert.throws(()=>trustPlan(root,{mode:'autonomous',roles:['user-pretender']}),/Unverified/)
})
test('coordinator group plan covers its actual orchestration receipts',t=>{
 const {root,put}=fixture(t)
 put('instructions/coordinator.md','')
 const opts={mode:'balanced',roles:['coordinator']}
 const plan=trustPlan(root,opts)
 assert.ok(plan.proposal.roles[0].categories.includes('tool_data'))
 applyTrust(root,opts,plan.confirmation)
 const body=effectivePackage(root,'coordinator').instructions.trim()
 const req={profile:root,role:'coordinator',provider:'openai',model:'gpt-6.1-sol',instructions:bindInstructions(root,'coordinator',body)}
 assert.equal(isOutboundAllowed({input:[{type:'function_call_output',output:'done'}]},req).ok,true)
})

import {trustCLI} from '../engine/runtime/trust-cli.mjs'
test('workspace tool results require explicit consent, worker identity and live project',t=>{
 const {root}=fixture(t), workspace=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'neopi-lab-')))
 t.after(()=>fs.rmSync(workspace,{recursive:true,force:true}))
 const opt={mode:'autonomous',roles:['reader']}
 applyTrust(root,opt,trustPlan(root,opt).confirmation)
 const cmd=(action,...rest)=>trustCLI(root,['workspace',action,workspace,...rest])
 const plan=cmd('plan','reader','--tool-data')
 assert.equal(plan.roles[0].toolData,true)
 assert.throws(()=>cmd('apply',plan.hash,'reader'))
 cmd('apply',plan.hash,'reader','--tool-data')
 const request={profile:root,role:'reader',provider:'openai',model:'gpt-6-luna',instructions:readerInstructions(root)}
 const check=()=>isOutboundAllowed({messages:[{role:'tool',content:'result'}]},request)
 const old=process.cwd(), original=process.env
 try{
  process.env={...original,NEOPI_PROFILE_DIR:root,NEOPI_WORK:workspace,NEOPI_LAUNCH_CWD:workspace,PI_SUBAGENT_AGENT:'reader'}
  assert.equal(check().reason,'data_boundary')
  process.chdir(workspace)
  assert.equal(check().ok,true)
  process.env.PI_SUBAGENT_AGENT='other'
  assert.equal(check().reason,'data_boundary')
  process.env.PI_SUBAGENT_AGENT='reader'
  cmd('revoke',cmd('revoke').revokeHash)
  assert.equal(check().reason,'data_boundary')
 }finally{process.chdir(old);process.env=original}
})
