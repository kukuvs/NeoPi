import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import path from 'node:path'
import {pathToFileURL} from 'node:url'

// The source checkout keeps runtime dependencies in installed .qa releases.
// Test runners can point at any compatible local release without changing source.
const dependencyRoot=process.env.NEOPI_TEST_NODE_MODULES
if(dependencyRoot){
 registerHooks({resolve(specifier,context,nextResolve){
  try{return nextResolve(specifier,context)}catch(error){
   if(!specifier.startsWith('.')&&!specifier.startsWith('node:'))return nextResolve(specifier,{...context,parentURL:pathToFileURL(path.join(dependencyRoot,'..','__neopi_test__.mjs')).href})
   throw error
  }
 }})
}
const sourceRoot=process.env.NEOPI_SWARM_SOURCE
const sourceFile=name=>sourceRoot?pathToFileURL(path.join(sourceRoot,name)).href:`../engine/swarm/src/task-graph/${name}`
const {classifyUserControl}=await import(sourceFile('owner-command.ts'))
let registerTaskGraph,readJournal,integrationSkip=false
try{({registerTaskGraph}=await import(sourceFile('extension.ts')));({readJournal}=await import(sourceFile('journal.ts')))}
catch(error){if(error.code==='ERR_MODULE_NOT_FOUND'&&String(error.message).includes('typebox'))integrationSkip='Install package dependencies to run the handler integration cases.';else throw error}

function harness(){
 const handlers=new Map(),tools=new Map(),entries=[]
 let idle=true,pending=false,sessionId='session-test',branch=entries
 const ctx={mode:'rpc',cwd:process.cwd(),signal:new AbortController().signal,hasUI:false,isIdle:()=>idle,hasPendingMessages:()=>pending,ui:{notify:()=>{}},
  sessionManager:{getSessionId:()=>sessionId,getBranch:()=>branch,getSessionFile:()=>'/synthetic/session',getHeader:()=>({}),getEntries:()=>branch}}
 const pi={on:(name,fn)=>{const list=handlers.get(name)??[];list.push(fn);handlers.set(name,list)},
  registerTool:x=>tools.set(x.name,x),registerCommand:()=>{},registerEntryRenderer:()=>{},appendEntry:(customType,data)=>entries.push({type:'custom',customType,data,id:`e${entries.length+1}`}),
  sendMessage:()=>{},events:{emit:()=>{}}}
 registerTaskGraph(pi,{active:()=>0,outstanding:()=>0,environment:{}})
 const fire=(name,event={})=>{let result;for(const fn of handlers.get(name)??[])result=fn(event,ctx)??result;return result}
 fire('session_start',{reason:'startup'})
 return {fire,entries,ctx,tool:tools.get('task_graph'),currentEntries:()=>branch,setIdle:value=>{idle=value},setPending:value=>{pending=value},setSessionId:value=>{sessionId=value},setBranch:value=>{branch=value}}
}

const packet={id:'root',title:'Synthetic objective',description:'Local regression fixture',goal:'Preserve task graph state',scope:'No external work',constraints:[],inputs:[],outputs:[{id:'out',text:'State remains intact'}],criteria:[{id:'c1',text:'Pause and resume are journaled'}]}
async function openGraph(h){
 const request={action:'open',objective:'pause-test',expectedRevision:0,packet}
 h.currentEntries().push({type:'message',id:'assistant-open',message:{role:'assistant',content:[{type:'toolCall',id:'call',name:'task_graph',arguments:{request}}],stopReason:'toolUse'}})
 const out=await h.tool.execute('call',{request},undefined,undefined,h.ctx)
 assert.equal(out.isError,undefined,JSON.stringify(out.details))
 return readJournal(h.currentEntries())
}

test('natural pause and resume update the live graph through the registered input handler',{skip:integrationSkip},async()=>{
 const h=harness();let state=await openGraph(h);assert.equal(state.graph.paused,false)
 const paused=h.fire('input',{source:'interactive',text:'стоп',images:[]})
 assert.deepEqual(paused,{action:'handled'})
 state=readJournal(h.entries)
 assert.equal(state.graph.paused,true);assert.equal(state.revision,2)
 const resumed=h.fire('input',{source:'interactive',text:'продолжай',images:[]})
 assert.deepEqual(resumed,{action:'continue'})
 state=readJournal(h.entries)
 assert.equal(state.graph.paused,false);assert.equal(state.revision,3)
})

