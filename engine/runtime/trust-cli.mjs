import {persistentRevokePlan,persistentPlan,applyPersistent,revokePersistent} from './persistent.mjs'
import {executionCLI} from './execution.mjs'
import assert from 'node:assert/strict'
import {readTrust,trustPlan,applyTrust,revokeTrustPlan,revokeTrust} from './trust-profile.mjs'
import {history,listLeases,revokeLease} from './trust-lease.mjs'

export function trustSummary(profile){
 const {mode,configured}=readTrust(profile)
 return {mode,configured,active:listLeases(profile).length}
}
export function trustCLI(profile,args){
 const [action='status',first,second,third]=args
 switch(action){
 case 'exec':return executionCLI(profile,args.slice(1))
 case 'workspace':{
   assert(['plan','apply','revoke'].includes(first)&&second,'trust workspace plan|apply|revoke <absolute-directory> [hash] [roles] [--tool-data]')
   if(first==='revoke'){
     assert(args.length===3||args.length===4,'Unexpected revocation arguments')
     return third===undefined?persistentRevokePlan(profile,second):revokePersistent(profile,second,third)
   }
   const rest=args.slice(first==='plan'?3:4)
   const extra=rest.at(-1)==='--tool-data'
   if(extra)rest.pop()
   assert(rest.length<=1,'Unexpected workspace arguments')
   const roles=rest[0]?.split(',')
   if(first==='plan')return persistentPlan(profile,second,roles,extra)
   return applyPersistent(profile,second,third,roles,extra)
 }
 case 'status':return trustSummary(profile)
 case 'leases':return listLeases(profile)
 case 'history':return history(profile).slice(-50)
 case 'explain':return history(profile).slice(-1)
 case 'stop':
   assert(args.length===2&&/^[a-f0-9-]{16,80}$/i.test(first),'Expected lease id')
   return {revoked:revokeLease(profile,first)}
 case 'revoke':
   assert(args.length<=2)
   return first ? revokeTrust(profile,first) : revokeTrustPlan(profile)
 case 'apply':
 case 'plan':{
   assert(['safe','balanced','autonomous','custom'].includes(first),'Expected mode')
   assert(args.length===(action==='plan'?3:4),'trust plan <mode> <role,role|verified> or trust apply <mode> <role,role|verified> <hash>')
   const options={mode:first}
   if(second!=='verified'){
     assert(/^[a-z][a-z0-9-]*(,[a-z][a-z0-9-]*)*$/.test(second),'Expected role IDs')
     options.roles=second.split(',')
   }
   return action==='plan'?trustPlan(profile,options):applyTrust(profile,options,third)
 }
 default:throw Error('trust workspace | status | leases | history | explain | stop <id> | plan | apply | revoke')
 }
}
