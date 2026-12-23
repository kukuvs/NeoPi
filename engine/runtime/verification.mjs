import {reviewer} from './reviewer.mjs'
import fs from 'node:fs'
import {join,resolve,relative} from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import {isDeepStrictEqual as same} from 'node:util'
import assert from 'node:assert/strict'

const hash=s=>createHash('sha256').update(s).digest('hex')
const reject=reason=>({block:true,reason})
const norm=s=>s.toLowerCase().replace(/\s+/g,'')
const parse=s=>JSON.parse(s.replace(/^\uFEFF/,''))
const asValue=s=>{try{return parse(s)}catch{return s.trim()}}
const regular=path=>{
 const st=fs.lstatSync(path)
 assert(st.isFile()&&st.nlink===1&&fs.realpathSync.native(path)===path&&st.size<=32*1024*1024,'Invalid evidence file')
 return fs.readFileSync(path)
}

export function contract(prompt,{outputs=[],localAnalysis=false,level,checks,coverage:requestedCoverage}={}){
 const high=/независим\S*\s+(?:ревьюер|агент|эксперт|проверяющ)|second reviewer|independent reviewer|high.risk|критическ\S* риск|production deploy/i.test(prompt)
 const numeric=/вычисл|статистик|посчита|подсч[её]т|агрегир|рассчита|calculat|aggregate|numeric|statistics|ctx_execute|context.mode/i.test(prompt)
 const none=/без провер(?:ки|ок)|не проверяй|no (?:checks?|verification)|do not verify/i.test(prompt)
 const single=/одн(?:у|а|ой|ого)\s+(?:независим\S*\s+)?проверк|(?:one|single|1)\s+(?:independent\s+)?(?:verification|check)|1\s+проверк/iu.test(prompt)
 const budget=none?0:Math.min(single?1:10,checks??2)
 assert(Number.isSafeInteger(budget)&&budget>=0&&budget<=10)
 const tier=high||level==='V3'?'V3':outputs.length||numeric?'V2':level??'V1'
 assert(['V1','V2','V3'].includes(tier))
 const coverage=requestedCoverage??(localAnalysis?'records':'result')
 assert(['records','result'].includes(coverage),'Invalid coverage mode')
 return {id:randomUUID(),request:hash(prompt),level:tier,outputs,checks:budget,coverage,
  compare:localAnalysis&&numeric&&tier!=='V1'&&budget>0&&outputs.length>0}
}

const schemas={
 records:'Return one JSON object with exactly: result (computed output), records (number of input records before filtering), method (short method name). For JSON arrays of objects, also return field (selected input key) and nonempty (rows where that key is neither null nor empty string). Compute counts from the original source independently.',
 result:'Return one JSON object with exactly: result (computed output) and method (short method name). Do not add a record count unless the active contract requests coverage="records".'
}
export function instruction(c,lead,canAnalyze){
 const base='Contract '+c.level+'. Declare sources, output, coverage, acceptance criteria and constraints in native packets. Verify against original inputs. Report gaps, never claim a missing check. Independent check budget at most '+c.checks+'; lower user limits prevail. Verify all source units against criteria before writing, reconcile included plus excluded with input size. Native write receipts include a hash; no extra tool call for it.'+(c.checks>1?' If a discrepancy is found, the same writer can correct its own unchanged output and verify the revision.':'')
 const review=c.level==='V3'?' Require a separate read-only reviewer task with title starting [review], distinct role, original sources and criteria. Dispatch only after all authors settle. Review the current output against the original sources. Any rewrite invalidates the review. No extra permissions.':''
 const format=' Run two ctx_execute calls on the same input. Primary first, then recompute independently with a different method from scratch, no shared intermediates. Each script emits only compact JSON. '+(schemas[c.coverage]??schemas.result)+' After confirmation write only result. No more analysis calls.'
 const analysis=c.compare?(lead?' Request one primary computation and one independent recomputation by the same worker. The runtime enforces the calculation schema internally. Do not prescribe scripts or require workers to repeat that schema. Read task_graph receipts after dispatch. Host artifacts with compared=true prove both results matched and coverage was checked against the declared input. Review task semantics separately. ':canAnalyze?format:''):''
 const scope=lead?' Require only user goals, policy checks and evidence necessary for correctness. Keep optional enrichment out of mandatory criteria and delegated deliverables. Report material uncertainty.':''
 return base+scope+review+analysis
}