test('classifier phrases are standalone, interactive text only; false positives do not mutate journal',{skip:integrationSkip},()=>{
 const h=harness()
 const phrases=['стоп погоди остановись на сек','так теперь продолжай','остановись','продолжай']
 for(const text of phrases){const before=h.entries.length;h.fire('input',{source:'interactive',text,images:[]});assert.equal(h.entries.length,before)}
 const state=readJournal(h.entries);assert.equal(state.revision,0)
 for(const event of [
  {source:'interactive',text:'не останавливайся',images:[]},
  {source:'interactive',text:'он сказал «остановись»',images:[]},
  {source:'interactive',text:'остановись и покажи код',images:[]},
  {source:'interactive',text:'стоп',images:[{type:'image'}]},
  {source:'extension',text:'стоп',images:[]},
 ]){const before=h.entries.length;h.fire('input',event);assert.equal(h.entries.length,before)}
})

test('all requested natural phrases work and duplicate pause or resume is idempotent',{skip:integrationSkip},async()=>{
 const h=harness();let state=await openGraph(h)
 for(const text of ['стоп погоди остановись на сек','остановись','погоди']){
  const result=h.fire('input',{source:'interactive',text,images:[]})
  assert.deepEqual(result,{action:'handled'});state=readJournal(h.entries);assert.equal(state.graph.paused,true)
 }
 const pausedRevision=state.revision
 h.fire('input',{source:'interactive',text:'остановись',images:[]})
 state=readJournal(h.entries);assert.equal(state.revision,pausedRevision)
 for(const text of ['так теперь продолжай','продолжай']){
  const result=h.fire('input',{source:'interactive',text,images:[]})
  assert.deepEqual(result,{action:'continue'});state=readJournal(h.entries);assert.equal(state.graph.paused,false)
 }
 const resumedRevision=state.revision
 h.fire('input',{source:'interactive',text:'продолжай',images:[]})
 state=readJournal(h.entries);assert.equal(state.revision,resumedRevision)
})

test('resume continues only a user-requested BLOCKED graph across session restore',{skip:integrationSkip},async()=>{
 const h=harness()
 h.entries.push({type:'message',id:'user-stop',message:{role:'user',content:'Пользователь попросил приостановить работу.'}})
 await openGraph(h)
 const request={action:'finish',objective:'pause-test',expectedRevision:1,outcome:'BLOCKED',
  summary:'Работа остановлена по просьбе пользователя; незавершённые задачи сохранены.',
  blocker:{kind:'user_input',ref:'user-stop',reason:'Пользователь попросил приостановить работу.',nextInput:'Явная команда продолжить работу над картой.'}}
 h.entries.push({type:'message',id:'assistant-block',message:{role:'assistant',content:[{type:'toolCall',id:'finish-call',name:'task_graph',arguments:{request}}],stopReason:'toolUse'}})
 const out=await h.tool.execute('finish-call',{request},undefined,undefined,h.ctx)
 assert.equal(out.isError,undefined,JSON.stringify(out.details))
 h.fire('session_start',{reason:'startup'})
 let state=readJournal(h.entries);assert.equal(state.graph.finish.outcome,'BLOCKED')
 assert.deepEqual(h.fire('input',{source:'interactive',text:'так теперь продолжай',images:[]}),{action:'continue'})
 state=readJournal(h.entries);assert.equal(state.graph.finish,undefined);assert.equal(state.graph.paused,false)
})

