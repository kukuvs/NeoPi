import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { effectivePackage, resourceDigest } from './packages.mjs'

const ALLOWED = new Set(['workspace.read','workspace.grep','workspace.find','workspace.list','workspace.write','workspace.edit','code.search','git.read','context.search'])
const ALIASES = Object.freeze({read:'workspace.read',grep:'workspace.grep',find:'workspace.find',ls:'workspace.list',write:'workspace.write',edit:'workspace.edit',code_search:'code.search',git_read:'git.read',ctx_search:'context.search'})
const canonical = x => Object.hasOwn(ALIASES,x) ? ALIASES[x] : x
const requestedCapabilities = pkg => new Set([...pkg.tools.required,...pkg.tools.optional].map(canonical))
const ID = /^[a-z][a-z0-9-]{0,47}$/
const EMPTY = () => ({capabilities:[],paths:[]})
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
function checkPath(target, optional = false) {
  if (!path.isAbsolute(target)) throw Error('Profile must be absolute')
  const resolved = path.resolve(target), root = path.parse(resolved).root
  let current = root
  for (const part of resolved.slice(root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current,part)
    let stat
    try { stat = fs.lstatSync(current) } catch (e) { if (optional && e.code === 'ENOENT') return false; throw e }
    if (stat.isSymbolicLink()) throw Error('Links are not allowed')
  }
  return true
}
function validId(id) { return typeof id === 'string' && ID.test(id) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(id) }
function selected(profile,id) {
  if (!validId(id)) throw Error('Invalid package id')
  const pkg = effectivePackage(profile,id)
  if (!pkg) throw Error('Package unavailable or invalid')
  return pkg
}
function fingerprint(profile,pkg) {
  return hash({schema:pkg.schema,id:pkg.id,version:pkg.version,description:pkg.description,category:pkg.category,competencies:pkg.competencies,model:pkg.model,tools:pkg.tools,skills:pkg.skills,mcp:pkg.mcp,policies:pkg.policies,knowledge:pkg.knowledge,instructions:pkg.instructions,resources:resourceDigest(pkg,profile)})
}
function fileFor(profile,id) { return path.join(profile,'package-grants',`${id}.json`) }
function getRecord(profile,id) {
  const file = fileFor(profile,id)
  if (!checkPath(file,true)) return null
  const st = fs.lstatSync(file)
  if (!st.isFile() || st.nlink !== 1 || st.size > 65536) throw Error('Invalid grant record')
  const data = JSON.parse(fs.readFileSync(file,'utf8'))
  if (!data || data.schema !== 1 || data.id !== id || !/^[a-f0-9]{64}$/.test(data.fingerprint) || !Array.isArray(data.capabilities) || !Array.isArray(data.paths)) throw Error('Invalid grant record')
  if (data.capabilities.some(x=>!ALLOWED.has(x)) || data.paths.some(x=>!validPath(x))) throw Error('Invalid grant record')
  return data
}
function validPath(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 512 && !path.isAbsolute(value) && !path.win32.isAbsolute(value) && !/[\x00-\x1f\x7f,:]/.test(value) && !value.split(/[\\/]/).some(x=>!x || x==='.' || x==='..' || /[. ]$/.test(x) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(x) || /[<>"|?*]/.test(x))
}
function parse(args) {
  if (!Array.isArray(args) || args.some(x=>typeof x!=='string') || !['plan','allow','revoke'].includes(args[0]) || !validId(args[1])) throw Error('Invalid grant command')
  const options = {}
  for (let i=2;i<args.length;i+=2) {
    const key=args[i], value=args[i+1]
    if (!['--tools','--paths','--plan'].includes(key) || value===undefined || Object.hasOwn(options,key)) throw Error('Invalid grant options')
    options[key]=value
  }
  const csv = (s) => s ? s.split(',') : []
  const capabilities=csv(options['--tools']).map(canonical), paths=csv(options['--paths'])
  if (new Set(capabilities).size!==capabilities.length || capabilities.some(x=>!ALLOWED.has(x))) throw Error('Invalid capabilities')
  if (new Set(paths).size!==paths.length || paths.some(x=>!validPath(x))) throw Error('Invalid assigned paths')
  return {action:args[0],id:args[1],capabilities:capabilities.sort(),paths:paths.sort(),confirmation:options['--plan']}
}
function prepare(profile,request) {
  checkPath(profile)
  const pkg=selected(profile,request.id), record=getRecord(profile,request.id), digest=fingerprint(profile,pkg)
  const requested=requestedCapabilities(pkg)
  if (request.capabilities.some(x=>!requested.has(x))) throw Error('Capability not requested by package')
  if (request.paths.length && !request.capabilities.some(x=>x==='workspace.write'||x==='workspace.edit')) throw Error('Paths require a write or edit request')
  const proposal={schema:1,id:pkg.id,fingerprint:digest,capabilities:request.capabilities,paths:request.paths}
  const prior=record ? hash(record) : ''
  return {proposal,allowPlan:hash({action:'allow',proposal,prior}),revokePlan:hash({action:'revoke',id:pkg.id,fingerprint:digest,prior})}
}
export function packageGrants(profile,pkg) {
  try {
    if (!pkg || !validId(pkg.id)) return EMPTY()
    const actual=selected(profile,pkg.id), digest=fingerprint(profile,actual)
    if (fingerprint(profile,pkg)!==digest) return EMPTY()
    const record=getRecord(profile,pkg.id)
    if (!record || record.fingerprint!==digest) return EMPTY()
    const requested=requestedCapabilities(actual)
    if (record.capabilities.some(x=>!requested.has(x))) return EMPTY()
    return {capabilities:[...record.capabilities],paths:[...record.paths]}
  } catch { return EMPTY() }
}
export function grantCommand(profile,args) {
  try {
    const request=parse(args), plan=prepare(profile,request)
    if (request.action==='plan') return {ok:true,...plan}
    if (request.action==='allow' && request.confirmation!==plan.allowPlan || request.action==='revoke' && request.confirmation!==plan.revokePlan) throw Error('Plan confirmation does not match')
    const dir=path.join(profile,'package-grants'), file=fileFor(profile,request.id)
    if (request.action==='revoke') {
      if (checkPath(file,true)) fs.unlinkSync(file)
    } else {
      if (!checkPath(dir,true)) fs.mkdirSync(dir,{recursive:false})
      checkPath(dir)
      const tmp=path.join(dir,`.${randomUUID()}.tmp`)
      try { fs.writeFileSync(tmp,JSON.stringify(plan.proposal)+'\n',{flag:'wx',mode:0o600}); fs.renameSync(tmp,file) } finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp) }
    }
    return {ok:true,id:request.id,action:request.action}
  } catch (e) { return {ok:false,error:String(e?.message ?? 'Grant operation failed')} }
}
