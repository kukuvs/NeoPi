import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {basename,join,resolve} from 'node:path'
import {spawnSync} from 'node:child_process'
import {studio} from '../engine/runtime/studio.mjs'
import {openBank} from '../engine/runtime/bank.mjs'
import {context} from '../engine/runtime/memory-cli.mjs'

const root=resolve(import.meta.dirname,'..')
const read=file=>fs.readFileSync(file,'utf8')
const json=file=>JSON.parse(read(file))
const save=(file,data)=>fs.writeFileSync(file,JSON.stringify(data,null,2)+'\n')

test('first install fails closed in a non-empty foreign folder and preserves unknown launchers',t=>{
  const qa=join(root,'.qa'); fs.mkdirSync(qa,{recursive:true})
  const temp=fs.mkdtempSync(join(qa,'install-conflict-'))
  t.after(()=>fs.rmSync(temp,{recursive:true,force:true}))
  const repo=join(temp,'repo'), home=join(temp,'home')
  fs.mkdirSync(repo); fs.mkdirSync(home)
  fs.copyFileSync(join(root,'neopi.mjs'),join(repo,'neopi.mjs'))
  fs.writeFileSync(join(home,'notes.txt'),'keep me')
  const env={...process.env,NEOPI_HOME:home}
  function rejected(pattern){
    const child=spawnSync(process.execPath,['neopi.mjs','install'],{cwd:repo,env,encoding:'utf8',windowsHide:true})
    assert.notEqual(child.status,0)
    assert.match(child.stderr+child.stdout,pattern)
    assert.equal(fs.readFileSync(join(home,'notes.txt'),'utf8'),'keep me')
    assert.equal(fs.existsSync(join(home,'active.json')),false)
  }
  rejected(/not empty|not empty/i)
  fs.rmSync(join(home,'notes.txt'))
  fs.writeFileSync(join(home,'.neopi-installing.json'),' {"product":"NeoPi","schema":1}\n')
  fs.writeFileSync(join(home,'notes.txt'),'keep me')
  fs.writeFileSync(join(home,'neopi.mjs'),'foreign launcher')
  rejected(/unknown launcher/i)
  assert.equal(fs.readFileSync(join(home,'neopi.mjs'),'utf8'),'foreign launcher')
})

test('install, update and rollback refuse a missing existing profile before staging',t=>{
  const qa=join(root,'.qa'); fs.mkdirSync(qa,{recursive:true})
  const temp=fs.mkdtempSync(join(qa,'update-missing-profile-'))
  t.after(()=>fs.rmSync(temp,{recursive:true,force:true}))
  const repo=join(temp,'repo'), home=join(temp,'home')
  fs.mkdirSync(repo); fs.mkdirSync(home)
  fs.copyFileSync(join(root,'neopi.mjs'),join(repo,'neopi.mjs'))
  fs.writeFileSync(join(home,'active.json'),'{}\n')
  for(const action of ['install','update','rollback']){
    const child=spawnSync(process.execPath,['neopi.mjs',action],{
      cwd:repo,env:{...process.env,NEOPI_HOME:home},encoding:'utf8',windowsHide:true
    })
    assert.notEqual(child.status,0,action+' unexpectedly succeeded')
    assert.match(child.stderr+child.stdout,/Profile missing/i)
    assert.deepEqual(fs.readdirSync(home),['active.json'])
  }
})

