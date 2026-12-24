import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { registerHooks } from 'node:module'
import { createConnectorEngine, connectorOperationHash, registerConnectorTools } from '../engine/runtime/connectors.mjs'
import { runConnectors } from '../engine/connectors.mjs'
import { studio, init as initStudio, instructions } from '../engine/runtime/studio.mjs'
import { authorizeChildToolCall } from '../engine/swarm/src/capabilities/guard.ts'

const role = 'user-fixture'
function grant(operation, forRole = role) { return { role: forRole, operation, operationHash: connectorOperationHash(forRole, operation), approved: true } }

test('operation grants are exact, role-bound, and deny by default', async () => {
  const op = { id: 'read_version', connector: 'shell', executable: 'node', args: ['--version'] }
  const engine = createConnectorEngine({ role, grants: [grant(op, 'other-role')] })
  assert.deepEqual(engine.list(), [])
  await assert.rejects(() => engine.invoke(op.id), /denied/)
  const altered = { ...grant(op), operationHash: '0'.repeat(64) }
  assert.throws(() => createConnectorEngine({ role, grants: [altered] }), /hash mismatch/)
  assert.throws(() => createConnectorEngine({ role, grants: [grant({ ...op, executable: 'cmd.exe', args: ['/c', 'whoami'] })] }), /Unsafe shell/)
  assert.throws(() => createConnectorEngine({ role, grants: [grant({ ...op, args: ['--api-key=example-secret-value'] })] }), /credential-like data/)
})

test('approved MCP tool uses only injected local fixture and constrained input', async () => {
  let seen
  const operation = { id: 'fixture_lookup', connector: 'mcp', server: 'fixture', method: 'lookup', transport: { command: 'node', args: [] }, inputSchema: { type: 'object', properties: { key: { type: 'string', maxLength: 20 } }, required: ['key'], additionalProperties: false } }
  const engine = createConnectorEngine({ role, grants: [grant(operation)], adapters: { mcp: { fixture: { async call(method, input) { seen = [method, input]; return { value: 'fixture' } } } } } })
  const tools = new Map()
  registerConnectorTools({ registerTool(tool) { tools.set(tool.name, tool) } }, engine)
  assert.equal(tools.size, 1)
  assert.deepEqual(await tools.values().next().value.execute('call', { key: 'local' }), { content: [{ type: 'text', text: JSON.stringify({ value: 'fixture' }) }], details: { operation: operation.id, connector: operation.connector } })
  assert.deepEqual(seen, ['lookup', { key: 'local' }])
  await assert.rejects(() => engine.invoke(operation.id, { key: 'x', extra: true }), /approved schema/)
  await assert.rejects(() => engine.invoke(operation.id, { key: 'x'.repeat(21) }), /Invalid MCP input/)
})

test('MCP stdio adapter starts an approved local process and returns its response', async () => {
  const fixture = path.resolve('tests/fixtures/mcp-stdio-fixture.mjs')
  const operation = { id: 'stdio_lookup', connector: 'mcp', server: 'local', method: 'lookup', transport: { command: 'node', args: [fixture] }, inputSchema: { type: 'object', properties: { value: { type: 'string', maxLength: 32 } }, required: ['value'], additionalProperties: false } }
  const engine = createConnectorEngine({ role, grants: [grant(operation)] })
  const result = await engine.invoke(operation.id, { value: 'from-fixture' })
  assert.deepEqual(result, { content: [{ type: 'text', text: 'from-fixture' }] })
})

test('shell operation executes an exact local process and returns Pi result shape', async () => {
  const operation = { id: 'local_echo', connector: 'shell', executable: 'node', args: ['-e', 'process.stdout.write("local fixture")'] }
  const engine = createConnectorEngine({ role, grants: [grant(operation)] })
  const tools = new Map()
  registerConnectorTools({ registerTool(tool) { tools.set(tool.name, tool) } }, engine)
  const result = await tools.values().next().value.execute('call', {})
  assert.match(result.content[0].text, /local fixture/)
  assert.equal(result.details.connector, 'shell')
})

