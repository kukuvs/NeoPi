import fs from 'node:fs'
import path from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'

const hash=b=>createHash('sha256').update(b).digest('hex')
const json=x=>JSON.stringify(x,null,2)+'\n'
const inside=(root,file)=>{const r=path.relative(root,file);return r!==''&&!path.isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+path.sep)}
const safeName=s=>String(s).normalize('NFKC').toLowerCase().replace(/[^a-z0-9-]+/g,'-').replace(/^-+|-+$/g,'').slice(0,48)
function sensitive(rel){const parts=rel.split(/[\\/]/).map(x=>x.toLowerCase()),base=parts.at(-1);return parts.some(x=>['auth','history','sessions','session-store','.cache','credentials'].includes(x))||/^(auth|credentials|api[-_]?key|token|secret)([-_.].*)?$/i.test(base)||/\.(db|sqlite|log)$/i.test(base)}
function credentialLike(text){return /(?:\bsk-[A-Za-z0-9_-]{20,}|\bgh[pousr]_[A-Za-z0-9]{20,}|\bAKIA[0-9A-Z]{16}\b|\bBearer\s+[A-Za-z0-9._~-]{20,}|\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret)\s*[:=]\s*["']?[A-Za-z0-9._~+/=-]{16,})/i.test(text)}
function suspiciousFile(file){try{return credentialLike(fs.readFileSync(file,'utf8'))}catch{return true}}
function checkedRoot(dir){assert(path.isAbsolute(dir),'Source must be an absolute path');const real=fs.realpathSync.native(dir);assert(real===path.resolve(dir)&&fs.lstatSync(real).isDirectory(),'Unsafe source directory');return real}
function sourceFiles(root){const out=[];function walk(dir){for(const ent of fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){assert(!ent.isSymbolicLink(),'Source contains a link');const p=path.join(dir,ent.name),rel=path.relative(root,p);if(sensitive(rel))continue;if(ent.isDirectory())walk(p);else if(ent.isFile()){assert(fs.lstatSync(p).nlink===1,'Hard-linked source file rejected');if(!suspiciousFile(p))out.push(p)}}}walk(root);return out}
function skippedCount(root){let n=0;function walk(dir){for(const e of fs.readdirSync(dir,{withFileTypes:true})){assert(!e.isSymbolicLink(),'Source contains a link');const p=path.join(dir,e.name);if(sensitive(path.relative(root,p))){n++;continue}if(e.isDirectory())walk(p);else if(e.isFile()&&suspiciousFile(p))n++}}walk(root);return n}
function snapshot(root){return hash(sourceFiles(root).map(f=>path.relative(root,f).replaceAll('\\','/')+'\0'+hash(fs.readFileSync(f))).join('\0'))}
function captureSource(root){const rows=[];for(const file of sourceFiles(root)){const rel=path.relative(root,file).replaceAll('\\','/'),bytes=fs.readFileSync(file);assert(!credentialLike(bytes.toString('utf8')),'Sensitive file rejected');rows.push([rel,bytes])}return {rows,hash:hash(rows.map(([rel,bytes])=>rel+'\0'+hash(bytes)).join('\0'))}}
function atomic(file,data){const tmp=file+'.'+randomUUID();fs.writeFileSync(tmp,data,{flag:'wx',mode:0o600,flush:true});fs.renameSync(tmp,file)}
function inspect(root,parseLegacy){
  const files=sourceFiles(root), agents=files.filter(f=>/\.md$/i.test(f)&&/(^|[\\/])agents[\\/]/i.test(f))
  const roles=[],warnings=[],rejected=[];for(const f of agents){const parsed=parseLegacy(fs.readFileSync(f,'utf8'));warnings.push(...(parsed.warnings??[]));rejected.push(...(parsed.rejected??[]));for(const r of parsed.roles??[]){warnings.push(...(r.warnings??[]));roles.push({...r,sourceName:r.sourceName??path.basename(f)})}}
  // Pi's real source root is ~/.pi/agent, so settings.json is directly at
  // sourceRoot. Also accept a parent fixture containing an `agent/` folder.
  const settingsFile=files.find(f=>path.basename(f).toLowerCase()==='settings.json'&&(path.dirname(f)===root||/(^|[\\/])agent[\\/]$/i.test(path.dirname(f))))
  let settings={};if(settingsFile){try{settings=JSON.parse(fs.readFileSync(settingsFile,'utf8'))}catch{throw Error('Invalid source settings JSON')}}
  const extensions=(settings.extensions??[]).filter(x=>typeof x==='string').map(x=>({name:path.basename(x),path:x}))
  const packages=(settings.packages??[]).map(x=>typeof x==='string'?x:x?.source).filter(x=>typeof x==='string'&&x.trim()).map(name=>({name,enabled:false}))
  const cleanSettings={};for(const k of ['defaultProvider','defaultModel','defaultThinkingLevel'])if(typeof settings[k]==='string')cleanSettings[k]=settings[k]
  const safeFiles=files.map(f=>path.relative(root,f).replaceAll('\\','/')).filter(f=>(/(^|\/)(skills|extensions)\//i.test(f))||f.toLowerCase()==='agents.md')
  const payload={schema:1,sourceHash:snapshot(root),roles,warnings,rejected,settings:cleanSettings,extensions,packages,files:safeFiles,skippedSensitive:skippedCount(root)}
  return {payload,hash:hash(json(payload))}
}
function paths(profile){const local=path.join(profile,'migrations','legacy'),manifest=path.join(local,'manifest.json');return {local,manifest}}
function currentHash(profile){const {manifest}=paths(profile);return fs.existsSync(manifest)?hash(fs.readFileSync(manifest)):null}
function copyLocal(sourceRoot,rel,dest,bytes){assert(typeof rel==='string'&&!path.isAbsolute(rel)&&!rel.split(/[\\/]/).some(x=>x==='..'||x==='.'),'Unsafe source path');const src=path.resolve(sourceRoot,rel);assert(inside(sourceRoot,src)&&fs.realpathSync.native(src)===src,'External source path rejected');const st=fs.lstatSync(src);assert(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1,'Only regular local files can be copied');assert(!sensitive(rel)&&!credentialLike(bytes.toString('utf8')),'Sensitive file rejected');fs.mkdirSync(path.dirname(dest),{recursive:true,mode:0o700});fs.writeFileSync(dest,bytes,{flag:'wx',mode:0o600})}
export function runMigration({action,source,planHash,profile,parseLegacy,doctor=()=>{}}){
  assert(['inspect','plan','apply','rollback'].includes(action),'Expected inspect|plan|apply|rollback')
  assert(path.isAbsolute(profile)&&fs.realpathSync.native(profile)===profile,'Invalid profile')
  if(action==='rollback')return rollback(profile,planHash,doctor)
  const root=checkedRoot(source),{payload,hash:planned}=inspect(root,parseLegacy)
  if(action==='inspect'){console.log(json({roles:payload.roles.length,settings:Object.keys(payload.settings),extensions:payload.extensions.length,packages:payload.packages.length,skippedSensitive:payload.skippedSensitive,warnings:payload.warnings.map(x=>String(x).split(':')[0]),rejected:payload.rejected.map(x=>x.reason)}));return}
  if(action==='plan'){console.log(json({hash:planned,sourceHash:payload.sourceHash,roles:payload.roles.length,settings:Object.keys(payload.settings),extensions:payload.extensions.length,packages:payload.packages.length,skippedSensitive:payload.skippedSensitive,warnings:payload.warnings.map(x=>String(x).split(':')[0]),rejected:payload.rejected.map(x=>x.reason),apply:`node neopi.mjs migrate apply --source <same-source> --plan ${planned}`}));return}
  assert(planHash===planned,'Plan hash mismatch; source changed or plan not confirmed')
  const {local,manifest}=paths(profile);assert(!fs.existsSync(local),'Migration already exists; rollback before reimport')
  const lock=path.join(profile,'running.lock');assert(!fs.existsSync(lock),'NeoPi is busy')
  const dest=path.join(local,'payload');fs.mkdirSync(dest,{recursive:true,mode:0o700})
  const created=[]
  try{
    const rolesDir=path.join(profile,'agents','legacy');fs.mkdirSync(rolesDir,{recursive:true,mode:0o700})
    const roleRows=[]
    for(const r of payload.roles){const id=safeName(r.id||r.name);assert(id,'Invalid role name');const file=path.join(rolesDir,id+'.md');assert(!fs.existsSync(file),'Role conflict: '+id);let model=r.model||payload.settings.defaultModel;if(typeof model==='string'&&!model.includes('/')&&payload.settings.defaultProvider)model=payload.settings.defaultProvider+'/'+model;assert(typeof model==='string'&&/^[\w.-]+\/[\w.-]+$/.test(model),'Role has no valid explicit model');const defaultThinking=['off','minimal','low','medium','high','xhigh'].includes(payload.settings.defaultThinkingLevel)?payload.settings.defaultThinkingLevel:'off';const thinking=['off','minimal','low','medium','high','xhigh'].includes(r.thinking)?r.thinking:defaultThinking;assert(['off','minimal','low','medium','high','xhigh'].includes(thinking),'Invalid thinking level');const requests=(Array.isArray(r.requests)?r.requests:[]).filter(x=>['workspace.read','workspace.grep','workspace.find','workspace.list','workspace.write','workspace.edit','context.search'].includes(x));const body=`---\nname: ${id}\ndescription: Imported Pi role ${JSON.stringify(r.sourceName)}\nmodel: ${model}\nthinking: ${thinking}\n---\n\n${r.instructions||''}\n`;atomic(file,body);created.push(file);roleRows.push({id,sourceName:r.sourceName,model,thinking,requests,file:path.relative(profile,file).replaceAll('\\','/')})}
    // Keep extension and package payloads inert. Never execute or activate imported code.
    const roleManifest=path.join(rolesDir,'manifest.json');assert(!fs.existsSync(roleManifest),'Role manifest conflict');const roleManifestData={schemaVersion:1,roles:roleRows};atomic(roleManifest,json(roleManifestData));created.push(roleManifest)
    const captured=captureSource(root)
    assert.equal(captured.hash,payload.sourceHash,'Source changed during migration; create a new plan')
    const capturedFiles=new Map(captured.rows)
    const copied=[]
    for(const rel of payload.files){const destFile=path.join(dest,rel);copyLocal(root,rel,destFile,capturedFiles.get(rel));copied.push(path.relative(profile,destFile))}
    const manifestData={schema:1,planHash:planned,sourceHash:payload.sourceHash,created:[...created.map(f=>path.relative(profile,f)),...copied],roles:roleRows,suggestedSettings:payload.settings,extensions:payload.extensions,packages:payload.packages.map(x=>({...x,enabled:false})),snapshot:{}};
    for(const f of [...created,...copied.map(x=>path.resolve(profile,x))])manifestData.snapshot[path.relative(profile,f)]=hash(fs.readFileSync(f))
    fs.mkdirSync(path.dirname(manifest),{recursive:true,mode:0o700});atomic(manifest,json(manifestData));doctor();console.log(json({applied:true,planHash:planned,roles:roleRows.length,extensions:payload.extensions.length,packages:payload.packages.length,packagesEnabled:false}))
  }catch(e){for(const f of created)if(fs.existsSync(f))fs.unlinkSync(f);fs.rmSync(local,{recursive:true,force:true});throw e}
}
function rollback(profile,planHash,doctor){const {local,manifest}=paths(profile);assert(fs.existsSync(manifest),'No migration to rollback');const data=JSON.parse(fs.readFileSync(manifest,'utf8'));if(planHash)assert(planHash===data.planHash,'Plan hash mismatch');const removed=[];for(const rel of data.created){const f=path.resolve(profile,rel);assert(inside(profile,f),'Invalid migration manifest path');if(fs.existsSync(f)){const bytes=fs.readFileSync(f);assert(hash(bytes)===data.snapshot[rel],'Rollback conflict: imported file changed');removed.push([f,bytes])}}const permission=path.join(profile,'agents','legacy','permissions.json');let permissionBytes=null;if(fs.existsSync(permission)){permissionBytes=fs.readFileSync(permission);const p=JSON.parse(permissionBytes);assert(p.planHash===data.planHash,'Permissions belong to another migration; deactivate before rollback')}try{if(permissionBytes)fs.unlinkSync(permission);for(const [f] of removed)fs.unlinkSync(f);fs.rmSync(local,{recursive:true,force:true});doctor()}catch(e){if(permissionBytes&&!fs.existsSync(permission))atomic(permission,permissionBytes);for(const [f,bytes] of removed){fs.mkdirSync(path.dirname(f),{recursive:true,mode:0o700});if(!fs.existsSync(f))atomic(f,bytes)}throw e}console.log(json({rolledBack:true,planHash:data.planHash}))}
