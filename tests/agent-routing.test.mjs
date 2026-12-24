import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { join } from 'node:path'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { score, modelCostBand } from '../engine/swarm/src/agents/ranking.mjs'

const deps = process.env.NEOPI_TEST_NODE_MODULES ?? resolve('.qa/deps/node_modules')
registerHooks({resolve(name, context, next) {
  try { return next(name, context) } catch (error) {
    if (name.startsWith('.') || name.startsWith('node:')) throw error
    return next(name, {...context, parentURL: pathToFileURL(resolve(deps, '..', '__test__.mjs')).href})
  }
}})
// Synthetic owner pins only. No installed profile is consulted.
const fixtureModels = {'fixture-analyst':'openai/gpt-6.1-terra','fixture-review':'openai/gpt-6.2-sol',
  'fixture-document':'openai/gpt-6-luna','fixture-blocked':'openai/gpt-6-luna'}
process.env.NEOPI_STUDIO_PINS = JSON.stringify(Object.fromEntries(
  Object.entries(fixtureModels).map(([n, model]) => [n, {model, thinking:'off'}])
))
const { rankCapabilityRoutes, recommendCapabilityRoute } = await import('../engine/swarm/src/agents/capability-catalog.ts')
const role = (name, purpose, extra = {}) => ({
  name, purpose, competencies: [purpose], taskTypes: [purpose], defaultModel: 'test/model',
  defaultThinking: 'off', allowedModels: ['test/model'], tools: ['read'], extensions: [],
  mcp: {servers: [], operations: {}}, authority: {environmentProfiles: ['local'], shell: 'none'},
  lens: {readOnly: true, writeScope: 'none'}, restrictions: [], completionCriteria: [],
  fallbackRoles: [], visibleTo: ['root'], spawnable: true, ...extra
})
const request = task => ({ task, environment: 'local', requiredTools: ['read'], complexity: 'T1' })

test('English and Russian requests match the same contract competencies', () => {
  const count = role('counts', 'Count frequencies and analyze statistics')
  const writer = role('writer', 'Write documentation and draft tutorials')
  for (const task of ['Count frequencies in the data', 'Подсчитай частоты и проанализируй статистику']) {
    assert(score(count, task).value > score(writer, task).value)
    assert.equal(rankCapabilityRoutes([writer, count], request(task))[0].role.name, 'counts')
  }
})

test('ranked backups satisfy every hard constraint and exclude unavailable models', () => {
  const purpose = 'Extract facts from documents'
  const entries = [
    role('one', purpose), role('two', purpose), role('missing', purpose, {tools: []}),
    role('remote', purpose, {authority: {environmentProfiles: ['remote'], shell: 'none'}}),
    role('hidden', purpose, {spawnable: false}), role('badmodel', purpose),
    role('denied', purpose), role('excluded', purpose),
  ]
  const access = name => name === 'badmodel' ? 'model_unavailable' : name === 'denied' ? 'no_consent' : 'consent_bound'
  const routes = rankCapabilityRoutes(entries, {...request('Extract facts'), unavailableRoles: ['excluded']}, access)
  assert.deepEqual(routes.map(r => r.role.name), ['one', 'two', 'denied'])
  assert.equal(recommendCapabilityRoute(entries, {...request('Extract facts'), unavailableRoles: ['excluded']}, access).role.name, 'one')
})

test('required shell, write scope and named MCP operations are checked', () => {
  const item = role('connector', 'Inspect database', {
    tools: [], mcp: {servers: ['db'], operations: {db: ['query'], absent: ['admin']}},
    authority: {environmentProfiles: ['local'], shell: 'contractual'},
    lens: {readOnly: false, writeScope: 'task-lease'}
  })
  const req = {...request('Inspect database'), requiredTools: ['query'], requiredShell: 'contractual', requiredWriteScope: 'task-lease'}
  assert.equal(rankCapabilityRoutes([item], req).length, 1)
  assert.equal(rankCapabilityRoutes([item], {...req, requiredTools: ['admin']}).length, 0)
  assert.equal(rankCapabilityRoutes([item], {...req, requiredShell: 'none'}).length, 0)
  assert.equal(rankCapabilityRoutes([item], {...req, requiredWriteScope: 'none'}).length, 0)
})

test('promote comparable consented local route without adding tools', () => {
  const entries = [role('blocked', 'Extract facts'), role('ready', 'Extract facts')]
  const routes = rankCapabilityRoutes(entries, request('Extract facts'), name => name === 'ready' ? 'consent_bound' : 'no_consent')
  assert.equal(routes[0].role.name, 'ready')
  assert.equal(routes[1].role.name, 'blocked')
})

