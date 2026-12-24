import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {registerHooks} from 'node:module'
import {pathToFileURL} from 'node:url'
import {parseLegacy} from '../engine/legacy.mjs'
import {initLegacyRoles,roleInstructions} from './previous-roles.fixture.mjs'

test('parses inert role text and retains model, thinking, and personal instructions',()=>{
  const result=parseLegacy('---\nname: Senior Reviewer\nmodel: openai/gpt-4.1\nthinking: high\ntools: [read, bash]\n---\nReview carefully.')
  assert.equal(result.roles.length,1)
  assert.equal(result.roles[0].name,'Senior Reviewer')
  assert.equal(result.roles[0].id,'legacy-senior-reviewer')
  assert.equal(result.roles[0].model,'openai/gpt-4.1')
  assert.equal(result.roles[0].thinking,'high')
  assert.equal(result.roles[0].instructions,'Review carefully.')
  assert.deepEqual(result.roles[0].warnings,['inert-privilege-field:tools','unsupported-privilege-request'])
})

test('rejects unsafe names and credential-like text while retaining inert links',()=>{
  assert.equal(parseLegacy('---\nname: ../escape\n---\ntext').rejected[0].reason,'unsafe-name')
  assert.match(parseLegacy('---\nname: helper\n---\nSee [site](https://example.test)').roles[0].instructions,/https:/)
  assert.equal(parseLegacy('---\nname: helper\n---\nBearer abcdefghijklmnopqrstuvwxyz123456').rejected[0].reason,'credential-like-text')
  assert.equal(parseLegacy('plain text').rejected[0].reason,'missing-frontmatter')
})

test('invalid assignments do not enter the imported role',()=>{
  const role=parseLegacy('---\nname: helper\nmodel: ../secret\nthinking: turbo\n---\nKeep this instruction.').roles[0]
  assert.equal(role.model,undefined)
  assert.equal(role.thinking,undefined)
  assert.equal(role.instructions,'Keep this instruction.')
  assert.deepEqual(role.warnings,['invalid-model-assignment','invalid-thinking-level'])
})

test('frontmatter requests are structured, allowlisted, and remain requests',()=>{
  const role=parseLegacy('---\nname: analyst\nrequests:\n  - workspace.read\n  - context.search\n  - shell\n---\nAnalyze.').roles[0]
  assert.deepEqual(role.requests,['workspace.read','context.search'])
  assert.deepEqual(role.warnings,['unsupported-privilege-request'])
})
test('legacy read grep find and ls names become requests only',()=>{
  const role=parseLegacy('---\nname: files\ntools: read, grep, find, ls, bash\n---\nInspect files.').roles[0]
  assert.deepEqual(role.requests,['workspace.read','workspace.grep','workspace.find','workspace.list'])
  assert.deepEqual(role.warnings,['inert-privilege-field:tools','unsupported-privilege-request'])
})

test('registers an imported role in the active catalog and removes only generated files on rollback',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'legacy-bind-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const profile=path.join(root,'profile'),agent=path.join(profile,'agent'),importDir=path.join(profile,'agents','legacy')
  for(const d of [path.join(agent,'agents'),path.join(agent,'policy','capabilities','roles'),importDir,path.join(profile,'migrations','legacy')])fs.mkdirSync(d,{recursive:true})
  fs.writeFileSync(path.join(agent,'agents','user-owned.md'),'keep me')
  const parsed=parseLegacy('---\nname: Data Auditor\nmodel: openai/gpt-6-luna\nthinking: low\ntools: bash\n---\nCheck supplied data only.')
  const role=parsed.roles[0]
  fs.writeFileSync(path.join(importDir,role.id+'.md'),`---\nname: ${role.id}\n---\n${role.instructions}\n`)
  fs.writeFileSync(path.join(importDir,'manifest.json'),JSON.stringify({schemaVersion:1,roles:[{id:role.id,sourceName:role.sourceName,model:role.model,thinking:role.thinking,file:`agents/legacy/${role.id}.md`}]}))
  assert.deepEqual(initLegacyRoles(path.join(agent),profile),[role.id])
  const definition=fs.readFileSync(path.join(agent,'agents',role.id+'.md'),'utf8')
  assert.match(definition,/name: legacy-data-auditor/)
  assert.match(definition,/model: openai\/gpt-6-luna/)
  assert.match(definition,/Check supplied data only\./)
  const contract=JSON.parse(fs.readFileSync(path.join(agent,'policy','capabilities','roles',role.id+'.json'),'utf8'))
  assert.deepEqual(contract.tools,['none'])
  fs.rmSync(importDir,{recursive:true,force:true})
  assert.deepEqual(initLegacyRoles(path.join(agent),profile),[])
  assert.equal(fs.existsSync(path.join(agent,'agents',role.id+'.md')),false)
  assert.equal(fs.existsSync(path.join(agent,'policy','capabilities','roles',role.id+'.json')),false)
  assert.equal(fs.readFileSync(path.join(agent,'agents','user-owned.md'),'utf8'),'keep me')
})

