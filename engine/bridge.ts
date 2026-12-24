import {getOnce,writeOnce} from './runtime/once.mjs'
import {checkScript} from './runtime/check-script.mjs'
import {taskAuthority} from './runtime/task-authority.mjs'
import {connectorToolName} from './runtime/connectors.mjs'
import {compact} from './core/resolve.mjs'
import {roleRoot} from './runtime/generated.mjs'
import {contract,instruction} from './runtime/verification.mjs'
import {reviewer} from './runtime/reviewer.mjs'
import {readJournal} from './swarm/src/task-graph/journal.ts'
import {join} from 'node:path'
import {readFileSync} from 'node:fs'
import {registerStudio,instructions} from './runtime/studio.mjs'
import {effectivePackage,loadContext} from './runtime/packages.mjs'
import {legacyRoleAccess} from './runtime/import-grants.mjs'
import {registerExecution} from './runtime/execution.mjs'
import {persistentAccess} from './runtime/persistent.mjs'
import {installMemory} from './runtime/memory-engine.mjs'
import {profileInstructions,profileRoot} from './profile.mjs'
import {memoryBinding} from './memory-binding.mjs'
import {assertOutboundAllowed,coordinatorBody} from './outbound.mjs'
import {registerCapabilities,createConnectorEngine,registerConnectorTools} from './capabilities.mjs'
import {compose,canDelegate,readRules,policyInventory} from './core/prompt.mjs'
import {registerPolicies} from './extensions/neopi-policy.ts'
import {withSessionInstructions,bindInstructions} from './outbound.mjs'
import {existsSync} from 'node:fs'

