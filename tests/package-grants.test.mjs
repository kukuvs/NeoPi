import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {readPackage} from '../engine/runtime/packages.mjs'
import {packageGrants,grantCommand} from '../engine/runtime/package-grants.mjs'

function setup(t) {
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'neopi-grants-')),dir=path.join(profile,'packages','sample')
  t.after(()=>fs.rmSync(profile,{recursive:true,force:true}));fs.mkdirSync(dir,{recursive:true})
  fs.writeFileSync(path.join(dir,'agent.yaml'),JSON.stringify({schema:'neopi.agent/v1',id:'sample',version:'1.0.0',description:'Sample',category:'test',competencies:[],model:{class:'light'},tools:{required:['workspace.read','workspace.write'],optional:['context.search']},skills:{required:[],optional:[]},mcp:{required:[],optional:[]},policies:[]}))
  fs.writeFileSync(path.join(dir,'INSTRUCTIONS.md'),'Instructions')
  return {profile,dir}
}
test('explicit allow and revoke require matching plans',t=>{
  const {profile,dir}=setup(t), pkg=readPackage(dir), args=['sample','--tools','workspace.read,workspace.write','--paths','src/file.txt']
  assert.deepEqual(packageGrants(profile,pkg),{capabilities:[],paths:[]})
  const plan=grantCommand(profile,['plan',...args]);assert.equal(plan.ok,true)
  assert.equal(grantCommand(profile,['allow',...args,'--plan','wrong']).ok,false)
  assert.equal(grantCommand(profile,['allow',...args,'--plan',plan.allowPlan]).ok,true)
  assert.deepEqual(packageGrants(profile,pkg),{capabilities:['workspace.read','workspace.write'],paths:['src/file.txt']})
  const revoke=grantCommand(profile,['plan','sample'])
  assert.equal(grantCommand(profile,['revoke','sample','--plan',revoke.revokePlan]).ok,true)
  assert.deepEqual(packageGrants(profile,pkg),{capabilities:[],paths:[]})
})
test('package change invalidates both prior permission and pending confirmation',t=>{
  const {profile,dir}=setup(t), args=['sample','--tools','workspace.read'], plan=grantCommand(profile,['plan',...args])
  assert.equal(grantCommand(profile,['allow',...args,'--plan',plan.allowPlan]).ok,true)
  const pending=grantCommand(profile,['plan',...args]); fs.writeFileSync(path.join(dir,'INSTRUCTIONS.md'),'Changed')
  assert.deepEqual(packageGrants(profile,readPackage(dir)),{capabilities:[],paths:[]})
  assert.equal(grantCommand(profile,['allow',...args,'--plan',pending.allowPlan]).ok,false)
})
test('prohibits unrequested tools, shell and path traversal',t=>{
  const {profile}=setup(t)
  for(const args of [['--tools','shell'],['--tools','git.read'],['--tools','workspace.write','--paths','../secret']]) assert.equal(grantCommand(profile,['plan','sample',...args]).ok,false)
})

test('alias requests map to canonical grants and revocation',t=>{
  const {profile,dir}=setup(t), file=path.join(dir,'agent.yaml'), manifest=JSON.parse(fs.readFileSync(file,'utf8'))
  manifest.tools={required:['read','write'],optional:['ctx_search']}; fs.writeFileSync(file,JSON.stringify(manifest))
  const args=['sample','--tools','read,workspace.write','--paths','src/file.txt'], plan=grantCommand(profile,['plan',...args])
  assert.equal(plan.ok,true); assert.equal(grantCommand(profile,['allow',...args,'--plan',plan.allowPlan]).ok,true)
  assert.deepEqual(packageGrants(profile,readPackage(dir)).capabilities,['workspace.read','workspace.write'])
  const revoke=grantCommand(profile,['plan','sample']); assert.equal(grantCommand(profile,['revoke','sample','--plan',revoke.revokePlan]).ok,true)
  assert.deepEqual(packageGrants(profile,readPackage(dir)).capabilities,[])
})
test('rejects hard-linked passport and grant record',t=>{
  const {profile,dir}=setup(t), passport=path.join(dir,'agent.yaml'), link=path.join(profile,'linked.json')
  fs.linkSync(passport,link); assert.equal(grantCommand(profile,['plan','sample']).ok,false)
  fs.unlinkSync(link)
  const args=['sample','--tools','workspace.read'], plan=grantCommand(profile,['plan',...args]); grantCommand(profile,['allow',...args,'--plan',plan.allowPlan])
  fs.linkSync(path.join(profile,'package-grants','sample.json'),link)
  assert.deepEqual(packageGrants(profile,readPackage(dir)).capabilities,[])
  assert.equal(grantCommand(profile,['plan','sample']).ok,false)
})
