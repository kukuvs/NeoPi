import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {createOnce,getOnce,writeOnce,closeOnce} from '../engine/runtime/once.mjs'
import {trustPlan,applyTrust,revokeTrustPlan,revokeTrust} from '../engine/runtime/trust-profile.mjs'

const sha=x=>createHash('sha256').update(x).digest('hex')
function fixture(t){
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'neopi-once-')),profile=path.join(base,'profile'),root=path.join(base,'work')
 fs.mkdirSync(profile);fs.mkdirSync(root)
 const saved=process.env.NEOPI_ONCE_TOKEN
 t.after(()=>{if(saved===undefined)delete process.env.NEOPI_ONCE_TOKEN;else process.env.NEOPI_ONCE_TOKEN=saved;fs.rmSync(base,{recursive:true,force:true})})
 const put=(name,data)=>{const f=path.join(profile,name);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,typeof data==='string'?data:JSON.stringify(data));return f}
 const role='legacy-example',file='agents/legacy/'+role+'.md',requests=['workspace.read','workspace.write']
 const row={id:role,sourceName:'Example',model:'p/m',thinking:'off',requests,file}
 const manifest=JSON.stringify({schemaVersion:1,planHash:sha('plan'),roles:[row]})
 const body='---\nname: legacy-example\n---\n\nWrite the requested file.\n'
 put('agents/legacy/manifest.json',manifest);put(file,body)
 put('migrations/legacy/manifest.json',{schema:1,planHash:sha('plan'),sourceHash:sha('source'),roles:[row],
   snapshot:{[path.join('agents','legacy','manifest.json')]:sha(manifest),[path.join('agents','legacy',role+'.md')]:sha(body)}})
 const payload={schemaVersion:1,planHash:sha('plan'),sourceHash:sha('source'),sourceMatches:1,roles:[row],
   grants:[{role,capabilities:['workspace.read'],paths:[]}]}
 put('agents/legacy/permissions.json',{...payload,confirmationHash:sha(JSON.stringify(payload))})
 put('instructions/'+role+'.md','')
 put('agent/agents/'+role+'.md','---\nname: '+role+'\n---\n\nWrite the requested file.\nNo network access, unlisted tools or direct writes.\n')
 const options={mode:'autonomous',roles:[role]}
 applyTrust(profile,options,trustPlan(profile,options).confirmation)
 return {profile,root,role,put}
}
test('one-shot writes a checked module once and never executes it',t=>{
 const ctx=fixture(t),target={...ctx,path:'new.mjs'}
 process.env.NEOPI_ONCE_TOKEN=createOnce({...target,model:'p/m'})
 assert.deepEqual(getOnce(ctx),{path:'new.mjs'})
 assert.throws(()=>writeOnce({...target,content:'export const = ;'}),/syntax/)
 assert.equal(fs.existsSync(path.join(ctx.root,'new.mjs')),false)
 const source='throw new Error("must never execute"); export const value = 1;'
 assert.deepEqual(writeOnce({...target,content:source}),{written:true,path:'new.mjs'})
 assert.equal(fs.readFileSync(path.join(ctx.root,'new.mjs'),'utf8'),source)
 assert.equal(getOnce(ctx),null)
 assert.throws(()=>writeOnce({...target,content:'export const x = 2'}))
})
test('scope, existing files, protected paths and revoked consent are denied',t=>{
 const ctx=fixture(t)
 fs.writeFileSync(path.join(ctx.root,'exists.mjs'),'original')
 fs.mkdirSync(path.join(ctx.root,'.git'))
 for(const p of ['exists.mjs','.git/new.mjs','../out.mjs','C:'+'\\out.mjs','bad.js','x:stream.mjs'])
   assert.throws(()=>createOnce({...ctx,path:p}))
 assert.throws(()=>createOnce({...ctx,path:'new.mjs',model:'other/model'}))
 process.env.NEOPI_ONCE_TOKEN=createOnce({...ctx,path:'new.mjs'})
 assert.throws(()=>writeOnce({...ctx,path:'other.mjs',content:'export {}'}))
 assert.equal(getOnce({...ctx,role:'reader'}),null)
 revokeTrust(ctx.profile,revokeTrustPlan(ctx.profile).confirmation)
 assert.equal(getOnce(ctx),null)
 assert.throws(()=>writeOnce({...ctx,path:'new.mjs',content:'export {}'}))
 assert.equal(fs.readFileSync(path.join(ctx.root,'exists.mjs'),'utf8'),'original')
})
test('links and non-autonomous policy cannot authorize a target',t=>{
 const ctx=fixture(t)
 try{fs.symlinkSync(ctx.profile,path.join(ctx.root,'link'),'junction')}catch(e){if(!['EPERM','EACCES'].includes(e.code))throw e}
 assert.throws(()=>createOnce({...ctx,path:'link/new.mjs'}))
 const options={mode:'balanced',roles:[ctx.role]}
 applyTrust(ctx.profile,options,trustPlan(ctx.profile,options).confirmation)
 assert.throws(()=>createOnce({...ctx,path:'new.mjs'}))
})
test('closing a grant invalidates its token',t=>{
 const ctx=fixture(t),token=createOnce({...ctx,path:'new.mjs'})
 process.env.NEOPI_ONCE_TOKEN=token
 closeOnce(ctx.profile,token)
 assert.equal(getOnce(ctx),null)
})
