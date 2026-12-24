import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {createHash,randomUUID} from 'node:crypto'
import {effectivePackage,resourceDigest} from './packages.mjs'
import {projectedPackages} from './package-migration.mjs'
import {legacyRoleAccess} from './import-grants.mjs'
import {packageGrants} from './package-grants.mjs'
import {connectorRoleBindings} from './connectors.mjs'
import {modelPin} from '../profile.mjs'
import {consentSuffix} from '../core/prompt.mjs'

const MODES=new Set(['safe','balanced','autonomous','custom'])
const ID=/^[a-z][a-z0-9-]{0,47}$/
const HASH=/^[a-f0-9]{64}$/
const caps={read:'workspace.read',grep:'workspace.grep',find:'workspace.find',ls:'workspace.list',write:'workspace.write',edit:'workspace.edit',ctx_search:'context.search',code_search:'code.search',git_read:'git.read',role_memory:'memory.role.read'}
const canon=x=>Object.hasOwn(caps,x)?caps[x]:x
const hash=x=>createHash('sha256').update(typeof x==='string'?x:JSON.stringify(x)).digest('hex')
const sorted=x=>[...new Set(x)].sort()
const editorial=x=>String(x).replaceAll('\r\n','\n').split('\n').map(s=>s.trimEnd()).filter(s=>s.trim()).join('\n').trim()
function checkedPath(file,optional=false){
 if(typeof file!=='string'||!path.isAbsolute(file)||path.resolve(file)!==file)throw Error('Expected absolute profile path')
 const root=path.parse(file).root
 let p=root
 for(const part of file.slice(root.length).split(path.sep).filter(Boolean)){
  p=path.join(p,part)
  try{if(fs.lstatSync(p).isSymbolicLink())throw Error('Unsafe trust path')}catch(e){if(optional&&e.code==='ENOENT')return false;throw e}
 }
 return true
}
function read(file,fallback){
 if(!checkedPath(file,true))return fallback
 const s=fs.lstatSync(file)
 if(!s.isFile()||s.nlink!==1||s.size>4*1024*1024||fs.realpathSync.native(file)!==file)throw Error('Unsafe trust file')
 return JSON.parse(fs.readFileSync(file,'utf8'))
}
function write(file,data){
 checkedPath(file,true)
 const tmp=file+'.'+randomUUID()+'.tmp'
 try{fs.writeFileSync(tmp,JSON.stringify(data,null,2)+'\n',{flag:'wx',mode:0o600});fs.renameSync(tmp,file)}
 finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp)}
}
const fileFor=p=>path.join(p,'trust-policy.json')
export function readTrust(profile){
 const doc=read(fileFor(profile),null)
 if(!doc)return {mode:'safe',configured:false,roles:[]}
 if(doc.schema!==1||!MODES.has(doc.mode)||!Array.isArray(doc.roles)||typeof doc.configured!=='boolean'||doc.roles.some(r=>!r||!ID.test(r.id)||!HASH.test(r.fingerprint))||new Set(doc.roles.map(r=>r.id)).size!==doc.roles.length)throw Error('Invalid trust policy')
 return {...doc,roles:doc.roles.map(r=>({...r}))}
}
function defaults(profile){
 const config=read(path.join(profile,'assignments.json'),{})
 const admins=read(fileURLToPath(new URL('../packs/admin-compatibility.json',import.meta.url)),{})
 const reader={model:'openai/gpt-6-luna',thinking:'off'}
 const pins={...admins,reader,writer:reader,'mini-analyst':reader,
  coordinator:{model:config.coordinatorModel??'openai/gpt-6.1-sol',thinking:'medium'},
  'memory-editor':{model:config.memoryModel??config.roles?.reader?.model??reader.model,thinking:'off'}}
 return {config,pins}
}
function roleSource(profile,id,projections){
 const pkg=effectivePackage(profile,id)
 if(pkg?.origin==='core')return {pkg,origin:'core'}
 const setting=read(path.join(profile,'package-settings',id+'.json'),{})
 const old=setting.previousId??(id.startsWith('legacy-')?id:null)
 if(!old||!/^legacy-[a-z][a-z0-9-]{0,39}$/.test(old))return null
 const migration=read(path.join(profile,'migrations','legacy','manifest.json'),null)
 if(migration?.schema!==1||!HASH.test(migration.planHash)||!HASH.test(migration.sourceHash)||!Array.isArray(migration.roles))return null
 const roleFile=path.join(profile,'agents','legacy',old+'.md')
 const manifestFile=path.join(profile,'agents','legacy','manifest.json')
 for(const file of [roleFile,manifestFile]){
  if(!checkedPath(file,true))return null
  const stat=fs.lstatSync(file),relative=path.relative(profile,file)
  if(!stat.isFile()||stat.nlink!==1||stat.size>4*1024*1024||hash(fs.readFileSync(file).toString('utf8'))!==migration.snapshot?.[relative])return null
 }
 if(!migration.roles.some(r=>r.id===old&&r.file==='agents/legacy/'+old+'.md'))return null
 const original=projections(old).get(old)
 if(!original||![original.id,old].includes(id))return null
 const active=pkg??(id===old?{...original,id,origin:'migration'}:null)
 if(!active||editorial(active.instructions)!==editorial(original.instructions))return null
 if(!pkg&&checkedPath(path.join(profile,'package-settings','migration.complete'),true))return null
 // Existing permissions remain independently verified and bounded.
 const legacy=legacyRoleAccess(path.join(profile,'agent'),old)
 if(pkg&&!checkedPath(path.join(profile,'package-settings','migration.complete'),true))return null
 return {pkg:active,origin:'personal',legacy,original,setting}
}
function inventory(profile,only){
 checkedPath(profile)
 if(only?.some(id=>typeof id!=='string'||!ID.test(id)))throw Error('Invalid role')
 const {config,pins}=defaults(profile)
 let projected
 const projections=id=>only&&id&&!projected?new Map(projectedPackages(profile,[],id).map(p=>[p.previousId,p])):projected??=new Map(projectedPackages(profile).map(p=>[p.previousId,p]))
 const ids=new Set(Object.keys(pins))
 if(!only){
  for(const root of [path.join(import.meta.dirname,'..','agents'),path.join(profile,'packages')]){
   if(checkedPath(root,true))for(const ent of fs.readdirSync(root,{withFileTypes:true}))if(ent.isDirectory()&&ID.test(ent.name))ids.add(ent.name)
  }
  if(!checkedPath(path.join(profile,'package-settings','migration.complete'),true)&&checkedPath(path.join(profile,'agents','legacy','manifest.json'),true))for(const p of projections().values())ids.add(p.previousId)
 }
 const grants=read(path.join(profile,'connectors-policy.json'),{grants:[]}).grants??[]
 const result=new Map()
 for(const id of only??ids){
  const source=roleSource(profile,id,projections)
  if(!source)continue
  const {pkg,origin}=source
  const state=read(path.join(profile,'package-settings',id+'.json'),{})
  if(state.disabled||state.quarantined)continue
  const pin=modelPin(state.model?{model:state.model,thinking:state.thinking??'off'}:config.roles?.[id]??pkg.pin??pins[id]??config.classes?.[pkg.model.class]??config.roles?.reader??pins.reader)
  const requested=sorted([...pkg.tools.required,...pkg.tools.optional].map(canon))
  const own=pkg.dir?packageGrants(profile,pkg):{capabilities:[],paths:[]}
  const inherited=source.legacy??{capabilities:[],paths:[]}
  const paths=sorted([...own.paths,...inherited.paths])
  const capabilities=sorted([...own.capabilities,...inherited.capabilities].filter(c=>requested.includes(c)&&c!=='git.read'&&(!['workspace.write','workspace.edit'].includes(c)||paths.length)))
  const ops=connectorRoleBindings(id,grants).entries.map(x=>x.operationHash).sort()
  const personal=readText(path.join(profile,'instructions',id+'.md'))
  const resources=pkg.dir?resourceDigest(pkg,profile):''
  const implicitTools=id==='coordinator'?requested:id==='mini-analyst'&&config.contextMode===true?['ctx_execute','ctx_search']:
   id==='reader'&&process.env.NEOPI_READER_FILE?['neopi_read']:[]
  const readerFile=id==='reader'&&process.env.NEOPI_READER_FILE?process.env.NEOPI_READER_FILE:null
  if(readerFile&&(!/^[^.:/\\-][^:]*$/u.test(readerFile)||/[\x00-\x1f]/u.test(readerFile)))throw Error('Invalid reader file')
  const scope={origin,description:pkg.description,competencies:pkg.competencies,sourceId:source.original?.previousId??id,model:pin.model,thinking:pin.thinking,
   requested,tools:capabilities,implicitTools,paths,operations:ops,skills:sorted([...pkg.skills.required,...pkg.skills.optional]),
   mcp:sorted([...pkg.mcp.required,...pkg.mcp.optional]),policies:sorted(pkg.policies),knowledge:sorted(pkg.knowledge??[]),
   resources,contextMode:config.contextMode===true&&id==='mini-analyst',readerFile,instructions:hash(editorial(pkg.instructions)),personal:hash(editorial(personal)),
   rules:hash(consentSuffix({profile,role:id}))}
  const categories=['role_instructions','task_data',...(capabilities.length||ops.length||implicitTools.length?['tool_data']:[])]
  result.set(id,{id,origin,model:pin.model,thinking:pin.thinking,capabilities,implicitTools,readerFile,paths,operations:ops,categories,
   fingerprint:hash(scope),pkg,personal,scope})
 }
 return result
}
function readText(file){
 if(!checkedPath(file,true))return ''
 const s=fs.lstatSync(file)
 if(!s.isFile()||s.nlink!==1||s.size>65536||fs.realpathSync.native(file)!==file)throw Error('Unsafe role instructions')
 return fs.readFileSync(file,'utf8').trim()
}
function summarize(d,mode){
 const capabilities=d.capabilities
 const operations=d.operations
 const categories=d.categories
 return {id:d.id,origin:d.origin,model:d.model,thinking:d.thinking,capabilities,implicitTools:d.implicitTools,readerFile:d.readerFile,paths:capabilities.some(c=>['workspace.write','workspace.edit'].includes(c))?d.paths:[],operations,categories,fingerprint:d.fingerprint}
}
function compatible(d,mode){
 return !(mode==='safe'&&d.capabilities.some(c=>['workspace.write','workspace.edit'].includes(c)))&&(['autonomous','custom'].includes(mode)||!d.operations.length)
}
function optionsFor(options){
 if(!options||typeof options!=='object'||Array.isArray(options)||Object.keys(options).some(k=>!['mode','roles'].includes(k))||!MODES.has(options.mode))throw Error('Invalid trust options')
 if(options.roles!==undefined&&(!Array.isArray(options.roles)||options.roles.some(x=>typeof x!=='string'||!ID.test(x))||new Set(options.roles).size!==options.roles.length))throw Error('Invalid trust roles')
 return options
}
export function trustPlan(profile,options){
 const {mode,roles}=optionsFor(options), all=inventory(profile), ids=roles===undefined?[...all.values()].filter(d=>compatible(d,mode)).map(d=>d.id):sorted(roles)
 const entries=ids.sort().map(id=>{const d=all.get(id);if(!d||!compatible(d,mode))throw Error('Unverified, unavailable or incompatible role: '+id);return summarize(d,mode)})
 const current=readTrust(profile)
 const proposal={schema:1,mode,configured:true,roles:entries}
 const confirmation=hash({action:'allow',profile:hash(profile),prior:hash(current),proposal})
 return {proposal,confirmation}
}
export function applyTrust(profile,options,confirmation){
 const plan=trustPlan(profile,options)
 if(confirmation!==plan.confirmation)throw Error('Trust plan changed; review a new plan')
 write(fileFor(profile),plan.proposal)
 return readTrust(profile)
}
export function revokeTrustPlan(profile){
 const current=readTrust(profile)
 return {confirmation:hash({action:'revoke',profile:hash(profile),prior:hash(current)})}
}
export function revokeTrust(profile,confirmation){
 if(revokeTrustPlan(profile).confirmation!==confirmation)throw Error('Trust revocation plan changed')
 write(fileFor(profile),{schema:1,mode:'safe',configured:false,roles:[]})
 return readTrust(profile)
}
// Returns only an exact, currently valid owner-approved role contract.
export function trustStatus(profile,role,provider,model){
 try{
  const policy=readTrust(profile)
  if(!policy.configured)return {allowed:false,reason:'no_trust'}
  const entry=policy.roles.find(r=>r.id===role)
  if(!entry)return {allowed:false,reason:'role'}
  if(entry.model!==provider+'/'+model)return {allowed:false,reason:'model'}
  const current=inventory(profile,[role]).get(role)
  if(!current||!compatible(current,policy.mode)||entry.fingerprint!==current.fingerprint||hash(entry)!==hash(summarize(current,policy.mode)))return {allowed:false,reason:'trust_changed'}
  return {allowed:true,reason:'trust_bound',contract:entry,descriptor:current}
 }catch{return {allowed:false,reason:'invalid_trust'}}
}
// Validate the full approved inventory in one pass for owner-reviewed workspace plans.
export function trustedInventory(profile){
 const policy=readTrust(profile)
 if(!policy.configured)return []
 const all=inventory(profile)
 return policy.roles.flatMap(entry=>{
  const current=all.get(entry.id)
  return current&&compatible(current,policy.mode)&&hash(entry)===hash(summarize(current,policy.mode))?[current]:[]
 })
}
