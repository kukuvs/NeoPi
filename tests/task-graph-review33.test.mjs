import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { registerTeamTools } from '../engine/team-tools.mjs'

const deps = process.env.NEOPI_TEST_NODE_MODULES ?? resolve('.qa/deps/node_modules')
registerHooks({ resolve(name, context, next) {
  if (name.startsWith('.') || name.startsWith('node:')) return next(name, context)
  try { return next(name, context) } catch { return next(name, { ...context, parentURL: pathToFileURL(resolve(deps, '..', 'package.json')).href }) }
} })
const { packetEvents, observationReplay } = await import('../engine/swarm/src/task-graph/packet-actions.ts')
const { prepare, readJournal } = await import('../engine/swarm/src/task-graph/journal.ts')
const { registerTaskGraph } = await import('../engine/swarm/src/task-graph/extension.ts')
const packet = { id:'root', title:'Root', description:'Review', goal:'Check', scope:'Local', constraints:[], inputs:[],
  outputs:[{id:'out',text:'Output'}], criteria:[{id:'check',text:'Check'}] }
const proofs = [
  { evidence:'proof', kind:'criterion', target:'check', status:'pass', ref:'observed paragraph' },
  { evidence:'proof', kind:'result', target:'out', status:'pass', ref:'observed paragraph' },
]
function fixture() {
  let state = readJournal([])
  const append = event => { state = prepare(state, event, []).next }
  for (const event of packetEvents(state, {action:'open', objective:'demo', expectedRevision:0, packet}, [], 'session')) append(event)
  const review = () => ({ action:'review', objective:'demo', expectedRevision:state.revision, id:'root',
    taskRevision:state.graph.tasks[0].revision, artifact:'observed result', reason:'Checked the result.', proofs })
  return { get state() { return state }, append, review }
}

test('grouped review allocates distinct stable IDs and replays without new events', () => {
  const f = fixture()
  const original = f.review()
  const events = packetEvents(f.state, original, [], 'session')
  assert.deepEqual(events.map(e=>e.action), ['update','evidence','evidence','accept'])
  assert.notEqual(events[1].evidence, events[2].evidence)
  assert.deepEqual(events, packetEvents(f.state, f.review(), [], 'session'))
  for (const event of events) f.append(event)
  assert.deepEqual(packetEvents(f.state, f.review(), [], 'session'), [])
  assert.deepEqual(packetEvents(f.state, original, [], 'session'), [])
  assert.throws(()=>packetEvents(f.state, {...f.review(), artifact:'different result'}, [], 'session'), /artifact differs/)
  assert.throws(()=>packetEvents(f.state, {...f.review(), proofs:[{...proofs[0],ref:'different'}]}, [], 'session'), /passing observation/)
})

test('bound artifacts reuse passing evidence and require distinct replacement observations', () => {
  const f = fixture()
  f.append({action:'update', objective:'demo', expectedRevision:f.state.revision, id:'root', artifact:'observed result', reason:'Bind'})
  const base = {action:'evidence', objective:'demo', expectedRevision:f.state.revision, id:'root', taskRevision:2, artifact:'observed result'}
  f.append({...base, ...proofs[0]})
  f.append({...base, expectedRevision:f.state.revision, evidence:'pending', kind:'result', target:'out', status:'pending', ref:'old observation'})
  const events = packetEvents(f.state, f.review(), [], 'session')
  assert.deepEqual(events.map(e=>e.action), ['evidence','accept'])
  assert.equal(events[0].supersedes, 'pending')
  assert.equal(events[1].evidence[0], 'proof')
  assert.throws(()=>packetEvents(f.state, {...f.review(), proofs:[proofs[0],proofs[0]]}, [], 'session'), /Duplicate review target/)
})

test('only an exact current observation or acceptance is recognized as a replay', () => {
  const f = fixture()
  const events = packetEvents(f.state, f.review(), [], 'session')
  for (const event of events) f.append(event)
  const evidence = events[1], accept = events.at(-1)
  assert.equal(observationReplay(f.state, evidence), true)
  assert.equal(observationReplay(f.state, {...evidence, ref:'different'}), false)
  assert.equal(observationReplay(f.state, {...evidence, taskRevision:1}), false)
  assert.equal(observationReplay(f.state, accept), true)
  assert.equal(observationReplay(f.state, {...accept, evidence:[accept.evidence[0]]}), false)
})