test('cost preference is bounded by relevance, consent and authority', () => {
  const purpose = 'Extract facts from documents'
  const refs = {luna:'openai/gpt-6-luna',terra:'openai/gpt-6.1-terra',sol:'openai/gpt-6.2-sol',astra:'openai/gpt-6.2-astra'}
  const model = (name, tier, extra = {}) => role(name, purpose, {defaultModel:refs[tier], ...extra})
  const expensive = model('a-sol','sol')
  const cheap = model('b-luna','luna')
  const analysis = model('c-terra','terra')
  const ready = () => 'consent_bound'
  assert.equal(rankCapabilityRoutes([expensive,cheap], request('Extract facts'), ready)[0].role.name,'b-luna')
  assert.equal(rankCapabilityRoutes([expensive,cheap,analysis], request('Analyze and extract facts'), ready)[0].role.name,'c-terra')
  assert.equal(rankCapabilityRoutes([expensive,cheap], {...request('Extract facts'), complexity:'T4'}, ready)[0].role.name,'a-sol')
  assert.equal(rankCapabilityRoutes([expensive,cheap], request('Extract facts'), n => n==='b-luna'?'no_consent':'consent_bound')[0].role.name,'a-sol')
  assert.equal(rankCapabilityRoutes([expensive,model('b-luna','luna',{tools:['read','admin']})], request('Extract facts'), ready)[0].role.name,'a-sol')
  assert.equal(rankCapabilityRoutes([expensive,model('b-luna','luna',{purpose:'Write tutorials',taskTypes:['Write tutorials'],competencies:['Write tutorials']})], request('Extract facts'), ready)[0].role.name,'a-sol')
  assert.equal(rankCapabilityRoutes([cheap], request('Extract facts'), ready)[0].model,'openai/gpt-6-luna')
})

test('model bands recognize pinned versions and leave unknown models unclassified', () => {
  for (const [model, band] of [
    ['openai/gpt-6-luna','luna'], ['openai/gpt-6.1-terra','terra'], ['openai/gpt-6.1-sol','sol'],
    ['openai/gpt-6.2-sol','sol'], ['openai/gpt-6.2-astra','astra'], ['openai/gpt-5.6-sol','sol'],
    ['openai/gpt-6.3-sol','unknown'], ['other/gpt-6.2-sol','unknown'], ['openai/gpt-6-astra','unknown'],
    ['openai/gpt-6.2-sol:high','unknown'], ['test/model','unknown'],
  ]) assert.equal(modelCostBand(model),band,model)
})

test('different intents do not match on shared subject alone', () => {
  const doc = role('doc', 'Write documentation for spreadsheets')
  assert.equal(rankCapabilityRoutes([doc], request('Count spreadsheet frequencies')).length, 0)
})

test('independent numeric checks, code review and document review select qualified specialists', () => {
  const entries = [
    role('analyst', 'Analyze tabular data, calculate totals and verify computations', { tools: ['ctx_execute', 'neopi_read'] }),
    role('reviewer', 'Review code correctness and security vulnerabilities', { tools: ['neopi_read', 'neopi_code_search'] }),
    role('document-review', 'Review document correctness and security', { tools: ['neopi_read', 'neopi_find'] }),
    role('reader', 'Extract and structure information', { tools: ['neopi_read'] }),
    role('writer', 'Write documentation and draft tutorials', { tools: [] }),
  ]
  const checks = [
    ['Independently verify sales CSV totals', ['ctx_execute', 'neopi_read'], undefined, 'analyst'],
    ['Review code correctness and security', ['neopi_read', 'neopi_code_search'], undefined, 'reviewer'],
    ['Find the missing document and review correctness and security', ['neopi_read'], [['neopi_ls', 'neopi_find']], 'document-review'],
  ]
  for (const [task, requiredTools, requiredAnyTools, expected] of checks) {
    const routes = rankCapabilityRoutes(entries, {...request(task), requiredTools, requiredAnyTools}, () => 'consent_bound')
    assert.equal(routes[0]?.role.name, expected, task)
    assert(routes.every(r => requiredTools.every(t => r.role.tools.includes(t))))
  }
  assert.equal(rankCapabilityRoutes(entries, {...request('Find and review document'), requiredTools: ['neopi_read'], requiredAnyTools: [['neopi_ls', 'neopi_find']]})[0].role.name, 'document-review')
  assert.equal(rankCapabilityRoutes(entries, {...request('Find document'), requiredAnyTools: [['neopi_ls']]}).length, 0)
})

