import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path,{join} from 'node:path'
import {inspectOutbound,isOutboundAllowed,instructionHash,assertOutboundAllowed} from '../engine/outbound.mjs'

test('outbound denies secrets, private role text and local paths in the full payload',()=>{
  const winRoot=String.fromCharCode(67,58,92),slash=String.fromCharCode(92),unc=String.fromCharCode(92,92)
  const values=['token=abcdefghijklmno',winRoot+['Users','alice','private.txt'].join(slash),path.join(path.sep,'Users','alice','secret.txt'),path.join(path.sep,'home','alice','.env'),unc+'server'+slash+'private'+slash+'doc.txt','Bearer short123','OPENAI_API_KEY=x']
  for (const value of values) {
    const result=inspectOutbound({system:'ok',messages:[{role:'user',content:[{type:'text',text:value}]}],tools:[{arguments:{value}}]})
    assert.equal(result.ok,false)
  }
})

test('clean payload requires explicit role, instruction hash and exact model consent',()=>{
  const profile=mkdtempSync(join(tmpdir(),'neopi-outbound-'))
  try {
    const instructions='Public role instructions'
    const payload={system:'[NEOPI_STUDIO] Answer briefly',messages:[{role:'user',content:'Hello'}],metadata:{trace:'local'}}
    const options={profile,role:'user-demo',instructions,provider:'test-provider',model:'test-model'}
    assert.equal(isOutboundAllowed(payload,options).reason,'no_consent')
    assert.equal(isOutboundAllowed({system:'clean',messages:[{role:'assistant',content:'catalog role text'}],toolResults:[{content:'task graph child names'}],metadata:{privateCatalog:['legacy-finance']}},options).reason,'no_consent')
    writeFileSync(join(profile,'outbound-policy.json'),JSON.stringify({schema:1,roles:{'user-demo':{allow:true,instructionHash:instructionHash(instructions),provider:'test-provider',model:'test-model'}}}))
    assert.deepEqual(isOutboundAllowed(payload,options),{ok:true})
    const sanitized=assertOutboundAllowed(payload,options)
    assert(!JSON.stringify(sanitized).includes('[NEOPI_STUDIO]'))
    assert.equal(isOutboundAllowed(payload,{...options,model:'other'}).ok,false)
    assert.equal(isOutboundAllowed(payload,{...options,instructions:instructions+' changed'}).ok,false)
    const drive=String.fromCharCode(67,58,92),backslash=String.fromCharCode(92)
    assert.equal(isOutboundAllowed({...payload,metadata:{path:drive+['Users','me','x'].join(backslash)}},options).reason,'local_detail')
  } finally { rmSync(profile,{recursive:true,force:true}) }
})

test('Pi system prompt local paths are redacted before final scan and other payload paths are denied',()=>{
  const profile=mkdtempSync(join(tmpdir(),'neopi-system-'))
  try {
    const instructions='Public role instructions'
    writeFileSync(join(profile,'outbound-policy.json'),JSON.stringify({schema:1,roles:{'user-demo':{allow:true,instructionHash:instructionHash(instructions),provider:'test-provider',model:'test-model'}}}))
    const options={profile,role:'user-demo',instructions,provider:'test-provider',model:'test-model'}
    const winRoot=String.fromCharCode(67,58,92),slash=String.fromCharCode(92)
    const winPath=winRoot+['work','private'].join(slash),homePath=winRoot+['Users','owner','src'].join(slash)
    const safe=assertOutboundAllowed({system:'Workspace: '+winPath+'. Current directory '+homePath+'.',messages:[{role:'user',content:'Hello'}]},options)
    assert(!JSON.stringify(safe).includes(winRoot))
    const userPath=path.posix.join('/','Users','owner','project'),unixHome=path.posix.join('/','home','owner')
    const unix=assertOutboundAllowed({system:'Workspace: '+userPath+'; home '+unixHome+'.',messages:[{role:'user',content:'Hello'}]},options)
    assert(!JSON.stringify(unix).includes(userPath))
    assert.throws(()=>assertOutboundAllowed({system:'clean',messages:[{role:'user',content:homePath}]},options),/Outbound request blocked/)
  } finally {rmSync(profile,{recursive:true,force:true})}
})