test('SSH fixture pins the Windows system client and restricts host key and forwarding behavior', async () => {
  let seen, options
  const operation = { id: 'host_uptime', connector: 'ssh', host: 'server.example', remoteCommand: 'uptime' }
  const engine = createConnectorEngine({ role, grants: [grant(operation)], adapters: { ssh: { async run(args, opts) { seen = args; options = opts; return { stdout: 'fixture uptime' } } } } })
  assert.deepEqual(await engine.invoke(operation.id), { stdout: 'fixture uptime', stderr: '' })
  assert.deepEqual(seen, ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=3', '-o', 'StrictHostKeyChecking=yes', '-o', 'ClearAllForwardings=yes', '-o', 'PermitLocalCommand=no', '--', 'server.example', 'uptime'])
  assert.equal(path.win32.isAbsolute(options.executable), true)
  assert.ok(options.env.ProgramData && options.env.ProgramData === process.env.ProgramData)
  assert.equal(options.executable.toLowerCase().endsWith('\\system32\\openssh\\ssh.exe'), true)
  assert.equal(options.executable.toLowerCase().includes('\\repo\\'), false)
})

test('web adapter uses an injected fixture, GET only, and bounded response', async () => {
  let request
  const operation = { id: 'fixture_page', connector: 'web', url: 'https://docs.example.test/page' }
  const engine = createConnectorEngine({ role, grants: [grant(operation)], adapters: { fetch: async (url, options) => { request = [url, options.method, options.redirect]; return new Response('local fixture',{headers:{'content-type':'text/plain'}}) } } })
  const oversized = createConnectorEngine({ role, grants:[grant(operation)], adapters:{fetch:async()=>new Response('z'.repeat(16385))} })
  await assert.rejects(oversized.invoke(operation.id),/exceeds limit/)
  assert.deepEqual(await engine.invoke(operation.id), { status: 200, contentType: 'text/plain', body: 'local fixture' })
  assert.deepEqual(request, [operation.url, 'GET', 'error'])
  assert.throws(() => createConnectorEngine({ role, grants: [grant({ ...operation, url: 'http://127.0.0.1/' })] }), /Unsafe web/)
})

test('local policy CLI requires the exact plan hash for grant and revoke', () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'neopi-connectors-'))
  try {
    const operation = { id: 'local-version', connector: 'shell', executable: 'node', args: ['--version'] }
    const plan = runConnectors({ profile, args: ['plan', '--role', role, '--operation', JSON.stringify(operation)] })
    assert.equal(plan.allowPlan, connectorOperationHash(role, operation))
    assert.throws(() => runConnectors({ profile, args: ['allow', '--role', role, '--operation', JSON.stringify(operation), '--plan', 'bad'] }), /confirmation/)
    assert.deepEqual(runConnectors({ profile, args: ['allow', '--role', role, '--operation', JSON.stringify(operation), '--plan', plan.allowPlan] }), { approved: true, role, operationHash: plan.allowPlan })
    assert.equal(runConnectors({ profile, args: ['status'] }).grants.length, 1)
    assert.deepEqual(runConnectors({ profile, args: ['revoke', '--role', role, '--plan', plan.allowPlan] }), { revoked: true, role, operationHash: plan.allowPlan })
    assert.equal(runConnectors({ profile, args: ['status'] }).grants.length, 0)
  } finally { fs.rmSync(profile, { recursive: true, force: true }) }
})

test('live tool invocation checks revocation from the profile policy file', async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'neopi-live-revoke-'))
  try {
    const operation = { id: 'local_echo', connector: 'shell', executable: 'node', args: ['-e', 'process.stdout.write("ok")'] }
    const policyFile = path.join(profile, 'connectors-policy.json')
    const approved = grant(operation)
    fs.writeFileSync(policyFile, JSON.stringify({ schemaVersion: 1, grants: [approved] }))
    const engine = createConnectorEngine({ role, grants: [approved], policyFile })
    fs.writeFileSync(policyFile, JSON.stringify({ schemaVersion: 1, grants: [] }))
    await assert.rejects(() => engine.invoke(operation.id), /revoked/)
  } finally { fs.rmSync(profile, { recursive: true, force: true }) }
})

