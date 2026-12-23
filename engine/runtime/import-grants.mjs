import fs from 'node:fs'
import {join,dirname} from 'node:path'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'

const hash=s=>createHash('sha256').update(s).digest('hex')

import {capabilityIds,effectiveCapabilities} from '../capabilities.mjs'
const allowed=new Set(capabilityIds)
function grants(profileDir,role,requests){
 const file=join(profileDir,'agents','legacy','permissions.json')
 if(!fs.existsSync(file))return {requests,capabilities:[],paths:[]}
 const doc=JSON.parse(safeRead(file,2097152));assert(doc.schemaVersion===1&&Array.isArray(doc.grants),'Invalid legacy permissions')
 const manifest=JSON.parse(safeRead(join(profileDir,'migrations','legacy','manifest.json'),2097152))
 const roleManifest=JSON.parse(safeRead(join(profileDir,'agents','legacy','manifest.json'),2097152))
 assert(typeof doc.planHash==='string'&&/^[a-f0-9]{64}$/.test(doc.planHash)&&doc.planHash===manifest.planHash,'Invalid permission plan hash')
 assert(typeof doc.sourceHash==='string'&&/^[a-f0-9]{64}$/.test(doc.sourceHash)&&Number.isInteger(doc.sourceMatches)&&doc.sourceMatches>0,'Permission source verification missing')
 const payload={schemaVersion:doc.schemaVersion,planHash:doc.planHash,sourceHash:doc.sourceHash,sourceMatches:doc.sourceMatches,roles:doc.roles,grants:doc.grants}
 assert(typeof doc.confirmationHash==='string'&&/^[a-f0-9]{64}$/.test(doc.confirmationHash)&&hash(JSON.stringify(payload))===doc.confirmationHash,'Permission confirmation hash mismatch')
 assert(Array.isArray(doc.roles),'Invalid permission role summary')
 const manifestRole=roleManifest.roles.find(x=>x.id===role),declared=doc.roles.find(x=>x?.id===role)
 assert(manifestRole&&declared&&declared.model===manifestRole.model&&Array.isArray(declared.requests)&&declared.requests.every(x=>allowed.has(x)),'Permission role request mismatch')
 if(Array.isArray(manifestRole.requests)&&manifestRole.requests.length)assert(declared.requests.every(x=>manifestRole.requests.includes(x)),'Permission request exceeds imported manifest')
 const effectiveRequests=Array.isArray(manifestRole.requests)&&manifestRole.requests.length?manifestRole.requests:declared.requests
 const row=doc.grants.find(x=>x?.role===role);if(!row)return {requests:effectiveRequests,capabilities:[],paths:[]}
 assert(Array.isArray(row.capabilities),'Invalid role grants')
 return {requests:effectiveRequests,capabilities:effectiveCapabilities({requested:effectiveRequests,installed:effectiveRequests,policy:effectiveRequests,approved:[...new Set(row.capabilities)].filter(x=>allowed.has(x))}),paths:Array.isArray(row.paths)?row.paths.filter(x=>typeof x==='string'&&x.length<513&&!x.startsWith('/')&&!x.includes('..')):[]}
}
export function legacyRoleAccess(agentDir,role){
 assert(/^legacy-[a-z0-9-]{1,40}$/.test(role),'Invalid imported role name')
 const manifest=JSON.parse(safeRead(join(agentDir,'..','agents','legacy','manifest.json'),2097152))
 assert(manifest.schemaVersion===1&&Array.isArray(manifest.roles),'Unsupported legacy role manifest')
 const item=manifest.roles.find(x=>x.id===role)
 assert(item&&item.file==='agents/legacy/'+role+'.md','Imported role is not in the verified manifest')
 return grants(dirname(agentDir),role,Array.isArray(item.requests)?item.requests:[])
}
function safeRead(file,max=524288){const s=fs.lstatSync(file);assert(s.isFile()&&s.nlink===1&&s.size<=max&&fs.realpathSync.native(file)===file,'Unsafe legacy role file');return fs.readFileSync(file,'utf8')}

