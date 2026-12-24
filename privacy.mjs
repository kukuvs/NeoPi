import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import assert from 'node:assert/strict'
import {engineModule} from './neopi.mjs'
const {instructionHash,outboundPlanHash,resolveOutboundInstructions,isOutboundAllowed}=await engineModule('outbound.mjs')

const args=process.argv.slice(2),[action]=args
const pairs=[]
for(let i=1;i<args.length;i++){
  const key=args[i]
  assert(key.startsWith('--')&&i+1<args.length&&!args[i+1].startsWith('--'),'Invalid privacy arguments')
  pairs.push([key.slice(2),args[++i]])
}
const options=Object.fromEntries(pairs)
assert(pairs.length===Object.keys(options).length,'Duplicate privacy argument')
assert(Object.keys(options).every(x=>['role','provider','model','plan'].includes(x)),'Unknown privacy option')
assert(['status','plan','allow','revoke'].includes(action),'Usage: node privacy.mjs status|plan|allow|revoke --role ROLE --provider PROVIDER --model MODEL [--plan HASH]')
const sourceRoot=import.meta.dirname
const home=path.resolve(process.env.NEOPI_HOME||(fs.existsSync(path.join(sourceRoot,'active.json'))?sourceRoot:path.join(os.homedir(),'.neopi')))
const profile=path.join(home,'profile'),policyFile=path.join(profile,'outbound-policy.json')
assert(path.isAbsolute(home)&&fs.existsSync(profile)&&fs.lstatSync(profile).isDirectory()&&fs.realpathSync.native(profile)===profile,'NeoPi profile is unavailable or redirected')
assert(!path.resolve(profile).startsWith(path.join(os.homedir(),'.pi')+path.sep),'Refusing a Pi profile')
const role=options.role,provider=options.provider,model=options.model
assert(typeof role==='string'&&/^[a-z][a-z0-9-]{0,47}$/.test(role),'Expected --role role-name')
assert(typeof provider==='string'&&/^[a-zA-Z0-9_.-]{1,100}$/.test(provider),'Invalid --provider')
assert(typeof model==='string'&&model.length<=160&&/^[a-zA-Z0-9_.-]+(?::[a-zA-Z0-9_.-]+)?$/.test(model),'Invalid --model')
const instructions=resolveOutboundInstructions(profile,role),binding=instructionHash(instructions)
function readPolicy(){if(!fs.existsSync(policyFile))return {schema:1,roles:{}};assert(fs.lstatSync(policyFile).isFile()&&fs.lstatSync(policyFile).nlink===1&&fs.realpathSync.native(policyFile)===policyFile,'Unsafe privacy policy');const value=JSON.parse(fs.readFileSync(policyFile,'utf8'));assert(value.schema===1&&value.roles&&typeof value.roles==='object'&&!Array.isArray(value.roles),'Invalid privacy policy');return value}
function planHash(op){return outboundPlanHash({action:op,role,provider,model,instructionHash:binding})}
if(action==='status'){
  const entry=readPolicy().roles[role]
  const allowed=isOutboundAllowed({},{profile,role,provider,model,instructions}).ok
  console.log(JSON.stringify({role,provider,model,allowed,instructionsMatch:entry?.instructionHash===binding}))
} else if(action==='plan'){
  console.log(JSON.stringify({role,provider,model,allowPlan:planHash('allow'),revokePlan:planHash('revoke')}))
} else {
  assert(options.plan===planHash(action),'Plan mismatch; create a fresh plan for the current role instructions and model')
  const policy=readPolicy()
  const roles={...policy.roles}
  const denied={...(policy.denied??{})},identity=provider+'/'+model
  const blocked=new Set(denied[role]??[])
  if(action==='allow'){
    roles[role]={allow:true,instructionHash:binding,provider,model}
    blocked.delete(identity)
  } else {
    if(roles[role]?.provider===provider&&roles[role]?.model===model)delete roles[role]
    blocked.add(identity)
  }
  denied[role]=[...blocked].sort()
  const result=JSON.stringify({schema:1,roles,denied},null,2)+'\n'
  const staged=path.join(profile,'.outbound-policy-'+process.pid+'.tmp')
  fs.writeFileSync(staged,result,{flag:'wx',mode:0o600})
  try { if(fs.existsSync(policyFile))fs.renameSync(staged,policyFile);else fs.linkSync(staged,policyFile) }
  finally { if(fs.existsSync(staged))fs.unlinkSync(staged) }
  console.log(JSON.stringify({action,role,provider,model,applied:true}))
}