test('bridge instruction reader preserves Russian Markdown and horizontal rules',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'legacy-bridge-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const agent=path.join(root,'agent'),agents=path.join(agent,'agents')
  fs.mkdirSync(path.join(agent,'policy','capabilities','roles'),{recursive:true})
  fs.mkdirSync(agents,{recursive:true})
  const text=['---','name: legacy-russian-role','description: "Роль: проверка — дефисы и русский"','model: openai/gpt-6-luna','tools: none','---','','# Раздел — русский текст','Строка с дефисом: модель-роль.','', '---','', '| Поле | Значение |','| --- | --- |','| город | Самара |',''].join('\n')
  fs.writeFileSync(path.join(agents,'legacy-russian-role.md'),text)
  const body=roleInstructions(agent,'legacy-russian-role')
  assert.match(body,/# Раздел — русский текст/)
  assert.match(body,/\| город \| Самара \|/)
  assert.equal((body.match(/^---$/gm)??[]).length,1)
  const manifest=path.join(root,'agents','legacy','manifest.json')
  fs.mkdirSync(path.dirname(manifest),{recursive:true})
  fs.writeFileSync(path.join(path.dirname(manifest),'legacy-russian-role.md'),text)
  fs.writeFileSync(manifest,JSON.stringify({schemaVersion:1,roles:[{id:'legacy-russian-role',sourceName:'Русский — аудитор',file:'agents/legacy/legacy-russian-role.md'}]}))
  assert.throws(()=>initLegacyRoles(agent,root),/Invalid legacy model pin/)
})

test('only an owner permission grant matching a role request activates a bounded tool',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'legacy-grant-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const profile=path.join(root,'profile'),agent=path.join(profile,'agent'),importDir=path.join(profile,'agents','legacy')
  for(const d of [path.join(agent,'agents'),path.join(agent,'policy','capabilities','roles'),importDir,path.join(profile,'migrations','legacy')])fs.mkdirSync(d,{recursive:true})
  const id='legacy-analyst',source='---\nname: '+id+'\n---\nAnalyze safely.\n'
  fs.writeFileSync(path.join(importDir,id+'.md'),source)
  fs.writeFileSync(path.join(importDir,'manifest.json'),JSON.stringify({schemaVersion:1,roles:[{id,sourceName:'Analyst',model:'openai/gpt-6-luna',thinking:'low',requests:['workspace.read','context.search'],file:`agents/legacy/${id}.md`}]}))
  const sourceHash='c'.repeat(64),p={schemaVersion:1,planHash:'a'.repeat(64),sourceHash,sourceMatches:1,roles:[{id,model:'openai/gpt-6-luna',thinking:'low',requests:['workspace.read','context.search'],status:'inactive'}],grants:[{role:id,capabilities:['workspace.read','context.search']} ]}
  p.confirmationHash=createHash('sha256').update(JSON.stringify({schemaVersion:p.schemaVersion,planHash:p.planHash,sourceHash:p.sourceHash,sourceMatches:p.sourceMatches,roles:p.roles,grants:p.grants})).digest('hex')
  fs.writeFileSync(path.join(importDir,'manifest.json'),JSON.stringify({schemaVersion:1,planHash:p.planHash,sourceHash,roles:[{id,sourceName:'Analyst',model:'openai/gpt-6-luna',thinking:'low',requests:['workspace.read','context.search'],file:`agents/legacy/${id}.md`}]}))
  fs.writeFileSync(path.join(profile,'migrations','legacy','manifest.json'),JSON.stringify({planHash:p.planHash,roles:[{id,model:'openai/gpt-6-luna',requests:['workspace.read','context.search']}]}))
  fs.writeFileSync(path.join(importDir,'permissions.json'),JSON.stringify(p))
  initLegacyRoles(agent,profile)
  const contract=JSON.parse(fs.readFileSync(path.join(agent,'policy','capabilities','roles',id+'.json'),'utf8'))
  assert.deepEqual(contract.tools,['neopi_read','ctx_search'])
  assert.equal(contract.extensions.length,1)
  assert.match(contract.extensions[0],/selective\.ts$/)
})

