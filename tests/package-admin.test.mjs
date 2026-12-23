import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {managePackage} from '../engine/runtime/package-admin.mjs';

function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'neopi-package-admin-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const profile=path.join(root,'profile'); fs.mkdirSync(profile);
  const source=path.join(root,'sample'); fs.mkdirSync(source);
  const manifest={schema:'neopi.agent/v1',id:'sample',version:'1.0.0',description:'fixture',category:'test',competencies:[],model:{class:'general'},tools:{required:[],optional:[]},skills:[],mcp:[],policies:[],instructions:'Do useful work.'};
  fs.writeFileSync(path.join(source,'agent.yaml'),`${JSON.stringify(manifest,null,2)}\n`);
  fs.writeFileSync(path.join(source,'INSTRUCTIONS.md'),'Do useful work.\n');
  return {root,profile,source};
}
const run=(profile,...args)=>managePackage(profile,args);

test('create, inspect and adjust local model without granting capabilities',t=>{
  const {profile}=fixture(t);
  assert.equal(run(profile,'create','sample','--instructions','Read only.').ok,true);
  let r=run(profile,'inspect','sample'); assert.equal(r.ok,true); assert.equal(r.package.id,'sample');
  r=run(profile,'model','sample','--model','openai/gpt-6-luna','--thinking','low');
  assert.equal(r.ok,true); assert.equal(r.model,'openai/gpt-6-luna');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(profile,'package-settings','sample.json'),'utf8')),{model:'openai/gpt-6-luna',thinking:'low'});
  assert.equal(run(profile,'test','sample').permissionsGranted,false);
});

test('install, clone, export, update and archive removal preserve package data',t=>{
  const {root,profile,source}=fixture(t);
  assert.equal(run(profile,'install','--source',source,'--as','sample').ok,true);
  const exported=path.join(root,'exported'); assert.equal(run(profile,'export','sample','--destination',exported).ok,true);
  assert.equal(fs.readFileSync(path.join(exported,'sample','INSTRUCTIONS.md'),'utf8'),'Do useful work.\n');
  assert.equal(run(profile,'clone','sample','--new-id','copy').ok,true);
  const newer=path.join(root,'newer'); fs.mkdirSync(newer); const newerPackage=path.join(newer,'sample'); fs.mkdirSync(newerPackage);
  const m=JSON.parse(fs.readFileSync(path.join(source,'agent.yaml'),'utf8'));m.version='1.1.0';fs.writeFileSync(path.join(newerPackage,'agent.yaml'),JSON.stringify(m));fs.writeFileSync(path.join(newerPackage,'INSTRUCTIONS.md'),'Updated instructions.\n');
  assert.equal(run(profile,'update','sample','--source',newerPackage).ok,true);
  assert.equal(fs.readFileSync(path.join(profile,'packages','sample','INSTRUCTIONS.md'),'utf8'),'Updated instructions.\n');
  assert.equal(run(profile,'disable','sample').disabled,true); assert.equal(run(profile,'enable','sample').disabled,false);
  const removed=run(profile,'remove','sample'); assert.equal(removed.ok,true); assert.ok(fs.existsSync(removed.archived));
});

test('rejects traversal ids, relative paths, duplicate installs and links',t=>{
  const {profile,root,source}=fixture(t);
  assert.equal(run(profile,'install','--source',source,'--as','../escape').ok,false);
  assert.equal(run(profile,'install','--source','relative','--as','sample').ok,false);
  assert.equal(run(profile,'install','--source',source,'--as','sample').ok,true);
  assert.equal(run(profile,'install','--source',source,'--as','sample').ok,false);
  const linked=path.join(root,'linked');fs.mkdirSync(linked);fs.symlinkSync(source,path.join(linked,'escape'),'junction');
  assert.equal(run(profile,'install','--source',linked,'--as','unsafe').ok,false);
});

test('core packages only accept instruction overrides and cannot be removed',t=>{
  const {profile}=fixture(t);
  // The test uses a synthetic core package only when the runtime discovers the fixture engine directory.
  const core=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..','engine','agents','core-fixture');
  fs.mkdirSync(core,{recursive:true});
  t.after(()=>fs.rmSync(core,{recursive:true,force:true}));
  const manifest={schema:'neopi.agent/v1',id:'core-fixture',version:'1.0.0',description:'core',category:'test',competencies:[],model:{class:'general'},tools:{required:[],optional:[]},skills:[],mcp:[],policies:[],instructions:'Core instructions.'};
  fs.writeFileSync(path.join(core,'agent.yaml'),JSON.stringify(manifest));fs.writeFileSync(path.join(core,'INSTRUCTIONS.md'),manifest.instructions);
  try { const r=run(profile,'override','core-fixture','--field','instructions','--value','Add local context.'); assert.equal(r.ok,true); assert.equal(run(profile,'remove','core-fixture').ok,false); }
  finally {fs.rmSync(core,{recursive:true,force:true});}
});
