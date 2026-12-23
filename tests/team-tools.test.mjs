import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { registerTeamTools } from '../engine/team-tools.mjs'
import { approveRole } from '../engine/extensions/neopi-welcome.ts'
import { preferReady } from '../engine/swarm/src/agents/ranking.mjs'
import { readiness } from '../engine/runtime/readiness.mjs'
import { resolveOutboundInstructions, instructionHash } from '../engine/outbound.mjs'

test('prefer a relevant approved local route without adding tools or privileges',()=>{
  const row=(name,score,change={})=>({score,entry:{name,tools:['neopi_ls'],lens:{readOnly:true,writeScope:'none'},authority:{shell:'none'},mcp:{servers:[]},...change}})
  const best=row('blocked',10), ready=row('ready',8)
  const access=name=>name==='blocked'?'no_consent':'consent_bound'
  assert.equal(preferReady([best,ready],access),ready)
  for(const other of [row('weak',1),row('shell',10,{authority:{shell:'contractual'}}),row('write',10,{lens:{readOnly:false}}),row('extra',10,{tools:['neopi_ls','neopi_read']}),row('remote',9,{mcp:{servers:['server']}})]){
    assert.equal(preferReady([best,other],access),best)
  }
  assert.equal(preferReady([best,ready],()=> 'no_consent'),best)
})

