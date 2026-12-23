import fs from 'node:fs'
import path from 'node:path'
import { createConnectorEngine, connectorOperationHash, validateConnectorOperation, registerConnectorTools, connectorToolName, connectorRoleBindings } from './runtime/connectors.mjs'

export { createConnectorEngine, connectorOperationHash, registerConnectorTools, connectorToolName, connectorRoleBindings } from './runtime/connectors.mjs'

function readPolicy(file) {
  if (!fs.existsSync(file)) return { schemaVersion: 1, grants: [] }
  const stat = fs.lstatSync(file)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || fs.realpathSync.native(file) !== file || stat.size > 1_048_576) throw new Error('Unsafe connector policy file')
  const data = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (data?.schemaVersion !== 1 || !Array.isArray(data.grants)) throw new Error('Invalid connector policy')
  return data
}
function writePolicy(file, policy) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  if (fs.existsSync(file)) {
    const stat = fs.lstatSync(file)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || fs.realpathSync.native(file) !== file || stat.size > 1_048_576) throw new Error('Unsafe connector policy file')
  }
  const temp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temp, JSON.stringify(policy, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  try { fs.renameSync(temp, file) } catch (error) { fs.rmSync(temp, { force: true }); throw error }
}

/** CLI: status/plan/allow/revoke; allow and revoke require an exact operation hash. */
export function runConnectors({ profile, args = [], engine, adapters } = {}) {
  if (!path.isAbsolute(profile ?? '')) throw new Error('An absolute profile path is required')
  const [action, ...rest] = args
  const opts = Object.fromEntries(rest.map((v, i) => v.startsWith('--') ? [v.slice(2), rest[i + 1]] : null).filter(Boolean))
  const file = path.join(profile, 'connectors-policy.json')
  const policy = readPolicy(file)
  if (action === 'status') return { schemaVersion: 1, grants: policy.grants.map(g => ({ role: g.role, operation: g.operation, operationHash: g.operationHash, approved: g.approved === true })) }
  if (action === 'plan' || action === 'allow') {
    if (!opts.role || !opts.operation) throw new Error('Use --role and --operation with JSON operation data')
    if (opts.role.startsWith('legacy-')) throw new Error('Imported legacy roles require the separate migration permission workflow')
    const operation = validateConnectorOperation(JSON.parse(opts.operation)), operationHash = connectorOperationHash(opts.role, operation)
    if (action === 'plan') return { role: opts.role, operation, operationHash, allowPlan: operationHash }
    if (opts.plan !== operationHash) throw new Error('Plan hash confirmation required')
    if (policy.grants.some(g => g.role === opts.role && g.operation?.id === operation.id && g.operationHash !== operationHash)) throw new Error('Operation id already names a different approved operation')
    const grants = policy.grants.filter(g => !(g.role === opts.role && g.operationHash === operationHash))
    grants.push({ role: opts.role, operation, operationHash, approved: true })
    writePolicy(file, { schemaVersion: 1, grants })
    return { approved: true, role: opts.role, operationHash }
  }
  if (action === 'revoke') {
    if (!opts.role || !opts.plan || !policy.grants.some(g => g.role === opts.role && g.operationHash === opts.plan && g.approved === true)) throw new Error('Matching approved grant and hash required')
    writePolicy(file, { schemaVersion: 1, grants: policy.grants.filter(g => !(g.role === opts.role && g.operationHash === opts.plan)) })
    return { revoked: true, role: opts.role, operationHash: opts.plan }
  }
  if (action === 'invoke') {
    if (!opts.role || !opts.id) throw new Error('--role and --id are required')
    const active = engine ?? createConnectorEngine({ role: opts.role, grants: policy.grants, adapters, policyFile: file, timeoutMs: policy.grants.some(g=>g.role===opts.role&&g.operation.id===opts.id&&g.operation.connector==="ssh"&&g.operation.bridgeUrl)?20000:5000 })
    return active.invoke(opts.id, opts.input ? JSON.parse(opts.input) : {})
  }
  if (action) throw new Error('Expected status, plan, allow, revoke, or invoke')
  return createConnectorEngine({ role: opts.role, grants: policy.grants, adapters })
}
