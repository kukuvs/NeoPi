import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {spawn,spawnSync} from 'node:child_process'
import {acquire,begin,lockStatus,recover,planLockRepair,repairLock} from '../neopi.mjs'

const temp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'neopi-lifecycle-'))
const childCode=`import {acquire,begin} from ${JSON.stringify(new URL('../neopi.mjs',import.meta.url).href)};const h=process.argv[1];const mode=process.argv[2];if(mode==='lock')acquire(h,'child');else{begin(h,[h+'/active.json']);process.send?.('ready');setInterval(()=>{},1000)}`

test('acquire is exclusive, reports metadata and only releases its own lock',t=>{
 const home=temp();t.after(()=>fs.rmSync(home,{recursive:true,force:true}))
 const release=acquire(home,'update');assert.equal(lockStatus(home).locked,true);assert.equal(lockStatus(home).action,'update')
 assert.throws(()=>acquire(home,'start'),/busy/);release();assert.equal(lockStatus(home).locked,false)
})
test('dead pid lock is recovered but malformed lock is never removed if it changes',t=>{
 const home=temp();t.after(()=>fs.rmSync(home,{recursive:true,force:true}));fs.writeFileSync(path.join(home,'running.lock'),JSON.stringify({pid:99999999,action:'old'}))
 const release=acquire(home,'new');assert.equal(lockStatus(home).pid,process.pid);release()
 fs.writeFileSync(path.join(home,'running.lock'),'broken');assert.throws(()=>acquire(home,'x'),/Stale or invalid/);assert.equal(fs.readFileSync(path.join(home,'running.lock'),'utf8'),'broken')
})
test('malformed legacy lock requires a matching explicit repair confirmation',t=>{
 const home=temp();t.after(()=>fs.rmSync(home,{recursive:true,force:true}));const lock=path.join(home,'running.lock');fs.writeFileSync(lock,'{"pid":')
 const plan=planLockRepair(home);assert.equal(plan.repairable,true);assert.throws(()=>repairLock(home,'wrong'),/confirmation/);assert.equal(fs.readFileSync(lock,'utf8'),' {"pid":'.trim())
 assert.deepEqual(repairLock(home,plan.confirmation),{repaired:true});assert.equal(fs.existsSync(lock),false)
})
test('transaction commit retains backups and rollback restores explicit bootstrap files',t=>{
 const home=temp();t.after(()=>fs.rmSync(home,{recursive:true,force:true}));const active=path.join(home,'active.json'),launcher=path.join(home,'bin','neopi.cmd')
 fs.mkdirSync(path.dirname(launcher),{recursive:true});fs.writeFileSync(active,'old');fs.writeFileSync(launcher,'old-launcher')
 const tx=begin(home,[active,launcher]);fs.writeFileSync(active,'new');fs.writeFileSync(launcher,'new-launcher');tx.rollback()
 assert.equal(fs.readFileSync(active,'utf8'),'old');assert.equal(fs.readFileSync(launcher,'utf8'),'old-launcher')
 const committed=begin(home,[active]);fs.writeFileSync(active,'next');committed.commit();assert.equal(fs.readFileSync(active,'utf8'),'next')
 assert.equal(fs.readdirSync(path.join(home,'.lifecycle','backups')).length,2)
})
test('recovery after a real process kill restores transaction and leaves retained backup',t=>{
 const home=temp();t.after(()=>fs.rmSync(home,{recursive:true,force:true}));const active=path.join(home,'active.json');fs.writeFileSync(active,'before')
 const script=`import fs from 'node:fs';import {begin} from ${JSON.stringify(new URL('../neopi.mjs',import.meta.url).href)};const h=process.argv[1];begin(h,[h+'/active.json']);fs.writeFileSync(h+'/active.json','after');process.stdout.write('ready\\n');setInterval(()=>{},1000)`
 const c=spawn(process.execPath,['--input-type=module','-e',script,home],{stdio:['ignore','pipe','inherit'],windowsHide:true});let output=''
 return new Promise((resolve,reject)=>{const timeout=setTimeout(()=>{c.kill();reject(Error('child timeout'))},10000);c.stdout.on('data',d=>{output+=d;if(output.includes('ready')){if(process.platform==='win32')c.kill();else c.kill('SIGKILL');c.once('close',()=>{clearTimeout(timeout);try{assert.equal(fs.readFileSync(active,'utf8'),'after');assert.equal(recover(home).recovered,true);assert.equal(fs.readFileSync(active,'utf8'),'before');resolve()}catch(e){reject(e)}})}})})
})
test('recovery refuses a backup changed after journaling',t=>{
 const home=temp();t.after(()=>fs.rmSync(home,{recursive:true,force:true}));const active=path.join(home,'active.json');fs.writeFileSync(active,'before')
 const tx=begin(home,[active]);fs.writeFileSync(active,'after');const dir=path.join(home,'.lifecycle','backups');const backup=fs.readdirSync(dir).map(id=>path.join(dir,id,'active.json'))[0];fs.writeFileSync(backup,'tampered')
 assert.throws(()=>recover(home),/changed or unsafe/);assert.equal(fs.readFileSync(active,'utf8'),'after');assert.throws(()=>tx.rollback(),/changed|unsafe/i)
})
test('transaction rejects outside paths and non-allowlisted paths',t=>{
 const home=temp();t.after(()=>fs.rmSync(home,{recursive:true,force:true}));assert.throws(()=>begin(home,[path.join(home,'..','x')]),/outside/)
 assert.throws(()=>begin(home,[path.join(home,'profile','agents','roles.json')]),/not allowed/)
})
