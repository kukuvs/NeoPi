import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,copyFileSync,rmSync,existsSync} from 'node:fs'
import {resolve,join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {registerCapabilities} from '../engine/capabilities.mjs'
import {printState} from '../engine/runtime/print.mjs'
import {inspectOutbound,sanitizeOutboundPayload} from '../engine/outbound.mjs'

test('drive paths with either separator are scrubbed only from system context',()=>{
 for(const value of ['D:'+'/workspace/docs/info.txt','D:'+'\\workspace\\docs\\info.txt']){
  const clean=sanitizeOutboundPayload({instructions:'cwd '+value,input:[{role:'user',content:value}]})
  assert.equal(clean.instructions,'cwd [local path]')
  assert.equal(inspectOutbound(clean).reason,'local_detail')
 }
 assert.equal(inspectOutbound({url:'https://example.org/a'}).ok,true)
})
test('print mode reports a non-success terminal state even after a positive acknowledgement',()=>{
 for(const accepted of ['BLOCKED','PARTIAL','FAILED']){
  const next=printState()
  next({type:'tool_execution_end',toolName:'team_finish',result:{details:{accepted,summary:'incomplete'}}})
  assert.equal(next({type:'agent_end'}).error,accepted+' — incomplete')
 }
})
test('only embedded mixed-case noise in provider ciphertext is disambiguated',()=>{
 const field=prefix=>'A'.repeat(160)+'-'+prefix+'B'.repeat(160)
 const item={type:'reasoning',encrypted_content:field('Sk-')}
 const packet={input:[item]}
 assert.ok(inspectOutbound(packet,'openai').ok)
 assert.equal(inspectOutbound(packet,'other').reason,'secret')
 for(const value of [
   {input:[{...item,encrypted_content:field('sk-')}]},
   {input:[{...item,encrypted_content:'SK-'+'b'.repeat(300)}]},
   {input:[{...item,summary:field('Sk-')}]},
   {input:[{type:'message',content:[item]}]},
   {messages:[{role:'user',content:field('SK-')}]}
 ])assert.equal(inspectOutbound(value,'openai').reason,'secret')
})
test('one-shot adapter delegates only exact new file and cannot authorize edit',async t=>{
 const dir=mkdtempSync(resolve('.rc2-check-'))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const tools={},caps=['workspace.write','workspace.edit']
 registerCapabilities({registerTool(tool){tools[tool.name]=tool}},{role:'demo',workRoot:dir,requested:caps,installed:caps,policy:caps,approved:caps,once:{path:'new.mjs',description:'new',run:()=>({handled:true})}})
 const r=await tools.neopi_write.execute('a',{path:'new.mjs',content:'ok'})
 assert.equal(JSON.parse(r.content[0].text).handled,true)
 assert.equal(existsSync(join(dir,'new.mjs')),false)
 await assert.rejects(tools.neopi_edit.execute('b',{path:'new.mjs'}),/not explicitly/)
 await assert.rejects(tools.neopi_write.execute('c',{path:'other.mjs'}),/not explicitly/)
})
test('QuickJS only accepts a bounded synchronous check without host APIs',async t=>{
 const dir=mkdtempSync(resolve(process.env.NEOPI_TEST_NODE_MODULES??'.qa/deps/node_modules','../check-'))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const file=join(dir,'check-script.mjs')
 copyFileSync('engine/runtime/check-script.mjs',file)
 const {checkScript}=await import(pathToFileURL(file))
 assert.equal(await checkScript('function test(){return typeof process==="undefined" && typeof require==="undefined" && typeof fetch==="undefined"}'),true)
 for(const src of ['function test(){return false}','function test(){while(true){}}','async function test(){return true}','import fs from "node:fs";function test(){return true}']){
   await assert.rejects(checkScript(src))
 }
})
