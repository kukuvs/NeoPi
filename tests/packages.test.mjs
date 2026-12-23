import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readPackage, discoverPackages, resolvePackage, loadContext } from '../engine/runtime/packages.mjs';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neopi-pkg-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'packages', 'demo'); fs.mkdirSync(dir, { recursive: true });
  const manifest = {schema:'neopi.agent/v1',id:'demo',version:'1.0.0',description:'demo',category:'test',competencies:['review'],model:{class:'light'},tools:{required:['read'],optional:['find']},skills:{required:['review'],optional:[]},mcp:{required:[],optional:[]},policies:['safety'],knowledge:['guide']};
  fs.writeFileSync(path.join(dir, 'agent.yaml'), JSON.stringify(manifest));
  fs.writeFileSync(path.join(dir, 'INSTRUCTIONS.md'), 'Do work.');
  return {root,dir,manifest};
}
test('discovers and resolves dependencies and consent independently', t => {
  const {root,dir} = fixture(t), pkg = readPackage(dir);
  assert.equal(discoverPackages(root).find(x => x.id === 'demo').origin, 'user');
  const available = {tools:['read'],skills:['review'],mcp:[],model:'example/model'};
  assert.equal(resolvePackage(pkg,root,available).status,'PENDING_APPROVAL');
  assert.equal(resolvePackage(pkg,root,{...available, consent:true}).status,'DEGRADED');
  assert.equal(resolvePackage(pkg,root,{...available, tools:['read','find'],consent:true}).status,'READY');
  assert.equal(resolvePackage(pkg,root,{...available, skills:[],consent:true}).status,'MISSING_DEPENDENCY');
  assert.equal(resolvePackage(pkg,root,{...available, quarantined:true}).status,'QUARANTINED');
  assert.equal(resolvePackage(pkg,root,{...available, disabled:true}).status,'DISABLED');
});
test('invalid packages and instruction paths fail closed', t => {
  const {root,dir,manifest} = fixture(t);
  manifest.id = '../escape'; fs.writeFileSync(path.join(dir,'agent.yaml'),JSON.stringify(manifest));
  assert.throws(() => readPackage(dir));
  assert.equal(discoverPackages(root).find(x => x.id === 'demo').status,'INVALID');
});
test('resources load only when selected by the query', t => {
  const {root,dir} = fixture(t);
  for (const [folder,id] of [['skills','review'],['policies','safety'],['knowledge','guide']]) {
    fs.mkdirSync(path.join(dir,folder)); fs.writeFileSync(path.join(dir,folder,`${id}.md`), `content-${id}`);
  }
  const pkg=readPackage(dir);
  assert.equal(loadContext(pkg,root,'unrelated'),'Do work.');
  assert.match(loadContext(pkg,root,'review safety guide'),/content-guide/);
});
