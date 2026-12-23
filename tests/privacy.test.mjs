import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {spawnSync} from 'node:child_process'

test('privacy plan requires exact consent, detects instruction drift and revokes offline',()=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'neopi-privacy-'))
  const profile=path.join(home,'profile'),agent=path.join(profile,'agent')
  fs.mkdirSync(path.join(profile,'instructions'),{recursive:true})
  fs.mkdirSync(path.join(agent,'agents'),{recursive:true})
  fs.mkdirSync(path.join(agent,'studio'),{recursive:true})
  fs.writeFileSync(path.join(agent,'agents','reader.md'),'---\nname: reader\n---\nRead supplied content and summarize.')
  fs.writeFileSync(path.join(agent,'agents','legacy-test.md'),'---\nname: legacy-test\n---\nRead imported material safely.')
  fs.writeFileSync(path.join(profile,'instructions','reader.md'),'')
  fs.writeFileSync(path.join(profile,'instructions','coordinator.md'),'')
  fs.writeFileSync(path.join(profile,'instructions','legacy-test.md'),"Use the owner's local terminology.")
  const cli=path.resolve('privacy.mjs'),base=['--role','reader','--provider','offline','--model','mock-model']
  const run=(...args)=>spawnSync(process.execPath,[cli,...args],{encoding:'utf8',env:{...process.env,NEOPI_HOME:home}})
  try {
    const planned=run('plan',...base);assert.equal(planned.status,0,planned.stderr)
    const plan=JSON.parse(planned.stdout).allowPlan
    assert.equal(run('allow',...base,'--plan','0'.repeat(64)).status,1)
    assert.equal(run('allow',...base,'--plan',plan).status,0)
    assert.equal(JSON.parse(run('status',...base).stdout).allowed,true)
    assert.equal(JSON.parse(run('status','--role','reader','--provider','other','--model','mock-model').stdout).allowed,false)
    const imported=['--role','legacy-test','--provider','offline','--model','mock-model']
    const importedPlan=JSON.parse(run('plan',...imported).stdout).allowPlan
    assert.equal(run('allow',...imported,'--plan',importedPlan).status,0)
    assert.equal(JSON.parse(run('status',...imported).stdout).allowed,true)
    fs.writeFileSync(path.join(profile,'instructions','legacy-test.md'),'Changed local instructions.')
    assert.equal(JSON.parse(run('status',...imported).stdout).allowed,false)
    const coordinator=['--role','coordinator','--provider','offline','--model','mock-model']
    const coordinatorPlan=JSON.parse(run('plan',...coordinator).stdout).allowPlan
    assert.equal(run('allow',...coordinator,'--plan',coordinatorPlan).status,0)
    assert.equal(JSON.parse(run('status',...coordinator).stdout).allowed,true)
    fs.writeFileSync(path.join(agent,'agents','reader.md'),'---\nname: reader\n---\nRead data and provide a detailed summary.')
    assert.equal(JSON.parse(run('status',...base).stdout).allowed,false)
    const revoke=run('plan',...base)
    assert.equal(run('revoke',...base,'--plan',JSON.parse(revoke.stdout).revokePlan).status,0)
    assert.equal(JSON.parse(run('status',...base).stdout).allowed,false)
  } finally {fs.rmSync(home,{recursive:true,force:true})}
})
