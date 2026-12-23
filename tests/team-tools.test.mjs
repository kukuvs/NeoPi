import test from 'node:test'
import assert from 'node:assert/strict'
import { registerTeamTools } from '../engine/team-tools.mjs'

test('team tools drive text-only work through native graph operations and Swarm schedule', async () => {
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
  const result = await tool.execute('call-1', { objective: 'release-review', goal: 'Decide whether release is ready.', width: 1,
    tasks: [{ role: 'user-auditor', prompt: 'Review the supplied evidence only.' }] }, undefined, undefined, {})
  assert.equal(result.details.scheduled, true)
  assert.deepEqual(calls.map(x => x.action), ['status', 'open', 'get', 'enqueue', 'schedule'])
  assert.match(calls.find(x => x.action === 'enqueue').prompt, /Acceptance criteria: coverage:/)
  assert.equal(calls.find(x => x.action === 'enqueue').annotation.textOnly, true)
  assert.equal(calls.find(x => x.action === 'enqueue').annotation.ownership, undefined)
  assert.match(calls.find(x => x.action === 'enqueue').prompt, /Team objective: Decide whether release is ready\./)
})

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
