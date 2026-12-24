import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createRequire,registerHooks} from 'node:module'
import {pathToFileURL} from 'node:url'
import {trustPlan,applyTrust,revokeTrustPlan,revokeTrust} from '../engine/runtime/trust-profile.mjs'
import {persistentPlan,applyPersistent,revokePersistent,persistentRevokePlan} from '../engine/runtime/persistent.mjs'
import {executionCLI,executionPresets,runExecution,registerExecution} from '../engine/runtime/execution.mjs'

// Resolve the isolated test dependency directory without changing production resolution.
if(process.env.NEOPI_TEST_NODE_MODULES){
 const req=createRequire(path.join(path.dirname(process.env.NEOPI_TEST_NODE_MODULES),'package.json'))
 const quickjs=pathToFileURL(req.resolve('quickjs-emscripten')).href
 registerHooks({resolve(specifier,context,nextResolve){
  if(specifier==='quickjs-emscripten')return nextResolve(quickjs,context)
  return nextResolve(specifier,context)
 }})
}

function fixture(t){
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'neopi-execution-test-'))
 const profile=path.join(base,'profile'),workspace=path.join(base,'workspace')
 fs.mkdirSync(profile);fs.mkdirSync(workspace)
 t.after(()=>fs.rmSync(base,{recursive:true,force:true}))
 const opts={mode:'autonomous',roles:['reader','coordinator']}
 applyTrust(profile,opts,trustPlan(profile,opts).confirmation)
 const p=persistentPlan(profile,workspace,['reader'],true)
 applyPersistent(profile,workspace,p.hash,['reader'],true)
 return {base,profile,workspace}
}
async function allow(profile,workspace,roles=['reader'],presets=['git-status','js-test','python-syntax']){
 const p=await executionCLI(profile,['plan',workspace,roles.join(','),presets.join(',')])
 await executionCLI(profile,['apply',workspace,roles.join(','),presets.join(','),p.hash])
 return p
}
test('owner plans, role scope, coordinator and revocation',async t=>{
 const {profile,workspace}=fixture(t)
 assert.deepEqual(executionPresets(profile,workspace,'reader'),[])
 await assert.rejects(executionCLI(profile,['plan',workspace,'missing','git-status']))
 const p=await executionCLI(profile,['plan',workspace,'reader,coordinator','git-status'])
 await assert.rejects(executionCLI(profile,['apply',workspace,'reader,coordinator','git-status','wrong']),/changed/)
 await executionCLI(profile,['apply',workspace,'reader,coordinator','git-status',p.hash])
 assert.deepEqual(executionPresets(profile,workspace,'reader'),['git-status'])
 assert.deepEqual(executionPresets(profile,workspace,'coordinator'),['git-status'])
 const child=path.join(workspace,'child');fs.mkdirSync(child)
 assert.deepEqual(executionPresets(profile,child,'reader'),['git-status'])
 let tool
 assert.deepEqual(registerExecution({registerTool:x=>tool=x},{profile,workspace,role:'reader'}),['neopi_exec'])
 assert.deepEqual(tool.parameters.properties.preset.enum,['git-status'])
 const rev=await executionCLI(profile,['revoke',workspace])
 await assert.rejects(executionCLI(profile,['revoke',workspace,'wrong']),/changed/)
 await executionCLI(profile,['revoke',workspace,rev.revokeHash])
 assert.deepEqual(executionPresets(profile,workspace,'reader'),[])
 await assert.rejects(runExecution(profile,{workspace,role:'reader',preset:'git-status'}))
})
test('grants fail closed after trust or persistent access changes',async t=>{
 const {profile,workspace}=fixture(t)
 await allow(profile,workspace)
 const rev=persistentRevokePlan(profile,workspace)
 revokePersistent(profile,workspace,rev.revokeHash)
 assert.deepEqual(executionPresets(profile,workspace,'reader'),[])
 assert.deepEqual(executionPresets(profile,workspace,'coordinator'),[])
 revokeTrust(profile,revokeTrustPlan(profile).confirmation)
 const plan=await executionCLI(profile,['revoke',workspace])
 await executionCLI(profile,['revoke',workspace,plan.revokeHash])
})
test('python syntax never executes source and rejects unsafe paths',async t=>{
 const {profile,workspace}=fixture(t)
 await allow(profile,workspace)
 fs.writeFileSync(path.join(workspace,'sample.py'),'raise RuntimeError("must not execute")\n')
 const run=p=>runExecution(profile,{workspace,role:'reader',preset:'python-syntax',path:p})
 try{assert.deepEqual(await run('sample.py'),{preset:'python-syntax',passed:true})}
 catch(e){if(/runtime unavailable/.test(e.message)){t.skip('Python unavailable');return}throw e}
 fs.writeFileSync(path.join(workspace,'bad.py'),'def broken(:\n')
 await assert.rejects(run('bad.py'))
 await assert.rejects(run('../sample.py'))
 await assert.rejects(run('.env'))
 const link=path.join(workspace,'link.py')
 try{fs.symlinkSync(path.join(workspace,'sample.py'),link,'file')}catch(e){if(e.code==='EPERM')return;throw e}
 await assert.rejects(run('link.py'))
})
test('git status uses isolated metadata and returns counts only',async t=>{
 const {profile,workspace}=fixture(t)
 await allow(profile,workspace,['reader'],['git-status'])
 const {spawnSync}=await import('node:child_process')
 const init=spawnSync('git',['init','-q',workspace],{encoding:'utf8',windowsHide:true})
 if(init.status!==0){t.skip('Git unavailable');return}
 fs.writeFileSync(path.join(workspace,'file.txt'),'hello')
 const result=await runExecution(profile,{workspace,role:'reader',preset:'git-status'})
 assert.equal(result.passed,true);assert.equal(result.untracked,1)
 assert(!JSON.stringify(result).includes('file.txt'))
})
test('QuickJS runs separate source and test with no host APIs',async t=>{
 const {profile,workspace}=fixture(t)
 await allow(profile,workspace,['reader'],['js-test'])
 fs.writeFileSync(path.join(workspace,'sum.mjs'),'export function sum(a,b){return a+b}\n')
 fs.writeFileSync(path.join(workspace,'sum.test.mjs'),"import {sum} from './sum.mjs'\nfunction test(){return sum(2,3)===5 && typeof process==='undefined'}\n")
 const run=()=>runExecution(profile,{workspace,role:'reader',preset:'js-test',path:'sum.mjs',testPath:'sum.test.mjs'})
 try{assert.equal((await run()).passed,true)}
 catch(e){if(e.code==='ERR_MODULE_NOT_FOUND'){t.skip('QuickJS dependency unavailable');return}throw e}
 fs.writeFileSync(path.join(workspace,'sum.test.mjs'),"function test(){return false}\n")
 await assert.rejects(run())
 let tool
 registerExecution({registerTool:x=>tool=x},{profile,workspace,role:'reader'})
 const failed=await tool.execute('call',{preset:'js-test',path:'sum.mjs',testPath:'sum.test.mjs'})
 assert.equal(failed.details.reason,'JS_CHECK_FAILED')
 assert.match(failed.content[0].text,/verify.*specification.*rerun/i)
 assert(!JSON.stringify(failed).includes('return false'))
 const denied=await tool.execute('call',{preset:'js-test',path:'../private.mjs'})
 assert.equal(denied.details.reason,undefined)
 assert(!JSON.stringify(denied).includes('private'))
 fs.writeFileSync(path.join(workspace,'sum.test.mjs'),"function test(){return sum(2,3)===5}\n")
 const corrected=await tool.execute('call',{preset:'js-test',path:'sum.mjs',testPath:'sum.test.mjs'})
 assert.equal(corrected.details.passed,true)
 fs.writeFileSync(path.join(workspace,'sum.test.mjs'),"async function test(){return true}\n")
 await assert.rejects(run())
 fs.writeFileSync(path.join(workspace,'sum.test.mjs'),"function test(){while(true){} }\n")
 await assert.rejects(run())
})
