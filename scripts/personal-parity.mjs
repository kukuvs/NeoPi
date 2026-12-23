import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const categories = ['extensions', 'policies', 'ui', 'memory', 'mcpSsh']
const blank = () => Object.fromEntries(categories.map(key => [key, { detected: 0, migrated: 0, blockers: 0 }]))

function safeRoot(value, label) {
  if (!path.isAbsolute(value)) throw new Error(`${label} must be an absolute path`)
  const resolved = path.resolve(value)
  let stat
  try { stat = fs.lstatSync(resolved) } catch { throw new Error(`Unavailable ${label} directory`) }
  if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync.native(resolved) !== resolved) throw new Error(`Unsafe ${label} directory`)
  return resolved
}

function walk(root, rel = '', out = []) {
  let entries
  try { entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true }) } catch { throw new Error('Unable to inspect directory metadata') }
  for (const entry of entries) {
    const name = entry.name, next = rel ? `${rel}/${name}` : name
    if (entry.isSymbolicLink()) throw new Error('Source contains a link')
    if (entry.isDirectory()) walk(root, next, out)
    else if (entry.isFile()) out.push(next)
  }
  return out
}

function sourceInventory(root) {
  const result = blank(), files = walk(root)
  const has = (pattern) => files.filter(name => pattern.test(name))
  result.extensions.detected += has(/(^|\/)extensions\//i).length
  result.policies.detected += has(/(^|\/)(policy|policies)(\/|\.)/i).length
  result.ui.detected += has(/(^|\/)(ui|tui|theme|themes)(\/|\.)/i).length
  result.memory.detected += has(/(^|\/)(memory|memories|history)(\/|\.)/i).length
  result.mcpSsh.detected += has(/(^|\/)(mcp|ssh)(\/|\.)/i).length
  const settings = files.find(name => name.toLowerCase() === 'settings.json')
  if (settings) {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(root, settings), 'utf8'))
      let configuredExtensions = 0
      for (const key of ['extensions', 'packages']) if (Array.isArray(data[key])) configuredExtensions += data[key].length
      result.extensions.detected = Math.max(result.extensions.detected, configuredExtensions)
      for (const key of ['mcpServers', 'mcp', 'ssh']) if (Array.isArray(data[key]) || (data[key] && typeof data[key] === 'object')) result.mcpSsh.detected += Array.isArray(data[key]) ? data[key].length : Object.keys(data[key]).length
      for (const key of Object.keys(data)) if (/^(mcp|ssh)/i.test(key) && !['mcpServers','mcp','ssh'].includes(key)) result.mcpSsh.detected++
    } catch { result.policies.detected++ }
  }
  return result
}

function profileInventory(profile) {
  const result = blank(), base = path.join(profile, 'migrations', 'legacy', 'payload')
  if (!fs.existsSync(base)) return result
  for (const rel of walk(base)) {
    if (/^extensions\//i.test(rel) || /^packages\//i.test(rel)) result.extensions.migrated++
    else if (/^policy(?:s)?\//i.test(rel)) result.policies.migrated++
    else if (/^(?:ui|tui|theme|themes)\//i.test(rel)) result.ui.migrated++
    else if (/^(?:memory|memories|history)\//i.test(rel)) result.memory.migrated++
    else if (/^(?:mcp|ssh)\//i.test(rel)) result.mcpSsh.migrated++
  }
  return result
}

export function auditParity({ source, profile }) {
  const src = sourceInventory(safeRoot(source, 'source'))
  const dst = profileInventory(safeRoot(profile, 'profile'))
  const actions = {
    extensions: 'Review extensions and packages individually; imported code remains inactive.',
    policies: 'Map policy files to NeoPi role and capability policies.',
    ui: 'Compare with NeoPi built-in UI equivalents and record any missing behavior.',
    memory: 'Review memory data locally, then choose whether to enable NeoPi memory.',
    mcpSsh: 'Recreate each required connector with a narrow plan and explicit grant.'
  }
  const checks = {}
  for (const key of categories) {
    const detected = src[key].detected, migrated = dst[key].migrated
    // Migration preserves some artifacts as inert payload. Presence there does
    // not establish runtime parity, so every detected integration needs review.
    checks[key] = { detected, preserved: migrated, blockers: detected, action: detected ? actions[key] : null }
  }
  const blockerCount = categories.reduce((sum, key) => sum + checks[key].blockers, 0)
  return { schema: 1, source: 'inspected', profile: 'inspected', readyToSwitch: blockerCount === 0, blockerCount, checks }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  try {
    const args = process.argv.slice(2), get = key => { const i = args.indexOf(key); return i >= 0 ? args[i + 1] : null }
    const report = auditParity({ source: get('--source'), profile: get('--profile') })
    process.stdout.write(JSON.stringify(report, null, 2) + '\n')
    process.exitCode = report.readyToSwitch ? 0 : 2
  } catch (error) {
    process.stderr.write(`Parity check failed: ${error.message}\n`)
    process.exitCode = 1
  }
}
