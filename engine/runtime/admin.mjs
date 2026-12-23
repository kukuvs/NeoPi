import fs from 'node:fs'
import path from 'node:path'
import {createHash, randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {isDeepStrictEqual} from 'node:util'
import {studio, init as initStudio, approveStudioSkillLocally, studioRoleSnapshot} from './studio.mjs'

const hash = value => createHash('sha256').update(value).digest('hex')
const json = value => JSON.stringify(value, null, 2) + '\n'
const dirs = {agent:'agent/agents', instruction:'instructions', skill:'agent/skills'}
const nameRE = /^[a-z][a-z0-9-]{0,50}$/
const secretRE = /\b(?:api[_-]?key|secret|password|token)\s*[:=]\s*\S+|\bBearer\s+[A-Za-z0-9._~-]{12,}/i
const cleanStudioText = (value, limit) => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= limit && !/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/u.test(value)

function rootOf(profile) {
  assert(typeof profile === 'string' && path.isAbsolute(profile), 'Profile path must be absolute')
  const root = path.resolve(profile)
  assert(fs.existsSync(root) && fs.lstatSync(root).isDirectory() && fs.realpathSync.native(root) === root, 'Unsafe profile directory')
  return root
}

function fileOf(root, kind, name) {
  assert(Object.hasOwn(dirs, kind), 'Unknown content kind')
  assert(typeof name === 'string' && nameRE.test(name), 'Invalid item name')
  const base = path.join(root, dirs[kind])
  const file = kind === 'skill' ? path.join(base, name, 'SKILL.md') : path.join(base, name + '.md')
  assert(file.startsWith(base + path.sep), 'Invalid item path')
  return file
}

function checkDirectory(dir) {
  assert(fs.existsSync(dir) && fs.lstatSync(dir).isDirectory() && !fs.lstatSync(dir).isSymbolicLink(), 'Unsafe profile directory')
  assert(fs.realpathSync.native(dir) === dir, 'Redirected profile directory')
}

function safeRead(file) {
  const st = fs.lstatSync(file)
  assert(st.isFile() && !st.isSymbolicLink() && st.nlink === 1 && st.size <= 1024 * 1024 && fs.realpathSync.native(file) === file, 'Unsafe profile file')
  return fs.readFileSync(file, 'utf8')
}

function ensureParent(root, file) {
  const rel = path.relative(root, path.dirname(file))
  let current = root
  for (const part of rel.split(path.sep).filter(Boolean)) {
    current = path.join(current, part)
    if (!fs.existsSync(current)) fs.mkdirSync(current, {mode:0o700})
    checkDirectory(current)
  }
}

function atomicWrite(file, content) {
  checkDirectory(path.dirname(file))
  const tmp = path.join(path.dirname(file), '.admin-' + randomUUID())
  fs.writeFileSync(tmp, content, {flag:'wx', mode:0o600})
  fs.renameSync(tmp, file)
}

function inventory(root) {
  const out = []
  for (const [kind, rel] of Object.entries(dirs)) {
    const base = path.join(root, rel)
    if (!fs.existsSync(base)) continue
    checkDirectory(base)
    for (const entry of fs.readdirSync(base, {withFileTypes:true}).sort((a,b) => a.name.localeCompare(b.name))) {
      if (kind === 'skill' && entry.isDirectory()) {
        const file = path.join(base, entry.name, 'SKILL.md')
        assert(nameRE.test(entry.name) && !entry.isSymbolicLink(), 'Unexpected skill directory')
        checkDirectory(path.dirname(file))
        const text = safeRead(file)
        out.push({kind, name:entry.name, digest:hash(text), bytes:Buffer.byteLength(text)})
      } else {
        assert(entry.isFile() && entry.name.endsWith('.md'), 'Unexpected profile entry')
        const text = safeRead(path.join(base, entry.name))
        out.push({kind, name:entry.name.slice(0,-3), digest:hash(text), bytes:Buffer.byteLength(text)})
      }
    }
  }
  return out
}

const studioStore = root => path.join(root, 'studio')
const studioAgent = root => path.join(root, 'agent')
const studioRevision = root => fs.existsSync(studioStore(root)) ? studio(studioStore(root), {action:'history'}).length : 0
function parseAgent(text) {
  const value = JSON.parse(text)
  assert(value && typeof value === 'object' && !Array.isArray(value), 'Agent content must be a Studio role JSON object')
  if (value.action && value.action !== 'create') {
    assert(['learn','disable','enable'].includes(value.action), 'Unsupported Studio user agent action')
    if (value.action === 'learn') assert(cleanStudioText(value.source, 240) && cleanStudioText(value.text, 1200), 'Learn needs a source and text')
    assert(Object.keys(value).every(key => value.action === 'learn' ? ['action','source','text'].includes(key) : key === 'action'), 'Invalid Studio agent action fields')
    return value
  }
  assert(cleanStudioText(value.purpose, 180), 'Agent purpose is required')
  for (const key of ['tasks','criteria']) if (value[key] !== undefined) assert(Array.isArray(value[key]) && value[key].length > 0 && value[key].length <= 12 && value[key].every(x => cleanStudioText(x, 256)), `Invalid agent ${key}`)
  if (value.knowledge !== undefined) assert(Array.isArray(value.knowledge) && value.knowledge.length <= 12 && value.knowledge.every(x => x && Object.keys(x).every(key => ['source','text'].includes(key)) && cleanStudioText(x.source, 240) && cleanStudioText(x.text, 1200)), 'Invalid agent knowledge')
  assert(Object.keys(value).every(key => ['purpose','tasks','criteria','knowledge'].includes(key)), 'Agent fields must use the Studio schema')
  return value
}
function applyStudioAgent(root, op) {
  const spec = parseAgent(op.text), store = studioStore(root), priorRevision=studioRevision(root)
  try {
    if (!spec.action || spec.action === 'create') {
      studio(store, {action:'create', name:op.name, purpose:spec.purpose, tasks:spec.tasks, criteria:spec.criteria})
      for (const item of spec.knowledge ?? []) studio(store, {action:'learn', name:op.name, source:item.source, text:item.text})
    } else studio(store, {action:spec.action,name:op.name,...(spec.action==='learn'?{source:spec.source,text:spec.text}:{})})
    initStudio(studioAgent(root), store)
    const snapshot=studioRoleSnapshot(store,op.name)
    return {kind:'agent',name:op.name,role:op.name,prior:op.prior,next:hash(json(snapshot)),studioPrior:priorRevision,studioRevision:studioRevision(root),backup:null}
  } catch (error) {
    if (studioRevision(root) > priorRevision) {
      studio(store, {action:'rollback',revision:priorRevision})
      try { initStudio(studioAgent(root), store) } catch {}
    }
    throw error
  }
}
function applyStudioSkill(root, op) {
  const data = JSON.parse(op.text)
  assert(data && data.role?.startsWith('user-') && data.skill === op.name && typeof data.source === 'string' && typeof data.text === 'string' && Array.isArray(data.examples), 'Skill plan must provide user role, source, text and examples')
  const store = studioStore(root), prior = studioRevision(root)
  try {
    studio(store, {action:'propose_skill',name:data.role,skill:data.skill,source:data.source,text:data.text})
    studio(store, {action:'check_skill',name:data.role,skill:data.skill,examples:data.examples})
    const checkRevision = studioRevision(root)
    approveStudioSkillLocally(store, {name:data.role,skill:data.skill})
    initStudio(studioAgent(root), store)
    const revision = studioRevision(root)
    return {kind:'skill',name:op.name,role:data.role,prior:null,next:hash(data.text),studioPrior:prior,studioRevision:revision,backup:null,checkRevision}
  } catch (error) {
    if (studioRevision(root) > prior) { studio(store, {action:'rollback',revision:prior}); initStudio(studioAgent(root), store) }
    throw error
  }
}

function studioRole(root, name) {
  const store = studioStore(root)
  if (!fs.existsSync(store)) return undefined
  return studioRoleSnapshot(store, name) ?? undefined
}
function expectedAgent(root, name, spec) {
  const current = studioRole(root, name)
  if (!spec.action || spec.action === 'create') {
    assert(!current, 'Agent already exists; use a Studio learn/disable/enable operation')
    const purpose=spec.purpose.trim(), unique=values=>[...new Set((values??[purpose]).map(value=>value.trim()))]
    return {name,purpose,tasks:unique(spec.tasks),criteria:unique(spec.criteria??['Return evidence and limitations.']),enabled:true,
      knowledge:(spec.knowledge??[]).map(item=>({source:item.source.trim(),text:item.text.trim()}))}
  }
  assert(current, 'Unknown user agent')
  if (spec.action === 'learn') {
    assert(current.knowledge.length < 12 && !current.knowledge.some(item => item.text === spec.text.trim()), 'Knowledge limit or duplicate')
    return {...current, knowledge:[...current.knowledge,{source:spec.source.trim(),text:spec.text.trim()}]}
  }
  assert(current.enabled !== (spec.action === 'enable'), 'User agent already has the requested enabled state')
  return {...current, enabled:spec.action === 'enable'}
}
function studioSkill(root, roleName, skillName) {
  const store = studioStore(root)
  if (!fs.existsSync(store)) return undefined
  const result = studio(store, {action:'skills', name:roleName})
  return result.skills.find(skill => skill.skill === skillName)
}

export function inspect(profile) { return {schema:1, items:inventory(rootOf(profile))} }

export function plan(profile, changes) {
  const root = rootOf(profile)
  assert(Array.isArray(changes) && changes.length > 0 && changes.length <= 100, 'Provide 1–100 changes')
  const seen = new Set(), ops = []
  for (const change of changes) {
    assert(change && ['agent','instruction','skill'].includes(change.kind), 'Invalid content kind')
    const file = fileOf(root, change.kind, change.name), key = change.kind + '/' + change.name
    assert(!seen.has(key), 'Duplicate item'); seen.add(key)
    assert(typeof change.text === 'string' && change.text.length > 0 && Buffer.byteLength(change.text) <= 65536 && !change.text.includes('\0'), 'Invalid content')
    assert(!/[\x01-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(change.text), 'Unsafe control or display characters')
    assert(!secretRE.test(change.text), 'Possible secret detected')
    if (change.kind === 'agent') {
      assert(change.name.startsWith('user-'), 'User agents must start with user-')
      const spec = parseAgent(change.text)
      const current = studioRole(root, change.name), expected = expectedAgent(root, change.name, spec)
      const priorRevision = studioRevision(root)
      ops.push({kind:change.kind,name:change.name,text:change.text,prior:current?hash(json(current)):null,next:hash(json(expected)),studioRevision:priorRevision})
      continue
    }
    if (change.kind === 'skill') {
      assert(/^[a-z][a-z0-9-]{0,40}$/.test(change.name), 'Invalid skill name')
      const data = JSON.parse(change.text)
      assert(data && Object.keys(data).every(key => ['role','skill','source','text','examples'].includes(key)) && typeof data.role === 'string' && data.role.startsWith('user-') && data.skill === change.name && cleanStudioText(data.source, 240) && cleanStudioText(data.text, 1200) && Array.isArray(data.examples), 'Invalid Studio skill proposal')
      const role = studioRole(root, data.role), plannedAgent = ops.find(op => op.kind === 'agent' && op.name === data.role)
      if (!role) assert(plannedAgent && (!parseAgent(plannedAgent.text).action || parseAgent(plannedAgent.text).action === 'create'), 'Skill role must exist or be created earlier in this plan')
      else assert(!plannedAgent || ['learn','enable','disable'].includes(parseAgent(plannedAgent.text).action), 'Invalid Studio skill role operation')
      const agentAction = plannedAgent ? parseAgent(plannedAgent.text) : null
      const notes = role ? [...role.knowledge, ...(agentAction?.action === 'learn' ? [{source:agentAction.source,text:agentAction.text}] : [])] : agentAction?.knowledge ?? []
      const enabledAfter = role ? (agentAction?.action === 'disable' ? false : agentAction?.action === 'enable' ? true : role.enabled) : (!agentAction?.action || agentAction.action === 'create')
      assert(enabledAfter, 'Skill role must be enabled')
      const sourceExists = notes.filter(note => note.source === data.source).length === 1
      assert(sourceExists, 'Skill source must match one existing role knowledge note')
      ops.push({kind:change.kind,name:change.name,text:change.text,prior:null,next:hash(data.text),studioRevision:studioRevision(root)})
      continue
    }
    const exists = fs.existsSync(file)
    if (exists) safeRead(file)
    ops.push({kind:change.kind, name:change.name, text:change.text, prior:exists ? hash(safeRead(file)) : null, next:hash(change.text)})
  }
  const body = {schema:1, profile:root, ops}
  for (const op of ops) if (op.kind === 'skill') {
    const data = JSON.parse(op.text)
    assert(data.examples.length >= 2 && data.examples.length <= 6 && data.examples.every(example => example && typeof example.input === 'string' && typeof example.expected === 'string' && example.actual === example.expected), 'Skill examples must be checked and pass')
  }
  return {...body, confirmation:hash(json(body))}
}

export function validate(profile, proposal) {
  const root = rootOf(profile)
  assert(proposal?.schema === 1 && proposal.profile === root && Array.isArray(proposal.ops), 'Invalid plan')
  const canonical = plan(root, proposal.ops.map(({kind,name,text}) => ({kind,name,text})))
  assert(isDeepStrictEqual(proposal, canonical), 'Plan differs from a freshly validated proposal')
  const body = {schema:1, profile:root, ops:proposal.ops}
  assert(hash(json(body)) === proposal.confirmation, 'Plan confirmation mismatch')
  const plannedAgents = new Map(proposal.ops.filter(op => op.kind === 'agent').map(op => [op.name, parseAgent(op.text)]))
  for (const op of proposal.ops) {
    const file = fileOf(root, op.kind, op.name)
    if (op.kind === 'agent') {
      const found = studioRole(root, op.name)
      assert(studioRevision(root) === op.studioRevision, 'Studio changed after planning')
      assert((found ? hash(json(found)) : null) === op.prior, 'Profile changed after planning')
      assert(hash(json(expectedAgent(root, op.name, parseAgent(op.text)))) === op.next, 'Plan payload invalid')
      continue
    }
    if (op.kind === 'skill') {
      const data = JSON.parse(op.text)
      const plannedRole = plannedAgents.get(data.role)
      assert(studioRevision(root) === op.studioRevision, 'Studio changed after planning')
      const role = studioRole(root, data.role)
      const notes = role ? [...role.knowledge, ...(plannedRole?.action === 'learn' ? [{source:plannedRole.source,text:plannedRole.text}] : [])] : plannedRole?.knowledge ?? []
      const enabledAfter = role ? (plannedRole?.action === 'disable' ? false : plannedRole?.action === 'enable' ? true : role.enabled) : (!plannedRole?.action || plannedRole.action === 'create')
      if (!role) assert(plannedRole && notes.filter(note => note.source === data.source).length === 1 && enabledAfter, 'Planned skill source changed')
      else {
        const found = studioSkill(root, data.role, data.skill)
        assert(notes.filter(note => note.source === data.source).length === 1 && enabledAfter && (found?.approved ? hash(found.approved.text) : null) === op.prior, 'Profile changed after planning')
      }
      assert(hash(data.text) === op.next, 'Plan payload invalid')
      continue
    }
    const current = fs.existsSync(file) ? hash(safeRead(file)) : null
    assert(current === op.prior, 'Profile changed after planning')
    assert(typeof op.text === 'string' && hash(op.text) === op.next && !secretRE.test(op.text), 'Plan payload invalid')
  }
  return {valid:true, changes:proposal.ops.length, confirmation:proposal.confirmation}
}

export function apply(profile, proposal, confirmation) {
  validate(profile, proposal)
  assert(confirmation === proposal.confirmation, 'Explicit local plan confirmation required')
  const root = rootOf(profile), backupId = randomUUID().replaceAll('-', ''), backupDir = path.join(root, '.neopi-admin', backupId)
  const backupRoot = path.dirname(backupDir)
  if (!fs.existsSync(backupRoot)) fs.mkdirSync(backupRoot, {mode:0o700})
  checkDirectory(backupRoot)
  fs.mkdirSync(backupDir, {mode:0o700})
  const records = []
  try {
    for (const op of proposal.ops) {
      if (op.kind === 'agent') { records.push(applyStudioAgent(root, op)); continue }
      if (op.kind === 'skill') { records.push(applyStudioSkill(root, op)); continue }
      const file = fileOf(root, op.kind, op.name)
      ensureParent(root, file)
      const index = records.length
      const backup = op.prior === null ? null : `${index}.old`
      if (backup) fs.writeFileSync(path.join(backupDir, backup), safeRead(file), {flag:'wx', mode:0o600})
      atomicWrite(file, op.text)
      records.push({kind:op.kind, name:op.name, prior:op.prior, next:op.next, backup})
    }
  } catch (error) {
    const studioRecords = records.filter(record => record.studioPrior !== undefined)
    if (studioRecords.length) {
      const prior = Math.min(...studioRecords.map(record => record.studioPrior))
      if (studioRevision(root) > prior) { studio(studioStore(root), {action:'rollback', revision:prior}); initStudio(studioAgent(root), studioStore(root)) }
    }
    for (const record of [...records].reverse()) {
      if (record.studioPrior !== undefined) continue
      const file = fileOf(root, record.kind, record.name)
      if (record.prior === null) fs.rmSync(file, {force:true})
      else atomicWrite(file, fs.readFileSync(path.join(backupDir, record.backup), 'utf8'))
    }
    throw error
  }
  const finalStudioRevision = studioRevision(root)
  for (const record of records) if (record.studioPrior !== undefined) {
    record.studioRevision = finalStudioRevision
    if (record.kind === 'agent') record.next = hash(json(studioRole(root, record.role)))
    if (record.kind === 'skill') record.next = hash(studioSkill(root, record.role, record.name).approved.text)
  }
  const receipt = {schema:1, profile:root, records, plan:proposal.confirmation, backupId}
  try {
    fs.writeFileSync(path.join(backupDir, 'receipt.json'), json(receipt), {flag:'wx', mode:0o600})
    return receipt
  } catch (error) {
    const studioRecords = records.filter(record => record.studioPrior !== undefined)
    if (studioRecords.length) {
      const prior = Math.min(...studioRecords.map(record => record.studioPrior))
      if (studioRevision(root) > prior) { studio(studioStore(root), {action:'rollback', revision:prior}); initStudio(studioAgent(root), studioStore(root)) }
    }
    for (const record of [...records].reverse()) {
      if (record.studioPrior !== undefined) continue
      const file = fileOf(root, record.kind, record.name)
      if (record.prior === null) fs.rmSync(file, {force:true})
      else atomicWrite(file, fs.readFileSync(path.join(backupDir, record.backup), 'utf8'))
    }
    throw error
  }
}

function checkReceipt(root, receipt) {
  assert(receipt?.schema === 1 && receipt.profile === root && /^[a-f0-9]{64}$/.test(receipt.plan) && /^[a-f0-9]{32}$/.test(receipt.backupId) && Array.isArray(receipt.records) && receipt.records.length > 0, 'Invalid receipt')
  const seen = new Set()
  for (const [index, record] of receipt.records.entries()) {
    fileOf(root, record.kind, record.name)
    const key = record.kind + '/' + record.name
    assert(!seen.has(key) && (record.prior === null || /^[a-f0-9]{64}$/.test(record.prior)) && /^[a-f0-9]{64}$/.test(record.next), 'Invalid receipt record')
    seen.add(key)
    if (record.studioPrior !== undefined) {
      assert(record.backup === null && Number.isSafeInteger(record.studioPrior) && record.studioPrior >= 0 && Number.isSafeInteger(record.studioRevision) && record.studioRevision > record.studioPrior && typeof record.role === 'string' && record.role.startsWith('user-'), 'Invalid Studio receipt')
    } else assert(record.backup === (record.prior === null ? null : `${index}.old`), 'Invalid backup reference')
  }
  const backupDir = path.join(root, '.neopi-admin', receipt.backupId)
  checkDirectory(backupDir)
  const stored = JSON.parse(safeRead(path.join(backupDir, 'receipt.json')))
  assert.deepEqual(receipt, stored, 'Receipt does not match the saved local operation record')
}

export function verify(profile, receipt) {
  const root = rootOf(profile); checkReceipt(root, receipt)
  const items = receipt.records.map(record => {
    if (record.kind === 'agent') {
      const role = studioRole(root, record.role)
      return {kind:record.kind, name:record.name, digest:role ? hash(json(role)) : null}
    }
    if (record.kind === 'skill') {
      const skill = studioSkill(root, record.role, record.name)
      return {kind:record.kind, name:record.name, digest:skill?.approved ? hash(skill.approved.text) : null}
    }
    return {kind:record.kind, name:record.name, digest:hash(safeRead(fileOf(root, record.kind, record.name)))}
  })
  return {valid:items.every((item,index) => item.digest === receipt.records[index].next), items}
}

export function rollback(profile, receipt, confirmation) {
  const root = rootOf(profile); checkReceipt(root, receipt)
  const token = hash(json(receipt))
  assert(confirmation === token, 'Explicit local rollback confirmation required')
  const studioRecords = receipt.records.filter(record => record.studioPrior !== undefined)
  if (studioRecords.length) assert(studioRevision(root) === Math.max(...studioRecords.map(record => record.studioRevision)), 'Studio changed after Pi Admin apply')
  for (const record of receipt.records) {
    if (record.kind === 'agent') assert(studioRole(root, record.role) && hash(json(studioRole(root, record.role))) === record.next, 'Changed agent blocks safe rollback')
    else if (record.kind === 'skill') assert(studioSkill(root, record.role, record.name)?.approved && hash(studioSkill(root, record.role, record.name).approved.text) === record.next, 'Changed skill blocks safe rollback')
    else assert(hash(safeRead(fileOf(root, record.kind, record.name))) === record.next, 'Changed item blocks safe rollback')
  }
  const backupDir = path.join(root, '.neopi-admin', receipt.backupId)
  checkDirectory(backupDir)
  const backups = receipt.records.filter(record => record.backup)
  for (const record of backups) {
    const backup = path.join(backupDir, record.backup)
    assert(hash(safeRead(backup)) === record.prior, 'Backup changed or unavailable')
  }
  if (studioRecords.length) {
    const prior = Math.min(...studioRecords.map(record => record.studioPrior))
    studio(studioStore(root), {action:'rollback', revision:prior})
    initStudio(studioAgent(root), studioStore(root))
  }
  for (const record of [...receipt.records].reverse()) {
    if (record.studioPrior !== undefined) continue
    const file = fileOf(root, record.kind, record.name)
    if (record.prior === null) fs.rmSync(file)
    else atomicWrite(file, safeRead(path.join(backupDir, record.backup)))
  }
  return {rolledBack:true, confirmation:token}
}

export const rollbackConfirmation = receipt => hash(json(receipt))
