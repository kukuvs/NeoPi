import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {runMigration} from '../migration.mjs'
import {parseLegacy} from '../engine/legacy.mjs'

function fixture(){const root=fs.mkdtempSync(path.join(os.tmpdir(),'neopi-migrate-'));const source=path.join(root,'pi-agent','agent'),profile=path.join(root,'profile');fs.mkdirSync(path.join(source,'agents'),{recursive:true});fs.mkdirSync(profile);fs.writeFileSync(path.join(source,'agents','x.md'),'---\nname: reviewer\nmodel: openai/gpt-6-luna\nthinking: low\n---\nReview supplied text.\n');fs.mkdirSync(path.join(source,'extensions'));fs.writeFileSync(path.join(source,'extensions','hello.ts'),'export default 1\n');fs.writeFileSync(path.join(source,'settings.json'),JSON.stringify({defaultProvider:'openai',defaultModel:'gpt-6-luna',defaultThinkingLevel:'medium',extensions:['extensions/hello.ts'],packages:['some-package']}));return {root,source,profile}}
function plan(source,profile){let output='';const log=console.log;console.log=x=>output=x;try{runMigration({action:'plan',source,profile,parseLegacy})}finally{console.log=log}return JSON.parse(output)}
function apply(source,profile,p){runMigration({action:'apply',source,profile,planHash:p.hash,parseLegacy})}
test('migration checks plan hash, source safety, conflicts and rollback preservation',()=>{
  const f=fixture();try{
    const p=plan(f.source,f.profile);assert.equal(p.roles,1);assert.equal(p.extensions,1)
    fs.appendFileSync(path.join(f.source,'agents','x.md'),'changed\n');assert.throws(()=>apply(f.source,f.profile,p),/Plan hash mismatch/)
    fs.writeFileSync(path.join(f.source,'agents','x.md'),'---\nname: reviewer\nmodel: openai/gpt-6-luna\nthinking: low\n---\nReview supplied text.\n');const p2=plan(f.source,f.profile)
    const conflict=path.join(f.profile,'agents','legacy','legacy-reviewer.md');fs.mkdirSync(path.dirname(conflict),{recursive:true});fs.writeFileSync(conflict,'mine');assert.throws(()=>apply(f.source,f.profile,p2),/Role conflict/);fs.rmSync(path.dirname(conflict),{recursive:true,force:true})
    apply(f.source,f.profile,p2);assert.equal(fs.existsSync(path.join(f.profile,'migrations/legacy/payload/extensions/hello.ts')),true)
    const role=path.join(f.profile,'agents/legacy/legacy-reviewer.md'),original=fs.readFileSync(role);fs.appendFileSync(role,'new user edit');assert.throws(()=>runMigration({action:'rollback',profile:f.profile,planHash:p2.hash}),/Rollback conflict/);fs.writeFileSync(role,original)
    runMigration({action:'rollback',profile:f.profile,planHash:p2.hash});assert.equal(fs.existsSync(role),false)
  }finally{fs.rmSync(f.root,{recursive:true,force:true})}
})
test('migration resolves Pi default provider, model and thinking and retains bounded tool requests',()=>{
  const f=fixture();try{
    fs.writeFileSync(path.join(f.source,'agents','x.md'),'---\nname: reviewer\nrequests:\n  - workspace.read\n  - workspace.grep\n  - workspace.find\n  - workspace.list\n  - context.search\n  - shell\n---\nReview supplied text.\n')
    const p=plan(f.source,f.profile);apply(f.source,f.profile,p)
    const role=fs.readFileSync(path.join(f.profile,'agents','legacy','legacy-reviewer.md'),'utf8')
    assert.match(role,/model: openai\/gpt-6-luna/);assert.match(role,/thinking: medium/)
    const imported=JSON.parse(fs.readFileSync(path.join(f.profile,'agents','legacy','manifest.json'),'utf8')).roles[0]
    assert.deepEqual(imported.requests,['workspace.read','workspace.grep','workspace.find','workspace.list','context.search'])
  }finally{fs.rmSync(f.root,{recursive:true,force:true})}
})
test('migration excludes secret files and rejects symbolic links',()=>{
  const f=fixture();try{fs.writeFileSync(path.join(f.source,'api-token.txt'),'never print');const p=plan(f.source,f.profile);apply(f.source,f.profile,p);assert.equal(fs.existsSync(path.join(f.profile,'migrations/legacy/payload/extensions/api-token.txt')),false);fs.rmSync(path.join(f.root,'copy'),{recursive:true,force:true});fs.symlinkSync(f.source,path.join(f.root,'copy'),'junction');assert.throws(()=>plan(path.join(f.root,'copy'),f.profile),/Unsafe source directory/)}finally{fs.rmSync(f.root,{recursive:true,force:true})}
})
test('migration skips credential-like content in skills, extensions and agent definitions',()=>{
  const f=fixture();try{
    const skillDir=path.join(f.source,'skills','private');fs.mkdirSync(skillDir,{recursive:true})
    const sample=Array.from({length:36},(_,index)=>(index%36).toString(36)).join('')
    const credential=sample.slice(0,26),providerKey=['gh','p_',sample].join(''),bearer=sample
    fs.writeFileSync(path.join(skillDir,'SKILL.md'),'Use api_key = "'+credential+'" only locally.\n')
    fs.writeFileSync(path.join(f.source,'extensions','secret.ts'),'const value = "'+providerKey+'"\n')
    fs.writeFileSync(path.join(f.source,'agents','secret.md'),'---\nname: secret-helper\n---\nBearer '+bearer+'\n')
    fs.writeFileSync(path.join(f.source,'settings.json'),JSON.stringify({defaultProvider:'openai',apiKey:credential}))
    const p=plan(f.source,f.profile);assert.equal(p.skippedSensitive,3);apply(f.source,f.profile,p)
    assert.equal(fs.existsSync(path.join(f.profile,'migrations/legacy/payload/skills/private/SKILL.md')),false)
    assert.equal(fs.existsSync(path.join(f.profile,'migrations/legacy/payload/extensions/secret.ts')),false)
    assert.equal(fs.existsSync(path.join(f.profile,'agents/legacy/legacy-secret-helper.md')),false)
    const manifest=JSON.parse(fs.readFileSync(path.join(f.profile,'migrations/legacy/manifest.json'),'utf8'))
    assert.deepEqual(manifest.suggestedSettings,{defaultProvider:'openai'})
    assert.equal(JSON.stringify(manifest).includes(credential),false)
  }finally{fs.rmSync(f.root,{recursive:true,force:true})}
})