test('system and developer messages redact runtime paths before the final scan',()=>{
  const profile=mkdtempSync(join(tmpdir(),'neopi-message-system-'))
  try {
    const instructions='Public role instructions'
    writeFileSync(join(profile,'outbound-policy.json'),JSON.stringify({schema:1,roles:{'user-demo':{allow:true,instructionHash:instructionHash(instructions),provider:'openai-codex',model:'gpt-5.4'}}}))
    const options={profile,role:'user-demo',instructions,provider:'openai-codex',model:'gpt-5.4'}
    const winRoot=String.fromCharCode(67,58,92),slash=String.fromCharCode(92)
    const pathValue=winRoot+['Users','owner','workspace'].join(slash)
    const result=assertOutboundAllowed({messages:[{role:'system',content:'Workspace '+pathValue},{role:'developer',content:'Home '+pathValue},{role:'user',content:'hello'}]},options)
    assert(!JSON.stringify(result).includes(pathValue))
    assert.throws(()=>assertOutboundAllowed({messages:[{role:'user',content:pathValue}]},options),/local_detail/)
  } finally {rmSync(profile,{recursive:true,force:true})}
})

test('OpenAI Responses top-level instructions are sanitized but tool result fields remain untrusted',()=>{
  const profile=mkdtempSync(join(tmpdir(),'neopi-responses-system-'))
  try {
    const instructions='Public role instructions'
    writeFileSync(join(profile,'outbound-policy.json'),JSON.stringify({schema:1,roles:{reader:{allow:true,instructionHash:instructionHash(instructions),provider:'openai-codex',model:'gpt-5.4'}}}))
    const options={profile,role:'reader',instructions,provider:'openai-codex',model:'gpt-5.4'}
    const winRoot=String.fromCharCode(67,58,92),slash=String.fromCharCode(92)
    const pathValue=winRoot+['Users','owner','workspace'].join(slash)
    const clean=assertOutboundAllowed({instructions:'Use workspace '+pathValue,tool_result:{role:'system',content:'opaque result'},input:'hello'},options)
    const response=assertOutboundAllowed({input:[{role:'developer',content:'[NEOPI_STUDIO] '+pathValue}]},options)
    assert.equal(response.input[0].content,' [local path]')
    assert.throws(()=>assertOutboundAllowed({input:[{role:'user',content:pathValue}]},options),/local_detail/)
    assert.throws(()=>assertOutboundAllowed({tool_result:{messages:[{role:'developer',content:pathValue}]}},options),/local_detail/)
    assert(!JSON.stringify(clean).includes(pathValue))
    assert.throws(()=>assertOutboundAllowed({instructions:'Safe instructions',tool_result:{role:'system',content:'Found '+pathValue}},options),/local_detail/)
  } finally {rmSync(profile,{recursive:true,force:true})}
})

test('escaped JSON Schema path patterns do not look like local paths',()=>{
  const schema={type:'object',properties:{request:{type:'string',pattern:'^\\\\/home(?:\\\\/[^/]+)*$'},unix:{type:'string',pattern:'^\\/Users\\/[^/]+$'}}}
  assert.deepEqual(inspectOutbound({system:'Describe a relative project.',tools:[{name:'task_graph',parameters:schema}]}),{ok:true})
})

test('ChatGPT OAuth provider model consent is matched by provider and model without inspecting credentials',()=>{
  const profile=mkdtempSync(join(tmpdir(),'neopi-oauth-'))
  try {
    const instructions='Public role instructions'
    writeFileSync(join(profile,'outbound-policy.json'),JSON.stringify({schema:1,roles:{reader:{allow:true,instructionHash:instructionHash(instructions),provider:'openai-codex',model:'gpt-5.4'}}}))
    const payload={system:'Summarize public text.',messages:[{role:'user',content:'Hello'}]}
    const options={profile,role:'reader',instructions,provider:'openai-codex',model:'gpt-5.4'}
    assert.deepEqual(isOutboundAllowed(payload,options),{ok:true})
    assert.equal(isOutboundAllowed(payload,{...options,provider:'openai'}).reason,'no_consent')
  } finally {rmSync(profile,{recursive:true,force:true})}
})