function authorizeReader(t) {
  const root = fs.mkdtempSync(join(os.tmpdir(), 'neopi-team-consent-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.mkdirSync(join(root, 'agent', 'agents'), { recursive: true })
  fs.mkdirSync(join(root, 'instructions'), { recursive: true })
  fs.writeFileSync(join(root, 'instructions', 'reader.md'), '')
  fs.writeFileSync(join(root, 'assignments.json'), JSON.stringify({ roles: { reader: { model: 'openai/test-model' } } }))
  fs.writeFileSync(join(root, 'agent', 'agents', 'reader.md'), '---\nname: reader\n---\nRead supplied evidence.\n')
  const instructions = resolveOutboundInstructions(root, 'reader')
  fs.writeFileSync(join(root, 'outbound-policy.json'), JSON.stringify({ schema: 1, roles: { reader: { allow: true, instructionHash: instructionHash(instructions), provider: 'openai', model: 'test-model' } } }))
  const previous = process.env.NEOPI_PROFILE_DIR
  process.env.NEOPI_PROFILE_DIR = root
  t.after(() => previous === undefined ? delete process.env.NEOPI_PROFILE_DIR : process.env.NEOPI_PROFILE_DIR = previous)
  return { modelRegistry: { getAvailable: () => [{ provider: 'openai', id: 'test-model' }] } }
}

test('team tools drive text-only work through native graph operations and Swarm schedule', async t => {
  const tools = new Map(), calls = []
  const pi = { registerTool(tool) { tools.set(tool.name, tool) } }
  registerTeamTools(pi, async (_call, params) => {
    const r = params.request; calls.push(r)
    if (r.action === 'status') return { details: { revision: 4 } }
    if (r.action === 'open') return { details: { revision: 5 } }
    if (r.action === 'attempt') assert.fail('Manual assignments conflict with the scheduler')
    if (r.action === 'get') return { details: { packet: { revision: 2 } } }
    if (r.action === 'enqueue') { assert.ok(r.prompt.length <= 4000); return { details: { revision: 7 } } }
    if (r.action === 'schedule') return { details: { revision: 8, swarm: { ready: 1 } } }
    return { details: {} }
  })
  const tool = tools.get('team_execute')
  assert.ok(tool)
  const ctx = authorizeReader(t)
  const result = await tool.execute('call-1', { objective: 'release-review', goal: 'Decide whether release is ready.', width: 1,
    tasks: [{ role: 'reader', prompt: 'Review the supplied evidence only.' }] }, undefined, undefined, ctx)
  assert.equal(result.details.scheduled, true)
  assert.deepEqual(calls.map(x => x.action), ['status', 'open', 'get', 'enqueue', 'schedule'])
  assert.match(calls.find(x => x.action === 'enqueue').prompt, /Acceptance criteria: coverage:/)
  assert.equal(calls.find(x => x.action === 'enqueue').annotation.textOnly, true)
  assert.equal(calls.find(x => x.action === 'enqueue').annotation.ownership, undefined)
  assert.match(calls.find(x => x.action === 'enqueue').prompt, /Team objective: Decide whether release is ready\./)
})

test('team_execute rejects missing legacy-role consent before any task graph call', async t => {
  const root = fs.mkdtempSync(join(os.tmpdir(), 'neopi-team-legacy-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.mkdirSync(join(root, 'agent', 'agents'), { recursive: true })
  fs.mkdirSync(join(root, 'instructions'), { recursive: true })
  fs.writeFileSync(join(root, 'instructions', 'legacy-auditor.md'), '')
  fs.mkdirSync(join(root, 'agents', 'legacy'), { recursive: true })
  fs.writeFileSync(join(root, 'assignments.json'), JSON.stringify({ roles: {} }))
  fs.writeFileSync(join(root, 'agent', 'agents', 'legacy-auditor.md'), '---\nname: legacy-auditor\nmodel: openai/test-model\n---\nCheck supplied evidence.\n')
  fs.writeFileSync(join(root, 'agents', 'legacy', 'manifest.json'), JSON.stringify({ schemaVersion: 1, roles: [{ id: 'legacy-auditor', file: 'agents/legacy/legacy-auditor.md' }] }))
  fs.writeFileSync(join(root, 'agents', 'legacy', 'legacy-auditor.md'), '---\nname: legacy-auditor\n---\nCheck supplied evidence.\n')
  const previous = process.env.NEOPI_PROFILE_DIR
  process.env.NEOPI_PROFILE_DIR = root
  const oldPins = process.env.NEOPI_STUDIO_PINS
  process.env.NEOPI_STUDIO_PINS = JSON.stringify({ 'legacy-auditor': { model: 'openai/test-model' } })
  t.after(() => { previous === undefined ? delete process.env.NEOPI_PROFILE_DIR : process.env.NEOPI_PROFILE_DIR = previous; oldPins === undefined ? delete process.env.NEOPI_STUDIO_PINS : process.env.NEOPI_STUDIO_PINS = oldPins })
  const tools = new Map(), calls = []
  registerTeamTools({ registerTool(tool) { tools.set(tool.name, tool) } }, async (_call, params) => { calls.push(params.request); return { details: { revision: 1 } } })
  const result = await tools.get('team_execute').execute('call-legacy', { objective: 'legacy-check', goal: 'Check the source.', tasks: [{ role: 'legacy-auditor', prompt: 'Review supplied evidence.' }] }, undefined, undefined, { modelRegistry: { getAvailable: () => [{ provider: 'openai', id: 'test-model' }] } })
  assert.equal(result.isError, true)
  assert.match(result.details.error, /legacy-auditor \(openai\/test-model: no_consent\)/)
  assert.match(result.details.error, /\/permissions/)
  assert.deepEqual(calls, [])
})

for (const mode of ['confirm','decline','rpc','changed','cancel','missing-model']) {
  test('interactive worker consent before graph creation: '+mode, async t => {
    const ctx = authorizeReader(t)
    const profile = process.env.NEOPI_PROFILE_DIR
    const file = join(profile,'outbound-policy.json')
    fs.writeFileSync(file, JSON.stringify({schema:1,roles:{}}))
    const pins = {reader:{model:'openai/test-model'}}
    for (const [key,value] of Object.entries({NEOPI_INTERACTIVE:mode==='rpc'?'0':'1',NEOPI_STUDIO_PINS:JSON.stringify(pins)})) {
      const old = process.env[key]
      process.env[key] = value
      t.after(()=>old===undefined ? delete process.env[key] : process.env[key]=old)
    }
    let prompts=0, tool
    const calls=[], controller=new AbortController()
    ctx.hasUI=true
    if(mode==='missing-model')ctx.modelRegistry.getAvailable=()=>[]
    ctx.ui={notify(){},async confirm(_title,body){
      prompts++
      assert.match(body,/reader/)
      assert.match(body,/test-model/)
      if(mode==='changed')fs.writeFileSync(join(profile,'instructions','reader.md'),'New scope')
      if(mode==='cancel')controller.abort()
      return mode!=='decline'
    }}
    registerTeamTools({registerTool(x){if(x.name==='team_execute')tool=x}},async (_call,{request})=>{
      calls.push(request.action)
      return {details:{revision:1,packet:{revision:2},swarm:{ready:1}}}
    },approveRole)
    const run=()=>tool.execute('test',{objective:'verify',goal:'Check',tasks:[{role:'reader',prompt:'Read'}]},controller.signal,undefined,ctx)
    const result=await run()
    const workers=readiness(profile,{pins}).workers
    if(mode==='confirm'){
      assert.equal(result.details.scheduled,true)
      assert.ok(calls.includes('schedule'))
      assert.equal(workers.state,'consent_bound')
      assert.equal(readiness(profile,{pins:{...pins,writer:pins.reader}}).workers.state,'partial')
    }else{
      assert.equal(result.isError,true)
      assert.equal(workers.authorized,0)
      if(mode==='decline')await run()
      assert.deepEqual(calls,[])
    }
    assert.equal(prompts,['rpc','missing-model'].includes(mode)?0:1)
  })
}

test('team status, review and finish delegate to task graph with the same operation semantics', async () => {
  const tools = new Map(), calls = []
  registerTeamTools({ registerTool(tool) { tools.set(tool.name, tool) } }, async (_call, params) => { calls.push(params.request); return { details: params.request.action === 'status' ? { revision: 4 } : { ok: true } } })
  await tools.get('team_status').execute('call-2', { objective: 'release-review' }, undefined, undefined, {})
  await tools.get('team_review').execute('call-3', { objective: 'release-review', id: 'audit', taskRevision: 2, artifact: 'worker result', reason: 'Verified against criterion.', proofs: [{ evidence: 'proof-a', kind: 'criterion', target: 'sources', status: 'pass', ref: 'result paragraph 2' }] }, undefined, undefined, {})
  await tools.get('team_finish').execute('call-4', { objective: 'release-review', outcome: 'PARTIAL', summary: 'One claim remains unresolved.' }, undefined, undefined, {})
  assert.equal(calls[2].expectedRevision, 4)
  assert.equal(calls[4].expectedRevision, 4)
  assert.deepEqual(calls.map(x => x.action), ['status', 'status', 'review', 'status', 'finish'])
})
