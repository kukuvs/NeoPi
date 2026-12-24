import {effectivePackage,resourceDigest} from './packages.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'

const ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/
const MODES = new Set(['safe', 'balanced', 'autonomous', 'custom'])
const RISK = Object.freeze({
  neopi_read: 0, neopi_grep: 0, neopi_find: 0, neopi_ls: 0,
  neopi_code_search: 0, neopi_git_read: 0, neopi_role_memory: 0, neopi_usage: 0, ctx_search: 0,
  ctx_execute: 1, neopi_write: 2, neopi_edit: 2, neopi_exec: 2,
  'connector.inspect': 0, 'connector.execute': 3,
})
const FILE_OPS = new Set(['neopi_read', 'neopi_grep', 'neopi_find', 'neopi_ls', 'neopi_code_search', 'neopi_write', 'neopi_edit', 'neopi_exec', 'ctx_execute'])
const MAX_TTL = 24 * 60 * 60 * 1000
const sha = value => createHash('sha256').update(value).digest('hex')
const validId = value => typeof value === 'string' && ID.test(value)
const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
function alive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' }
}
function rootOf(dir) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir) || path.resolve(dir) !== dir ||
      !fs.lstatSync(dir).isDirectory() || fs.realpathSync.native(dir) !== dir) throw Error('Unsafe profile or scope')
  return dir
}
function regular(file) {
  const st = fs.lstatSync(file)
  if (!st.isFile() || st.nlink !== 1 || fs.realpathSync.native(file) !== file) throw Error('Unsafe trust storage')
  return st
}
function storage(profile) {
  rootOf(profile)
  const dir = path.join(profile, 'trust-leases')
  try { fs.mkdirSync(dir, { mode: 0o700 }) } catch (e) { if (e.code !== 'EEXIST') throw e }
  if (!fs.lstatSync(dir).isDirectory() || fs.realpathSync.native(dir) !== dir) throw Error('Unsafe trust storage')
  return dir
}
function atomic(file, data) {
  const tmp = file + '.' + randomUUID() + '.tmp'
  try { fs.writeFileSync(tmp, JSON.stringify(data), { flag: 'wx', mode: 0o600 }); fs.renameSync(tmp, file) }
  finally { try { fs.unlinkSync(tmp) } catch (e) { if (e.code !== 'ENOENT') throw e } }
}
function locked(profile, fn) {
  const dir = storage(profile), lock = path.join(dir, '.lock'), owner = path.join(lock, 'owner.json')
  const deadline = Date.now() + 5000
  for (;;) {
    try { fs.mkdirSync(lock, { mode: 0o700 }); break } catch (e) {
      if (e.code !== 'EEXIST') throw e
      try {
        if (!fs.lstatSync(lock).isDirectory() || fs.realpathSync.native(lock) !== lock) throw Error('Unsafe trust lock')
        let stale = false
        try { regular(owner); const o = JSON.parse(fs.readFileSync(owner, 'utf8')); stale = !alive(o.pid) }
        catch (err) { if (err.code === 'ENOENT') stale = Date.now() - fs.statSync(lock).mtimeMs > 30000; else throw err }
        if (stale) {
          // Rename makes competing cleaners race on the old directory name.
          const abandoned = lock + '.' + randomUUID() + '.stale'
          try { fs.renameSync(lock, abandoned); fs.rmSync(abandoned, { recursive: true, force: true }) }
          catch (err) { if (!['ENOENT', 'EEXIST', 'EPERM', 'EBUSY'].includes(err.code)) throw err }
        }
      } catch (err) { if (err.code !== 'ENOENT') throw err }
      if (Date.now() >= deadline) throw Error('Trust storage busy')
      pause(10)
    }
  }
  try { fs.writeFileSync(owner, JSON.stringify({ pid: process.pid }), { flag: 'wx', mode: 0o600 }); return fn(dir) }
  finally { try { fs.unlinkSync(owner) } catch (e) { if (e.code !== 'ENOENT') throw e }; fs.rmdirSync(lock) }
}
function policyHash(profile, role) {
  const files = ['trust-policy.json', 'persistent-permissions.json', 'execution-permissions.json', 'outbound-policy.json', 'connectors-policy.json', `instructions/${role}.md`,
    'assignments.json','prompt/policies.json','agents/legacy/permissions.json',
    `package-grants/${role}.json`,`package-settings/${role}.json`,
    `packages/${role}/agent.yaml`,`packages/${role}/INSTRUCTIONS.md`]
  const hashes = files.map(name => {
    const file = path.join(profile, ...name.split('/'))
    try { const st = regular(file); if (st.size > 4 * 1024 * 1024) throw Error('Policy too large'); return [name, sha(fs.readFileSync(file))] }
    catch (e) { if (e.code === 'ENOENT') return [name, null]; throw e }
  })
  const pkg=effectivePackage(profile,role)
  if(pkg) hashes.push(['package',sha([pkg.instructions,resourceDigest(pkg,profile),pkg.tools,pkg.skills,pkg.mcp,pkg.policies].map(x=>JSON.stringify(x)).join('\n'))])
  return sha(JSON.stringify(hashes))
}
function leaseFile(dir, id) { if (!validId(id)) throw Error('Invalid lease id'); return path.join(dir, id + '.json') }
function readRecord(dir, id) {
  const f = leaseFile(dir, id)
  regular(f)
  const r = JSON.parse(fs.readFileSync(f, 'utf8'))
  if (r.id !== id || r.version !== 1 || !validId(r.role) || !Array.isArray(r.operations)) throw Error('Invalid lease record')
  return r
}
function audit(dir, event, r, reason, risk = null, target = '') {
  // Only bounded identifiers and one-way target hashes enter the audit log.
  const item = { time: new Date().toISOString(), event, id: r.id, role: r.role,
    task: sha(r.task), execution: sha(r.execution), reason, risk,
    ...(target ? { targetHash: sha(target) } : {}) }
  const f = path.join(dir, 'history.jsonl')
  try { regular(f) } catch (e) { if (e.code !== 'ENOENT') throw e }
  fs.appendFileSync(f, JSON.stringify(item) + '\n', { mode: 0o600 })
}
function normalizeOperations(ops) {
  if (!Array.isArray(ops) || ops.length > 64) throw Error('Explicit operations required')
  const seen = new Set()
  return ops.map(entry => {
    const op = typeof entry === 'string' ? { operation: entry } : entry
    if (!op || !Object.hasOwn(RISK, op.operation)) throw Error('Unknown operation')
    const connector = op.operation.startsWith('connector.')
    if (connector && !validId(op.target)) throw Error('Connector requires exact target')
    if (op.target !== undefined && !connector) throw Error('Workspace operations use scope')
    const environment = op.environment ?? 'workspace'
    if (!validId(environment) || /^(?:prod|production|live)$/i.test(environment)) throw Error('Environment not permitted')
    const key = JSON.stringify([op.operation, op.target ?? null, environment])
    if (seen.has(key)) throw Error('Duplicate operation')
    seen.add(key)
    return { operation: op.operation, ...(connector ? { target: op.target } : {}), environment }
  })
}
function safeWorkspaceTarget(scope, target) {
  if (typeof target !== 'string' || !target || target.length > 2048 || /[\0\r\n]/.test(target)) return false
  try {
    rootOf(scope)
    const resolved = path.resolve(scope, target), rel = path.relative(scope, resolved)
    if (path.isAbsolute(rel) || rel === '..' || rel.startsWith('..' + path.sep)) return false
    const parts = rel.split(path.sep).filter(Boolean)
    if (parts.some(p => /^(?:\.git|\.pi|\.neopi|\.env(?:\..*)?|auth(?:\..*)?|credentials?(?:\..*)?|secrets?(?:\..*)?|tokens?(?:\..*)?)$/i.test(p))) return false
    let cur = scope
    for (const part of parts) {
      cur = path.join(cur, part)
      try {
        const st = fs.lstatSync(cur)
        if (st.isSymbolicLink() || fs.realpathSync.native(cur) !== cur || (st.isFile() && st.nlink !== 1)) return false
      } catch (e) { if (e.code === 'ENOENT') break; throw e }
    }
    return true
  } catch { return false }
}
function stateReason(profile, r) {
  if (r.state !== 'active') return r.state
  if (Date.now() >= r.expiresAt) return 'expired'
  if (!alive(r.pid)) return 'owner-exited'
  try { if (policyHash(profile, r.role) !== r.policyHash) return 'policy-changed' } catch { return 'policy-unavailable' }
  return null
}
function refresh(profile, dir, r) {
  const reason = stateReason(profile, r)
  if (reason && r.state === 'active') {
    r.state = reason; atomic(leaseFile(dir, r.id), r); audit(dir, 'ended', r, reason)
  }
  return reason
}
function authenticated(dir, lease) {
  if (!lease || !validId(lease.id) || typeof lease.token !== 'string' || !/^[a-f0-9]{64}$/.test(lease.token)) throw Error('Invalid lease')
  const r = readRecord(dir, lease.id), a = Buffer.from(r.tokenHash, 'hex'), b = Buffer.from(sha(lease.token), 'hex')
  if (r.pid !== process.pid || a.length !== b.length || !timingSafeEqual(a, b)) throw Error('Invalid lease')
  return r
}
function publicRecord(r) {
  const { tokenHash, policyHash, scope, ...safe } = r
  return safe
}

