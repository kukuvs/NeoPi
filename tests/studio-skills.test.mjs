import fs from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {init,instructions,studio,registerStudio} from '../engine/runtime/studio.mjs'

const name='outline',skill='limits',source='manual-v1'
const draft={action:'propose_skill',name,skill,source,text:'State the limits first.'}
const example=input=>({input,expected:'bounded',actual:'bounded'})
const check={action:'check_skill',name,skill,examples:['one','two'].map(example)}
const approve={action:'approve_skill',name,skill}
function fixture(t){
 const root=fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(),'studio-skill-')))
 t.after(()=>fs.rmSync(root,{recursive:true}))
 const agent=join(root,'agent'),store=join(root,'studio')
 const run=x=>studio(store,x)
 const roleText=()=>instructions(agent,'user-outline')
 run({action:'create',name,purpose:'Create outlines'})
 run({action:'create',name:'other',purpose:'Read notes'})
 run({action:'learn',name,source,text:'Do not omit limitations.'})
 let tool
 registerStudio({registerTool(x){tool=x},registerCommand(){}},agent)
 const call=(args,confirm)=>tool.execute('id',args,null,null,{hasUI:!!confirm,ui:{confirm}})
 return {run,call,agent,store,roleText,root}
}
test('only reviewed text becomes role-local context; history and rollback restore the prior state',async t=>{
 const {agent,run,call,roleText}=fixture(t)
 const initial=roleText()
 assert.equal(run(draft).status,'proposed')
 assert.equal(run(check).status,'checked')
 assert.equal(roleText(),initial)
 const listing=run({action:'skills',name})
 assert.equal(listing.skills[0].pending.examples.length,2)
 await call(approve,async(title,preview)=>{
  for(const s of ['user-outline','manual-v1','Do not omit limitations.',draft.text,'one','two',listing.skills[0].pending.digest])assert(preview.includes(s))
  return true
 })
 assert(roleText().includes(draft.text))
 assert(!roleText().includes('bounded'))
 assert(!instructions(agent,'user-other').includes(draft.text))
 init(agent)
 const contract=JSON.parse(fs.readFileSync(join(agent,'policy/capabilities/roles/user-outline.json')))
 assert.deepEqual(contract.tools,['none'])
 assert.deepEqual(contract.extensions,[])
 assert.equal(contract.authority.shell,'none')
 assert.equal(run({action:'history'}).at(-1).skill,skill)
 run({...draft,text:'Rewrite the ending.'})
 assert(roleText().includes(draft.text))
 assert(!roleText().includes('Rewrite the ending.'))
 run({action:'rollback',revision:listing.revision})
 assert.equal(roleText(),initial)
 init(agent)
 assert(!fs.readFileSync(join(agent,'agents/user-outline.md'),'utf8').includes(draft.text))
})
test('source, separate fresh examples and exact results are mandatory; code remains inert',async t=>{
 const {run,call,root,roleText}=fixture(t)
 const marker=join(root,'never-created')
 const code='require("fs").writeFileSync('+JSON.stringify(marker)+',"x")'
 for(const args of [{...draft,name:'other'},{...draft,source:'unknown'},{...draft,permissions:['write']},{...draft,skill:'../path'}])assert.throws(()=>run(args))
 run({...draft,text:code})
 for(const examples of [[example('a')],[example('a'),example(' A ')],[example('one'),example(code)],[example('one'),example('Do not omit limitations.')],[example('a'),{...example('b'),command:code}]])assert.throws(()=>run({...check,examples}))
 const failed=run({...check,examples:[example('first'),{...example('second'),actual:'wrong'}]})
 assert.equal(failed.status,'failed')
 await assert.rejects(call(approve,async()=>true))
 assert.throws(()=>run({...check,examples:[example('first'),example('fresh')]}))
 run(check)
 assert.throws(()=>run(approve))
 await assert.rejects(call(approve))
 await assert.rejects(call(approve,async()=>false))
 await assert.rejects(call(approve,async()=>'yes'))
 assert(!roleText().includes('writeFileSync'))
 await call(approve,async()=>true)
 assert(roleText().includes('writeFileSync'))
 assert(!fs.existsSync(marker))
 run({action:'rollback',revision:failed.revision})
 assert.throws(()=>run(check))
})
test('a concurrent registry change or replacement invalidates pending owner consent',async t=>{
 const {run,call,roleText}=fixture(t)
 run(draft);run(check)
 await assert.rejects(call(approve,async()=>{
  run({action:'learn',name,source:'another',text:'Extra information'})
  return true
 }))
 assert(!roleText().includes(draft.text))
 run({...draft,text:'Different proposal.'})
 await assert.rejects(call(approve,async()=>true))
 assert.throws(()=>run(check))
})
