import {readiness} from './runtime/readiness.mjs'
import {materialize,roleRoot} from './runtime/generated.mjs'
import {init} from './runtime/studio.mjs'
import {initLegacyRoles} from './runtime/legacy-roles.mjs'
import fs from 'node:fs'
import {join,resolve,dirname,isAbsolute} from 'node:path'
import {spawnSync} from 'node:child_process'
import {createHash,randomUUID} from 'node:crypto'
import {profileRoot,profileInstructions,modelName,modelPin} from './profile.mjs'
import assert from 'node:assert/strict'
import {verifyProviderGuard} from './provider-guard-install.mjs'
import {isOutboundAllowed,resolveOutboundInstructions} from './outbound.mjs'
import {connectorRoleBindings} from './runtime/connectors.mjs'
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
const adminRoles=read(path('packs/pi-admin.json')).roles
assert.deepEqual(Object.keys(adminRoles).sort(),Object.keys(admins).sort())
const basic=read(path('packs/essentials.json')).roles
const names=[...Object.keys(admins),...Object.keys(basic)]
const assignments=join(local,'assignments.json')
const defaults={...admins,...Object.fromEntries(Object.keys(basic).map(n=>[n,{model:'openai/gpt-6-luna',thinking:'off'}]))}
save(assignments,json({contextMode:false,memoryAuto:false,memoryModel:defaults.reader.model,roles:defaults}))
check(assignments)
const config=read(assignments)
assert(config.roles&&typeof config.roles==='object'&&!Array.isArray(config.roles),'Invalid role assignments')
const pins=Object.fromEntries(names.map(name=>[name,modelPin(config.roles[name]??defaults[name])]))
const connectorPolicyFile=join(local,'connectors-policy.json')
const connectorPolicy=fs.existsSync(connectorPolicyFile)?(check(connectorPolicyFile),read(connectorPolicyFile)):null
if(connectorPolicy)assert(connectorPolicy.schemaVersion===1&&Array.isArray(connectorPolicy.grants),'Invalid local connector policy')
process.env.NEOPI_MEMORY_MODEL=modelName(config.memoryModel??pins.reader.model)
const customPins={}
for(const [name,value] of Object.entries(config.roles)){
  if(name.startsWith('user-'))customPins[name]=modelPin(value)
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
const {custom,legacy}=materialize(agent,output=>{
for(const name of names){
  const {model,thinking}=pins[name]
  const purpose=basic[name]??adminRoles[name].instruction
  const ctx=name==='mini-analyst'&&config.contextMode
  const {entries:connectorEntries,tools:connectorTools,shell}=connectorRoleBindings(name,connectorPolicy?.grants??[])
  const tools=[...(ctx?['ctx_execute','ctx_search']:[]),...connectorTools]
  if(name==='reader'&&process.env.NEOPI_READER_FILE)tools.push('neopi_read')
  if(!tools.length)tools.push('none')
  const extensions=ctx?[path('selective.ts').replaceAll('\\','/')]:[]
  const scopes=[...(ctx?['Context Mode is limited to analysis of explicitly assigned local files in the work folder.']:[]),...(connectorEntries.length?['Use only individually approved connector operations. No broader commands or destinations.']:['No network access, unlisted tools or direct writes.'])]
  const scope=scopes.join(' ')||'Supplied data only. No tools, commands or direct writes.'
  const definition=['---','name: '+name,'description: '+purpose,'model: '+model,'thinking: '+thinking,
    'allowed-models: '+model,'allow-model-override: false','tools: '+tools.join(', '),
    ...(ctx?['extensions: '+extensions.join(', ')]:[]),'skills: none','spawning: false','no-context-files: true','visible-to: root',
    'mode: background','async: true','auto-exit: true','system-prompt: replace','session-mode: standalone',
    'parent-close-policy: terminate','timeout: 300','---','',purpose,scope,''].join('\n')
  save(join(output,'agents',name+'.md'),definition,true)
  save(join(output,'policy/capabilities/roles',name+'.json'),json({schemaVersion:1,name,purpose,competencies:[purpose],taskTypes:[purpose],
    defaultModel:model,defaultThinking:thinking,allowedModels:[model],tools,extensions,mcp:{servers:[],operations:{}},
    authority:{environmentProfiles:['local'],shell},restrictions:[scope],
    completionCriteria:['Return evidence, result and limitations to the coordinator.'],fallbackRoles:[],lens:{readOnly:!connectorEntries.some(x=>x.connector==='shell'||x.connector==='ssh'),writeScope:'none'}}),true)
}

const custom=init(agent,undefined,customPins,output)
for(const name of custom)pins[name]=customPins[name]??pins.reader

const legacy=initLegacyRoles(output,local,pins)
return {custom,legacy}
})
const generated=roleRoot(agent)
for(const name of legacy){
  const contract=read(join(generated,'policy/capabilities/roles',name+'.json'))
  pins[name]={model:contract.defaultModel,thinking:contract.defaultThinking}
}
for(const name of ['coordinator',...Object.keys(pins)])profileInstructions(local,name,true)
process.env.NEOPI_STUDIO_PINS=JSON.stringify(pins)
process.env.NEOPI_STUDIO_ROLES=JSON.stringify(['coordinator',...names,...custom,...legacy])
const {getEffectiveAgentDefinitions}=await import('./swarm/src/agents/definitions.ts')
const {getCapabilityCatalog}=await import('./swarm/src/agents/capability-catalog.ts')
const {resolveLaunchCapabilityBinding}=await import('./swarm/src/launch/capability-binding.ts')
const requestedWork=(action==='start'||action==='rpc'&&arg==='--')&&process.env.NEOPI_LAUNCH_CWD
if(requestedWork)assert(isAbsolute(requestedWork)&&!requestedWork.startsWith('\\\\'),'Expected a local project directory')
const project=requestedWork&&fs.realpathSync.native(requestedWork)
const work=project||join(local,'work')
if(project)process.env.NEOPI_LAUNCH_CWD=project
else delete process.env.NEOPI_LAUNCH_CWD
assert(fs.statSync(work).isDirectory(),'Invalid project directory')
process.env.NEOPI_WORK=work
const catalog=getCapabilityCatalog({cwd:work,callerAgent:null,callerSpawnable:true})
assert.deepEqual(getEffectiveAgentDefinitions(work,{includeDisabled:true}).map(x=>x.name).sort(),[...names,...custom,...legacy].sort())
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
const legacyContext=legacy.some(name=>read(join(generated,'policy/capabilities/roles',name+'.json')).tools?.includes('ctx_search'))
const extensions=['swarm/src/index.ts','node_modules/context-fold/index.ts','extensions/neopi-ui/index.ts','extensions/neopi-welcome.ts','extensions/neopi-admin.ts','extensions/neopi-documents.ts','extensions/neopi-extras.ts','extensions/neopi-orca.ts','extensions/neopi-utilities.ts',...(legacyContext?['selective.ts']:[]),'bridge.ts']
const args=[cli,'--no-extensions','--no-context-files','--no-skills','--no-mcp','--no-prompt-templates',
  ...extensions.flatMap(f=>['-e',path(f)])]
if(action==='start'||action==='rpc'){
  process.env.NEOPI_INTERACTIVE=action==='start' && process.stdin.isTTY && process.stdout.isTTY && !launchArgs.some(a=>a==='-p'||a==='--print')?'1':'0'
  if(action==='rpc')args.push('--mode','rpc')
  if(action==='start'&&arg!==undefined){
    assert(arg==='--','Pass Pi arguments after --')
    for(const value of launchArgs){
      assert(!value.startsWith('@')&&(!value.startsWith('-')||['-c','--continue','-r','--resume','-p','--print'].includes(value)),'Unsupported launch option or file input')
      args.push(value)
    }
  }
  if(action==='start'&&launchArgs.length===2&&['-p','--print'].includes(launchArgs[0])&&launchArgs[1].trim()&&!launchArgs[1].startsWith('-')){
    const {printPrompt}=await import('./runtime/print.mjs')
    await printPrompt(args.slice(0,-2),work,launchArgs[1])
    process.exit(process.exitCode??0)
  }
  const result=spawnSync(process.execPath,args,{cwd:work,stdio:'inherit',env:process.env})
  if(result.error)throw result.error
  process.exit(result.status??1)
}
assert(['doctor','setup','context','memory'].includes(action),'setup | doctor | start | rpc | context on|off | memory on|off')
console.log(json({readiness:readiness(local,{pins}),agent,work,piVersion:read(path('node_modules','@earendil-works','pi-coding-agent','package.json')).version,piUpdateNotifications:process.env.PI_SKIP_VERSION_CHECK!=='1',roles:catalog.map(x=>x.name),contextMode:config.contextMode,memoryAuto:config.memoryAuto===true,memoryConsent,memoryAutoActive:process.env.NEOPI_STUDIO_AUTO==='1',extensions}))