export function openLease(profile, { role, task, execution, operations, scope, mode = 'balanced', ttlMs = 900000 } = {}) {
  if (![role, task, execution].every(validId) || !MODES.has(mode) || !Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > MAX_TTL) throw Error('Invalid lease contract')
  rootOf(scope)
  const normalized = normalizeOperations(operations), token = randomBytes(32).toString('hex')
  return locked(profile, dir => {
    const now = Date.now(), r = { version: 1, id: randomUUID(), role, task, execution, scope, mode,
      operations: normalized, pid: process.pid, createdAt: now, expiresAt: now + ttlMs,
      state: 'active', tokenHash: sha(token), policyHash: policyHash(profile, role),
      counts: { writes: 0, connectors: 0, total: 0 }, writtenTargets: [] }
    atomic(leaseFile(dir, r.id), r); audit(dir, 'opened', r, 'contract-created')
    return { id: r.id, token }
  })
}

// Non-consuming liveness check for model requests and session continuation.
export function validateLease(profile, lease) {
  try { return locked(profile, dir => { const r = authenticated(dir, lease); const reason = refresh(profile, dir, r); return { allowed: !reason, reason: reason ?? 'active', risk: null } }) }
  catch { return { allowed: false, reason: 'invalid-lease', risk: null } }
}