test('real registered neopi_read execute is role-bound and confines reads to workspace',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'legacy-execute-'))
  const oldInitialCwd=process.cwd();t.after(()=>{process.chdir(oldInitialCwd);fs.rmSync(root,{recursive:true,force:true,maxRetries:3})})
  const profile=path.join(root,'profile'),agent=path.join(profile,'agent'),work=path.join(profile,'work'),imports=path.join(profile,'agents','legacy')
  for(const d of [path.join(agent,'agents'),path.join(agent,'policy','capabilities','roles'),work,imports,path.join(profile,'instructions'),path.join(profile,'history'),path.join(profile,'context-mode'),path.join(profile,'memory'),path.join(profile,'studio'),path.join(profile,'migrations','legacy')])fs.mkdirSync(d,{recursive:true})
  const id='legacy-reader',plan='b'.repeat(64),roleFile=path.join(imports,id+'.md')
  fs.writeFileSync(roleFile,'---\nname: '+id+'\n---\nRead only.\n')
  const requests=['workspace.read','workspace.grep','workspace.find','workspace.list']
  const sourceHash='d'.repeat(64),payload={schemaVersion:1,planHash:plan,sourceHash,sourceMatches:1,roles:[{id,model:'openai/gpt-6-luna',thinking:'low',requests,status:'inactive'}],grants:[{role:id,capabilities:requests}]}
  const confirmationHash=createHash('sha256').update(JSON.stringify(payload)).digest('hex')
  fs.writeFileSync(path.join(imports,'manifest.json'),JSON.stringify({schemaVersion:1,planHash:plan,sourceHash,roles:[{id,sourceName:'Reader',model:'openai/gpt-6-luna',thinking:'low',requests,file:`agents/legacy/${id}.md`}]}))
  fs.writeFileSync(path.join(profile,'migrations','legacy','manifest.json'),JSON.stringify({planHash:plan,roles:[{id,model:'openai/gpt-6-luna',requests}]}))
  fs.writeFileSync(path.join(profile,'instructions',id+'.md'),'')
  fs.writeFileSync(path.join(imports,'permissions.json'),JSON.stringify({...payload,confirmationHash}))
  initLegacyRoles(agent,profile)
  fs.writeFileSync(path.join(work,'ok.txt'),'allowed contents')
  fs.writeFileSync(path.join(root,'outside.txt'),'outside contents')
  fs.writeFileSync(path.join(work,'large.txt'),'x'.repeat(32769))
  try{fs.linkSync(path.join(root,'outside.txt'),path.join(work,'hard.txt'))}catch{}
  try{fs.symlinkSync(path.join(root,'outside.txt'),path.join(work,'sym.txt'))}catch{}
  const bridgeUrl=pathToFileURL(path.resolve('engine/bridge.ts')).href
  const hook=registerHooks({resolve(specifier,context,nextResolve){if(specifier==='./swarm/src/task-graph/journal.ts'&&context.parentURL===bridgeUrl)return {url:'data:text/javascript,export function readJournal(){return null}',shortCircuit:true};return nextResolve(specifier,context)}})
  t.after(()=>hook.deregister())
  const saved={...process.env};t.after(()=>{for(const key of ['PI_CODING_AGENT_DIR','PI_SUBAGENT_AGENT','NEOPI_PROFILE_DIR','NEOPI_WORK','NEOPI_BRIDGE','NEOPI_MEMORY_SESSION','NEOPI_MEMORY_MODEL','NEOPI_STUDIO_PINS']){if(saved[key]===undefined)delete process.env[key];else process.env[key]=saved[key]}})
  Object.assign(process.env,{PI_CODING_AGENT_DIR:agent,PI_SUBAGENT_AGENT:id,NEOPI_PROFILE_DIR:profile,NEOPI_WORK:work,NEOPI_BRIDGE:path.resolve('engine/bridge.ts'),NEOPI_MEMORY_SESSION:'123e4567-e89b-42d3-a456-426614174000',NEOPI_MEMORY_MODEL:'test/provider-model',NEOPI_STUDIO_ROLES:JSON.stringify([id]),NEOPI_STUDIO_PINS:JSON.stringify({[id]:{model:'openai/gpt-6-luna',thinking:'low'}})})
  const {getEffectiveAgentDefinitions}=await import('../engine/swarm/src/agents/definitions.ts')
  const {resolveLaunchCapabilityBinding}=await import('../engine/swarm/src/launch/capability-binding.ts')
  const definition=getEffectiveAgentDefinitions(work).find(x=>x.name===id)
  assert.ok(definition,'Swarm must load the granted role definition')
  const binding=resolveLaunchCapabilityBinding(agent,id,definition)
  assert.ok(binding,'Swarm launch must carry the capability contract')
  assert.equal(binding.role,id)
  const swarmContract=JSON.parse(fs.readFileSync(path.join(agent,'policy','capabilities','roles',id+'.json'),'utf8'))
  assert.deepEqual(swarmContract.tools,['neopi_read','neopi_grep','neopi_find','neopi_ls'])
  const oldCwd=process.cwd();process.chdir(work);t.after(()=>process.chdir(oldCwd))
  const events=new Map();const registered=[];const pi={on(k,f){events.set(k,f)},registerTool(x){registered.push(x)},registerCommand(){},getActiveTools(){return []},setActiveTools(){}}
  const {default:neoPiBridge}=await import(bridgeUrl);neoPiBridge(pi)
  const tool=registered.find(x=>x.name==='neopi_read');assert.ok(tool,'read tool must be registered for granted role')
  await assert.rejects(()=>tool.execute('x',{path:'ok.txt'}),/Missing active dispatch/)
  events.get('session_start')()
  const response=await tool.execute('x',{path:'ok.txt'})
  assert.deepEqual(response.content,[{type:'text',text:'allowed contents'}])
  assert.equal(response.details.capability,'workspace.read')
  const grep=registered.find(x=>x.name==='neopi_grep'),find=registered.find(x=>x.name==='neopi_find'),ls=registered.find(x=>x.name==='neopi_ls')
  assert.ok(grep&&find&&ls,'explicitly granted local tools must register')
  const rows=async(tool,args)=>JSON.parse((await tool.execute('x',args)).content[0].text)
  assert.deepEqual(await rows(grep,{path:'ok.txt',query:'allowed'}),[{line:1,text:'allowed contents'}])
  assert.ok((await rows(find,{path:'.'})).includes('ok.txt'))
  assert.ok((await rows(ls,{path:'.'})).some(x=>x.name==='ok.txt'))
  for(const target of ['../outside.txt','hard.txt','sym.txt','large.txt']){
    if(target==='hard.txt'&&!fs.existsSync(path.join(work,target)))continue
    if(target==='sym.txt'&&!fs.existsSync(path.join(work,target)))continue
    await assert.rejects(()=>tool.execute('x',{path:target}))
  }
  const {listLeases,revokeLease}=await import('../engine/runtime/trust-lease.mjs')
  const [active]=listLeases(profile)
  revokeLease(profile,active.id)
  await assert.rejects(()=>tool.execute('x',{path:'ok.txt'}),/denied/)
  events.get('session_shutdown')()
  const other=registered;process.env.PI_SUBAGENT_AGENT='legacy-other';process.env.NEOPI_STUDIO_ROLES=JSON.stringify([id,'legacy-other']);fs.writeFileSync(path.join(agent,'agents','legacy-other.md'),'---\nname: legacy-other\n---\nNo tools.');fs.writeFileSync(path.join(profile,'instructions','legacy-other.md'),'')
  const empty=[];neoPiBridge({...pi,registerTool(x){empty.push(x)}});assert.equal(empty.some(x=>x.name==='neopi_read'),false)
  const changed={...payload,grants:[{role:id,capabilities:['workspace.read','context.search']}]}
  fs.writeFileSync(path.join(imports,'permissions.json'),JSON.stringify({...changed,confirmationHash}))
  assert.throws(()=>initLegacyRoles(agent,profile),/confirmation hash mismatch/)
  assert.equal(other.some(x=>x.name==='neopi_read'),true)
})