test('live policy checks reject hard-linked or redirected policy files', async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'neopi-policy-link-'))
  try {
    const operation = { id: 'local_echo', connector: 'shell', executable: 'node', args: ['--version'] }, approved = grant(operation)
    const policyFile = path.join(profile, 'connectors-policy.json')
    fs.writeFileSync(policyFile, JSON.stringify({ schemaVersion: 1, grants: [approved] }))
    const alias = path.join(profile, 'policy-alias.json')
    try { fs.linkSync(policyFile, alias) } catch { return }
    const engine = createConnectorEngine({ role, grants: [approved], policyFile })
    await assert.rejects(() => engine.invoke(operation.id), /revoked or policy unavailable/)
  } finally { fs.rmSync(profile, { recursive: true, force: true }) }
})

test('approved connector enters a Studio role definition and Swarm child tool allowlist', () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'neopi-studio-connector-'))
  try {
    const agent = path.join(profile, 'agent'), store = path.join(profile, 'studio')
    fs.mkdirSync(store, { recursive: true })
    studio(store, { action: 'create', name: 'worker', purpose: 'Use a specific connector', tasks: ['Read fixture data'], criteria: ['Return the fixture'], source: '', text: '', revision: 0 })
    const operation = { id: 'release_notes', connector: 'web', url: 'https://docs.example.test/release-notes' }
    fs.writeFileSync(path.join(profile, 'connectors-policy.json'), JSON.stringify({ schemaVersion: 1, grants: [grant(operation, 'user-worker')] }))
    initStudio(agent)
    const contract = JSON.parse(fs.readFileSync(path.join(agent, 'policy', 'capabilities', 'roles', 'user-worker.json'), 'utf8'))
    const tool = `neopi_connector_${connectorOperationHash('user-worker', operation).slice(0, 16)}`
    assert.deepEqual(contract.tools, [tool])
    assert.equal(contract.authority.shell, 'none')
    assert.match(instructions(agent, 'user-worker'), /locally approved connector tools/)
    assert.deepEqual(authorizeChildToolCall(contract, tool, {}), { allowed: true, kind: 'native' })
    assert.equal(authorizeChildToolCall(contract, 'neopi_connector_unapproved', {}).allowed, false)
  } finally { fs.rmSync(profile, { recursive: true, force: true }) }
})

