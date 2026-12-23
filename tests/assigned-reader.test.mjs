import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {registerCapabilities} from '../engine/capabilities.mjs'
import {resolveOutboundInstructions} from '../engine/outbound.mjs'
import {memoryEditorPrompt} from '../engine/runtime/memory-editor.mjs'

test('reader can open only the owner-selected local file',async()=>{
 const workRoot=fs.mkdtempSync(join(tmpdir(),'reader-'))
 const tools=[],access=['workspace.read']
 try{
  for(const name of ['good.txt','other.txt'])fs.writeFileSync(join(workRoot,name),'sample')
  registerCapabilities({registerTool:t=>tools.push(t)},{role:'reader',workRoot,requested:access,installed:access,policy:access,approved:access,assignedPaths:['good.txt']})
  assert.equal(tools.length,1)
  assert.deepEqual(tools[0].parameters.properties.path.enum,['good.txt'])
  const read=path=>tools[0].execute('test',{path})
  assert.equal((await read('good.txt')).content[0].text,'sample')
  for(const path of ['other.txt','../good.txt','.env','./good.txt'])await assert.rejects(read(path),/assigned/)
  fs.unlinkSync(join(workRoot,'good.txt'))
  fs.linkSync(join(workRoot,'other.txt'),join(workRoot,'good.txt'))
  await assert.rejects(read('good.txt'),/Unsafe/)
 }finally{fs.rmSync(workRoot,{recursive:true,force:true})}
})
test('privacy plan binds exactly the executed memory-editor prompt',()=>{
 assert.equal(resolveOutboundInstructions(tmpdir(),'memory-editor'),memoryEditorPrompt)
})
