import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {trustPlan,applyTrust} from '../engine/runtime/trust-profile.mjs'
import {persistentPlan,applyPersistent} from '../engine/runtime/persistent.mjs'
import {executionPlan,applyExecution,revokeExecution} from '../engine/runtime/execution.mjs'
import {taskAuthority} from '../engine/runtime/task-authority.mjs'
import {openLease,checkLease,validateLease,closeLease} from '../engine/runtime/trust-lease.mjs'
import {persistentWorkerTools} from '../engine/swarm/src/launch/persistent-tools.ts'

test('worker execution requires both grants and is revoked with policy changes', t => {
 const base=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'neopi-worker-exec-')))
 const profile=path.join(base,'install','profile'),workspace=path.join(base,'workspace'),cwd=process.cwd()
 const keys=['NEOPI_PROFILE_DIR','NEOPI_LAUNCH_CWD','NEOPI_WORK','NEOPI_ONCE_TOKEN','NEOPI_READER_FILE']
 const saved=Object.fromEntries(keys.map(k=>[k,process.env[k]]))
 fs.mkdirSync(profile,{recursive:true});fs.mkdirSync(workspace)
 t.after(()=>{
  process.chdir(cwd)
  for(const [k,v] of Object.entries(saved))if(v===undefined)delete process.env[k];else process.env[k]=v
  fs.rmSync(base,{recursive:true,force:true})
 })
 const trust={mode:'autonomous',roles:['reader']}
 applyTrust(profile,trust,trustPlan(profile,trust).confirmation)
 const persistent=persistentPlan(profile,workspace,['reader'],true)
 applyPersistent(profile,workspace,persistent.hash,['reader'],true)
 Object.assign(process.env,{NEOPI_PROFILE_DIR:profile,NEOPI_LAUNCH_CWD:workspace,NEOPI_WORK:workspace})
 delete process.env.NEOPI_ONCE_TOKEN;delete process.env.NEOPI_READER_FILE
 process.chdir(workspace)
 assert(!persistentWorkerTools('reader',workspace).includes('neopi_exec'))
 const authority=()=>taskAuthority({profile,role:'reader',scope:workspace,tools:['neopi_read','neopi_exec'],baseTools:[],connectors:new Map()})
 const denied=authority();denied.begin()
 try{assert.throws(()=>denied.guard('neopi_exec'),/operation-not-enrolled/)}finally{denied.end()}
 const plan=executionPlan(profile,workspace,['reader'],['git-status'])
 applyExecution(profile,workspace,['reader'],['git-status'],plan.hash)
 assert(persistentWorkerTools('reader',workspace).includes('neopi_exec'))
 assert(!persistentWorkerTools('reader',base).includes('neopi_exec'))
 const active=authority();active.begin()
 const lease=openLease(profile,{role:'reader',task:'test',execution:'run',scope:workspace,operations:['neopi_exec']})
 try{
  active.guard('neopi_exec')
  assert.throws(()=>active.guard('neopi_exec',{path:'../outside'}))
  assert.equal(checkLease(profile,lease,{operation:'neopi_exec',target:'.'}).risk,2)
  const revoke=executionPlan(profile,workspace,['reader'],['git-status'])
  revokeExecution(profile,workspace,revoke.revokeHash)
  assert.equal(validateLease(profile,lease).reason,'policy-changed')
  assert.throws(()=>active.validate(),/Execution permissions changed/)
  assert(!persistentWorkerTools('reader',workspace).includes('neopi_exec'))
 }finally{active.end();closeLease(profile,lease)}
})
