// Stable bootstrap. No npm imports or discovery of a global Pi installation.
import fs from 'node:fs'
import {join,resolve,isAbsolute,relative,sep,dirname} from 'node:path'
import {homedir} from 'node:os'
import {spawnSync} from 'node:child_process'
import {createHash,randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {pathToFileURL} from 'node:url'

const root=fs.realpathSync.native(import.meta.dirname)
// Kept in the fixed bootstrap set understood by the 2.3 updater.
import path from 'node:path'
import {DatabaseSync} from 'node:sqlite'

const LOCK='running.lock', JOURNAL='.lifecycle/transaction.json', BACKUPS='.lifecycle/backups'
const FILES=new Set(['active.json','neopi.mjs','NeoPi.cmd','migration.mjs','compatibility.mjs','privacy.mjs','onboard.mjs','releases.mjs','bin/pi.cmd','bin/neopi.cmd'])
const OWN_START=`${process.pid}:${Math.floor(Date.now()/1000-process.uptime())}`
const digest=data=>createHash('sha256').update(data).digest('hex')
function critical(home,fn){
  const dir=path.join(home,'.lifecycle');fs.mkdirSync(dir,{recursive:true});assertSafeDir(home,dir);const dbFile=path.join(dir,'lock.sqlite');if(fs.existsSync(dbFile)&&(!fs.lstatSync(dbFile).isFile()||fs.lstatSync(dbFile).isSymbolicLink()||fs.lstatSync(dbFile).nlink!==1))throw Error('Unsafe lifecycle lock database')
  const db=new DatabaseSync(dbFile);try{db.exec('PRAGMA busy_timeout=10000; PRAGMA synchronous=FULL; BEGIN IMMEDIATE');const result=fn();db.exec('COMMIT');return result}catch(e){try{db.exec('ROLLBACK')}catch{}throw e}finally{db.close()}
}
function assertSafeDir(home,dir){let p=home;for(const part of path.relative(home,dir).split(path.sep).filter(Boolean)){p=path.join(p,part);if(fs.existsSync(p)&&(!fs.lstatSync(p).isDirectory()||fs.lstatSync(p).isSymbolicLink()))throw Error('Unsafe lifecycle directory')}}
// Windows PowerShell cold start may take several seconds on a fresh machine.
// Only our own creation time is immutable for the lifetime of this process.
let ownWindowsStart
function identity(pid){
  if(process.platform==='win32'){
    if(pid===process.pid && ownWindowsStart)return {state:'alive',id:ownWindowsStart}
    const shell=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe')
    const r=spawnSync(shell,['-NoLogo','-NoProfile','-NonInteractive','-Command',`try {$p=Get-Process -Id ${Number(pid)} -ErrorAction Stop; $p.StartTime.ToUniversalTime().Ticks; exit 0} catch { if ($_.FullyQualifiedErrorId -like 'NoProcessFoundForGivenId,*'){exit 2}; exit 3 }`],{encoding:'utf8',windowsHide:true,timeout:15000})
    if(r.error||![0,2].includes(r.status)||r.status===0&&!/^\d+$/.test(r.stdout.trim()))return {state:'unknown'}
    if(pid===process.pid && r.status===0)ownWindowsStart=r.stdout.trim()
    return r.status===0?{state:'alive',id:r.stdout.trim()}:{state:'dead'}
  }
  if(pid===process.pid)return {state:'alive',id:OWN_START}
  if(process.platform==='linux')try{return {state:'alive',id:fs.readFileSync(`/proc/${pid}/stat`,'utf8').trim().split(' ')[21]}}catch(e){return {state:e.code==='ENOENT'?'dead':'unknown'}}
  try{process.kill(pid,0);return {state:'alive',id:null}}catch(e){return {state:e.code==='ESRCH'?'dead':'unknown'}}
}
function safeHome(home){if(!path.isAbsolute(home))throw Error('home must be absolute');return path.resolve(home)}
export function lockStatus(home){
  const file=path.join(safeHome(home),LOCK)
  if(!fs.existsSync(file))return {locked:false}
  let data;try{data=JSON.parse(fs.readFileSync(file,'utf8'))}catch{return {locked:false,valid:false}}
  if(!Number.isInteger(data.pid))return {locked:false,valid:false,repairable:true}
  const owner=identity(data.pid),valid=owner.state!=='unknown',live=owner.state==='alive'&&(!data.startIdentity||owner.id===data.startIdentity)
  return {locked:live,valid,pid:data.pid,action:data.action,startedAt:data.startedAt,stale:valid&&!live,uncertain:!valid}
}
export function acquire(home,action){
  home=safeHome(home);fs.mkdirSync(home,{recursive:true});const file=path.join(home,LOCK)
  const self=identity(process.pid);if(self.state!=='alive')throw Error('Could not establish process identity')
  const record={schema:1,pid:process.pid,startIdentity:self.id,action:String(action),startedAt:new Date().toISOString(),token:randomUUID()}
  critical(home,()=>{if(fs.existsSync(file)){const status=lockStatus(home);if(status.locked)throw Error(`NeoPi is busy (pid ${status.pid}, ${status.action})`);if(status.uncertain||!status.valid)throw Error('Stale or invalid lock cannot be safely recovered; explicit repair required');fs.unlinkSync(file)}fs.writeFileSync(file,json(record),{flag:'wx',mode:0o600,flush:true})})
  let released=false;return ()=>{if(released)return;critical(home,()=>{try{const current=JSON.parse(fs.readFileSync(file,'utf8'));if(current.token===record.token)fs.unlinkSync(file)}catch{}});released=true}
}
export function planLockRepair(home){home=safeHome(home);const file=path.join(home,LOCK);if(!fs.existsSync(file))return {repairable:false,reason:'missing'};const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1)return {repairable:false,reason:'unsafe-file'};const data=fs.readFileSync(file);try{const parsed=JSON.parse(data);if(Number.isInteger(parsed.pid))return {repairable:false,reason:'valid-owner-record'}}catch{}return {repairable:true,confirmation:digest(data),reason:'truncated-or-invalid-legacy-lock'}}
export function repairLock(home,confirmation){home=safeHome(home);return critical(home,()=>{const plan=planLockRepair(home);if(!plan.repairable||typeof confirmation!=='string'||confirmation!==plan.confirmation)throw Error('Lock repair confirmation does not match the current invalid lock');fs.unlinkSync(path.join(home,LOCK));return {repaired:true}})}
function relativeSafe(home,file){
  if(!path.isAbsolute(file))throw Error('transaction files must be absolute')
  const rel=path.relative(home,path.resolve(file));if(!rel||rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel))throw Error('transaction path is outside installation')
  if(!FILES.has(rel.split(path.sep).join('/')))throw Error('transaction path is not allowed')
  return rel
}
const LATEST_BACKUP='.lifecycle/latest-backup.json'
const backupId=/^\d+-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
function backupTree(home,tx){
  if(tx?.schema!==1||tx.state!=='committed'||!backupId.test(tx.id)||!Array.isArray(tx.items))throw Error('Invalid backup record')
  const base=path.join(home,BACKUPS,tx.id),files=new Map(),dirs=new Set(['']),seen=new Set()
  assertSafeDir(home,base)
  for(const item of tx.items){
    if(item?.kind!=='file'||typeof item.rel!=='string'||typeof item.exists!=='boolean')throw Error('Invalid backup item')
    const rel=relativeSafe(home,path.join(home,item.rel)),key=rel.split(path.sep).join('/')
    if(seen.has(key)||item.rel!==rel||item.backup!==path.posix.join(BACKUPS,tx.id,item.rel))throw Error('Invalid backup path')
    seen.add(key)
    if(!item.exists){if(item.hash!==null)throw Error('Invalid backup hash');continue}
    if(!/^[a-f0-9]{64}$/.test(item.hash??''))throw Error('Invalid backup hash')
    files.set(key,item.hash);let parent=path.posix.dirname(key)
    while(parent!=='.'){dirs.add(parent);parent=path.posix.dirname(parent)}
  }
  const found=new Set()
  function walk(rel){
    const dir=path.join(base,rel),st=fs.lstatSync(dir)
    if(!st.isDirectory()||st.isSymbolicLink())throw Error('Unsafe backup directory')
    for(const name of fs.readdirSync(dir)){
      const key=rel?rel+'/'+name:name,entry=path.join(base,key),s=fs.lstatSync(entry)
      if(s.isSymbolicLink())throw Error('Unsafe backup link')
      if(s.isDirectory()){if(!dirs.has(key))throw Error('Unexpected backup directory');walk(key)}
      else {if(!s.isFile()||s.nlink!==1||!files.has(key)||digest(fs.readFileSync(entry))!==files.get(key))throw Error('Unexpected or changed backup file');found.add(key)}
    }
  }
  walk('');if(found.size!==files.size)throw Error('Missing backup file')
  return {base,files,dirs}
}
function retainCommittedBackup(home,tx){
  // Cleanup is best effort and must never turn a committed operation into a rollback.
  try{
    if(fs.existsSync(path.join(home,JOURNAL)))return
    backupTree(home,tx)
    const sidecar=path.join(home,LATEST_BACKUP);assertSafeDir(home,path.dirname(sidecar))
    let previous
    try{
      const st=fs.lstatSync(sidecar)
      if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1)return
      previous=JSON.parse(fs.readFileSync(sidecar,'utf8'))
    }catch(e){if(e.code!=='ENOENT')return}
    atomic(sidecar,json(tx))
    if(!previous||previous.id===tx.id)return
    const tree=backupTree(home,previous)
    for(const [rel,hash] of tree.files){
      const entry=path.join(tree.base,rel);assertSafeDir(home,path.dirname(entry));const st=fs.lstatSync(entry)
      if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||digest(fs.readFileSync(entry))!==hash)throw Error('Unsafe backup file')
    }
    for(const rel of tree.files.keys()){const entry=path.join(tree.base,rel);assertSafeDir(home,path.dirname(entry));fs.unlinkSync(entry)}
    for(const rel of [...tree.dirs].sort((a,b)=>b.length-a.length)){const dir=path.join(tree.base,rel);assertSafeDir(home,dir);fs.rmdirSync(dir)}
  }catch{}
}
function currentTransaction(home,id){
  const file=path.join(home,JOURNAL),st=fs.lstatSync(file)
  if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1)throw Error('Unsafe lifecycle journal')
  const tx=JSON.parse(fs.readFileSync(file,'utf8'))
  if(tx.schema!==1||tx.id!==id||tx.state!=='active')throw Error('Lifecycle transaction no longer active')
}
function restore(home,tx){
  for(const item of tx.items){const target=path.join(home,item.rel),saved=path.join(home,item.backup)
    let parent=home;for(const part of path.dirname(item.rel).split(path.sep).filter(Boolean)){parent=path.join(parent,part);if(fs.existsSync(parent)&&(!fs.lstatSync(parent).isDirectory()||fs.lstatSync(parent).isSymbolicLink()))throw Error('Unsafe restore parent')}
    if(item.exists){assertSafeDir(home,path.dirname(saved));if(!fs.existsSync(saved)||fs.lstatSync(saved).isSymbolicLink()||!fs.lstatSync(saved).isFile()||fs.lstatSync(saved).nlink!==1||digest(fs.readFileSync(saved))!==item.hash)throw Error('Unsafe or changed transaction backup');if(fs.existsSync(target)&&(!fs.lstatSync(target).isFile()||fs.lstatSync(target).isSymbolicLink()))throw Error('Unsafe restore target');fs.mkdirSync(path.dirname(target),{recursive:true});atomic(target,fs.readFileSync(saved))}else if(fs.existsSync(target)){if(fs.lstatSync(target).isSymbolicLink()||!fs.lstatSync(target).isFile())throw Error('Unsafe restore target');fs.unlinkSync(target)}
  }
}
export function begin(home,files=[]){
  home=safeHome(home);let tx;critical(home,()=>{const journal=path.join(home,JOURNAL);if(fs.existsSync(journal)){if(!fs.lstatSync(journal).isFile()||fs.lstatSync(journal).isSymbolicLink())throw Error('Unsafe lifecycle journal');throw Error('Interrupted transaction requires recover()')}
    const id=`${Date.now()}-${randomUUID()}`,backup=path.join(home,BACKUPS,id);assertSafeDir(home,path.join(home,BACKUPS));fs.mkdirSync(backup,{recursive:true});assertSafeDir(home,backup)
    const items=[];for(const file of files){const rel=relativeSafe(home,file),target=path.join(home,rel);assertSafeDir(home,path.dirname(target));if(fs.existsSync(target)&&(!fs.lstatSync(target).isFile()||fs.lstatSync(target).isSymbolicLink()))throw Error('Expected regular transaction file')
      const item={kind:'file',rel,exists:fs.existsSync(target),backup:path.posix.join(BACKUPS,id,rel),hash:null};if(item.exists){const st=fs.lstatSync(target);if(st.nlink!==1)throw Error('Unexpected hard link');const dest=path.join(home,item.backup);fs.mkdirSync(path.dirname(dest),{recursive:true});assertSafeDir(home,path.dirname(dest));const bytes=fs.readFileSync(target);fs.writeFileSync(dest,bytes,{flag:'wx',mode:0o600,flush:true});item.hash=digest(bytes)}items.push(item)}
    tx={schema:1,id,state:'active',createdAt:new Date().toISOString(),items};atomic(journal,json(tx))
  });let done=false
  return {commit(){if(done)return;critical(home,()=>{currentTransaction(home,tx.id);const committed={...tx,state:'committed'};atomic(path.join(home,JOURNAL),json(committed));done=true;try{fs.unlinkSync(path.join(home,JOURNAL));retainCommittedBackup(home,committed)}catch{}})},rollback(){if(done)return;critical(home,()=>{currentTransaction(home,tx.id);restore(home,tx);fs.unlinkSync(path.join(home,JOURNAL))});done=true}}
}
export function recover(home){
  home=safeHome(home);return critical(home,()=>recoverInside(home))
}
function recoverInside(home){
  const file=path.join(home,JOURNAL);if(!fs.existsSync(file))return {recovered:false};const js=fs.lstatSync(file);if(!js.isFile()||js.isSymbolicLink()||js.nlink!==1)throw Error('Unsafe lifecycle journal')
  const tx=JSON.parse(fs.readFileSync(file,'utf8'));if(tx.schema!==1||!['active','committed'].includes(tx.state)||!Array.isArray(tx.items)||!/^\d+-[0-9a-f-]{36}$/.test(tx.id))throw Error('Invalid lifecycle journal')
  if(tx.state==='committed'){fs.unlinkSync(file);retainCommittedBackup(home,tx);return {recovered:false,committed:true,id:tx.id,backup:path.join(home,BACKUPS,tx.id)}}
  const seen=new Set();for(const item of tx.items){if(item.kind!=='file'||typeof item.rel!=='string'||typeof item.exists!=='boolean')throw Error('Journal path is not allowed');relativeSafe(home,path.join(home,item.rel));if(seen.has(item.rel)||item.backup!==path.posix.join(BACKUPS,tx.id,item.rel))throw Error('Journal backup path is not allowed');seen.add(item.rel);if(item.exists){if(!/^[a-f0-9]{64}$/.test(item.hash??''))throw Error('Journal backup hash is invalid');const saved=path.join(home,item.backup);assertSafeDir(home,path.dirname(saved));if(!fs.existsSync(saved)||!fs.lstatSync(saved).isFile()||fs.lstatSync(saved).isSymbolicLink()||fs.lstatSync(saved).nlink!==1||digest(fs.readFileSync(saved))!==item.hash)throw Error('Journal backup is missing, changed or unsafe')}else if(item.hash!==null)throw Error('Unexpected backup hash')}
  restore(home,tx);fs.unlinkSync(file);return {recovered:true,id:tx.id,backup:path.join(home,BACKUPS,tx.id)}
}

