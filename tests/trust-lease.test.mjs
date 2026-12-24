import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { openLease, checkLease, validateLease, closeLease, revokeLease, listLeases, history, executeLease } from '../engine/runtime/trust-lease.mjs'

function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'neopi-lease-'))
  const profile = path.join(base, 'profile'), scope = path.join(base, 'workspace')
  fs.mkdirSync(profile); fs.mkdirSync(scope)
  t.after(() => fs.rmSync(base, { recursive: true, force: true }))
  const open = (operations, extra = {}) => openLease(profile, { role: 'reader', task: 'task-1', execution: 'run-1', scope, operations, ...extra })
  return { profile, scope, open }
}
test('leases bind operations, identity, scope, token and lifecycle', t => {
  const { profile, scope, open } = fixture(t), lease = open(['neopi_read', 'neopi_ls'])
  assert.equal(validateLease(profile, lease).allowed, true)
  assert.equal(checkLease(profile, lease, { operation: 'neopi_ls', target: '.' }).risk, 0)
  assert.equal(checkLease(profile, lease, { operation: 'neopi_read', target: 'a', role: 'other' }).allowed, false)
  assert.equal(checkLease(profile, lease, { operation: 'neopi_read', target: '../outside' }).allowed, false)
  assert.equal(checkLease(profile, lease, { operation: 'neopi_read', target: path.join(scope, '.env') }).allowed, false)
  assert.equal(checkLease(profile, { ...lease, token: '0'.repeat(64) }, { operation: 'neopi_read', target: 'a' }).allowed, false)
  assert.throws(() => executeLease(profile, lease, { operation: 'neopi_write', target: 'a' }, () => assert.fail()), /denied/)
  assert.equal(executeLease(profile, lease, { operation: 'neopi_read', target: 'a' }, () => 42), 42)
  assert.equal(listLeases(profile).length, 1)
  closeLease(profile, lease)
  assert.equal(validateLease(profile, lease).allowed, false)
  assert.deepEqual(listLeases(profile), [])
})
test('policy changes, expiry and cross-process revocation invalidate leases', t => {
  const { profile, open } = fixture(t)
  const first = open([]), second = open([]), expired = open([], { ttlMs: 1 })
  fs.writeFileSync(path.join(profile, 'trust-policy.json'), '{}')
  assert.equal(validateLease(profile, first).reason, 'policy-changed')
  assert.equal(validateLease(profile, second).allowed, false)
  assert.equal(validateLease(profile, expired).allowed, false)
  const lease = open([])
  const url = new URL('../engine/runtime/trust-lease.mjs', import.meta.url).href
  const script = `import {revokeLease} from ${JSON.stringify(url)}; revokeLease(process.argv[1],process.argv[2])`
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script, profile, lease.id], { encoding: 'utf8' })
  assert.equal(child.status, 0, child.stderr)
  assert.equal(validateLease(profile, lease).reason, 'revoked')
})
test('risk limits include cumulative mutations and exact connector targets', t => {
  const { profile, open } = fixture(t)
  const safe = open(['neopi_write'], { mode: 'safe' })
  assert.equal(checkLease(profile, safe, { operation: 'neopi_write', target: 'a' }).reason, 'mode-risk-limit')
  const lease = open(['neopi_write', { operation: 'connector.execute', target: 'approved' }], { mode: 'autonomous' })
  for (let i = 0; i < 32; i++) assert.equal(checkLease(profile, lease, { operation: 'neopi_write', target: `a${i}` }).allowed, true)
  assert.equal(checkLease(profile, lease, { operation: 'neopi_write', target: 'a33' }).risk, 3)
  assert.equal(checkLease(profile, lease, { operation: 'connector.execute', target: 'other' }).allowed, false)
  for (let i = 0; i < 7; i++) assert.equal(checkLease(profile, lease, { operation: 'connector.execute', target: 'approved' }).risk, 3)
  assert.equal(checkLease(profile, lease, { operation: 'connector.execute', target: 'approved' }).risk, 4)
  assert.equal(checkLease(profile, lease, { operation: 'neopi_read', target: 'a', environment: 'production' }).risk, 4)
  const log = history(profile)
  assert.ok(log.some(x => x.event === 'denied'))
  assert.ok(!JSON.stringify(log).includes('approved'))
  assert.ok(!JSON.stringify(log).includes(lease.token))
})
test('expired leases and redirected workspace paths fail closed', t => {
  const { profile, scope, open } = fixture(t)
  const lease = open(['neopi_read'], { ttlMs: 1 })
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
  assert.equal(validateLease(profile, lease).reason, 'expired')
  const active = open(['neopi_read'])
  const outside = path.join(path.dirname(scope), 'outside')
  fs.mkdirSync(outside)
  try { fs.symlinkSync(outside, path.join(scope, 'link'), 'junction') }
  catch (e) { if (['EPERM', 'EACCES'].includes(e.code)) return; throw e }
  assert.equal(checkLease(profile, active, { operation: 'neopi_read', target: 'link/file' }).allowed, false)
})
test('active dispatch loses access when local authorizations change', t => {
  const {profile, open}=fixture(t)
  for(const name of ['package-grants/reader.json','package-settings/reader.json','assignments.json','prompt/policies.json']){
    const lease=open(['neopi_read'])
    fs.mkdirSync(path.dirname(path.join(profile,name)),{recursive:true})
    fs.writeFileSync(path.join(profile,name),'{}')
    assert.equal(validateLease(profile,lease).reason,'policy-changed')
    assert.equal(checkLease(profile,lease,{operation:'neopi_read',target:'a'}).allowed,false)
  }
})

test('workspace permission changes invalidate existing dispatches before the next operation', t => {
  const { profile, open } = fixture(t)
  const file = path.join(profile, 'persistent-permissions.json')
  fs.writeFileSync(file, JSON.stringify({schema:1,workspaces:[]}))
  const lease = open(['neopi_read'])
  fs.unlinkSync(file)
  assert.equal(checkLease(profile,lease,{operation:'neopi_read',target:'a'}).reason,'policy-changed')
})
