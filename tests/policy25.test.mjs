import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {compose,consentSuffix,saveRule,readMode,setMode,canDelegate} from '../engine/core/prompt.mjs'

test('prompt modes preserve mandatory policy and role layers with deterministic provenance',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'neopi-prompt25-'))
 try{
  saveRule(root,{id:'role-rule',text:'Role layer.',scope:'role',role:'reader',priority:4,activation:{tools:['read']},version:2,estimate:3})
  const out=compose({profile:root,role:'reader',tool:'read',body:'Base.',personal:'Personal.',mode:'research'})
  assert.match(out.text,/Задача ограничена/);assert.match(out.text,/Role layer/);assert.match(compose({profile:root,role:'coordinator',mode:'research'}).text,/подтверждённые сведения/)
  assert.deepEqual(out.diagnostics.selected.map(x=>x.id),['authorization','base','personal','role-rule'])
  assert.equal(compose({profile:root,role:'reader',tool:'write',mode:'balanced'}).diagnostics.ruleCount,0)
 }finally{fs.rmSync(root,{recursive:true,force:true})}
})
test('custom persistent consent suffix is stable, scoped and task independent',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'neopi-prompt25-'))
 try{
  saveRule(root,{id:'always',text:'Keep concise.',scope:'role',role:'reader',persistent:true})
  saveRule(root,{id:'temporary',text:'Not persistent.',scope:'global'})
  const normal=consentSuffix({profile:root,role:'reader'});assert.match(normal,/Keep concise/);assert.match(normal,/Not persistent/)
  setMode(root,'custom');const a=consentSuffix({profile:root,role:'reader'});assert.equal(a,normal)
  assert.equal(a,consentSuffix({profile:root,role:'reader'}));assert.equal(readMode(root),'custom')
 }finally{fs.rmSync(root,{recursive:true,force:true})}
})
test('inheritance and explicit conflicts resolve by priority with diagnostics',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'neopi-prompt25-'))
 try{
  saveRule(root,{id:'parent',text:'Inherited instruction.',scope:'global',kind:'preference'})
  saveRule(root,{id:'low',text:'Low choice.',scope:'role',role:'reader',priority:2,extends:['parent'],conflicts:['high']})
  saveRule(root,{id:'high',text:'High choice.',scope:'role',role:'reader',priority:8})
  const out=compose({profile:root,role:'reader',prompt:'Answer the question',mode:'balanced'})
  assert.match(out.text,/Inherited instruction/);assert.match(out.text,/High choice/);assert.doesNotMatch(out.text,/Low choice/)
  assert.deepEqual(out.diagnostics.conflicts,[{loser:'low',winner:'high'}])
 }finally{fs.rmSync(root,{recursive:true,force:true})}
})
test('consent includes applicable project rules without exposing project paths',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'neopi-prompt25-')),project=path.join(root,'private-project-name')
 try{
  fs.mkdirSync(project);saveRule(root,{id:'project-note',text:'Project guidance.',scope:'project',project,role:'reader'})
  const suffix=consentSuffix({profile:root,role:'reader',cwd:project})
  assert.match(suffix,/Project guidance/);assert.doesNotMatch(suffix,new RegExp(project.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')))
  assert.equal(consentSuffix({profile:root,role:'other',cwd:project}),'')
 }finally{fs.rmSync(root,{recursive:true,force:true})}
})
test('procedure rules wait for an action and Personal mode disables delegation',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'neopi-prompt25-'))
 try{
  saveRule(root,{id:'steps',text:'Use these steps.',scope:'global',kind:'procedure'})
  const passive=compose({profile:root,role:'reader',prompt:'What is the goal?',mode:'balanced'})
  assert.doesNotMatch(passive.text,/Use these steps/);assert.equal(passive.diagnostics.skipped[0].reason,'procedure requires action intent')
  assert.equal(canDelegate({profile:root,mode:'personal',prompt:'Delegate this'}),false)
  assert.equal(canDelegate({profile:root,mode:'engineering',prompt:'Delegate this'}),true)
 }finally{fs.rmSync(root,{recursive:true,force:true})}
})
test('invalid prompt rules and duplicate IDs fail closed',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'neopi-prompt25-'))
 try{assert.throws(()=>saveRule(root,{id:'../x',text:'x',scope:'global'}));saveRule(root,{id:'a',text:'x',scope:'global'});assert.throws(()=>saveRule(root,{id:'a',text:'y',scope:'global'}))}
 finally{fs.rmSync(root,{recursive:true,force:true})}
})
