import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createCapabilityAdapter, registerCapabilities } from '../engine/capabilities.mjs'

function fixture(t){
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'neopi-usage-')),root=path.join(base,'work')
  fs.mkdirSync(root);t.after(()=>fs.rmSync(base,{recursive:true,force:true}))
  return {base,root,find:createCapabilityAdapter('workspace.find',root),list:createCapabilityAdapter('workspace.list',root)}
}
test('usage reports logical bytes and largest entries without reading file contents',t=>{
  const {root,find,list}=fixture(t)
  fs.mkdirSync(path.join(root,'folder'));fs.writeFileSync(path.join(root,'folder','large.bin'),Buffer.alloc(100))
  fs.writeFileSync(path.join(root,'small.txt'),'1234')
  const recursive=find({path:'.',usage:true}),direct=list({path:'.',usage:true})
  assert.equal(recursive.totalBytes,104);assert.equal(recursive.files,2);assert.equal(recursive.directories,1)
  assert.equal(recursive.basis,'logical-bytes');assert.equal(recursive.truncated,false)
  assert.equal(recursive.largest[0].bytes,100)
  assert.equal(direct.totalBytes,4);assert.equal(direct.unmeasuredDirectories,1)
  assert.deepEqual(list({path:'.'}).map(x=>x.type).sort(),['directory','file'])
  assert.equal(find({path:'.'}).length,2)
})
test('usage excludes protected paths, links, hardlinks and alternate streams',t=>{
  const {base,root,find}=fixture(t)
  for(const name of ['.hidden','.env','credentials.json','id_rsa','cert.pem','ok.txt'])fs.writeFileSync(path.join(root,name),'123')
  const outside=path.join(base,'outside');fs.mkdirSync(outside);fs.writeFileSync(path.join(outside,'secret.txt'),'123456789')
  try{fs.symlinkSync(outside,path.join(root,'junction'),'junction')}catch(e){if(!['EPERM','EACCES'].includes(e.code))throw e}
  try{fs.linkSync(path.join(outside,'secret.txt'),path.join(root,'hard.txt'))}catch(e){if(!['EPERM','EACCES'].includes(e.code))throw e}
  const usage=find({usage:true})
  assert.equal(usage.totalBytes,3);assert.equal(usage.files,1);assert.ok(usage.skipped>=5)
  for(const p of ['../outside','foo/../ok.txt','foo\\..\\ok.txt','ok.txt:stream','.env','credentials.json'])assert.throws(()=>find({path:p,usage:true}))
  assert.throws(()=>find({usage:'yes'}),/usage/i)
})
test('usage exposes count/depth truncation and access gaps',t=>{
  const {root,find}=fixture(t)
  for(let i=0;i<205;i++)fs.writeFileSync(path.join(root,`file${i}`),'x')
  const capped=find({usage:true});assert.equal(capped.scanned,200);assert.equal(capped.truncated,true)
  const missing=find({path:'missing',usage:true});assert.equal(missing.accessGaps,1);assert.equal(missing.truncated,true)
  const nested=fixture(t),deep=path.join(nested.root,'a','b','c','d','e','f')
  fs.mkdirSync(deep,{recursive:true});fs.writeFileSync(path.join(deep,'unvisited'),'123')
  const depth=nested.find({usage:true});assert.equal(depth.truncated,true);assert.equal(depth.totalBytes,0)
  assert.ok(depth.unmeasuredDirectories>0)
})
test('registered list and find expose the optional boolean schema',()=>{
  const tools=new Map(), caps=['workspace.list','workspace.find']
  registerCapabilities({registerTool:x=>tools.set(x.name,x)},{role:'reader',workRoot:os.tmpdir(),requested:caps,installed:caps,policy:caps,approved:caps})
  assert.equal(tools.get('neopi_ls').parameters.properties.usage.type,'boolean')
  assert.equal(tools.get('neopi_find').parameters.properties.usage.type,'boolean')
})