test('reader bridge registers and executes its exact granted connector tool', async t => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'neopi-reader-connector-'))
  const agent = path.join(profile, 'agent'), work = path.join(profile, 'work')
  for (const dir of [path.join(agent, 'agents'), path.join(agent, 'policy', 'capabilities', 'roles'), path.join(profile, 'instructions'), path.join(profile, 'history'), path.join(profile, 'context-mode'), path.join(profile, 'memory'), path.join(profile, 'studio'), work]) fs.mkdirSync(dir, { recursive: true })
  const operation = { id: 'reader_fixture', connector: 'shell', executable: 'node', args: ['-e', 'process.stdout.write("reader-fixture")'] }
  const approved = grant(operation, 'reader'), toolName = `neopi_connector_${approved.operationHash.slice(0, 16)}`
  fs.writeFileSync(path.join(profile, 'connectors-policy.json'), JSON.stringify({ schemaVersion: 1, grants: [approved] }))
  fs.writeFileSync(path.join(profile, 'instructions', 'reader.md'), '')
  fs.writeFileSync(path.join(agent, 'agents', 'reader.md'), `---\nname: reader\nmodel: openai/gpt-6-luna\nthinking: low\nallowed-models: openai/gpt-6-luna\ntools: ${toolName}\nvisible-to: root\nspawning: false\n---\nReader role fixture.\n`)
  const contract = { schemaVersion: 1, name: 'reader', purpose: 'Reader fixture', competencies: ['fixture'], taskTypes: ['fixture'], defaultModel: 'openai/gpt-6-luna', defaultThinking: 'low', allowedModels: ['openai/gpt-6-luna'], tools: [toolName], extensions: [], mcp: { servers: [], operations: {} }, authority: { environmentProfiles: ['local'], shell: 'contractual' }, restrictions: ['Exact approved connector only'], completionCriteria: ['Return output'], fallbackRoles: [], lens: { readOnly: false, writeScope: 'none' } }
  fs.writeFileSync(path.join(agent, 'policy', 'capabilities', 'roles', 'reader.json'), JSON.stringify(contract))
  const oldCwd = process.cwd(), saved = { ...process.env }
  t.after(() => { process.chdir(oldCwd); fs.rmSync(profile, { recursive: true, force: true }); for (const key of ['PI_CODING_AGENT_DIR', 'PI_SUBAGENT_AGENT', 'NEOPI_PROFILE_DIR', 'NEOPI_WORK', 'NEOPI_BRIDGE', 'NEOPI_MEMORY_SESSION', 'NEOPI_MEMORY_MODEL', 'NEOPI_STUDIO_ROLES', 'NEOPI_STUDIO_PINS']) saved[key] === undefined ? delete process.env[key] : process.env[key] = saved[key] })
  Object.assign(process.env, { PI_CODING_AGENT_DIR: agent, PI_SUBAGENT_AGENT: 'reader', NEOPI_PROFILE_DIR: profile, NEOPI_WORK: work, NEOPI_BRIDGE: path.resolve('engine/bridge.ts'), NEOPI_MEMORY_SESSION: '123e4567-e89b-42d3-a456-426614174000', NEOPI_MEMORY_MODEL: 'test/provider-model', NEOPI_STUDIO_ROLES: JSON.stringify(['reader']), NEOPI_STUDIO_PINS: JSON.stringify({ reader: { model: 'openai/gpt-6-luna', thinking: 'low' } }) })
  const bridgeUrl = pathToFileURL(path.resolve('engine/bridge.ts')).href
  const hook = registerHooks({ resolve(specifier, context, nextResolve) { if (specifier === './swarm/src/task-graph/journal.ts' && context.parentURL === bridgeUrl) return { url: 'data:text/javascript,export function readJournal(){return null}', shortCircuit: true }; return nextResolve(specifier) } })
  t.after(() => hook.deregister())
  process.chdir(work)
  const { getEffectiveAgentDefinitions } = await import('../engine/swarm/src/agents/definitions.ts')
  const { resolveLaunchCapabilityBinding } = await import('../engine/swarm/src/launch/capability-binding.ts')
  const definition = getEffectiveAgentDefinitions(work).find(x => x.name === 'reader')
  assert.ok(definition && definition.tools.includes(toolName))
  assert.ok(resolveLaunchCapabilityBinding(agent, 'reader', definition))
  const events = new Map(), tools = new Map()
  const pi = { on(name, fn) { events.set(name, fn) }, registerTool(tool) { tools.set(tool.name, tool) }, registerCommand() {}, getActiveTools() { return [] }, setActiveTools() {} }
  const { default: bridge } = await import(bridgeUrl)
  bridge(pi)
  events.get('session_start')()
  const registered = tools.get(toolName)
  assert.ok(registered)
  const result = await registered.execute('fixture-call', {})
  assert.match(result.content[0].text, /reader-fixture/)
  assert.deepEqual(result.details, { operation: 'reader_fixture', connector: 'shell' })
  assert.equal(events.get('tool_call')({ toolName, input: {} }, {}), undefined)
  assert.equal(events.get('tool_call')({ toolName: 'neopi_connector_forged', input: {} }, {}).block, true)
})
