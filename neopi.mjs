// Stable bootstrap. No npm imports or discovery of a global Pi installation.
import fs from 'node:fs'
import {join,resolve,isAbsolute,relative,sep,dirname} from 'node:path'
import {homedir} from 'node:os'
import {spawnSync} from 'node:child_process'
import {createHash,randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {pathToFileURL} from 'node:url'

const root=fs.realpathSync.native(import.meta.dirname)
const cliArgs=process.argv.slice(2)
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
      assert(entry.isFile()&&/(\.(ts|mjs|json|cs|py)|^swarm\/LICENSE)$/.test(name),'Unexpected payload: '+name)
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
function run(dir,command,where=profile,quiet=false){
  const args=command==='smoke'?['smoke.mjs']:command==='admin'?['admin.mjs',...cliArgs.slice(1)]:['neopi.mjs',command,...(['start','rpc'].includes(command)?cliArgs.slice(1):arg?[arg]:[])]
  const result=spawnSync(process.execPath,args,{cwd:dir,stdio:quiet?['ignore','ignore','inherit']:'inherit',
    env:{...process.env,NEOPI_PROFILE_DIR:where},windowsHide:true})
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
  if(['install','update','rollback'].includes(action)&&fs.existsSync(selection))
    assert(fs.existsSync(profile),'Profile missing; refusing to change the installation')
  if(action==='install'&&!fs.existsSync(selection)){
    const entries=fs.existsSync(home)?fs.readdirSync(home):[]
    if(entries.length){
      assert(entries.includes('.neopi-installing.json'),'Install folder is not empty and has no NeoPi installation')
      const marker=read(installMarker)
      assert.deepEqual(marker,{product:'NeoPi',schema:1},'Invalid interrupted-install marker')
      for(const name of ['neopi.mjs','NeoPi.cmd'])if(fs.existsSync(join(home,name)))
        assert.deepEqual(fs.readFileSync(join(home,name)),fs.readFileSync(join(root,name)),'Refusing to replace an unknown launcher')
    }else{
      directory(home)
      atomic(installMarker,json({product:'NeoPi',schema:1}))
    }
  }
  directory(home)
  directory(releases)
  if(fs.existsSync(lock))throw Error('NeoPi is busy. Check '+lock+' before recovering an interrupted process.')
  fs.writeFileSync(lock,json({pid:process.pid,action}),{flag:'wx',mode:0o600})
  let staging
  try{
    let state=fs.existsSync(selection)?read(selection):null
    if(state)assert.equal(state.profileSchema,1,'Unsupported profile schema. Use a compatible installer.')
    if(action==='status')return show(state)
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
    if(action==='version'){
      const pkg=read(join(verify(state.current),'package.json'))
      console.log(json({neoPi:pkg.version,pi:pkg.dependencies['@earendil-works/pi-coding-agent']}))
      return
    }
    if(['onboard','connectors','admin'].includes(action)){
      const engine=verify(state.current)
      assert(fs.realpathSync.native(profile)===profile,'Unsafe profile')
      if(action==='admin')return run(engine,'admin')
      if(action==='connectors'){
        const {runConnectors}=await import(pathToFileURL(join(engine,'connectors.mjs')))
        console.log(json(await runConnectors({profile,args:cliArgs.slice(1)})))
        return
      }
      const {onboard}=await import('./onboard.mjs')
      return await onboard({profile,engine,args:cliArgs.slice(1),doctor:()=>run(engine,'doctor',profile,true)})
    }
    let source=root
    const auto=action==='start'&&read(join(profile,'assignments.json')).autoUpdate===true
    if(action==='update')assert(!arg||['--github','--check'].includes(arg),'update [--github|--check]')
    if(auto||action==='update'&&arg){
      const {latest,unpack}=await import('./releases.mjs')
      const installed=read(join(verify(state.current),'package.json')).version
      let asset
      try{
        asset=await latest(installed)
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
    if(['install','update','rollback'].includes(action)||source!==root){
      const id=action==='rollback'?state.previous:await stage(source)
      assert(id,'No previous release')
      const dir=verify(id)
      if(id!==state?.current)validate(dir)
      directory(profile)
      // Schema 1 never migrates or replaces user files. Regenerate derived files on failure.
      const restore=[]
      try{
        run(dir,'doctor',profile,true)
        if(source!==home&&action!=='rollback'){
          for(const name of ['neopi.mjs','NeoPi.cmd','migration.mjs','compatibility.mjs','privacy.mjs','onboard.mjs','releases.mjs']){
            const from=join(source,name), to=join(home,name)
            assert(fs.lstatSync(from).isFile(),'Missing bootstrap component')
            const previous=fs.existsSync(to)?fs.readFileSync(to):null
            atomic(to,fs.readFileSync(from))
            restore.push(()=>previous?atomic(to,previous):fs.unlinkSync(to))
          }
        }
        const next=id===state?.current?state:{profileSchema:1,current:id,previous:state?.current??null}
        atomic(selection,json(next))
        if(fs.existsSync(installMarker))fs.unlinkSync(installMarker)
        state=next
      }catch(e){
        for(const undo of restore.reverse())undo()
        if(state)run(verify(state.current),'doctor',profile,true)
        throw e
      }
      if(!auto){
        show(state)
        if(action==='install')console.log('Next: node neopi.mjs onboard')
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
    fs.unlinkSync(lock)
    if(staging)fs.rmSync(staging,{recursive:true,force:true,maxRetries:3})
  }
}
export function engineModule(name){
  assert(['capabilities.mjs','outbound.mjs'].includes(name))
  const dir=fs.existsSync(selection)?verify(read(selection).current):join(root,'engine')
  return import(pathToFileURL(join(dir,name)))
}
if(import.meta.main)main().catch(error=>{console.error(error.message);process.exitCode=1})
