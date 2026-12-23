// Run from the checkout with an isolated, installed engine's dependencies.
import fs from 'node:fs'
import path from 'node:path'
import {registerHooks} from 'node:module'
import {spawn} from 'node:child_process'
import {pathToFileURL} from 'node:url'
const modules=process.env.NEOPI_TEST_NODE_MODULES
if(!modules||!path.isAbsolute(modules))throw Error('Set NEOPI_TEST_NODE_MODULES to the isolated release node_modules directory')
const base=pathToFileURL(path.resolve(modules,'../package.json')).href
fs.mkdirSync('.qa/swarm-demo',{recursive:true})
registerHooks({resolve(id,c,next){return next(id,(id.startsWith('@earendil-works/')||id.startsWith('typebox'))?{...c,parentURL:base}:c)}})
const dir='../engine/swarm/src/task-graph/'
const {createSwarmPump}=await import(dir+'scheduler.ts')
const {visibleTaskRows,prioritizeActiveTasks}=await import('../engine/extensions/neopi-ui/task-activity.mjs')
const {project}=await import(dir+'presentation.ts')
const tasks=['compare','alpha','beta'].map((id,i)=>({
id,title:['Compare annual plans','Alpha  /  setup + subscription','Beta  /  promotional rate'][i],parent:i?'compare':undefined,
goal:['Compare verified totals','Include the setup fee','Apply 10% off for three months'][i],
description:['Measure the annual price difference','Plan A: 12 months and one setup fee','Plan B: three reduced and nine full payments'][i],
scope:'12 months, RUB',inputs:[['Alpha, Beta','12 000 + 3 000 per month','4 200 per month'][i]],constraints:['Use integer currency units'],
revision:1,attempts:[],criteria:[{id:'check',text:'Verify total'}],outputs:[{id:'sum',text:'Amount in RUB'}],evidence:[],required:true,dependencies:[],swarm:{id,attempt:'run-'+id,annotation:{},budget:{rationale:'Local calculation',...Object.fromEntries('toolCalls elapsedMs tokens contextPercent resultBytes retries stagnationCalls'.split(' ').map(k=>[k,{recommended:5,warning:8,hard:10}]))},owner:id+'-worker',role:i?'reader':'mini-analyst',objective:'compare',taskRevision:1}}))
const g={nativeCoverage:true,objective:'compare',root:'compare',tasks,swarm:{width:2,enabled:true},dispatches:[],revision:1}
const live=[],events=[],results={}
const theme={bold:s=>s,fg:(k,s)=>'\x1b[38;2;'+({border:'78;90;138',accent:'174;155;255',muted:'148;171;205',dim:'147;164;190',success:'99;231;181',warning:'249;202;116',error:'255;112;144'}[k]||'123;211;255')+'m'+s+'\x1b[0m'}
function record(id,state){
 const view=()=>project({graph:g},live,'local')
 const v=view()
 const rows=visibleTaskRows(v.rows,g).map(r=>({id:r.task.id,title:({compare:'Сравнить стоимость',alpha:'Тариф Alpha',beta:'Тариф Beta'})[r.task.id],agent:r.task.swarm.owner,status:({running:'active',accepted:'done'})[r.status]||r.status}))
 events.push({id,state,time:performance.now(),results:{...results},active:live.length,queue:v.swarm,tasks:prioritizeActiveTasks(rows,g)})
 fs.writeFileSync('.qa/swarm-demo/events.json',JSON.stringify(events))
 console.log(id,state,live.length,results)
}
const pump=createSwarmPump({get:()=>g,capacity:()=>2,cwd:()=>process.cwd(),fault:e=>{console.error(e);process.exit(1)},
append(e){if(e.action!=='attempt')throw Error('unexpected');tasks.find(t=>t.id===e.id).attempts.push({id:e.attempt,owner:e.owner,role:e.role})},
async launch(q){
 const t=tasks.find(t=>t.id===q.id)
 const expr={alpha:'12000+3000*12',beta:'4200*9+3780*3',compare:results.beta+'-'+results.alpha}[q.id]
 const proc=spawn(process.execPath,['-e','console.log('+expr+')'],{windowsHide:true,env:{SystemRoot:process.env.SystemRoot}})
 const a={title:q.owner,name:q.owner,id:q.id,role:q.role,execution:q.attempt,status:'running'}
 live.push(a)
 const d={session:'local',slots:[{}],result:[{receipt:q.attempt}],settlement:[]}
 t.attempts[0].binding={dispatch:g.dispatches.push(d),index:0}
 record(q.id,'start')
 return {completion:new Promise((resolve,reject)=>{
 let buf='';proc.stdout.on('data',data=>buf+=data);proc.on('error',reject);proc.on('close',code=>{
 try{
 if(code||Number(buf)!==({alpha:48000,beta:49140,compare:1140}[q.id]))throw Error('calculation')
 results[q.id]=Number(buf)
 d.settlement[0]={outcome:'success'}
 t.artifact=Number(buf)+' RUB';t.acceptance={};t.evidence=['criterion','result'].map((kind,i)=>({kind,target:i?'sum':'check',taskRevision:1,artifact:t.artifact,status:'pass',ref:'verified'}))
 live.splice(live.indexOf(a),1)
 if(q.id==='compare')g.finish={outcome:'SUCCESS'}
 record(q.id,'done');resolve()
 }catch(err){reject(err)}})})}
}})
record('compare','ready')
pump.request()
