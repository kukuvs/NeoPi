import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildCapabilityLens, initNeoPiUtilities, measureDocumentText, inspectLocalRuntime, verifyLocalRuntime } from '../engine/extensions/neopi-utilities.ts'

test('document compatibility helper only measures supplied text with bounded headings', () => {
  const result = measureDocumentText('# Title\n\nTwo words.')
  assert.equal(result.lines, 3)
  assert.equal(result.words, 3)
  assert.deepEqual(result.headings, [{ line: 1, level: 1, text: 'Title' }])
  assert.equal(result.tokens, 'not_measured')
  assert.throws(() => measureDocumentText('x'.repeat(16001)), /16000/)
})

test('runtime lens compares registered, active and callable Pi tools without target claims', () => {
  const pi = { getAllTools: () => [{ name: 'read' }, { name: 'shell' }], getActiveTools: () => ['read'] }
  const result = buildCapabilityLens(pi, ['read', 'shell', 'absent'], ['read', 'shell'])
  assert.deepEqual(result.classifications, [{ tool: 'absent', classification: 'missing_tool' }])
  assert.equal(result.targetReachability, 'UNKNOWN')
  assert.equal(result.accessAssessment, 'not_assessed')
  assert.match(result.observation, /no role files/)
})

test('registered preflight applies the four-way capability intersection and only accepts inline document text', async () => {
  const tools = new Map()
  initNeoPiUtilities({
    registerTool: tool => tools.set(tool.name, tool),
    getAllTools: () => [{ name: 'neopi_doc_text_inspect' }],
    getActiveTools: () => ['neopi_doc_text_inspect'],
  }, { requested: ['workspace.read', 'workspace.write'], installed: ['workspace.read', 'workspace.write'], policy: ['workspace.read'], approved: ['workspace.read', 'workspace.write'] })
  assert.equal(tools.size, 3)
  const preflight = JSON.parse((await tools.get('neopi_capability_preflight').execute('call', { requiredTools: ['neopi_doc_text_inspect'] }, undefined, undefined, { tools: [{ name: 'neopi_doc_text_inspect' }] })).content[0].text)
  assert.deepEqual(preflight.effectiveCapabilities, ['workspace.read'])
  assert.equal(preflight.runtime.targetReachability, 'UNKNOWN')
  const inspected = JSON.parse((await tools.get('neopi_doc_text_inspect').execute('call', { text: 'supplied here' })).content[0].text)
  assert.equal(inspected.words, 2)
})

test('owner-local Pi inspect and verify aggregate trusted role contracts without exposing paths or calling a model', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neopi-utilities-'))
  const rolesDir = path.join(root, 'policy', 'capabilities', 'roles')
  fs.mkdirSync(rolesDir, { recursive: true })
  const contract = name => ({ schemaVersion: 1, name, defaultModel: 'openai/test', allowedModels: ['openai/test'], tools: ['read', 'grep'] })
  fs.writeFileSync(path.join(rolesDir, 'reader.json'), JSON.stringify(contract('reader')))
  fs.writeFileSync(path.join(rolesDir, 'broken.json'), JSON.stringify({ ...contract('broken'), defaultModel: 'openai/other' }))
  const prev = process.env.PI_CODING_AGENT_DIR
  process.env.PI_CODING_AGENT_DIR = root
  try {
    const tools = new Map(), commands = new Map()
    const pi = {
      registerTool: tool => tools.set(tool.name, tool),
      registerCommand: (name, command) => commands.set(name, command),
      getAllTools: () => [{ name: 'read' }, { name: 'grep' }],
      getActiveTools: () => ['read'],
    }
    initNeoPiUtilities(pi)
    assert.ok(commands.has('pi-inspect') && commands.has('pi-verify'))
    let notified = ''
    const ctx = { hasUI: true, ui: { notify: text => { notified = text } } }
    const inspection = await commands.get('pi-inspect').handler('', ctx)
    assert.equal(inspection.runtime.registeredToolCount, 2)
    assert.equal(inspection.roleContracts.count, 2)
    assert.equal(inspection.roleContracts.distinctDeclaredToolCount, 2)
    assert.equal(inspection.roleContracts.modelPolicyPassed, 1)
    assert.equal(inspection.roleContracts.modelPolicyFailed, 1)
    assert.equal(inspection.accessAssessment, 'not_assessed')
    assert.equal(notified.includes(root), false)
    const verification = await commands.get('pi-verify').handler('', ctx)
    assert.equal(verification.pass, false)
    assert.equal(verification.checks.allDefaultModelsAllowed, false)
    assert.equal(verification.accessAssessment, 'not_assessed')
  } finally {
    if (prev === undefined) delete process.env.PI_CODING_AGENT_DIR
    else process.env.PI_CODING_AGENT_DIR = prev
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('local inspection excludes linked role contract files', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neopi-utilities-link-'))
  const rolesDir = path.join(root, 'policy', 'capabilities', 'roles')
  fs.mkdirSync(rolesDir, { recursive: true })
  const outside = path.join(root, 'outside.json')
  fs.writeFileSync(outside, JSON.stringify({ schemaVersion: 1, name: 'linked', defaultModel: 'x', allowedModels: ['x'], tools: [] }))
  try {
    try { fs.symlinkSync(outside, path.join(rolesDir, 'linked.json'), 'file') }
    catch (error) { if (error.code === 'EPERM' || error.code === 'EACCES') return; throw error }
    const report = inspectLocalRuntime({ getAllTools: () => [], getActiveTools: () => [] }, root)
    assert.equal(report.roleContracts.status, 'read')
    assert.equal(report.roleContracts.count, 0)
    assert.equal(JSON.stringify(report).includes(root), false)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})