test('batch catalog exposes exact tools and consent using a synthetic installed profile', async t => {
  const root = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), 'neopi-route-')))
  const saved = Object.fromEntries(['NEOPI_PROFILE_DIR', 'PI_CODING_AGENT_DIR'].map(k => [k, process.env[k]]))
  t.after(() => {
    for (const [k,v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v
    fs.rmSync(root, {recursive:true, force:true})
  })
  process.env.NEOPI_PROFILE_DIR = root
  process.env.PI_CODING_AGENT_DIR = join(root, 'agent')
  const agent = process.env.PI_CODING_AGENT_DIR
  for (const dir of [join(agent,'agents'), join(agent,'policy','capabilities','roles'), join(root,'instructions')]) fs.mkdirSync(dir,{recursive:true})
  const fixtures = [
    ['fixture-analyst', 'Analyze tabular data and verify totals', ['ctx_execute','neopi_read']],
    ['fixture-review', 'Review code correctness and security', ['neopi_read','neopi_code_search']],
    ['fixture-document', 'Review document correctness and security', ['neopi_read','neopi_find']],
    ['fixture-blocked', 'Review document correctness and security', ['neopi_read','neopi_ls']],
  ]
  for (const [name,purpose,tools] of fixtures) {
    const model = fixtureModels[name]
    const contract = {schemaVersion:1,name,purpose,competencies:[purpose],taskTypes:[purpose],
      defaultModel:model,defaultThinking:'off',allowedModels:[model],tools,extensions:[],
      mcp:{servers:[],operations:{}},authority:{environmentProfiles:['local'],shell:'none'},
      restrictions:[],completionCriteria:['Return evidence'],fallbackRoles:[],lens:{readOnly:true,writeScope:'none'}}
    fs.writeFileSync(join(agent,'policy','capabilities','roles',name+'.json'),JSON.stringify(contract))
    fs.writeFileSync(join(agent,'agents',name+'.md'),['---','name: '+name,'description: fixture',
      'model: '+model,'thinking: off','allowed-models: '+model,'allow-model-override: false',
      'tools: '+tools.join(', '),'visible-to: root','spawning: false','---',purpose].join('\n'))
    fs.writeFileSync(join(root,'instructions',name+'.md'),'')
  }
  const {resolveOutboundInstructions,instructionHash} = await import('../engine/outbound.mjs')
  const roles = {}
  for (const [name] of fixtures.slice(0,3)) roles[name] = {allow:true,provider:'openai',model:fixtureModels[name].split('/')[1],
    instructionHash:instructionHash(resolveOutboundInstructions(root,name))}
  fs.writeFileSync(join(root,'outbound-policy.json'),JSON.stringify({schema:1,roles}))
  const {registerAgentCatalogTool} = await import('../engine/swarm/src/tools/agent-catalog.ts')
  let tool
  registerAgentCatalogTool({registerTool(x){tool=x}})
  assert(tool.parameters.properties.tasks)
  assert(tool.parameters.properties.requiredAnyTools)
  const task = (id,task,requiredTools,requiredAnyTools) => ({id,task,requiredTools,requiredAnyTools,environment:'local',complexity:'T1'})
  const context = {cwd:root,modelRegistry:{getAvailable:()=>Object.values(fixtureModels).map(ref => {
    const [provider,id] = ref.split('/'); return {provider,id}
  })}}
  const result = await tool.execute('test',{action:'recommend_batch',tasks:[
    task('sales','Independently verify sales CSV totals',['ctx_execute','neopi_read']),
    task('code','Review code correctness and security',['neopi_read','neopi_code_search']),
    task('doc','Find missing document and review correctness and security',['neopi_read'],[['neopi_ls','neopi_find']])
  ]},null,null,context)
  assert(!result.isError, result.content[0].text)
  const rows = JSON.parse(result.content[0].text).results
  assert.deepEqual(rows.map(x=>x.routes[0].role),['fixture-analyst','fixture-review','fixture-document'])
  assert(rows.every(x=>x.routes[0].outbound==='consent_bound'))
  assert.deepEqual(rows.map(x=>x.routes[0].costHint.band),['terra','sol','luna'])
  assert.deepEqual(rows.map(x=>x.routes[0].costHint.target),['terra','terra','terra'])
  assert.equal(rows[2].routes[1].outbound,'no_consent')
  assert(rows[2].routes[0].tools.includes('neopi_find'))
  const detail = await tool.execute('test',{action:'detail',role:rows[2].routes[0].role},null,null,context)
  const {contract}=JSON.parse(detail.content[0].text)
  assert.deepEqual(contract.tools,rows[2].routes[0].tools)
  assert.equal(contract.schemaVersion,1)
  assert.equal('spawnable' in contract,false)
})