// Independently count the selected input projection. Never evaluate worker source in this process.
export function coverage(bytes,file,report,mode='records'){
 assert(['records','result'].includes(mode),'Unknown coverage mode')
 assert(report&&typeof report==='object','Missing report')
 if(mode==='result')return
 assert(Number.isSafeInteger(report.records)&&report.records>=0,'Missing record count')
 const raw=bytes.toString('utf8').replace(/^\uFEFF/,'')
 if(/\.json$/i.test(file)){
  const obj=JSON.parse(raw)
  if(Array.isArray(obj)){
   assert.equal(report.records,obj.length,'Incomplete input')
   if(obj.some(r=>r&&typeof r==='object'&&!Array.isArray(r))){
    const key=report.field
    assert(typeof key==='string'&&obj.some(r=>r&&Object.hasOwn(r,key)),'Field not present')
    const n=obj.filter(r=>r&&Object.hasOwn(r,key)&&r[key]!=null&&r[key]!=='').length
    assert.equal(report.nonempty,n,'Input projection mismatch')
   }
  }
 }else if(/\.(jsonl|ndjson|log|txt)$/i.test(file)){
  assert.equal(report.records,raw.split(/\r?\n/).filter(s=>s.trim()).length,'Nonblank line count mismatch')
 }
}

export function compareReports(a,b,mode='records'){
 assert(a.method&&b.method&&typeof a.method==='string'&&typeof b.method==='string'&&norm(a.method)!==norm(b.method),'Different methods required')
 if(mode==='records')assert(a.records===b.records&&a.field===b.field&&a.nonempty===b.nonempty,'Coverage differs')
 else assert(mode==='result','Unknown coverage mode')
 assert(a.result!=null&&same(a.result,b.result),'Results differ')
 return a.result
}

