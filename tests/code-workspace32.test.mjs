import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {codeWorkspace} from '../engine/runtime/code-workspace.mjs'
import {registerCapabilities} from '../engine/capabilities.mjs'

const sha=x=>createHash('sha256').update(x).digest('hex')
function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'neopi-code-'))
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
 fs.mkdirSync(path.join(root,'src'))
 return {root,code:codeWorkspace(root)}
}
test('bounded creation and checked atomic editing preserve originals',t=>{
 const {root,code}=fixture(t),file=path.join(root,'src','value.mjs'),relative='src/value.mjs'
 const initial='export const value = 1;\n'
 assert.deepEqual(code.write(relative,initial),{written:true,path:relative,sha256:sha(initial),bytes:Buffer.byteLength(initial),verified:true})
 assert.throws(()=>code.write(relative,'overwrite'),/EEXIST/)
 const other=codeWorkspace(root)
 assert.throws(()=>other.edit(relative,'1','2'),/Read the original/)
 assert.equal(other.read(relative),initial)
 fs.writeFileSync(file,'export const value = 3;\n')
 assert.throws(()=>other.edit(relative,'1','2'),/changed/)
 assert.equal(fs.readFileSync(file,'utf8'),'export const value = 3;\n')
 other.read(relative)
 assert.throws(()=>other.edit(relative,'e','x'),/exactly once/)
 const next='export const value = 4;\n'
 assert.deepEqual(other.edit(relative,'3','4'),{edited:true,path:relative,sha256:sha(next),bytes:Buffer.byteLength(next),verified:true})
 assert.equal(fs.readFileSync(file,'utf8'),next)
 assert.deepEqual(fs.readdirSync(path.dirname(file)),['value.mjs'])
})
test('protected paths, secrets, oversize data and links are denied',t=>{
 const {root,code}=fixture(t)
 for(const name of ['../out.mjs','.git/hooks/pre-commit.js','src/settings.ts','src/vite.config.ts','src/auth.ts','src/hooks/run.js','src/x:stream.js','src/CON.js','src/data.json','src/a. /x.js'])
   assert.throws(()=>code.write(name,'export {}'),name)
 for(const content of ['const api'+'_key = "abc"',['-----BEGIN ','PRIVATE KEY-----'].join(''),'x'.repeat(65537)])
   assert.throws(()=>code.write('src/safe.mjs',content))
 try{fs.symlinkSync(os.tmpdir(),path.join(root,'linked'),'junction')}catch(e){if(!['EPERM','EACCES'].includes(e.code))throw e}
 assert.throws(()=>code.write('linked/out.mjs','export {}'))
 const source=path.join(root,'src','secret.mjs')
 fs.writeFileSync(source,'const pass'+'word = "abc"')
 assert.throws(()=>code.read('src/secret.mjs'))
})
test('registered persistent tools require a read receipt and respect explicit paths',async t=>{
 const {root}=fixture(t),tools=new Map()
 const caps=['workspace.read','workspace.write','workspace.edit']
 registerCapabilities({registerTool(tool){tools.set(tool.name,tool)}},{role:'developer',workRoot:root,requested:caps,installed:caps,policy:caps,approved:caps,assignedPaths:['src/value.mjs'],persistent:caps})
 const call=(name,args)=>tools.get(name).execute('call',args)
 await assert.rejects(call('neopi_write',{path:'src/other.mjs',content:'export {}'}),/assigned/)
 await call('neopi_write',{path:'src/value.mjs',content:'export const x = 1;'})
 await assert.rejects(call('neopi_edit',{path:'src/value.mjs',find:'1',replace:'2'}),/Read the original/)
 const content=await call('neopi_read',{path:'src/value.mjs'})
 assert.equal(content.content[0].text,'export const x = 1;')
 await call('neopi_edit',{path:'src/value.mjs',find:'1',replace:'2'})
 assert.equal(fs.readFileSync(path.join(root,'src','value.mjs'),'utf8'),'export const x = 2;')
})
test('workspace reader works without a fixed file and fixed reader stays narrow',async t=>{
 const {root}=fixture(t),caps=['workspace.read']
 fs.writeFileSync(path.join(root,'first.txt'),'first')
 fs.writeFileSync(path.join(root,'second.txt'),'second')
 const register=options=>{
  const tools=[]
  registerCapabilities({registerTool:t=>tools.push(t)},{role:'reader',workRoot:root,requested:caps,installed:caps,policy:caps,approved:caps,...options})
  assert.equal(tools.length,1)
  return path=>tools[0].execute('call',{path})
 }
 const workspace=register({persistent:caps})
 assert.equal((await workspace('second.txt')).content[0].text,'second')
 const fixed=register({assignedPaths:['first.txt']})
 assert.equal((await fixed('first.txt')).content[0].text,'first')
 await assert.rejects(fixed('second.txt'),/assigned/)
})
test('one-shot assignment disables edits and rejects other writes',async t=>{
 const {root}=fixture(t),caps=['workspace.write','workspace.edit'],tools=new Map()
 registerCapabilities({registerTool:t=>tools.set(t.name,t)},{role:'developer',workRoot:root,requested:caps,installed:caps,policy:caps,approved:caps,assignedPaths:['src/other.mjs'],once:{only:true,path:'src/one.mjs',description:'',run:()=>({written:true})}})
 assert.equal(tools.has('neopi_edit'),false)
 await assert.rejects(tools.get('neopi_write').execute('call',{path:'src/other.mjs',content:'export {}'}),/assigned/)
 await tools.get('neopi_write').execute('call',{path:'src/one.mjs',content:'export {}'})
})
