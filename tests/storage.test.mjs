import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {storagePlan,cleanupStorage} from '../releases.mjs'

const hash=data=>createHash('sha256').update(data).digest('hex')
function fixture(t){
  const home=fs.mkdtempSync(join(os.tmpdir(),'neopi-storage-'))
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}))
  fs.mkdirSync(join(home,'releases'))
  fs.mkdirSync(join(home,'profile'))
  fs.writeFileSync(join(home,'profile','notes.txt'),'personal')
  function release(version){
    const payload={'package.json':JSON.stringify({version}),'package-lock.json':'{}','neopi.mjs':'// '+version}
    const manifest=JSON.stringify(Object.fromEntries(Object.entries(payload).map(([name,data])=>[name,hash(data)])),null,2)+'\n'
    const id=hash(manifest),name=id.slice(0,20),dir=join(home,'releases',name)
    fs.mkdirSync(join(dir,'node_modules','dependency'),{recursive:true})
    for(const [file,data] of Object.entries(payload))fs.writeFileSync(join(dir,file),data)
    fs.writeFileSync(join(dir,'checksums.json'),manifest)
    fs.writeFileSync(join(dir,'node_modules','dependency','index.js'),'dependency '+version)
    return {id,name,dir}
  }
  const current=release('3'),previous=release('2'),old=release('1')
  fs.writeFileSync(join(home,'active.json'),JSON.stringify({profileSchema:1,current:current.id,previous:previous.id}))
  return {home,current,previous,old,release}
}
test('plans and removes only verified inactive releases',t=>{
  const {home,current,previous,old}=fixture(t)
  const unknown=join(home,'releases','notes.txt')
  fs.writeFileSync(unknown,'keep')
  const plan=storagePlan(home)
  assert.equal(plan.current,current.id)
  assert.equal(plan.previous,previous.id)
  assert.deepEqual(plan.removable.map(x=>x.name),[old.name])
  assert.equal(plan.bytes,plan.removable[0].bytes)
  assert.ok(plan.totalBytes>plan.bytes)
  assert.ok(plan.skipped.some(x=>x.name==='notes.txt'))
  assert.throws(()=>cleanupStorage(home,'wrong'),/confirmation/)
  assert.deepEqual(cleanupStorage(home,plan.confirmation),{removed:plan.removable,bytes:plan.bytes})
  assert.equal(fs.existsSync(old.dir),false)
  assert.ok(fs.existsSync(current.dir)&&fs.existsSync(previous.dir))
  assert.equal(fs.readFileSync(unknown,'utf8'),'keep')
  assert.equal(fs.readFileSync(join(home,'profile','notes.txt'),'utf8'),'personal')
})
test('modified and unmanaged release content is preserved',t=>{
  const {home,old}=fixture(t)
  const plan=storagePlan(home)
  fs.writeFileSync(join(old.dir,'extra.txt'),'keep')
  assert.throws(()=>cleanupStorage(home,plan.confirmation),/confirmation/)
  const changed=storagePlan(home)
  assert.deepEqual(changed.removable,[])
  cleanupStorage(home,changed.confirmation)
  assert.equal(fs.readFileSync(join(old.dir,'extra.txt'),'utf8'),'keep')
  fs.unlinkSync(join(old.dir,'extra.txt'))
  fs.writeFileSync(join(old.dir,'neopi.mjs'),'edited')
  assert.deepEqual(storagePlan(home).removable,[])
})
test('a dependency change invalidates confirmation even if its size is unchanged',t=>{
  const {home,old}=fixture(t)
  const plan=storagePlan(home)
  const file=join(old.dir,'node_modules','dependency','index.js')
  fs.writeFileSync(file,'dependency X')
  fs.utimesSync(file,new Date(2000,0,1),new Date(2000,0,1))
  assert.throws(()=>cleanupStorage(home,plan.confirmation),/confirmation/)
  assert.ok(fs.existsSync(file))
})
test('unsafe links are never traversed or removed',t=>{
  const {home,old}=fixture(t)
  const target=join(home,'profile','notes.txt')
  const link=join(old.dir,'node_modules','dependency','external')
  try{fs.symlinkSync(target,link,'file')}catch(error){
    if(['EPERM','EACCES','ENOTSUP'].includes(error.code)){t.skip('Symlinks unavailable');return}
    throw error
  }
  const plan=storagePlan(home)
  assert.deepEqual(plan.removable,[])
  cleanupStorage(home,plan.confirmation)
  assert.equal(fs.readFileSync(target,'utf8'),'personal')
  assert.ok(fs.lstatSync(link).isSymbolicLink())
})
test('hard links and invalid selections fail closed',t=>{
  const {home,old}=fixture(t)
  const target=join(home,'profile','notes.txt')
  fs.linkSync(target,join(old.dir,'node_modules','dependency','external'))
  assert.deepEqual(storagePlan(home).removable,[])
  const active=join(home,'active.json')
  fs.writeFileSync(active,JSON.stringify({profileSchema:1,current:'0'.repeat(64),previous:null}))
  assert.throws(()=>storagePlan(home))
  assert.equal(fs.readFileSync(target,'utf8'),'personal')
})