export default function neoPiBridge(pi:any){
  const agentDir=process.env.PI_CODING_AGENT_DIR!
  const role=process.env.PI_SUBAGENT_AGENT||'coordinator'
  if(!/^[a-z][a-z0-9-]*$/.test(role))throw Error('Invalid Studio role')
  const lead=role==='coordinator'
  let lastPolicyView:any
  if(lead){registerStudio(pi,agentDir);registerPolicies(pi,()=>lastPolicyView)}
  const coordinatorTools=['neopi_policy','neopi_capability_lens','neopi_capability_preflight','neopi_todo','neopi_doc_text_inspect','agent_catalog','task_graph','team_execute','team_status','team_review','team_finish','team_create','neopi_studio','subagent_kill','pi_admin','neopi_packages']
  let connectorTools:string[]=[]
  const targets=new Map<string,string>()
  let authority:any
  const guarded=lead?pi:{registerTool(tool:any){
    pi.registerTool({...tool,async execute(...args:any[]){
      authority.guard(tool.name,args[1])
      return tool.execute(...args)
    }})
  }}
  const operationTypes=new Map<string,string>()
  if(lead)pi.on('session_start',()=>{
    pi.setActiveTools(pi.getActiveTools().filter((name:string)=>coordinatorTools.includes(name)||connectorTools.includes(name)))
  })
  if(lead && process.env.NEOPI_SMOKE==='1')pi.on('session_start',()=>{
    process.stderr.write('NEOPI_ACTIVE '+JSON.stringify(pi.getActiveTools())+'\n')
  })
  const leadText=coordinatorBody(profileRoot())
  const body=lead?leadText:role.startsWith('user-')&&!effectivePackage(profileRoot(),role)?instructions(agentDir,role):
    readFileSync(join(roleRoot(agentDir),'agents',role+'.md'),'utf8').match(/^---\s*\r?\n[\s\S]*?\r?\n---\s*(?:\r?\n|$)([\s\S]*)$/)?.[1]?.trim()
  if(!body)throw Error('Missing role binding')
  const personal=profileInstructions(profileRoot(),role).trim()
  let packageTools:string[]=[]
  if(!lead){
    const file=join(roleRoot(agentDir),'policy','capabilities','roles',role+'.json')
    if(existsSync(file)){const contract=JSON.parse(readFileSync(file,'utf8'));packageTools=Array.isArray(contract.tools)?contract.tools:[]}
  }
  const workspace=process.env.NEOPI_WORK
  const executionTools=workspace&&workspace===process.env.NEOPI_LAUNCH_CWD&&workspace===process.cwd()&&!process.env.NEOPI_ONCE_TOKEN&&!process.env.NEOPI_READER_FILE
    ?registerExecution(guarded,{profile:profileRoot(),workspace,role}):[]
  if(lead)coordinatorTools.push(...executionTools)
  const onceBinding={profile:profileRoot(),role,root:workspace}
  const onceSlot=!lead&&process.env.NEOPI_ONCE_TOKEN?getOnce(onceBinding):null
  const persistent=!lead&&!process.env.NEOPI_ONCE_TOKEN&&!process.env.NEOPI_READER_FILE&&workspace&&workspace===process.env.NEOPI_LAUNCH_CWD&&workspace===process.cwd()
    ?persistentAccess(profileRoot(),workspace,role):null
  const persistentMap:Record<string,string>={read:'workspace.read',grep:'workspace.grep',ls:'workspace.list',find:'workspace.find',write:'workspace.write',edit:'workspace.edit'}
  const persistentCaps=(persistent?.tools??[]).map((name:string)=>persistentMap[name]).filter(Boolean)
  const persistentNames:Record<string,string>={'workspace.read':'neopi_read','workspace.grep':'neopi_grep','workspace.list':'neopi_ls','workspace.find':'neopi_find','workspace.write':'neopi_write','workspace.edit':'neopi_edit'}
  const effectiveTools=[...new Set([...packageTools,...executionTools,...persistentCaps.map((id:string)=>persistentNames[id])])]
    .filter(name=>!onceSlot||name!=='neopi_edit')
  if(role==='reader'&&process.env.NEOPI_READER_FILE){
    const definition=JSON.parse(readFileSync(join(roleRoot(agentDir),'policy','capabilities','roles','reader.json'),'utf8'))
    if(!definition.tools.includes('neopi_read'))throw Error('Missing reader capability')
    registerCapabilities(guarded,{role,workRoot:process.env.NEOPI_WORK,requested:['workspace.read'],installed:['workspace.read'],policy:['workspace.read'],approved:['workspace.read'],assignedPaths:[process.env.NEOPI_READER_FILE]})
  }
  const capabilityMap:Record<string,string>={neopi_read:'workspace.read',neopi_grep:'workspace.grep',neopi_find:'workspace.find',neopi_ls:'workspace.list',neopi_write:'workspace.write',neopi_edit:'workspace.edit',neopi_code_search:'code.search',neopi_git_read:'git.read',neopi_role_memory:'memory.role.read',ctx_search:'context.search'}
  const capIds=[...new Set((role==='reader'&&process.env.NEOPI_READER_FILE?effectiveTools.filter(x=>x!=='neopi_read'):effectiveTools).map(x=>capabilityMap[x]).filter(Boolean))]
  if(capIds.length){
    const accessFile=join(roleRoot(agentDir),'access-'+role+'.json')
    const access=existsSync(accessFile)?JSON.parse(readFileSync(accessFile,'utf8')):legacyRoleAccess(agentDir,role)
    const assigned=access.paths
    const binding=onceBinding
    const slot=onceSlot&&capIds.includes('workspace.write')?onceSlot:null
    const test=slot?.path?.endsWith('.test.mjs')
    const once=slot?{
      path:slot.path,only:true,
      description:' Include the returned sha256, verified byte count and a concise copy of the generated code in your result for independent review. Single assigned new file '+slot.path+(test?' must define synchronous test() returning true in isolated QuickJS, no imports, exports or host APIs.':''),
      async run({path,content}:any){
        if(test)await checkScript(content)
        authority.validate()
        return {...writeOnce({...binding,path,content}),...(test?{isolatedTest:true}:{})}
      }
    }:undefined
    const extra=once?['workspace.write']:[]
    const installed=['workspace.read','workspace.grep','workspace.find','workspace.list','workspace.write','workspace.edit','code.search','git.read','memory.role.read']
    registerCapabilities(guarded,{role,workRoot:process.env.NEOPI_WORK,memoryDir:join(profileRoot(),'memory'),session:process.env.NEOPI_MEMORY_SESSION,requested:[...access.requests,...extra,...persistentCaps],installed,policy:capIds,approved:[...access.capabilities,...extra,...persistentCaps],assignedPaths:assigned,once,persistent:persistentCaps})
  }
  const connectorPolicyFile=join(profileRoot(),'connectors-policy.json')
  if(existsSync(connectorPolicyFile)){
    const connectorPolicy=JSON.parse(readFileSync(connectorPolicyFile,'utf8'))
    if(connectorPolicy?.schemaVersion!==1||!Array.isArray(connectorPolicy.grants))throw Error('Invalid local connector policy')
    const connectorEngine=createConnectorEngine({role,grants:connectorPolicy.grants,policyFile:connectorPolicyFile})
    connectorTools=registerConnectorTools(guarded,connectorEngine)
    for(const entry of connectorEngine.list()){
      const name=connectorToolName(entry.operationHash)
      operationTypes.set(name,entry.connector)
      targets.set(name,entry.id)
    }
  }
  if(!lead){
    authority=taskAuthority({profile:profileRoot(),scope:process.env.NEOPI_WORK,role,tools:effectiveTools,baseTools:packageTools,connectors:targets,taskName:process.env.PI_SUBAGENT_NAME,readerFile:process.env.NEOPI_READER_FILE})
    pi.on('session_shutdown',()=>authority.end())
    process.once('exit',()=>{try{authority.end()}catch{}})
  }
  const addition=personal?'\n[Personal instructions within role policy]\n'+personal:''
  installMemory(pi,memoryBinding())
  let current=contract(''),previous='',lastTool='',lastOperation='',delegate=true
  const presented=new Set<string>()
  let context:any, sessionInstructions=""
  let bound=bindInstructions(profileRoot(),role,body+addition)
  pi.on('session_start',()=>{authority?.begin();previous='';lastTool='';lastOperation='';sessionInstructions=''})

  pi.on('input',(e:any)=>{if(lead&&e.source!=='extension')current=contract(e.text);return {action:'continue'}})
  pi.on('before_agent_start',(e:any)=>{
    const profile=profileRoot()
    const follow=/^(?:продолж|дальше|теперь|тогда|там |ещ[её]|повтор|continue|then |now |resume|retry)/iu.test(e.prompt.trim())
    const pkg=effectivePackage(profile,role)
    const extra=pkg?loadContext(pkg,profile,e.prompt).slice(pkg.instructions.length):''
    context={profile,role,body:body+extra,personal,cwd:process.cwd(),prompt:e.prompt,previous:follow?previous:''}
    const compiled=compose({...context,tool:follow?lastTool:'',args:follow?{operation:lastOperation}:{}})
    if(lead)lastPolicyView=policyInventory(compiled.diagnostics)
    presented.clear()
    for(const entry of compiled.diagnostics.selected)presented.add(entry.source)
    for(const name of compiled.diagnostics.scopes)if(compiled.diagnostics.procedures)presented.add('core:'+name)
    delegate=canDelegate({profile,prompt:e.prompt})
    previous=((follow?previous+' ':'')+e.prompt).slice(-3200)
    lastTool='';lastOperation=''
    bound=bindInstructions(profile,role,body+addition)
    sessionInstructions='[NEOPI_STUDIO]\n'+compiled.text+'\n'+instruction(lead?current:contract(e.prompt),lead,false)
    if(lead&&delegate)sessionInstructions+='\nFor Swarm, agent_catalog recommend_batch performs search and detail together. Use a single batch with limit 2 and requiredTools (neopi_read for file work, requiredAnyTools [["neopi_ls","neopi_find"]] for discovery). For each independent check choose a different qualified route when possible. Pass only relative file names. Use team_execute once with concise nonduplicated prompts. End the turn while workers run. After all automatic results, inspect task_graph receipts once, team_review each verified child AND the root objective (id=objective, criterion completion, result decision) using observed proofs, then team_finish with the complete answer. Independently resolve minor mistakes in worker drafts before review. Verify the corrected artifact yourself against the actual user requirements, including any explicitly allowed fallback. Cite your checks, distinguish reasoning from execution and never claim an unperformed test.'
    if(executionTools.length)sessionInstructions+='\nUse neopi_exec only for authorized checks. If js-test is available and the task requests JS tests, run it yourself on the saved files before acceptance, including after corrections. Pass path (source) and testPath (synchronous test() returning true). Isolated QuickJS uses no shell or Node APIs. A failed check is not a pass. Inspect the expected values against the specification before requesting corrections. Reuse verified results for unchanged inputs.'
    if(persistentCaps.some((k:string)=>k==='workspace.write'||k==='workspace.edit'))sessionInstructions+='\nOnly for assigned code changes use the managed neopi_write for new sources and neopi_read then neopi_edit for an existing source. No direct filesystem writes. Report the verified path and digest. Never change files on a review-only task.'
    return {systemPrompt:e.systemPrompt+'\n'+sessionInstructions}
  })
  const outboundGuard=(e:any,ctx:any)=>{
    if(bound!==bindInstructions(profileRoot(),role,body+addition))throw Error('Policy changed. Review /permissions before continuing.')
    authority?.validate()
    const payload=withSessionInstructions(e.payload,sessionInstructions)
    return assertOutboundAllowed(payload,{profile:profileRoot(),role,instructions:bound,provider:ctx.model?.provider,model:ctx.model?.id})
  }
  ;(outboundGuard as any)[Symbol.for('neopi.outbound.guard.v1')]=true
  pi.on('before_provider_request',outboundGuard)
  pi.on('tool_call',(e:any,ctx:any)=>{
    if(!lead){
      try{
        if(['ctx_execute','ctx_search'].includes(e.toolName))authority.guard(e.toolName,e.input)
        else authority.validate()
      }catch{return {block:true,reason:'Dispatch authorization denied or expired. Check /trust.'}}
    }
    const q=e.input.request??e.input
    lastTool=e.toolName
    lastOperation=operationTypes.get(e.toolName)??String(q.action??q.operation??e.toolName).slice(0,100)
    if(context){
      if(bindInstructions(profileRoot(),role,body+addition)!==bound)return {block:true,reason:'Policy changed. Review permissions before continuing.'}
      const applied=compose({...context,tool:lastTool,args:{operation:lastOperation}})
      const additions=applied.diagnostics.selected.filter((s:any)=>/^(role|project|global):/.test(s.source)&&!presented.has(s.source))
      if(operationTypes.has(e.toolName)){
        const missing=applied.diagnostics.scopes.filter((name:string)=>!presented.has('core:'+name))
        if(missing.length){
          for(const name of missing)presented.add('core:'+name)
          return {block:true,reason:'Review these operation constraints before proceeding. No action was performed. '+compact(missing)}
        }
      }
      if(additions.length){
        // No side effect before the model sees the newly applicable operation rules.
        for(const row of additions)presented.add(row.source)
        const rules=readRules(profileRoot()).rules.filter((r:any)=>additions.some((s:any)=>s.id===r.id))
        return {block:true,reason:'Operation deferred. Review the applicable owner rules before deciding whether to retry. '+JSON.stringify(rules.map((r:any)=>r.text))}
      }
    }
    if(lead&&!delegate&&['team_execute','task_graph'].includes(e.toolName))return {block:true,reason:'Delegation disabled for this request or work mode.'}
    if(lead&&current.level==='V3'&&(e.toolName==='team_finish'||e.toolName==='task_graph'&&q.action==='finish')&&q.outcome==='SUCCESS'){
      const branch=ctx.sessionManager.getBranch(),s=readJournal(branch)
      if(!current.checks||s.corrupt||!reviewer(s.graph,[],branch))return {block:true,reason:'Independent review not attested'}
    }
    if(lead&&coordinatorTools.includes(e.toolName))return
    if(role==='reader'&&e.toolName==='neopi_read'&&process.env.NEOPI_READER_FILE&&e.input.path===process.env.NEOPI_READER_FILE)return
    if(!lead&&role==='mini-analyst'&&['ctx_execute','ctx_search'].includes(e.toolName))return
    if(!lead&&effectiveTools.includes(e.toolName)&&!(role==='reader'&&process.env.NEOPI_READER_FILE&&e.toolName==='neopi_read'))return
    if(connectorTools.includes(e.toolName))return
    return {block:true,reason:'Outside the NeoPi Studio capability set.'}
  })
}
