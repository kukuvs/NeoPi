import {trustSummary} from './runtime/trust-cli.mjs'
import {readiness} from './runtime/readiness.mjs'
import {materialize,roleRoot} from './runtime/generated.mjs'
import {renderPackages} from './runtime/package-runtime.mjs'
import {migratePackages} from './runtime/package-migration.mjs'
import {managePackage} from './runtime/package-admin.mjs'
import {grantCommand} from './runtime/package-grants.mjs'
import fs from 'node:fs'
import {join,resolve,dirname,isAbsolute} from 'node:path'
import {spawnSync} from 'node:child_process'
import {createHash,randomUUID} from 'node:crypto'
import {profileRoot,profileInstructions,modelName,modelPin} from './profile.mjs'
import assert from 'node:assert/strict'
import {verifyProviderGuard} from './provider-guard-install.mjs'
import {isOutboundAllowed,resolveOutboundInstructions} from './outbound.mjs'
import {connectorRoleBindings} from './runtime/connectors.mjs'
import {createOnce,closeOnce} from './runtime/once.mjs'
const home=fs.realpathSync.native(import.meta.dirname)
const path=(...a)=>join(home,...a)
const local=profileRoot(),agent=join(local,'agent'),swarm=path('swarm')
const cli=path('node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js')
const [action='doctor',arg]=process.argv.slice(2)
verifyProviderGuard(home)
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'))
const json=x=>JSON.stringify(x,null,2)+'\n'
const check=(file)=>{
  assert(fs.realpathSync.native(file)===file,'Redirected file '+file)
  const st=fs.lstatSync(file)
  assert(st.isDirectory()||st.isFile()&&st.nlink===1)
}
for(const [name,hash] of Object.entries(read(path('checksums.json')))){
  const file=path(name)
  check(file)
  assert.equal(createHash('sha256').update(fs.readFileSync(file)).digest('hex'),hash,'Release changed '+name)
}
assert(+process.versions.node.split('.')[0]>=24)
for(const name of Object.keys(read(path('package.json')).dependencies)){
  assert.equal(read(path('node_modules',name,'package.json')).version,read(path('package.json')).dependencies[name])
}
const directory=f=>{if(!fs.existsSync(f))fs.mkdirSync(f);check(f);assert(fs.lstatSync(f).isDirectory())}
for(const f of [local,agent,join(agent,'agents'),join(agent,'policy'),join(agent,'policy/capabilities'),join(agent,'policy/capabilities/roles'),join(local,'work'),join(local,'history')])directory(f)
directory(join(local,'memory'))
directory(join(local,'instructions'))
directory(join(local,'context-mode'))
function save(f,data,force=false){
  if(fs.existsSync(f)){
    check(f)
    if(!force||fs.readFileSync(f,'utf8')===data)return
  }
  const stage=join(dirname(f),'.stage-'+randomUUID())
  fs.writeFileSync(stage,data,{flag:'wx'})
  fs.renameSync(stage,f)
}
// The installed engine owns Pi. Model discovery and explicit NeoPi updates stay available.
process.env.PI_SKIP_VERSION_CHECK='1'
Object.assign(process.env,{PI_CODING_AGENT_DIR:agent,PI_ARTIFACT_PROJECT_ROOT:join(local,'history'),NEOPI_SWARM_ROOT:swarm,CONTEXT_MODE_DATA_DIR:join(local,'context-mode'),
  NEOPI_BRIDGE:path('bridge.ts'),NEOPI_WORK:join(local,'work')})
