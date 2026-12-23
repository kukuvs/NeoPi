// Manual 2.3.2 -> local ZIP acceptance. Never points at a real user profile.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'

const [oldSource,zipSource]=process.argv.slice(2)
if(!oldSource||!zipSource)throw Error('Usage: node scripts/upgrade-acceptance.mjs <unpacked-2.3.2-folder> <unpacked-new-zip-folder>')
const oldRoot=fs.realpathSync.native(oldSource),newRoot=fs.realpathSync.native(zipSource)
for(const root of [oldRoot,newRoot])assert(fs.statSync(path.join(root,'neopi.mjs')).isFile(),`Missing neopi.mjs in ${root}`)
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'NeoPi upgrade acceptance ü '))
const home=path.join(temp,'isolated home with spaces ё')
const repo=path.resolve(import.meta.dirname,'..')
assert(![oldRoot,newRoot,repo].some(x=>x===home||x.startsWith(home+path.sep)))
const env={...process.env,NEOPI_HOME:home};for(const k of Object.keys(env))if(/^(?:PI_|OPENAI_|ANTHROPIC_|NEOPI_(?!HOME$))/i.test(k))delete env[k]
const hash=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex')
function node(root,args,ok=true){const r=spawnSync(process.execPath,[path.join(root,'neopi.mjs'),...args],{cwd:root,env,encoding:'utf8',windowsHide:true,timeout:120000});if(ok&&r.status!==0)throw Error(`${args.join(' ')} failed (${r.status})\n${r.stdout}\n${r.stderr}`);return r}
function cli(args,ok=true){const r=spawnSync(process.execPath,[path.join(home,'neopi.mjs'),...args],{cwd:home,env,encoding:'utf8',windowsHide:true,timeout:120000});if(ok&&r.status!==0)throw Error(`${args.join(' ')} failed (${r.status})\n${r.stdout}\n${r.stderr}`);return r}
function put(rel,text){const file=path.join(home,...rel.split('/'));fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,text)}
function sha(rel){return hash(path.join(home,...rel.split('/')))}
function checkStatus(){cli(['status']);cli(['doctor'])}
let succeeded=false
try{
  node(oldRoot,['install']);assert(fs.existsSync(path.join(home,'active.json')),'2.3.2 fixture install did not create active.json')
  // Deliberately edit old managed and personal data to prove upgrade preserves it.
  put('profile/agent/agents/reader.md','# User-edited legacy role\n')
  put('profile/instructions/reader.md','# User-edited instruction\n')
  put('profile/memory/notes.md','Synthetic memory marker\n')
  put('profile/history/synthetic.jsonl','Synthetic history marker\n')
  const preserved=['profile/agent/agents/reader.md','profile/instructions/reader.md','profile/memory/notes.md','profile/history/synthetic.jsonl']
  const before=Object.fromEntries(preserved.map(x=>[x,sha(x)]))
  const oldEngine=JSON.parse(fs.readFileSync(path.join(home,'active.json'),'utf8')).current
  node(newRoot,['update'])
  cli(['cli','pi','update','--local',newRoot])
  const afterState=JSON.parse(fs.readFileSync(path.join(home,'active.json'),'utf8'))
  assert.notEqual(afterState.current,oldEngine,'Upgrade did not switch engine')
  for(const rel of preserved)assert.equal(sha(rel),before[rel],`Upgrade changed ${rel}`)
  checkStatus()

  // Edited-data rollback: retain every edit and do not run old doctor on it.
  const editedHash=Object.fromEntries(preserved.map(x=>[x,sha(x)]))
  const editedRollback=cli(['rollback'],false)
  assert.notEqual(editedRollback.status,0,'Rollback unexpectedly accepted edited managed files')
  for(const rel of preserved)assert.equal(sha(rel),editedHash[rel],`Rejected rollback changed ${rel}`)
  assert.match(editedRollback.stderr+editedRollback.stdout,/Legacy role differs from its clean template/)

  // Separate clean home: exercise rollback where no user files have changed.
  const clean=path.join(temp,'clean home with spaces ё'),cleanEnv={...env,NEOPI_HOME:clean}
  const cleanRun=(root,args,ok=true)=>{const r=spawnSync(process.execPath,[path.join(root,'neopi.mjs'),...args],{cwd:root,env:cleanEnv,encoding:'utf8',windowsHide:true,timeout:120000});if(ok&&r.status!==0)throw Error(`${args.join(' ')} failed (${r.status})\n${r.stdout}\n${r.stderr}`);return r}
  cleanRun(oldRoot,['install']);const oldClean=JSON.parse(fs.readFileSync(path.join(clean,'active.json'),'utf8')).current
  cleanRun(newRoot,['update']);cleanRun(clean,['rollback'])
  assert.equal(JSON.parse(fs.readFileSync(path.join(clean,'active.json'),'utf8')).current,oldClean)
  cleanRun(clean,['status']);cleanRun(clean,['doctor'])
  succeeded=true
  console.log('2.3.2 to local ZIP upgrade acceptance PASS (synthetic homes only)')
}finally{
  if(succeeded&&path.resolve(temp).startsWith(path.resolve(os.tmpdir())+path.sep))fs.rmSync(temp,{recursive:true,force:true,maxRetries:3})
  else console.log(`Synthetic fixture retained for inspection: ${temp}`)
}
