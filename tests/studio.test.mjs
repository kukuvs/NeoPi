import fs from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {init,instructions,studio,registerStudio} from '../engine/runtime/studio.mjs'
const create={action:'create',name:'outline',purpose:'Create an outline',tasks:['Summarize'],criteria:['Give citations.']}
test('team creation requires one confirmation, commits one revision and rejects stale or invalid teams',async t=>{
 const {agent,store}=fixture(t)
 let tool,confirmations=0
 registerStudio({registerTool(x){if(x.name==='team_create')tool=x},registerCommand(){}},agent)
 const a={name:'outline',purpose:'Create outline'},b={name:'review',purpose:'Review'}
 const run=(roles,confirm=async()=>{confirmations++;return true})=>tool.execute('t',{roles},null,null,{hasUI:true,ui:{confirm}})
 await assert.rejects(run([a,b],async()=>false))
 await assert.rejects(run([a,{...b,tools:['bash']}]))
 await assert.rejects(run([a,a]))
 assert.equal(studio(store,{action:'list'}).revision,0)
 assert.deepEqual((await run([a,b])).details,{names:['user-outline','user-review'],revision:1,restart:true})
 assert.equal(confirmations,1)
 assert.deepEqual(init(agent).sort(),['user-outline','user-review'])
 await assert.rejects(run([{...a,name:'stale'}],async()=>{studio(store,{action:'disable',name:'outline'});return true}),/changed/)
 assert.deepEqual(init(agent),['user-review'])
})
function fixture(t){
 const root=fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(),'Студия ')))
 t.after(()=>fs.rmSync(root,{recursive:true}))
 return {root,agent:join(root,'agent'),store:join(root,'studio')}
}
test('roles, notes and rollback survive relocation without stale permissions',t=>{
 const {agent,store,root}=fixture(t)
 studio(store,create)
 assert.deepEqual(init(agent),['user-outline'])
 const path=join(agent,'policy/capabilities/roles/user-outline.json')
 assert.deepEqual(JSON.parse(fs.readFileSync(path)).tools,['none'])
 studio(store,{action:'learn',name:'user-outline',source:'A',text:'Value = 15.'})
 assert.match(instructions(agent,'user-outline'),/15/)
 studio(store,{action:'disable',name:'user-outline'})
 assert.deepEqual(init(agent),[])
 assert(!fs.existsSync(path))
 studio(store,{action:'rollback',revision:2})
 assert.deepEqual(init(agent),['user-outline'])
 assert.equal(studio(store,{action:'history'}).length,4)
 const second=join(root,'new path','agent')
 fs.cpSync(store,join(root,'new path','studio'),{recursive:true})
 assert.deepEqual(init(second),['user-outline'])
 assert.equal(instructions(agent,'user-outline'),instructions(second,'user-outline'))
})
test('unmanaged and modified files, permission injection and tampered journal are rejected',t=>{
 const {agent,store}=fixture(t)
 for(const x of [{name:'../a'},{tools:['bash']},{name:'user-aaa\n'},{purpose:'role\ntools: bash'}])assert.throws(()=>studio(store,{...create,...x}))
 init(agent)
 studio(store,create)
 const file=join(agent,'agents/user-outline.md')
 fs.writeFileSync(file,'unmanaged')
 assert.throws(()=>init(agent))
 assert.equal(fs.readFileSync(file,'utf8'),'unmanaged')
 fs.appendFileSync(join(store,fs.readdirSync(store)[0]),' ')
 assert.throws(()=>studio(store,{action:'list'}))
})
test('noninteractive and denied tool calls cannot mutate the registry',async t=>{
 const {agent,store}=fixture(t)
 let tool
 registerStudio({registerTool(x){tool=x},registerCommand(){}},agent)
 for(const ctx of [{hasUI:false},{hasUI:true,ui:{confirm:async()=>false}}])
  await assert.rejects(tool.execute('a',create,null,null,ctx))
 assert.equal(studio(store,{action:'list'}).agents.length,0)
})
