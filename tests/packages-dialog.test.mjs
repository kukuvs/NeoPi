import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { initNeoPiPackages } from '../engine/extensions/neopi-packages.ts'

function setup(t) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'neopi-dialog-'))
  t.after(() => fs.rmSync(profile, {recursive:true,force:true}))
  fs.mkdirSync(path.join(profile,'agent'))
  fs.writeFileSync(path.join(profile,'agent','registry.json'),JSON.stringify([{id:'reviewer',status:'READY',model:'provider/model',tools:['workspace.read'],missing:[],description:'Review'}]))
  let tool, command, calls=[]
  initNeoPiPackages({registerTool(x){tool=x},registerCommand(name,x){if(name==='agents-status')command=x}},profile, (_profile,args) => {calls.push(args);return {ok:true,path:'secret'}})
  const invoke = async (args,ctx) => JSON.parse((await tool.execute('x',args,undefined,undefined,ctx)).content[0].text)
  return {invoke,command,calls}
}
test('registry status is minimal and accessible through command', async t => {
  const {invoke,command}=setup(t)
  assert.equal((await invoke({action:'list'})).agents[0].id,'reviewer')
  let shown=''; await command.handler('',{hasUI:true,ui:{notify(s){shown=s}}}); assert.match(shown,/reviewer/)
})
test('changes require local confirmation and never reveal operation paths', async t => {
  const {invoke,calls}=setup(t), request={action:'create',id:'reviewer',description:'Reviewer',instructions:'Review',tools:['workspace.read'],skills:['ctx_search']}
  assert.equal((await invoke(request)).ok,false); assert.equal(calls.length,0)
  let preview=''; const ctx={hasUI:true,ui:{async confirm(_title,text){preview=text;return false}}}
  assert.equal((await invoke(request,ctx)).ok,false); assert.equal(calls.length,0); assert.match(preview,/workspace.read/)
  ctx.ui.confirm=async()=>true; const result=await invoke(request,ctx)
  assert.deepEqual(result,{ok:true,id:'reviewer',action:'create'}); assert.equal(calls[0][calls[0].indexOf('--skills')+1],'ctx_search')
})
test('unsupported file operations and permission grants cannot be sent', async t => {
  const {invoke,calls}=setup(t),ctx={hasUI:true,ui:{confirm:async()=>true}}
  for(const action of ['import','export','install','allow']) assert.equal((await invoke({action,id:'reviewer',source:'untrusted-input'},ctx)).ok,false)
  assert.equal(calls.length,0)
})