test('install, reinstall, update and rollback preserve the latest profile', {timeout:360000}, t=>{
  const qa=join(root,'.qa')
  fs.mkdirSync(qa,{recursive:true})
  assert.equal(fs.realpathSync.native(qa),qa)
  const temp=fs.mkdtempSync(join(qa,'update-'))
  t.after(()=>{
    assert.equal(fs.realpathSync.native(temp),temp)
    fs.rmSync(temp,{recursive:true,maxRetries:3})
  })
  const repo=join(temp,'source copy')
  const home=join(temp,'user home')
  const profile=join(home,'profile')
  const store=join(profile,'studio')
  const ignored=new Set(['.qa','.git','dist','node_modules','.npmrc','local','profile','.pi','.neopi','auth.json'])
  // Copy top-level entries separately so cp never recurses into its own target.
  fs.mkdirSync(repo)
  for(const name of fs.readdirSync(root)){
    fs.cpSync(join(root,name),join(repo,name),{recursive:true,filter:file=>
      !ignored.has(basename(file))&&!basename(file).startsWith('.env')&&!fs.lstatSync(file).isSymbolicLink()})
  }
  const env={...process.env,NEOPI_HOME:home}
  for(const key of Object.keys(env)){
    if(/^(PI_|OPENAI_|ANTHROPIC_|NEOPI_(?!HOME$))/i.test(key))delete env[key]
  }
  function run(command){
    const child=spawnSync(process.execPath,['neopi.mjs',command],{
      cwd:repo,env,encoding:'utf8',windowsHide:true,timeout:120000
    })
    if(child.error)throw child.error
    assert.equal(child.status,0,command+' failed\n'+child.stdout+child.stderr)
    return child.stdout
  }
  function runRejected(command,pattern){
    const child=spawnSync(process.execPath,['neopi.mjs',command],{
      cwd:repo,env,encoding:'utf8',windowsHide:true,timeout:120000
    })
    if(child.error)throw child.error
    assert.notEqual(child.status,0,command+' unexpectedly succeeded')
    assert.match(child.stderr+child.stdout,pattern)
  }
  const version=()=>JSON.parse(run('status')).version
  const reader=join(profile,'instructions','reader.md')
  const custom=()=>join(home,'generated',json(join(home,'active.json')).current.slice(0,20),'agents','user-outline.md')
  const settings=join(profile,'agent','settings.json')
  const assignments=join(profile,'assignments.json')
  const work=join(profile,'work')
  const memory=fn=>{
    const db=openBank(join(profile,'memory'))
    try{
      return fn(db,context({workspace:work,profile:'studio',role:'reader',session:'update-test'}))
    }finally{db.close()}
  }
  const records=[]
  const privateFixture=join(profile,'private-fixture.txt')
  const privateContents='Synthetic private profile data for retention test.\n'
  function personalize(label,thinking){
    fs.writeFileSync(reader,'Preserve references for '+label+'.\n')
    save(settings,{...json(settings),defaultThinkingLevel:thinking})
    const config=json(assignments)
    config.roles.reader.thinking=thinking
    save(assignments,config)
    fs.writeFileSync(join(work,'notes.txt'),label)
    studio(store,{action:'learn',name:'user-outline',source:label,text:'Outline for '+label+'.'})
    records.push(...memory((db,ctx)=>db.localWrite(ctx,label,[
      {source:'owner',scope:'agent',text:'Reader note '+label,keys:['reader']}
    ])))
  }
  function check(expected,label,thinking){
    assert.equal(version(),expected)
    run('doctor')
    assert.equal(read(reader),'Preserve references for '+label+'.\n')
    // Personal additions are loaded by the bridge, never materialized in Swarm metadata.
    const generatedReader=join(home,'generated',json(join(home,'active.json')).current.slice(0,20),'agents','reader.md')
    assert.ok(!read(generatedReader).includes(read(reader).trim()))
    assert.equal(json(settings).defaultThinkingLevel,thinking)
    assert.equal(json(assignments).roles.reader.thinking,thinking)
    assert.equal(read(join(work,'notes.txt')),label)
    assert.equal(studio(store,{action:'history'}).length,1+records.length)
    const role=read(custom())
    assert.match(role,/Create an outline/)
    assert.ok(role.includes('Outline for '+label+'.'))
    assert.ok(records.length>0)
    assert.deepEqual(memory((db,ctx)=>db.list(ctx)),records)
  }
  const initial=json(join(repo,'engine','package.json')).version
  const next=initial.replace(/\d+$/,n=>String(Number(n)+1))
  run('install')
  assert.equal(version(),initial)
  studio(store,{action:'create',name:'outline',purpose:'Create an outline',
    tasks:['Summarize'],criteria:['Give citations.']})
  fs.writeFileSync(privateFixture,privateContents)
  personalize('first','low')
  run('install')
  check(initial,'first','low')
  const lockfile=join(repo,'engine','package-lock.json')
  const originalLock=read(lockfile)
  const brokenLock=json(lockfile)
  brokenLock.packages[''].version='9.9.9'
  save(lockfile,brokenLock)
  runRejected('update',/9\.9\.9/)
  save(lockfile,JSON.parse(originalLock))
  check(initial,'first','low')
  for(const name of ['package.json','package-lock.json']){
    const file=join(repo,'engine',name)
    const pkg=json(file)
    assert.equal(pkg.version,initial)
    pkg.version=next
    if(pkg.packages)pkg.packages[''].version=pkg.version
    save(file,pkg)
  }
  // Exercise the official launcher dispatch and the explicit local package path.
  const update=spawnSync(process.execPath,[join(home,'neopi.mjs'),'cli','pi','update','--local',repo],{
    cwd:repo,env,encoding:'utf8',windowsHide:true,timeout:120000
  })
  if(update.error)throw update.error
  assert.equal(update.status,0,'pi update --local failed\n'+update.stdout+update.stderr)
  check(next,'first','low')
  assert.equal(read(privateFixture),privateContents)
  // Lifecycle backups cover bootstrap files only. Profile data stays in place.
  const backups=join(home,'.lifecycle','backups')
  const permitted=new Set(['active.json','neopi.mjs','NeoPi.cmd','migration.mjs','compatibility.mjs',
    'privacy.mjs','onboard.mjs','releases.mjs','bin/pi.cmd','bin/neopi.cmd'])
  function checkBackupFiles(dir,prefix=''){
    for(const name of fs.readdirSync(dir)){
      const file=join(dir,name), rel=prefix?prefix+'/'+name:name, st=fs.lstatSync(file)
      assert.equal(st.isSymbolicLink(),false)
      if(st.isDirectory())checkBackupFiles(file,rel)
      else assert.ok(permitted.has(rel),'Unexpected lifecycle backup: '+rel)
    }
  }
  for(const id of fs.readdirSync(backups))checkBackupFiles(join(backups,id))
  run('smoke')
  personalize('second','high')
  check(next,'second','high')
  const runningLock=join(home,'running.lock')
  fs.writeFileSync(runningLock,JSON.stringify({pid:process.pid,action:'start'})+'\n',{flag:'wx'})
  try{runRejected('update',/busy/i)}finally{fs.unlinkSync(runningLock)}
  check(next,'second','high')
  const firstRelease=json(join(home,'active.json')).previous.slice(0,20)
  const secondRelease=json(join(home,'active.json')).current.slice(0,20)
  const third=next.replace(/\d+$/,n=>String(Number(n)+1))
  for(const name of ['package.json','package-lock.json']){
    const file=join(repo,'engine',name), pkg=json(file)
    pkg.version=third
    if(pkg.packages)pkg.packages[''].version=third
    save(file,pkg)
  }
  const updateThird=spawnSync(process.execPath,[join(home,'neopi.mjs'),'cli','pi','update','--local',repo],{
    cwd:repo,env,encoding:'utf8',windowsHide:true,timeout:120000
  })
  if(updateThird.error)throw updateThird.error
  assert.equal(updateThird.status,0,'Third update failed\n'+updateThird.stdout+updateThird.stderr)
  check(third,'second','high')
  const selection=json(join(home,'active.json'))
  assert.equal(selection.previous.slice(0,20),secondRelease)
  assert.equal(fs.existsSync(join(home,'releases',firstRelease)),false,'Old release was not pruned')
  const releases=fs.readdirSync(join(home,'releases')).filter(name=>/^[a-f0-9]{20}$/.test(name))
  assert.deepEqual(releases.sort(),[selection.current.slice(0,20),secondRelease].sort())
  function official(args){
    const child=spawnSync(process.execPath,[join(home,'neopi.mjs'),'cli','pi',...args],{
      cwd:repo,env,encoding:'utf8',windowsHide:true,timeout:120000
    })
    if(child.error)throw child.error
    assert.equal(child.status,0,'pi '+args[0]+' failed\n'+child.stdout+child.stderr)
    return child.stdout
  }
  const storage=JSON.parse(official(['storage']))
  assert.equal(storage.current,selection.current)
  assert.equal(storage.previous,selection.previous)
  assert.equal(storage.bytes,0)
  const preview=JSON.parse(official(['cleanup']))
  assert.equal(preview.confirmation,storage.confirmation)
  assert.deepEqual(JSON.parse(official(['cleanup','--apply',preview.confirmation])).removed,[])
  run('rollback')
  check(next,'second','high')
  assert.equal(read(privateFixture),privateContents)
  run('smoke')
})
