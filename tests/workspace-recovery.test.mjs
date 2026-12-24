import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createCapabilityAdapter,registerCapabilities} from '../engine/capabilities.mjs'
import {inspectOutbound} from '../engine/outbound.mjs'

function fixture(t,capabilities,assignedPaths=[],role='worker'){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'neopi-files-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const tools=new Map()
  registerCapabilities({registerTool:tool=>tools.set(tool.name,tool)},{
    role,workRoot:root,requested:capabilities,installed:capabilities,
    policy:capabilities,approved:capabilities,assignedPaths
  })
  const call=async(name,args)=>tools.get(name).execute('test',args)
  return {root,tools,call}
}
test('missing file returns safe structured recovery and bounded sibling names',async t=>{
  const {root,call}=fixture(t,['workspace.read','workspace.list'])
  fs.mkdirSync(path.join(root,'docs'))
  fs.writeFileSync(path.join(root,'docs','correct.txt'),'unread contents')
  fs.writeFileSync(path.join(root,'docs','credentials.json'),'private')
  fs.writeFileSync(path.join(root,'outside-sibling.txt'),'elsewhere')
  for(let i=0;i<30;i++)fs.writeFileSync(path.join(root,'docs','file'+i+'.txt'),'sample')
  const response=await call('neopi_read',{path:path.join('docs','missing.txt')})
  const failure=JSON.parse(response.content[0].text)
  assert.equal(failure.error.code,'NOT_FOUND')
  assert.ok(failure.error.recovery.some(x=>x.includes('Retry')))
  assert.ok(failure.error.candidates.length<=20)
  assert.ok(failure.error.candidates.every(x=>path.dirname(x)==='docs'))
  assert.ok(!JSON.stringify(failure).includes(root))
  assert.ok(!JSON.stringify(failure).includes('credentials'))
  assert.ok(!JSON.stringify(failure).includes('unread contents'))
  assert.deepEqual(inspectOutbound(response),{ok:true})
  const retry=await call('neopi_read',{path:path.join('docs','correct.txt')})
  assert.equal(retry.content[0].text,'unread contents')
})
test('missing files do not discover names without list or find approval',async t=>{
  const {root,call}=fixture(t,['workspace.read'])
  fs.writeFileSync(path.join(root,'other.txt'),'contents')
  const response=await call('neopi_read',{path:'missing.txt'})
  const error=JSON.parse(response.content[0].text).error
  assert.equal(error.code,'NOT_FOUND')
  assert.equal(error.candidates,undefined)
  assert.ok(!JSON.stringify(error).includes('other.txt'))
  assert.deepEqual(inspectOutbound(response),{ok:true})
  const read=createCapabilityAdapter('workspace.read',root)
  assert.throws(()=>read({path:'missing.txt'}),e=>e.code==='ENOENT'&&!e.message.includes(root))
})
test('reader discovery never grants a different file or reads it automatically',async t=>{
  const {root,tools,call}=fixture(t,['workspace.read','workspace.find'],['missing.txt'],'reader')
  fs.writeFileSync(path.join(root,'actual.txt'),'private contents')
  const response=await call('neopi_read',{path:'missing.txt'})
  const error=JSON.parse(response.content[0].text).error
  assert.equal(error.code,'NOT_FOUND')
  assert.deepEqual(error.candidates,['actual.txt'])
  assert.ok(error.recovery.some(x=>x.includes('owner')))
  assert.deepEqual(tools.get('neopi_read').parameters.properties.path.enum,['missing.txt'])
  await assert.rejects(()=>call('neopi_read',{path:'actual.txt'}),/assigned/)
  assert.ok(!JSON.stringify(response).includes('private contents'))
})
test('relative path enforcement and listing exclude private files and links',async t=>{
  const {root,call}=fixture(t,['workspace.read','workspace.list','workspace.find'])
  for(const name of ['ok.txt','credentials.json','.env','id_rsa','cert.pem'])fs.writeFileSync(path.join(root,name),'sample')
  for(const target of ['C:'+'\\private\\file.txt','C:relative.txt','/tmp/file.txt','../file.txt','dir\\..\\file.txt','ok.txt:stream'])
    await assert.rejects(()=>call('neopi_read',{path:target}))
  const list=JSON.parse((await call('neopi_ls',{path:'.'})).content[0].text)
  assert.deepEqual(list,[{name:'ok.txt',type:'file'}])
  const find=JSON.parse((await call('neopi_find',{path:'.'})).content[0].text)
  assert.deepEqual(find,['ok.txt'])
})
