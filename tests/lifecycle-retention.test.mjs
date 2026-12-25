import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {begin,recover} from '../neopi.mjs'

function fixture(t){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'neopi-retention-'))
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}))
  const active=path.join(home,'active.json'),backups=path.join(home,'.lifecycle','backups')
  fs.writeFileSync(active,'initial')
  const latest=()=>JSON.parse(fs.readFileSync(path.join(home,'.lifecycle','latest-backup.json'),'utf8')).id
  const commit=()=>{const tx=begin(home,[active]);fs.writeFileSync(active,'next');tx.commit();return latest()}
  return {home,active,backups,latest,commit}
}

test('successful commits retain only the latest tracked backup',t=>{
  const {backups,commit}=fixture(t)
  const first=commit(),second=commit()
  assert.notEqual(first,second)
  assert.deepEqual(fs.readdirSync(backups),[second])
  assert.equal(fs.readFileSync(path.join(backups,second,'active.json'),'utf8'),'next')
})

test('unknown, changed and extra files are never removed',t=>{
  const {home,active,backups,commit}=fixture(t)
  const rollback=begin(home,[active]);rollback.rollback()
  const unknown=fs.readdirSync(backups)[0],first=commit()
  fs.writeFileSync(path.join(backups,first,'active.json'),'changed')
  const second=commit();fs.writeFileSync(path.join(backups,second,'extra'),'keep')
  const third=commit()
  assert.deepEqual(new Set(fs.readdirSync(backups)),new Set([unknown,first,second,third]))
  assert.equal(fs.readFileSync(path.join(backups,first,'active.json'),'utf8'),'changed')
  assert.equal(fs.readFileSync(path.join(backups,second,'extra'),'utf8'),'keep')
})

test('redirected backup directories are preserved',t=>{
  const {home,backups,commit}=fixture(t),first=commit()
  const old=path.join(backups,first),outside=path.join(home,'outside')
  fs.renameSync(old,outside)
  try{fs.symlinkSync(outside,old,process.platform==='win32'?'junction':'dir')}
  catch(e){if(['EPERM','EACCES','ENOTSUP'].includes(e.code)){t.skip('Directory links unavailable');return}throw e}
  commit()
  assert.equal(fs.lstatSync(old).isSymbolicLink(),true)
  assert.equal(fs.readFileSync(path.join(outside,'active.json'),'utf8'),'initial')
})

test('committed journal recovery applies retention without deleting an active journal',t=>{
  const {home,active,backups,commit,latest}=fixture(t),first=commit()
  begin(home,[active]);const journal=path.join(home,'.lifecycle','transaction.json')
  assert.equal(fs.existsSync(path.join(backups,first)),true)
  const tx=JSON.parse(fs.readFileSync(journal,'utf8'));tx.state='committed'
  fs.writeFileSync(journal,JSON.stringify(tx))
  assert.equal(recover(home).committed,true)
  assert.equal(latest(),tx.id);assert.deepEqual(fs.readdirSync(backups),[tx.id])
})