export function verifier({cwd,run,role,profile,lead}){
 const file=join(run,'contract.json')
 let c,pending,first,expected,failed=false,writing,methods=[],invalid=0
 const receipt=key=>join(run,'verified-'+hash(key)+'.json')
 const state=()=>join(run,'check-'+c.id)
 function begin(prompt,fresh){
  if(lead&&(!c||fresh)){
   c=contract(prompt,profile)
   fs.writeFileSync(file,JSON.stringify(c))
  }else if(!c)c=JSON.parse(fs.readFileSync(file,'utf8'))
  return c
 }
 function prepare(e){
  const key=e.input.path
  if(e.toolName==='ctx_execute'&&c.compare){
   if(failed||pending||expected!==undefined||fs.existsSync(state()))return reject('Check unavailable or already consumed. Report incomplete if not verified.')
   const {code,file:name}=e.input
   const path=resolve(cwd,name),digest=hash(regular(path)),script=hash(norm(code))
   if(first){
    if(first.path!==path||first.digest!==digest||first.script===script)return reject('Use an independent method on unchanged original input.')
    try{fs.writeFileSync(state(),role,{flag:'wx'})}catch{return reject('Verification already reserved')}
   }
   pending={path,digest,script,id:e.toolCallId}
  }
  if(e.toolName==='write'&&c.outputs.length){
   const out=relative(cwd,resolve(cwd,key))
   if(!c.outputs.includes(out))return reject('Output not in contract')
   if(c.compare&&(expected===undefined||!same(expected,asValue(e.input.content))))return reject('Missing or mismatched independent result. Do not substitute unchecked values.')
   let previous
   if(fs.existsSync(join(cwd,out))){
    try{
     previous=JSON.parse(fs.readFileSync(receipt(out)))
     assert(previous.role===role&&previous.id===c.id&&previous.revision<c.checks)
     assert(previous.hash===hash(regular(join(cwd,out))))
    }catch{return reject('File changed, correction not authorized or verification limit reached')}
   }
   writing={key:out,id:e.toolCallId,content:e.input.content,revision:(previous?.revision??0)+1}
  }
 }
 function complete(e){
  if(pending&&e.toolName==='ctx_execute'&&pending.id===e.toolCallId){
   const item=pending
   pending=undefined
   try{
    assert(!e.isError,'Calculation failed')
    const bytes=regular(item.path)
    assert.equal(hash(bytes),item.digest,'Source changed')
    const record=parse(e.content.find(x=>x.type==='text').text)
    coverage(bytes,item.path,record,c.coverage??'records')
    assert(record.result!=null&&typeof record.method==='string','Missing result or method')
    if(!first){
     first={...item,record}
     return {content:[{type:'text',text:'Primary captured. Independently re-read the same source with a different method. Return the same envelope. Field: '+JSON.stringify(record.field??null)}]}
    }
    expected=compareReports(first.record,record,c.coverage??'records')
    methods=[first.record.method,record.method]
    return {content:[{type:'text',text:JSON.stringify({verified:true,result:expected,records:record.records,methods:[first.record.method,record.method]})}]}
   }catch(err){
    if(first)failed=true
    const reason=e.isError?'Tool execution failed':String(err.message).split('\n')[0].slice(0,100)
    if(!first&&++invalid>=2)failed=true
    return {isError:true,content:[{type:'text',text:reason+(failed?'. Stop, report incomplete.':'. Invalid primary response format. Correct once. '+(schemas[c.coverage]??schemas.result))}]}
   }
  }
  if(writing&&e.toolName==='write'&&writing.id===e.toolCallId){
   const w=writing
   writing=undefined
   if(e.isError)return
   try{
    const data=regular(join(cwd,w.key))
    assert(same(asValue(data.toString('utf8')),asValue(w.content)))
    const temp=receipt(w.key)+'.'+randomUUID()
    fs.writeFileSync(temp,JSON.stringify({id:c.id,role,writtenAt:Date.now(),revision:w.revision,hash:hash(data),source:first?.path,input:first?.digest,methods,coverage:first?{records:first.record.records,field:first.record.field,nonempty:first.record.nonempty}:undefined,verified:expected!==undefined}),{flag:'wx'})
    fs.renameSync(temp,receipt(w.key))
    if(e.content)return {content:[...e.content,{type:'text',text:'Saved revision '+w.revision+' SHA256 '+hash(data)+' (host verified).'}]}
   }catch{return {isError:true,content:[{type:'text',text:'Artifact could not be attested'}]}}
  }
 }
 function attestations(){
  return c.outputs.flatMap(key=>{
   try{
    const r=JSON.parse(fs.readFileSync(receipt(key)))
    const bytes=regular(join(cwd,key))
    if(c.id!==r.id||hash(bytes)!==r.hash)return []
    if(c.compare&&(!r.verified||hash(regular(r.source))!==r.input))return []
    return [{key,sha256:r.hash,writer:r.role,revision:r.revision,...(c.level==='V3'?{writtenAt:r.writtenAt}:{}),compared:r.verified,...(r.verified?{coverage:r.coverage,methods:r.methods,result:bytes.length<=2048?asValue(bytes.toString('utf8')):undefined}:{})}]
   }catch{return []}
  })
 }
 function finish(graph,branch){
  try{
   assert.equal(JSON.parse(fs.readFileSync(file)).id,c.id)
   const outputs=attestations()
   assert.equal(outputs.length,c.outputs.length)
   if(c.level==='V3')assert(c.checks>0&&reviewer(graph,profile.writers,branch,outputs))
  }catch{return reject('Missing current evidence, changed artifact or independent review required. Resolve before SUCCESS or report incomplete.')}
 }
 return {begin,prepare,complete,finish,attestations}
}