let cliArgs=process.argv.slice(2)
const official=cliArgs[0]==='cli'&&['pi','neopi'].includes(cliArgs[1])
let localPackage
if(official){
  process.env.NEOPI_HOME=root
  process.env.NEOPI_LAUNCH_CWD=process.cwd()
  cliArgs=cliArgs.slice(2)
  const [cmd,option,folder]=cliArgs
  if(cmd==='update'&&!option)cliArgs.push('--github')
  else if(cmd==='update'&&option==='--local'){
    assert(folder&&cliArgs.length===3,'pi update --local <unpacked-folder>')
    localPackage=fs.realpathSync.native(resolve(folder));cliArgs=['update']
  }else if(cmd==='--version')cliArgs=['version']
  else if(cmd==='login'&&!option)cliArgs.push('chatgpt')
  else if(cmd&&!['start','status','storage','cleanup','version','agent','trust','pre-update','update','rollback','doctor','admin','connectors','archive','onboard','login','context','memory','migrate','capabilities','smoke','rpc','path','original','permissions','mode','policy','prompt','extensions','adopt'].includes(cmd))cliArgs=['start','--',...cliArgs]
}
const [action='start',arg]=cliArgs
const requested=process.env.NEOPI_HOME || (fs.existsSync(join(root,'active.json'))?root:join(homedir(),'.neopi'))
const home=resolve(requested)
const profile=join(home,'profile')
const releases=join(home,'releases')
const selection=join(home,'active.json')
const installMarker=join(home,'.neopi-installing.json')
const lock=join(home,'running.lock')
const hash=data=>createHash('sha256').update(data).digest('hex')
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'))
const json=value=>JSON.stringify(value,null,2)+'\n'
const inside=(a,b)=>{const r=relative(a,b);return !isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+sep)}
function directory(dir){
  fs.mkdirSync(dir,{recursive:true,mode:0o700})
  assert(fs.lstatSync(dir).isDirectory()&&fs.realpathSync.native(dir)===dir,'Unsafe directory: '+dir)
}
function atomic(file,data){
  const tmp=file+'.'+randomUUID()
  fs.writeFileSync(tmp,data,{flag:'wx',mode:0o600,flush:true})
  fs.renameSync(tmp,file)
}
function inventory(dir,installed=false){
  const out={}
  function walk(prefix){
    for(const entry of fs.readdirSync(join(dir,prefix),{withFileTypes:true}).sort((a,b)=>a.name<b.name?-1:1)){
      const name=prefix+entry.name
      assert(!entry.isSymbolicLink()&&!/[\\:\r\n]/.test(entry.name),'Unexpected link or path: '+name)
      if(installed&&(name==='checksums.json'||name==='node_modules'))continue
      if(entry.isDirectory()){walk(name+'/');continue}
      assert(entry.isFile()&&/(\.(ts|mjs|json|cs|py)|^agents\/[a-z][a-z0-9-]{0,47}\/(?:agent\.yaml|INSTRUCTIONS\.md)|^swarm\/LICENSE)$/.test(name),'Unexpected payload: '+name)
      const file=join(dir,name)
      assert(fs.lstatSync(file).nlink===1,'Unexpected hard link')
      out[name]=hash(fs.readFileSync(file))
    }
  }
  walk('')
  return out
}
function verify(id){
  assert(/^[a-f0-9]{64}$/.test(id),'Invalid version id')
  const dir=join(releases,id.slice(0,20))
  assert.equal(fs.realpathSync.native(dir),dir)
  const manifest=join(dir,'checksums.json')
  assert.equal(hash(fs.readFileSync(manifest)),id,'Changed manifest')
  assert.deepEqual(inventory(dir,true),read(manifest),'Modified release')
  assert(fs.lstatSync(join(dir,'node_modules')).isDirectory(),'Missing dependencies')
  return dir
}
function diskStatus(){
  const entries=fs.readdirSync(releases).filter(n=>/^[a-f0-9]{20}$/.test(n))
  const {bavail,bsize}=fs.statfsSync(home)
  const freeBytes=bavail*bsize
  return {freeBytes,lowSpace:freeBytes<512*1024*1024,releaseCount:entries.length,
    ...(entries.length>2?{guidance:'Run pi storage to inspect older releases.'}:{})}
}
function run(dir,command,where=profile,quiet=false){
  const args=command==='smoke'?['smoke.mjs']:command==='admin'?['admin.mjs',...cliArgs.slice(1)]:['neopi.mjs',command,...(['start','rpc','agent'].includes(command)?cliArgs.slice(1):arg?[arg]:[])]
  const result=spawnSync(process.execPath,args,{cwd:dir,stdio:quiet?['ignore','ignore','inherit']:'inherit',
    env:{...process.env,NEOPI_PROFILE_DIR:where,...(command==='doctor'?{NEOPI_STORAGE_STATUS:JSON.stringify(diskStatus())}:{})},windowsHide:true})
  if(result.error)throw result.error
  assert.equal(result.status,0,'NeoPi '+command+' failed')
}
async function stage(source){
  const src=join(source,'engine')
  assert(fs.lstatSync(src).isDirectory(),'Missing installer sources')
  const files=inventory(src)
  const manifest=json(files), id=hash(manifest)
  const dest=join(releases,id.slice(0,20))
  const pkg=read(join(src,'package.json')), pins=read(join(src,'package-lock.json'))
  assert.equal(pins.version,pkg.version)
  assert.equal(pins.packages[''].version,pkg.version)
  assert.deepEqual(pins.packages[''].dependencies,pkg.dependencies)
  for(const [name,item] of Object.entries(pins.packages)){
    if(!name)continue
    assert(item.resolved?.startsWith('https://registry.npmjs.org/')&&item.integrity?.startsWith('sha512-'),'Unpinned dependency: '+name)
  }
  if(!fs.existsSync(dest)){
    const temp=fs.mkdtempSync(join(releases,'.staging-'))
    try{
      for(const name of Object.keys(files)){
        const target=join(temp,name)
        fs.mkdirSync(resolve(target,'..'),{recursive:true})
        fs.copyFileSync(join(src,name),target,fs.constants.COPYFILE_EXCL)
      }
      assert.deepEqual(inventory(temp),files,'Source changed during setup')
      fs.writeFileSync(join(temp,'checksums.json'),manifest,{flag:'wx'})
      const args=['ci','--ignore-scripts','--no-audit','--no-fund','--prefer-offline']
      const win=process.platform==='win32'
      const result=spawnSync(win?'cmd.exe':'npm',win?['/d','/c','npm.cmd',...args]:args,
        {cwd:temp,stdio:'inherit',windowsHide:true})
      if(result.error)throw result.error
      assert.equal(result.status,0,'Dependency installation failed')
      const guard=await import('file:///'+join(temp,'provider-guard-install.mjs').replaceAll('\\','/'))
      guard.installProviderGuard(temp)
      fs.renameSync(temp,dest)
    }finally{
      if(fs.existsSync(temp))fs.rmSync(temp,{recursive:true,force:true})
    }
  }
  verify(id)
  return id
}
// Old engines rewrote built-ins on doctor. Compare only the files they would own
// against a clean render with identical settings before permitting a downgrade.
function guardLegacyRelease(dir){
  if(fs.existsSync(join(dir,'runtime','generated.mjs')))return
  const probe=fs.mkdtempSync(join(home,'.compat-'))
  try{
    for(const name of ['assignments.json','connectors-policy.json']){
      const src=join(profile,name)
      if(!fs.existsSync(src))continue
      assert(fs.lstatSync(src).isFile()&&fs.realpathSync.native(src)===src,'Unsafe profile input')
      fs.copyFileSync(src,join(probe,name))
    }
    run(dir,'doctor',probe,true)
    for(const folder of ['agent/agents','agent/policy/capabilities/roles']){
      const base=join(probe,folder)
      for(const file of fs.readdirSync(base)){
        const target=join(profile,folder,file)
        if(!fs.existsSync(target))continue
        assert(fs.realpathSync.native(target)===target&&fs.lstatSync(target).isFile(),'Unsafe legacy role')
        assert(fs.readFileSync(target).equals(fs.readFileSync(join(base,file))),
          'Legacy role differs from its clean template. Downgrade cancelled to preserve user edits.')
      }
    }
  }finally{fs.rmSync(probe,{recursive:true,force:true})}
}
function validate(dir){
  // Test an isolated profile before touching the real installation.
  const probe=fs.mkdtempSync(join(home,'.probe-'))
  try{
    run(dir,'setup',probe,true)
    run(dir,'smoke',probe)
  }finally{fs.rmSync(probe,{recursive:true,force:true})}
}
function show(state){
  const dir=verify(state.current)
  console.log(json({version:read(join(dir,'package.json')).version,...state,profile}))
}
async function main(){
  assert(Number(process.versions.node.split('.')[0])>=24,'Node.js 24+ required')
  assert(isAbsolute(requested)&&!inside(join(homedir(),'.pi'),home),'Choose a separate absolute NEOPI_HOME')
  assert(!inside(root,home)||root===home||inside(join(root,'.qa'),home),'Keep your profile outside the source tree')
  assert(home!==homedir()&&home!==resolve(home,'..'),'Use a dedicated directory')
  if(action!=='install')assert(fs.existsSync(selection),'Run node neopi.mjs install first')
  if(['install','update','pre-update','rollback'].includes(action)&&fs.existsSync(selection))
    assert(fs.existsSync(profile),'Profile missing; refusing to change the installation')
  if(action==='install'&&!fs.existsSync(selection)){
    const entries=fs.existsSync(home)?fs.readdirSync(home):[]
    if(entries.length){
      assert(entries.includes('.neopi-installing.json'),'Install folder is not empty and has no NeoPi installation')
      const marker=read(installMarker)
      assert.deepEqual(marker,{product:'NeoPi',schema:1},'Invalid interrupted-install marker')
      for(const name of ['neopi.mjs','NeoPi.cmd'])if(fs.existsSync(join(home,name)))
        assert(fs.readFileSync(join(home,name)).equals(fs.readFileSync(join(root,name))),'Refusing to replace an unknown launcher')
    }else{
      directory(home)
      atomic(installMarker,json({product:'NeoPi',schema:1}))
    }
  }
  directory(home)
  directory(releases)
  if(action==='doctor'&&arg!=='--repair'){
    const status=lockStatus(home)
    if(status.locked||status.stale||status.valid===false){
      console.log(json({busy:status.locked,stale:status.stale,action:status.action,pid:status.pid,ready:false,
        guidance:status.locked?'Exit the active session with /quit.':'Run pi doctor --repair to recover the interrupted session.'}))
      return
    }
  }
  if(action==='doctor'&&arg==='--repair'){
    const plan=planLockRepair(home)
    if(plan.repairable){
      if(!cliArgs[2]){console.log(json({...plan,guidance:'Verify that no session is running before pi doctor --repair <confirmation>'}));return}
      repairLock(home,cliArgs[2])
    }
  }
  // Inspection and lease cancellation must also work during a running session.
  if(action==='trust'&&['leases','stop','history','status','explain',undefined].includes(arg)){
    const state=read(selection)
    assert.equal(state.profileSchema,1)
    assert(fs.realpathSync.native(profile)===profile,'Unsafe profile')
    const {trustCLI}=await import(pathToFileURL(join(verify(state.current),'runtime','trust-cli.mjs')))
    console.log(json(await trustCLI(profile,cliArgs.slice(1))))
    return
  }
  const release=acquire(home,action)
  let staging
  try{
    recover(home)
    let state=fs.existsSync(selection)?read(selection):null
    if(state)assert.equal(state.profileSchema,1,'Unsupported profile schema. Use a compatible installer.')
    if(action==='status')return show(state)
    if(action==='storage'||action==='cleanup'){
      assert(cliArgs.length===1||action==='cleanup'&&cliArgs.length===3&&arg==='--apply','pi storage | pi cleanup [--apply <confirmation>]')
      verify(state.current)
      const {storagePlan,cleanupStorage}=await import('./releases.mjs')
      if(arg==='--apply')console.log(json(cleanupStorage(home,cliArgs[2])))
      else {
        const plan=storagePlan(home)
        console.log(json({...plan,...diskStatus(),scope:'managed releases only',apply:plan.removable.length?'pi cleanup --apply '+plan.confirmation:null}))
      }
      return
    }
    if(['mode','prompt','policy','extensions','adopt','original','path','permissions'].includes(action)){
      const dir=verify(state.current)
      const management=join(dir,'runtime','management.mjs')
      if(action==='permissions'){
        const result=spawnSync(process.execPath,[join(home,'privacy.mjs'),...cliArgs.slice(1)],{stdio:'inherit',env:{...process.env,NEOPI_HOME:home}})
        if(result.error)throw result.error
        process.exitCode=result.status??1
        return
      }
      assert(fs.existsSync(management),'Management commands require NeoPi 2.5 or later; use pi update')
      const {manage}=await import(pathToFileURL(management))
      const report=await manage({home,profile,action,args:cliArgs.slice(1),cwd:process.env.NEOPI_LAUNCH_CWD||process.cwd()})
      if(report!==undefined)console.log(json(report))
      return
    }
    if(action==='archive'){
      const [kind,verb,value,...extra]=cliArgs.slice(1)
      assert(!extra.length&&fs.realpathSync.native(profile)===profile,'Invalid archive arguments')
      const engine=verify(state.current)
      if(kind==='memory'&&verb==='search'&&value){
        const {searchArchive}=await import(pathToFileURL(join(engine,'personal-memory.mjs')))
        console.log(json(searchArchive({archive:join(profile,'archives','memory'),query:value})))
      }else if(kind==='history'&&((verb==='list'&&!value)||(['search','read'].includes(verb)&&value))){
        const {runPersonalHistory}=await import(pathToFileURL(join(engine,'personal-history.mjs')))
        await runPersonalHistory({action:verb,profile,query:value,sessionId:value})
      }else throw Error('Expected archive history list|search <query>|read <id> or archive memory search <query>')
      return
    }
    if(action==='trust'){
      assert(fs.realpathSync.native(profile)===profile,'Unsafe profile')
      const {trustCLI}=await import(pathToFileURL(join(verify(state.current),'runtime','trust-cli.mjs')))
      console.log(json(await trustCLI(profile,cliArgs.slice(1))))
      return
    }
    if(action==='version'){
      const pkg=read(join(verify(state.current),'package.json'))
      console.log(json({neoPi:pkg.version,pi:pkg.dependencies['@earendil-works/pi-coding-agent']}))
      return
    }
    if(['onboard','connectors','admin','agent'].includes(action)){
      const engine=verify(state.current)
      assert(fs.realpathSync.native(profile)===profile,'Unsafe profile')
      if(action==='agent')return run(engine,'agent')
      if(action==='admin')return run(engine,'admin')
      if(action==='connectors'){
        const {runConnectors}=await import(pathToFileURL(join(engine,'connectors.mjs')))
        console.log(json(await runConnectors({profile,args:cliArgs.slice(1)})))
        return
      }
      const {onboard}=await import('./onboard.mjs')
      return await onboard({profile,engine,args:cliArgs.slice(1),doctor:()=>run(engine,'doctor',profile,true)})
    }
    let source=localPackage??root
    const auto=action==='start'&&read(join(profile,'assignments.json')).autoUpdate===true
    if(action==='update')assert(!arg||['--github','--check'].includes(arg),'update [--github|--check]')
    if(action==='pre-update'){
      assert(!arg||arg==='--check','pre-update [--check]')
      console.warn('NeoPi prerelease channel: unstable builds. Keep a separate backup of your personal data.')
    }
    if(auto||action==='pre-update'||action==='update'&&arg){
      const {latest,latestPrerelease,unpack}=await import('./releases.mjs')
      const installed=read(join(verify(state.current),'package.json')).version
      let asset
      try{
        asset=await (action==='pre-update'?latestPrerelease:latest)(installed)
        if(asset&&arg!=='--check'){
          staging=fs.mkdtempSync(join(home,'.download-'))
          await unpack(asset,staging)
          source=staging
        }
      }catch(error){
        if(!auto)throw error
        console.warn('GitHub update unavailable. Continuing with verified installed version.')
      }
      if(!auto&&(!asset||arg==='--check')){console.log(json({installed,available:asset?.version??null}));return}
    }
    if(['install','update','pre-update','rollback'].includes(action)||source!==root){
      const id=action==='rollback'?state.previous:await stage(source)
      assert(id,'No previous release')
      const dir=verify(id)
      if(id!==state?.current)validate(dir)
      directory(profile)
      // Schema 1 never migrates or replaces user files. Regenerate derived files on failure.
      if(state)guardLegacyRelease(dir)
      const boot=['neopi.mjs','NeoPi.cmd','migration.mjs','compatibility.mjs','privacy.mjs','onboard.mjs','releases.mjs']
      const tx=begin(home,[selection,...[...boot,'bin/pi.cmd','bin/neopi.cmd'].map(n=>join(home,n))])
      try{
        if(!state||fs.existsSync(join(dir,'runtime','generated.mjs')))run(dir,'doctor',profile,true)
        if(source!==home&&action!=='rollback'&&fs.existsSync(join(dir,'runtime','generated.mjs'))){
          for(const name of boot){
            const from=join(source,name), to=join(home,name)
            assert(fs.lstatSync(from).isFile(),'Missing bootstrap component')
            atomic(to,fs.readFileSync(from))
          }
        }
        const next=id===state?.current?state:{profileSchema:1,current:id,previous:state?.current??null}
        const launcher=join(dir,'runtime','launcher.mjs')
        if(fs.existsSync(launcher))(await import(pathToFileURL(launcher))).installLaunchers(home)
        atomic(selection,json(next))
        tx.commit()
        if(fs.existsSync(installMarker))fs.unlinkSync(installMarker)
        state=next
      }catch(e){
        tx.rollback()
        throw e
      }
      // Only prune after activation commits, while holding the lifecycle lock.
      if(action!=='rollback'){
        try{
          if(diskStatus().releaseCount>2){
            const {storagePlan,cleanupStorage}=await import('./releases.mjs')
            const plan=storagePlan(home)
            if(plan.removable.length)cleanupStorage(home,plan.confirmation)
            if(diskStatus().releaseCount>2)console.warn('Some older releases were preserved. Inspect pi storage.')
          }
        }catch{console.warn('Release cleanup deferred. Inspect pi storage.')}
      }
      if(!auto){
        show(state)
        if(action==='install')console.log('Next: node neopi.mjs onboard. Enable the official shortcut with node neopi.mjs path enable. In Pi use /login and /permissions.')
        return
      }
    }
    if(action==='migrate'){
      const sub=cliArgs[1], opts=cliArgs.slice(2), values={};
      for(let i=0;i<opts.length;i++){if(opts[i]==='--read-only'&&['permissions','activate'].includes(sub)){values.readOnly=true;continue}if(['--source','--plan','--roles'].includes(opts[i])){assert(opts[i+1]&&!opts[i+1].startsWith('--'),'Missing value for '+opts[i]);values[opts[i].slice(2)]=opts[++i]}else throw Error('Unknown migration option '+opts[i])}
      if(['compatibility','permissions','resolve','activate','deactivate'].includes(sub)){
        assert(fs.realpathSync.native(profile)===profile,'Profile missing or redirected');const mod=await import('file:///'+join(root,'compatibility.mjs').replaceAll('\\','/'));let parseLegacy
        if(values.source){const engineDir=verify(state.current),legacy=await import('file:///'+join(engineDir,'legacy.mjs').replaceAll('\\','/'));parseLegacy=legacy.parseLegacy}
        mod.runCompatibility({action:sub,profile,readOnly:values.readOnly===true,selected:(values.roles??'').split(',').filter(Boolean),planHash:values.plan,source:values.source,parseLegacy,engine:verify(state.current)});return
      }
      assert(['inspect','plan','apply','rollback'].includes(sub),'migrate inspect|plan|apply|rollback|compatibility|permissions|resolve|activate|deactivate')
      if(sub!=='rollback')assert(values.source,'--source is required')
      if(sub==='apply')assert(values.plan,'--plan is required')
      assert(fs.realpathSync.native(profile)===profile,'Profile missing or redirected')
      const modulePath=root===home?join(home,'migration.mjs'):join(root,'migration.mjs')
      const migration=await import('file:///'+modulePath.replaceAll('\\','/'))
      const engineDir=verify(state.current), legacy=await import('file:///'+join(engineDir,'legacy.mjs').replaceAll('\\','/'))
      migration.runMigration({action:sub,source:values.source,planHash:values.plan,profile,parseLegacy:legacy.parseLegacy,doctor:()=>run(engineDir,'doctor',profile,true)})
      return
    }
    if(action==='capabilities'){
      const sub=cliArgs[1],opts=cliArgs.slice(2),values={};
      for(let i=0;i<opts.length;i++){if(['--source','--plan','--roles','--paths'].includes(opts[i])){assert(opts[i+1]&&!opts[i+1].startsWith('--'),'Missing value for '+opts[i]);values[opts[i].slice(2)]=opts[++i]}else throw Error('Unknown capability option '+opts[i])}
      const catalog=await import('file:///'+join(verify(state.current),'capabilities.mjs').replaceAll('\\','/'))
      if(sub==='list'){console.log(json(catalog.getCapabilityCatalog()));return}
      if(sub==='doctor'){const grants=join(profile,'agents','legacy','permissions.json');console.log(json({catalog:catalog.getCapabilityCatalog(),grants:fs.existsSync(grants)?read(grants):null}));return}
      assert(['plan','activate','revoke'].includes(sub),'capabilities list|doctor|plan|activate|revoke')
      assert(values.source,'--source is required');const ids=(values.roles??'').split(',').filter(Boolean)
      assert(sub==='plan'||values.plan,'--plan is required')
      const engineDir=verify(state.current),legacy=await import('file:///'+join(engineDir,'legacy.mjs').replaceAll('\\','/'))
      const compatibility=await import('file:///'+join(root,'compatibility.mjs').replaceAll('\\','/'))
      const mapped=sub==='plan'?'permissions':sub==='activate'?'activate':'deactivate'
      const pathsByRole={};if(values.paths)for(const row of values.paths.split(';')){const at=row.indexOf('=');assert(at>0,'Expected role=relative/path|relative/path');pathsByRole[row.slice(0,at)]=row.slice(at+1).split('|').filter(Boolean)}
      compatibility.runCompatibility({action:mapped,profile,selected:ids,planHash:values.plan,source:values.source,parseLegacy:legacy.parseLegacy,engine:engineDir,pathsByRole});return
    }
    if(action==='doctor'&&cliArgs.includes('--deep')){const opts=cliArgs.slice(2),at=opts.indexOf('--source');assert(at<0||opts[at+1]&&!opts[at+1].startsWith('--'),'Missing source path');assert(opts.every((x,i)=>x==='--source'&&i+1<opts.length||i>0&&opts[i-1]==='--source'),'Unknown doctor option');const source=at<0?undefined:opts[at+1],engineDir=verify(state.current);const mod=await import('file:///'+join(root,'compatibility.mjs').replaceAll('\\','/'));let parseLegacy;if(source){const legacy=await import('file:///'+join(engineDir,'legacy.mjs').replaceAll('\\','/'));parseLegacy=legacy.parseLegacy}mod.runCompatibility({action:'doctor',profile,source,parseLegacy,engine:engineDir});return}
    assert(['doctor','context','memory','start','rpc','smoke','login'].includes(action),'Unknown NeoPi command')
    if(action==='login')assert(cliArgs.length===2&&arg==='chatgpt','Usage: node neopi.mjs login chatgpt')
    assert(fs.realpathSync.native(profile)===profile,'Profile missing or redirected')
    run(verify(state.current),action)
  }finally{
    release()
    if(staging)fs.rmSync(staging,{recursive:true,force:true,maxRetries:3})
  }
}
export function engineModule(name){
  assert(['capabilities.mjs','outbound.mjs'].includes(name))
  const dir=fs.existsSync(selection)?verify(read(selection).current):join(root,'engine')
  return import(pathToFileURL(join(dir,name)))
}
if(import.meta.main)main().catch(error=>{console.error(error.message);process.exitCode=1})