assert(!process.env.PI_SUBAGENT_AGENT,'Launch from a normal terminal')
if(action==='login'){
  assert(arg==='chatgpt')
  const {loginChatGPT}=await import('./login.mjs')
  await loginChatGPT(agent)
  process.exit(0)
}
const launchArgs=process.argv.slice(4)
delete process.env.NEOPI_READER_FILE
delete process.env.NEOPI_ONCE_TOKEN
let onceRole,oncePath
if(launchArgs[0]==='--assign-once'){
  assert(action==='start'&&arg==='--'&&launchArgs.length===5&&/^[a-z][a-z0-9-]{0,47}$/.test(launchArgs[1])&&['-p','--print'].includes(launchArgs[3])&&launchArgs[4].trim()&&!launchArgs[4].startsWith('-'),'Expected --assign-once <role> <relative-new-file.mjs> -p <prompt>')
  onceRole=launchArgs[1];oncePath=launchArgs[2]
  launchArgs.splice(0,3)
}
if(['start','rpc'].includes(action)&&arg==='--'&&launchArgs[0]==='--reader-file'){
  const file=launchArgs[1]
  assert(typeof file==='string'&&/^[^.:/\\-][^:]*$/u.test(file)&&!/[\x00-\x1f]/u.test(file),'Expected a relative workspace file')
  const {createCapabilityAdapter}=await import('./capabilities.mjs')
  const root=process.env.NEOPI_LAUNCH_CWD||join(local,'work')
  assert(isAbsolute(root)&&!root.startsWith('\\\\'),'Expected a local project directory')
  createCapabilityAdapter('workspace.read',root)({path:file})
  process.env.NEOPI_READER_FILE=file
  launchArgs.splice(0,2)
}
const admins=read(path('packs/admin-compatibility.json'))
const basic=['reader','writer','mini-analyst']
const names=[...Object.keys(admins),...basic]
const assignments=join(local,'assignments.json')
const defaults={...admins,...Object.fromEntries(basic.map(n=>[n,{model:'openai/gpt-6-luna',thinking:'off'}]))}
save(assignments,json({contextMode:false,memoryAuto:false,memoryModel:defaults.reader.model,roles:defaults}))
check(assignments)
const config=read(assignments)
assert(config.roles&&typeof config.roles==='object'&&!Array.isArray(config.roles),'Invalid role assignments')
const basePins=Object.fromEntries(names.map(name=>[name,modelPin(config.roles[name]??defaults[name])]))
const connectorPolicyFile=join(local,'connectors-policy.json')
const connectorPolicy=fs.existsSync(connectorPolicyFile)?(check(connectorPolicyFile),read(connectorPolicyFile)):null
if(connectorPolicy)assert(connectorPolicy.schemaVersion===1&&Array.isArray(connectorPolicy.grants),'Invalid local connector policy')
process.env.NEOPI_MEMORY_MODEL=modelName(config.memoryModel??basePins.reader.model)
if(action==='agent'&&arg!=='list'&&arg!=='status'){
  const argv=process.argv.slice(3)
  let result
  if(arg==='migrate'){
    const [,,mapping,confirmation]=argv
    assert(['plan','apply'].includes(argv[1])&&mapping&&isAbsolute(mapping),'agent migrate plan|apply <absolute-mapping.json> [hash]')
    check(mapping)
    result=migratePackages(local,{rows:read(mapping),apply:argv[1]==='apply',confirmation})
    if(result.applied)save(join(local,'package-settings','migration.complete'),result.confirmation,true)
  }else if(arg==='permissions')result=grantCommand(local,argv.slice(1))
  else result=managePackage(local,argv)
  console.log(json(result))
  process.exit(result?.ok===false?1:0)
}
if(action==='memory'){
  assert(['on','off'].includes(arg))
  config.memoryAuto=arg==='on'
  save(assignments,json(config),true)
}
assert(config.memoryAuto===undefined||typeof config.memoryAuto==='boolean')
process.env.NEOPI_MEMORY_SESSION=randomUUID()
const [memoryProvider,memoryId]=process.env.NEOPI_MEMORY_MODEL.split('/')
const memoryConsent=isOutboundAllowed({}, {profile:local,role:'memory-editor',instructions:resolveOutboundInstructions(local,'memory-editor'),provider:memoryProvider,model:memoryId}).ok
process.env.NEOPI_STUDIO_AUTO=config.memoryAuto===true&&memoryConsent?'1':'0'
if(action==='context'){
  assert(['on','off'].includes(arg))
  config.contextMode=arg==='on'
  save(assignments,json(config),true)
}
assert.equal(typeof config.contextMode,'boolean')
save(join(agent,'settings.json'),json({defaultProvider:'openai',defaultModel:'gpt-6.1-sol',defaultThinkingLevel:'medium',packages:[],extensions:[]}))
save(join(agent,'context-fold.json'),json({foldAt:0.45,coldFoldAt:0.45,tail:20000,foldStep:0.12,budgetFraction:0.75,budgetCap:200000,compact:'native'}))
profileInstructions(local,'coordinator',true)
const {rows,pins}=materialize(agent,output=>renderPackages(local,output,config,{...basePins,
  coordinator:{model:config.coordinatorModel??'openai/gpt-6.1-sol',thinking:'medium'},
  'memory-editor':{model:process.env.NEOPI_MEMORY_MODEL,thinking:'off'}},connectorPolicy?.grants??[],{onceRole}))