export function checkLease(profile, lease, { operation, target, environment = 'workspace', role, task, execution } = {}) {
  try {
    return locked(profile, dir => {
      const r = authenticated(dir, lease), ended = refresh(profile, dir, r)
      const deny = (reason, risk = null) => { audit(dir, 'denied', r, reason, risk, typeof target === 'string' ? target : ''); return { allowed: false, reason, risk } }
      if (ended) return deny(ended)
      if ((role !== undefined && role !== r.role) || (task !== undefined && task !== r.task) || (execution !== undefined && execution !== r.execution)) return deny('identity-mismatch')
      if (!Object.hasOwn(RISK, operation)) return deny('unknown-operation', 4)
      const base = RISK[operation]
      if (typeof environment !== 'string' || /^(?:prod|production|live)$/i.test(environment)) return deny('critical-environment', 4)
      const entry = r.operations.find(x => x.operation === operation && x.environment === environment && (!operation.startsWith('connector.') || x.target === target))
      if (!entry) return deny('operation-not-enrolled', base)
      if (FILE_OPS.has(operation) && !safeWorkspaceTarget(r.scope, target)) return deny('outside-scope', 4)
      if (!FILE_OPS.has(operation) && operation.startsWith('connector.') && !validId(target)) return deny('invalid-target', 4)
      // Repeated mutations can have significant cumulative consequences.
      const mutation = operation === 'neopi_write' || operation === 'neopi_edit'
      const risk = operation === 'connector.execute' && r.counts.connectors >= 7 ? 4
        : mutation && r.counts.writes >= 32 ? 3 : base
      if (risk > base) return deny('cumulative-risk', risk)
      if ((mutation || operation === 'neopi_exec') && r.mode === 'safe') return deny('mode-risk-limit', risk)
      r.counts.total++
      if (mutation) { r.counts.writes++; const h = sha(path.resolve(r.scope, target)); if (!r.writtenTargets.includes(h) && r.writtenTargets.length < 1024) r.writtenTargets.push(h) }
      if (operation === 'connector.execute') r.counts.connectors++
      atomic(leaseFile(dir, r.id), r); audit(dir, 'allowed', r, 'enrolled', risk, typeof target === 'string' ? target : '')
      return { allowed: true, reason: 'enrolled', risk }
    })
  } catch { return { allowed: false, reason: 'invalid-lease', risk: null } }
}

export function executeLease(profile, lease, request, fn) {
  const verdict = checkLease(profile, lease, request)
  if (!verdict.allowed) throw Error('Lease denied: ' + verdict.reason)
  return fn()
}
export function closeLease(profile, lease) {
  return locked(profile, dir => { const r = authenticated(dir, lease); if (!refresh(profile, dir, r)) { r.state = 'closed'; atomic(leaseFile(dir, r.id), r); audit(dir, 'ended', r, 'closed') }; return publicRecord(r) })
}
export function revokeLease(profile, id) {
  return locked(profile, dir => { const r = readRecord(dir, id); if (!refresh(profile, dir, r)) { r.state = 'revoked'; atomic(leaseFile(dir, r.id), r); audit(dir, 'ended', r, 'revoked') }; return publicRecord(r) })
}
export function listLeases(profile) {
  return locked(profile, dir => fs.readdirSync(dir).filter(x => /^[a-f0-9-]{36}\.json$/.test(x)).map(x => {
    const r = readRecord(dir, x.slice(0, -5)); return refresh(profile, dir, r) ? null : publicRecord(r)
  }).filter(Boolean))
}
export function history(profile) {
  return locked(profile, dir => {
    const f = path.join(dir, 'history.jsonl')
    try { regular(f) } catch (e) { if (e.code === 'ENOENT') return []; throw e }
    return fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  })
}