test('team review creates deterministic IDs for explicitly supplied observations', async () => {
  const tools = new Map(), calls = []
  registerTeamTools({registerTool:t=>tools.set(t.name,t)}, async (_call,{request})=>{
    calls.push(request); return {details:{revision:7}}
  })
  const args = {objective:'demo', id:'root', taskRevision:2, artifact:'observed result', reason:'Checked',
    proofs:[{kind:'criterion',target:'check',ref:'paragraph'}]}
  const run = ()=>tools.get('team_review').execute('call',args,null,null,{})
  await run(); await run()
  assert.deepEqual(calls[1],calls[3])
  assert.equal(calls[1].proofs[0].status,'pass')
  assert.match(calls[1].proofs[0].evidence,/^e-[a-f0-9]{24}$/)
})

test('live handler refreshes only matching observations and returns bounded validation hints', async () => {
  const entries = [], tools = new Map(), handlers = new Map()
  const ctx = {mode:'rpc',cwd:process.cwd(),signal:new AbortController().signal,hasUI:false,isIdle:()=>true,
    hasPendingMessages:()=>false,ui:{notify:()=>{}},sessionManager:{getSessionId:()=> 'synthetic',getBranch:()=>entries,
      getSessionFile:()=>'/synthetic/session',getHeader:()=>({}),getEntries:()=>entries}}
  const pi = {on:(name,fn)=>handlers.set(name,fn),registerTool:t=>tools.set(t.name,t),registerCommand:()=>{},
    registerEntryRenderer:()=>{},appendEntry:(customType,data)=>entries.push({type:'custom',customType,data,id:`e${entries.length+1}`}),
    sendMessage:()=>{},events:{emit:()=>{}}}
  registerTaskGraph(pi,{active:()=>0,outstanding:()=>0,environment:{}})
  handlers.get('session_start')({reason:'startup'},ctx)
  let call = 0
  const run = async request => {
    const id = `call-${++call}`
    entries.push({type:'message',id:`assistant-${call}`,message:{role:'assistant',stopReason:'toolUse',
      content:[{type:'toolCall',id,name:'task_graph',arguments:{request}}]}})
    return tools.get('task_graph').execute(id,{request},undefined,undefined,ctx)
  }
  const ok = async request => { const r = await run(request); assert.ok(!r.isError,JSON.stringify(r.details)); return r }
  await ok({action:'open',objective:'demo',expectedRevision:0,packet})
  await ok({action:'update',objective:'demo',expectedRevision:1,id:'root',artifact:'observed result',reason:'Bind'})
  const e = {action:'evidence',objective:'demo',expectedRevision:1,id:'root',taskRevision:2,artifact:'observed result'}
  await ok({...e,...proofs[0]})
  await ok({...e,...proofs[1],evidence:'result-proof'})
  const rev = readJournal(entries).revision
  assert.equal((await ok({...e,...proofs[0]})).details.replay,true)
  assert.equal(readJournal(entries).revision,rev)
  assert.equal((await run({...e,...proofs[0],taskRevision:1})).isError,true)
  const invalid = await run({action:'review',objective:'demo',expectedRevision:rev,id:'root'})
  assert.match(invalid.details.error,/Check fields:.*taskRevision.*artifact.*reason.*proofs/)
  const refused = await run({action:'finish',objective:'demo',expectedRevision:rev,outcome:'BLOCKED',summary:'No blocker supplied.'})
  assert.equal(refused.isError,true)
  assert.match(refused.details.error,/Non-success requires unresolved work and a typed blocker/)
  assert.equal(refused.details.settlement.authoritative,true)
  assert.equal(refused.details.settlement.active,0)
  assert.equal(refused.details.settlement.outstanding,0)
  assert.deepEqual(refused.details.settlement.unresolved,[])
  assert.equal(readJournal(entries).revision,rev)
})
