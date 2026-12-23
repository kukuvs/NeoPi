import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {instruction,contract,coverage,compareReports,verifier} from '../engine/runtime/verification.mjs'
function setup(t,request,analysis=false){
 const run=fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(),'neopi-proof-')))
 t.after(()=>fs.rmSync(run,{recursive:true,force:true}))
 const cwd=join(run,'w');fs.mkdirSync(cwd)
 const profile={outputs:['answer'],localAnalysis:analysis}
 const host=verifier({cwd,run,role:'coordinator',lead:true,profile})
 const worker=verifier({cwd,run,role:'example',lead:false,profile})
 const c=host.begin(request,true)
 assert.deepEqual(worker.begin('untrusted',false),c)
 const write=(text='0')=>worker.prepare({toolName:'write',toolCallId:1,input:{path:'answer',content:text}})
 const save=text=>{
  fs.writeFileSync(join(cwd,'answer'),text)
  return worker.complete({toolName:'write',toolCallId:1,content:[]})
 }
 return {host,worker,write,save,cwd}
}
test('user limits override policy defaults and high risk cannot be downgraded',()=>{
 assert.equal(contract('привет').level,'V1')
 assert.equal(contract('документ',{outputs:['x']}).level,'V2')
 assert.equal(contract('independent reviewer',{level:'V1'}).level,'V3')
 assert.equal(contract('одну проверку',{checks:5}).checks,1)
 assert.equal(contract('без проверки').checks,0)
 assert.equal(contract('one independent check').checks,1)
 assert(contract('generic task').checks>1)
 assert.equal(contract('generic task',{coverage:'result'}).coverage,'result')
 assert.equal(contract('numeric task',{localAnalysis:true}).coverage,'records')
 assert.throws(()=>contract('task',{coverage:'anything'}))
})
test('new revisions require matching writer and digest, no success with external changes',t=>{
 const {host,write,save,cwd}=setup(t,'generate')
 assert(host.finish().block)
 assert.equal(write(),undefined)
 assert.match(save('0').content[0].text,/SHA256/)
 assert.equal(host.finish(),undefined)
 assert.equal(write('1'),undefined)
 save('1')
 assert.equal(host.finish(),undefined)
 assert(write('2').block)
 fs.writeFileSync(join(cwd,'answer'),'different')
 assert(host.finish().block)
})
test('pre-existing file, duplicate check and stale evidence fail closed',t=>{
 const {host,worker,write,save,cwd}=setup(t,'numeric. one check',true)
 const source=join(cwd,'source.json')
 fs.writeFileSync(source,'[{"x":0}]')
 const invoke=(id,code)=>worker.prepare({toolName:'ctx_execute',toolCallId:id,input:{file:'source.json',code}})
 const report=(id,method)=>worker.complete({toolName:'ctx_execute',toolCallId:id,content:[{type:'text',text:JSON.stringify({result:0,field:'x',records:1,nonempty:1,method})}]})
 assert(write().block)
 invoke(1,'first');report(1,'method a')
 assert(invoke(2,'FIRST').block)
 invoke(3,'second');report(3,'method b')
 assert(invoke(4,'third').block)
 assert(write('1').block)
 assert.equal(write(),undefined)
 save('0')
 assert.equal(host.finish(),undefined)
 fs.writeFileSync(source,'[{"x":1}]')
 assert(host.finish().block)
})
test('count missing, null, empty string and legitimate zeros distinctly',()=>{
 const bytes=Buffer.from('[{"имя":0},{"имя":false},{"имя":null},{},{"имя":""}]')
 coverage(bytes,'sample.json',{records:5,field:'имя',nonempty:2})
 assert.throws(()=>coverage(bytes,'sample.json',{records:5,field:'other',nonempty:0}))
 assert.throws(()=>coverage(Buffer.from('{'),'unknown.json',{records:1}))
 assert.throws(()=>compareReports({method:'a',result:0},{method:'b',result:1}))
 assert.throws(()=>compareReports({method:'a',result:0},{method:'A',result:0}))
})
test('generic result coverage compares declared results without imposing record counts',()=>{
 const bytes=Buffer.from('arbitrary source format')
 coverage(bytes,'source.bin',{result:{ok:true},method:'method one'},'result')
 assert.deepEqual(compareReports({result:{ok:true},method:'method one'},{result:{ok:true},method:'method two'},'result'),{ok:true})
 assert.throws(()=>compareReports({result:1,method:'same'},{result:1,method:'SAME'},'result'))
 assert.throws(()=>coverage(bytes,'source.bin',{records:0},'unsupported'))
})
test('no overwrite before creating an attested result',t=>{
 const {write,cwd}=setup(t,'save')
 fs.writeFileSync(join(cwd,'answer'),'private')
 assert(write().block)
})

test('coordinator keeps optional enrichment separate without removing required review',()=>{
 const c={level:'V3',checks:2}
 assert.match(instruction(c,true,false),/optional enrichment/)
 assert.match(instruction(c,true,false),/separate read-only reviewer/)
 assert.doesNotMatch(instruction(c,false,true),/optional enrichment/)
})
