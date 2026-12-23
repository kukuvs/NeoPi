import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { auditParity } from '../scripts/personal-parity.mjs'

test('parity report counts private integration metadata without exposing names or contents', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neopi-parity-'))
  const source = path.join(root, 'source'), profile = path.join(root, 'profile')
  fs.mkdirSync(source); fs.mkdirSync(profile)
  try {
    fs.mkdirSync(path.join(source, 'extensions')); fs.writeFileSync(path.join(source, 'extensions', 'private-name.ts'), 'never disclose this content')
    fs.mkdirSync(path.join(source, 'policy')); fs.writeFileSync(path.join(source, 'policy', 'private-policy.json'), '{}')
    fs.mkdirSync(path.join(source, 'memory')); fs.writeFileSync(path.join(source, 'memory', 'private-memory.db'), 'private bytes')
    fs.writeFileSync(path.join(source, 'settings.json'), JSON.stringify({ extensions: ['extensions/private-name.ts'], mcpServers: { private_server: { command: 'secret' } } }))
    const report = auditParity({ source, profile })
    assert.equal(report.readyToSwitch, false)
    assert.equal(report.checks.extensions.detected, 1)
    assert.equal(report.checks.policies.blockers, 1)
    assert.equal(report.checks.memory.blockers, 1)
    assert.equal(report.checks.mcpSsh.blockers, 1)
    const serialized = JSON.stringify(report)
    for (const text of ['private-name', 'private-policy', 'private-memory', 'private_server', 'never disclose', 'secret']) assert.equal(serialized.includes(text), false)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('empty source is ready; inert migrated artifacts remain blockers', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neopi-parity-'))
  const source = path.join(root, 'source'), profile = path.join(root, 'profile')
  fs.mkdirSync(source); fs.mkdirSync(profile)
  try {
    assert.equal(auditParity({ source, profile }).readyToSwitch, true)
    fs.mkdirSync(path.join(source, 'extensions')); fs.writeFileSync(path.join(source, 'extensions', 'x.ts'), 'x')
    fs.mkdirSync(path.join(profile, 'migrations', 'legacy', 'payload', 'extensions'), { recursive: true })
    fs.writeFileSync(path.join(profile, 'migrations', 'legacy', 'payload', 'extensions', 'x.ts'), 'x')
    const report = auditParity({ source, profile })
    assert.equal(report.checks.extensions.preserved, 1)
    assert.equal(report.checks.extensions.blockers, 1)
    assert.equal(report.readyToSwitch, false)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})
