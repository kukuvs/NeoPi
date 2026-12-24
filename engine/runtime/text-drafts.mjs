import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { discoverPackages } from './packages.mjs'

const idPattern = /^user-[a-z][a-z0-9-]{0,42}$/
const secret = /\b(?:api[_-]?key|secret|password|token)\s*[:=]\s*\S+|\bBearer\s+[A-Za-z0-9._~-]{12,}/i
const forbidden = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]|```|~~~/u
function text(value, limit, multiline = false) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= limit && !secret.test(value) && !forbidden.test(value) && (multiline || !/[\r\n]/.test(value))
}
function directory(dir) {
  fs.mkdirSync(dir, {recursive:true, mode:0o700})
  if (!fs.lstatSync(dir).isDirectory() || fs.realpathSync.native(dir) !== dir) throw Error('Unsafe destination')
}
function root(profile) {
  if (!path.isAbsolute(profile) || path.resolve(profile) !== profile || fs.realpathSync.native(profile) !== profile || !fs.lstatSync(profile).isDirectory()) throw Error('Unsafe profile')
}
export function restrictedDraft(a) {
  if (!a || !idPattern.test(a.id ?? '') || !text(a.description, 500)) return false
  const fields = a.action === 'create' ? ['action','id','description','instructions','tools','skills'] : a.action === 'create_skill' ? ['action','id','description','instructions'] : []
  return fields.length > 0 && Object.keys(a).every(k => fields.includes(k)) && text(a.instructions, 16000, true) &&
    (a.tools === undefined || Array.isArray(a.tools) && a.tools.length === 0) &&
    (a.skills === undefined || Array.isArray(a.skills) && a.skills.length === 0)
}
/** Record provenance separately. No permission, assignment or consent files are written. */
export function createTextDraft(profile, a, createPackage) {
  if (!restrictedDraft(a)) throw Error('Restricted text draft required')
  root(profile)
  const kind = a.action === 'create' ? 'agent' : 'skill'
  const target = path.join(profile, kind === 'agent' ? 'packages' : 'skills', a.id)
  if (fs.existsSync(target)) throw Error('Draft already exists')
  const packages = discoverPackages(profile)
  if (packages.some(p => p.status === 'INVALID')) throw Error('Package registry requires inspection')
  if (kind === 'agent' && packages.some(p => p.id === a.id)) throw Error('Package already exists')
  if (kind === 'skill' && packages.some(p => [...(p.skills?.required ?? []), ...(p.skills?.optional ?? [])].includes(a.id)))
    throw Error('Skill already referenced')
  // Existing local records must never be inherited by a newly created identity.
  for (const relative of [`package-settings/${a.id}.json`, `package-grants/${a.id}.json`,
    `overrides/agents/${a.id}`, `agent/agents/${a.id}.md`, `instructions/${a.id}.md`,
    `agent/skills/${a.id}`, `agents/legacy/${a.id}.md`]) {
    try { fs.lstatSync(path.join(profile, relative)); throw Error('Identity has existing local records') }
    catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  if (kind === 'agent') for (const name of ['assignments.json','outbound-policy.json']) {
    const file = path.join(profile,name)
    let stat
    try { stat = fs.lstatSync(file) } catch (error) { if (error.code === 'ENOENT') continue; throw error }
    if (!stat.isFile() || stat.nlink !== 1 || fs.realpathSync.native(file) !== file) throw Error('Unsafe identity record')
    const data = JSON.parse(fs.readFileSync(file,'utf8'))
    if (Object.hasOwn(data.roles ?? {}, a.id)) throw Error('Identity has existing local records')
  }
  const provenanceDir = path.join(profile, 'generated-provenance')
  directory(provenanceDir)
  const record = path.join(provenanceDir, `${kind}-${a.id}.json`)
  const digest = createHash('sha256').update(JSON.stringify([kind,a.id,a.description,a.instructions])).digest('hex')
  const metadata = JSON.stringify({schema:1, origin:'generated', kind, id:a.id, digest}, null, 2) + '\n'
  fs.writeFileSync(record, metadata, {flag:'wx',mode:0o600})
  try {
    if (kind === 'agent') {
      const result = createPackage()
      if (!result?.ok) throw Error('Package creation failed')
    } else {
      directory(path.dirname(target))
      fs.mkdirSync(target, {mode:0o700})
      const body = `---\nname: ${a.id}\ndescription: ${JSON.stringify(a.description)}\n---\n\n${a.instructions.trim()}\n`
      fs.writeFileSync(path.join(target,'SKILL.md'), body, {flag:'wx',mode:0o600})
    }
  } catch (error) {
    // Remove only the provenance record created by this invocation.
    fs.unlinkSync(record)
    throw error
  }
  return {ok:true,id:a.id,action:a.action,origin:'generated',active:false}
}

export async function autonomousDraftAllowed(profile, readTrust) {
  try {
    const reader = readTrust ?? (await import('./trust-profile.mjs')).readTrust
    const trust = await reader(profile)
    return trust?.configured === true && trust?.mode === 'autonomous'
  } catch { return false }
}