const generated=roleRoot(agent)
const workers=Object.keys(pins)
for(const name of ['coordinator',...workers])profileInstructions(local,name,true)
process.env.NEOPI_STUDIO_PINS=JSON.stringify(pins)
process.env.NEOPI_STUDIO_ROLES=JSON.stringify(['coordinator',...workers])
if(action==='agent'){console.log(json(rows));process.exit(0)}
const {getEffectiveAgentDefinitions}=await import('./swarm/src/agents/definitions.ts')
const {getCapabilityCatalog}=await import('./swarm/src/agents/capability-catalog.ts')
const {resolveLaunchCapabilityBinding}=await import('./swarm/src/launch/capability-binding.ts')
const requestedWork=(action==='start'||action==='rpc'&&arg==='--')&&process.env.NEOPI_LAUNCH_CWD
if(requestedWork)assert(isAbsolute(requestedWork)&&!requestedWork.startsWith('\\\\'),'Expected a local project directory')
const project=requestedWork&&fs.realpathSync.native(requestedWork)
if(onceRole)assert(project,'One-shot assignment requires an explicit workspace')
const work=project||join(local,'work')
if(project)process.env.NEOPI_LAUNCH_CWD=project
else delete process.env.NEOPI_LAUNCH_CWD
assert(fs.statSync(work).isDirectory(),'Invalid project directory')
process.env.NEOPI_WORK=work
const catalog=getCapabilityCatalog({cwd:work,callerAgent:null,callerSpawnable:true})
assert.deepEqual(getEffectiveAgentDefinitions(work,{includeDisabled:true}).map(x=>x.name).sort(),[...workers].sort())
assert.deepEqual(catalog.map(x=>x.name).sort(),getEffectiveAgentDefinitions(work).map(x=>x.name).sort())
const effectiveDefinitions=getEffectiveAgentDefinitions(work)
const connectorGrants=connectorPolicy
for(const def of effectiveDefinitions){
  assert(resolveLaunchCapabilityBinding(agent,def.name,def))
  assert.equal(def.spawning,false)
  const granted=connectorRoleBindings(def.name,connectorGrants?.grants??[]).tools
  const declared=String(def.tools??'').split(',').map(x=>x.trim()).filter(x=>x.startsWith('neopi_connector_'))
  assert(granted.every(x=>declared.includes(x))&&declared.every(x=>granted.includes(x)),`Connector tool definition mismatch for ${def.name}`)
}
const hasContext=workers.some(name=>read(join(generated,'policy/capabilities/roles',name+'.json')).tools?.includes('ctx_search'))
const extensions=['swarm/src/index.ts','node_modules/context-fold/index.ts','extensions/neopi-ui/index.ts','extensions/neopi-welcome.ts','extensions/neopi-admin.ts','extensions/neopi-documents.ts','extensions/neopi-extras.ts','extensions/neopi-orca.ts','extensions/neopi-utilities.ts','extensions/neopi-packages.ts',...(hasContext?['selective.ts']:[]),'bridge.ts']
const args=[cli,'--no-extensions','--no-context-files','--no-skills','--no-mcp','--no-prompt-templates',
  ...extensions.flatMap(f=>['-e',path(f)])]
if(action==='start'||action==='rpc'){
  let onceToken
  if(onceRole){
    assert(pins[onceRole]&&rows.some(r=>r.id===onceRole&&['READY','DEGRADED'].includes(r.status)),'Unavailable one-shot role')
    onceToken=createOnce({profile:local,role:onceRole,root:work,path:oncePath,model:pins[onceRole].model})
    process.env.NEOPI_ONCE_TOKEN=onceToken
  }
  try{
    process.env.NEOPI_INTERACTIVE=action==='start' && process.stdin.isTTY && process.stdout.isTTY && !launchArgs.some(a=>a==='-p'||a==='--print')?'1':'0'
    if(action==='rpc')args.push('--mode','rpc')
    if(action==='start'&&arg!==undefined){
      assert(arg==='--','Pass Pi arguments after --')
      for(const value of launchArgs){
        assert(!value.startsWith('@')&&(!value.startsWith('-')||['-c','--continue','-r','--resume','-p','--print'].includes(value)),'Unsupported launch option or file input')
        args.push(value)
      }
    }
    const printing=launchArgs.length===3&&['-c','--continue'].includes(launchArgs[0])?launchArgs.slice(1):launchArgs
    if(action==='start'&&printing.length===2&&['-p','--print'].includes(printing[0])&&printing[1].trim()&&!printing[1].startsWith('-')){
      const {printPrompt}=await import('./runtime/print.mjs')
      const assignment=onceRole?JSON.stringify({role:onceRole,newFile:oncePath,isolatedTest:oncePath.endsWith('.test.mjs')}):null
      await printPrompt(args.slice(0,-2),work,printing[1]+(assignment?'\nOwner assigned one new file via neopi_write for this request only. Delegate to the assigned role. '+assignment:''))
    }else{
      const result=spawnSync(process.execPath,args,{cwd:work,stdio:'inherit',env:process.env})
      if(result.error)throw result.error
      process.exitCode=result.status??1
    }
  }finally{if(onceToken)closeOnce(local,onceToken);delete process.env.NEOPI_ONCE_TOKEN}
  process.exit(process.exitCode??0)
}
assert(['doctor','setup','context','memory'].includes(action),'setup | doctor | start | rpc | context on|off | memory on|off')
const storage=action==='doctor'&&process.env.NEOPI_STORAGE_STATUS?JSON.parse(process.env.NEOPI_STORAGE_STATUS):undefined
console.log(json({storage,trust:trustSummary(local),packages:rows.reduce((a,r)=>({...a,[r.status]:(a[r.status]??0)+1}),{}),readiness:readiness(local,{pins}),agent,work,piVersion:read(path('node_modules','@earendil-works','pi-coding-agent','package.json')).version,piUpdateNotifications:process.env.PI_SKIP_VERSION_CHECK!=='1',roles:catalog.map(x=>x.name),contextMode:config.contextMode,memoryAuto:config.memoryAuto===true,memoryConsent,memoryAutoActive:process.env.NEOPI_STUDIO_AUTO==='1',extensions}))
