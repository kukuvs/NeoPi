import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {migratePackages,projectedPackages} from '../engine/runtime/package-migration.mjs'

test('projects legacy and user roles with preserved instructions and Excel mapping',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'neopi-packages-'))
 try{
  fs.mkdirSync(path.join(root,'agents','legacy'),{recursive:true});fs.mkdirSync(path.join(root,'instructions'),{recursive:true})
  fs.writeFileSync(path.join(root,'agents','legacy','legacy-dba.md'),'---\nname: Database specialist\nmodel: openai/gpt-6-luna\nthinking: high\n---\nKeep the database safe.')
  fs.writeFileSync(path.join(root,'instructions','user-helper.md'),'My personal helper instructions.')
  fs.writeFileSync(path.join(root,'assignments.json'),JSON.stringify({'legacy-dba':{model:'anthropic/claude-test',thinking:'low'}}))
  const rows=[['legacy-dba','Database','sql\nquery review\nSuffix note','neopi_read,neopi_grep','-','Review database changes']]
  const p=projectedPackages(root,rows);assert.equal(p.length,2)
  const dba=p.find(x=>x.previousId==='legacy-dba');assert.equal(dba.id,'user-legacy-dba');assert.deepEqual(dba.skills,['sql','query review']);assert.match(dba.instructions,/Suffix note/);assert.match(dba.instructions,/Keep the database safe/);assert.deepEqual(dba.tools.optional,['neopi_read','neopi_grep']);assert.equal(dba.pin.model,'anthropic/claude-test')
  assert.equal(p.find(x=>x.previousId==='user-helper').id,'user-helper')
 }finally{fs.rmSync(root,{recursive:true,force:true})}
})

test('plan hash gates apply; repeated apply is idempotent and collisions fail',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'neopi-packages-'))
 try{
  fs.mkdirSync(path.join(root,'instructions'),{recursive:true});fs.writeFileSync(path.join(root,'instructions','user-editor.md'),'Edit carefully.')
  const rows=[['user-editor','Editing','diff\nKeep this','neopi_read','-','Edit source']]
  const plan=migratePackages(root,{rows});assert.equal(plan.matrix[0].result,'planned');assert.throws(()=>migratePackages(root,{rows,apply:true,confirmation:'0'.repeat(64)}),/confirmation mismatch/)
  const done=migratePackages(root,{rows,apply:true,confirmation:plan.confirmation});assert.equal(done.applied,true)
  assert.equal(fs.readFileSync(path.join(root,'packages','user-editor','INSTRUCTIONS.md'),'utf8'),'Edit carefully.\n\nKeep this\n')
  assert.equal(migratePackages(root,{rows,apply:true,confirmation:plan.confirmation}).applied,true)
  fs.writeFileSync(path.join(root,'packages','user-editor','INSTRUCTIONS.md'),'owner edit')
  assert.throws(()=>migratePackages(root,{rows,apply:true,confirmation:plan.confirmation}),/collision/)
 }finally{fs.rmSync(root,{recursive:true,force:true})}
})