test('natural resume does not reopen an unrelated BLOCKED graph',{skip:integrationSkip},async()=>{
 const h=harness();h.entries.push({type:'message',id:'user-block',message:{role:'user',content:'Request for credentials.'}})
 await openGraph(h)
 const request={action:'finish',objective:'pause-test',expectedRevision:1,outcome:'BLOCKED',summary:'Пользователь попросил приостановить работу.',
  blocker:{kind:'authority',ref:'user-block',reason:'Permission has not been granted.',nextInput:'Owner must grant access.'}}
 h.entries.push({type:'message',id:'assistant-block',message:{role:'assistant',content:[{type:'toolCall',id:'finish-other',name:'task_graph',arguments:{request}}],stopReason:'toolUse'}})
 const out=await h.tool.execute('finish-other',{request},undefined,undefined,h.ctx)
 assert.equal(out.isError,undefined,JSON.stringify(out.details));h.fire('session_start',{reason:'startup'})
 assert.deepEqual(h.fire('input',{source:'interactive',text:'так теперь продолжай',images:[]}),{action:'continue'})
 const state=readJournal(h.entries);assert.equal(state.graph.finish.outcome,'BLOCKED');assert.equal(state.revision,2)
})

test('pure classifier rejects negation, quotations, technical requests, and non-interactive sources',()=>{
 for(const text of ['не останавливайся','он сказал «остановись»','остановись и покажи код'])
  assert.equal(classifyUserControl({source:'interactive',text}),undefined)
 assert.equal(classifyUserControl({source:'extension',text:'стоп'}),undefined)
 assert.equal(classifyUserControl({source:'interactive',text:'так теперь продолжай'}),'resume')
})

test('busy stop is applied after the turn settles, and resume cancels a pending stop', {skip:integrationSkip},async()=>{
 const h=harness();await openGraph(h);h.setIdle(false);h.setPending(true)
 assert.deepEqual(h.fire('input',{source:'interactive',text:'стоп',streamingBehavior:'steer',images:[]}),{action:'continue'})
 assert.equal(readJournal(h.currentEntries()).graph.paused,false)
 assert.deepEqual(h.fire('input',{source:'interactive',text:'так теперь продолжай',images:[]}),{action:'continue'})
 h.setPending(false);h.setIdle(true);h.fire('agent_settled',{aborted:false})
 const state=readJournal(h.currentEntries());assert.equal(state.graph.paused,false)
})

test('busy stop settles only on its original session and objective', {skip:integrationSkip},async()=>{
 const h=harness();await openGraph(h);h.setIdle(false)
 assert.deepEqual(h.fire('input',{source:'interactive',text:'стоп',streamingBehavior:'steer',images:[]}),{action:'continue'})
 const other=harness();await openGraph(other)
 h.setBranch(other.currentEntries());h.setIdle(true);h.fire('agent_settled',{aborted:false})
 assert.equal(readJournal(h.currentEntries()).graph.paused,false)

 const h2=harness();await openGraph(h2);h2.setIdle(false)
 assert.deepEqual(h2.fire('input',{source:'interactive',text:'стоп',streamingBehavior:'steer',images:[]}),{action:'continue'})
 h2.setSessionId('different-session');h2.fire('session_start',{reason:'startup'});h2.setIdle(true);h2.fire('agent_settled',{aborted:false})
 assert.equal(readJournal(h2.currentEntries()).graph.paused,false)
})

test('raw enqueue rejects native-invalid owner handles before touching the journal',{skip:integrationSkip},async()=>{
 const h=harness(), state=await openGraph(h)
 const request={action:'enqueue',objective:'pause-test',expectedRevision:state.revision,id:'root',taskRevision:1,
  attempt:'run-root',owner:'worker',role:'reader',title:'Read text',prompt:'Read supplied text',
  annotation:{id:'root',complexity:'T1',textOnly:true,workUnits:[{id:'unit',dependsOn:[]}]},review:'Independent text review.'}
 const before=readJournal(h.entries).digest
 for(const owner of ['worker','a-b-c-d-e','bad--name','Bad Name','under_score','x'.repeat(33),undefined]){
  const out=await h.tool.execute('call',{request:{...request,owner}},undefined,undefined,h.ctx)
  assert.equal(out.isError,true)
  assert.match(out.details.error,/unique lower-kebab handle of 2-4 segments/)
  assert.match(out.details.error,/role ID unchanged/)
  assert.equal(readJournal(h.entries).digest,before)
 }
 const valid=await h.tool.execute('call',{request:{...request,owner:'text-reader'}},undefined,undefined,h.ctx)
 assert.doesNotMatch(valid.details.error??'',/Invalid enqueue owner/)
})
