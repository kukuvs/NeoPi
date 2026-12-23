import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {migratePackages, projectedPackages} from '../engine/runtime/package-migration.mjs';
import {readPackage} from '../engine/runtime/packages.mjs';

function fixture(t) {
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'neopi-package-conversion-'));
  t.after(()=>fs.rmSync(profile,{recursive:true,force:true}));
  const legacy=path.join(profile,'agents','legacy'); fs.mkdirSync(legacy,{recursive:true});
  const roles=[
    {id:'legacy-reader',sourceName:'Reader',model:'openai/old-reader',thinking:'low',requests:['workspace.read','workspace.grep'],file:'agents/legacy/legacy-reader.md'},
    {id:'legacy-planner',sourceName:'Planner',model:'openai/old-planner',thinking:'medium',requests:['workspace.find'],file:'agents/legacy/legacy-planner.md'},
  ];
  fs.writeFileSync(path.join(legacy,'manifest.json'),JSON.stringify({schemaVersion:1,roles}));
  fs.writeFileSync(path.join(legacy,'legacy-reader.md'),'---\nname: Reader\n---\nRead the supplied material carefully.');
  fs.writeFileSync(path.join(legacy,'legacy-planner.md'),'---\nname: Planner\n---\nBuild a clear plan.');
  fs.writeFileSync(path.join(profile,'assignments.json'),JSON.stringify({roles:{'legacy-reader':{model:'anthropic/claude-local',thinking:'high'}}}));
  const rows=[
    ['legacy-reader','research','review+\nsource-check','MCP,grep','browser,—','Read and cite evidence'],
    ['legacy-planner','planning','outline+','find','calendar, —','Plan work in steps'],
  ];
  return {profile,rows};
}

test('projects two manifest roles, resolves core collision, aliases and exact mapping suffixes',t=>{
  const {profile,rows}=fixture(t); const result=projectedPackages(profile,rows);
  assert.equal(result.length,2);
  const reader=result.find(x=>x.previousId==='legacy-reader');
  assert.equal(reader.id,'local-reader');
  assert.deepEqual(reader.aliases,['legacy-reader']);
  assert.equal(reader.pin.model,'anthropic/claude-local');
  assert.equal(reader.pin.thinking,'high');
  assert.deepEqual(reader.skills.optional,['review','source-check']);
  assert.deepEqual(reader.tools.optional,['mcp','grep','read']);
  assert.deepEqual(reader.mcp.optional,['browser']);
  assert.match(reader.instructions,/Read the supplied material carefully/);
  const planner=result.find(x=>x.previousId==='legacy-planner');
  assert.equal(planner.id,'planner');
  assert.deepEqual(planner.skills.optional,['outline']);
  assert.deepEqual(planner.mcp.optional,['calendar']);
});

test('plan hash gates apply; apply is idempotent and package round-trips through readPackage',t=>{
  const {profile,rows}=fixture(t); const plan=migratePackages(profile,{rows});
  assert.equal(plan.matrix.length,2); assert.equal(plan.matrix.every(x=>x.result==='planned'),true);
  assert.throws(()=>migratePackages(profile,{rows,apply:true,confirmation:'0'.repeat(64)}),/confirmation mismatch/);
  const applied=migratePackages(profile,{rows,apply:true,confirmation:plan.confirmation});
  assert.equal(applied.applied,true);
  const loaded=readPackage(path.join(profile,'packages','local-reader'));
  assert.equal(loaded.id,'local-reader'); assert.equal(loaded.instructions,'Read the supplied material carefully.');
  assert.deepEqual(loaded.skills.optional,['review','source-check']);
  assert.deepEqual(loaded.tools.optional,['mcp','grep','read']);
  const repeated=migratePackages(profile,{rows,apply:true,confirmation:plan.confirmation});
  assert.equal(repeated.applied,true);
  assert.equal(repeated.matrix.every(x=>x.result==='applied'),true);
  fs.writeFileSync(path.join(profile,'packages','local-reader','INSTRUCTIONS.md'),'Owner changed this.');
  assert.throws(()=>migratePackages(profile,{rows,apply:true,confirmation:plan.confirmation}),/collision/);
});

test('rejects duplicate projected ids and symlink migration sources',t=>{
  const {profile,rows}=fixture(t);
  const conflict=[rows[0],['legacy-other','test','skill','find','none','Collision'],['legacy-reader','test','skill','read','none','Other']];
  assert.throws(()=>projectedPackages(profile,conflict),/Duplicate mapping/);
  const original=path.join(profile,'agents','legacy','legacy-reader.md');
  const target=path.join(profile,'outside.md'); fs.writeFileSync(target,'---\nname: Reader\n---\nOutside file.');
  fs.unlinkSync(original); fs.symlinkSync(target,original);
  assert.throws(()=>projectedPackages(profile,rows),/Unsafe migration source/);
});
