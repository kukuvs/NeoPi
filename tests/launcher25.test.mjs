import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {installLaunchers,enablePath,original} from '../engine/runtime/launcher.mjs'

function fixture(){const root=fs.mkdtempSync(path.join(os.tmpdir(),'neopi-launcher25-'));fs.writeFileSync(path.join(root,'neopi.mjs'),'// synthetic entry\n');return root}
function fakeRegistry(initial={value:'%SystemRoot%\\System32',kind:'ExpandString',owner:'S-1-SYNTHETIC',exists:true}){
 let current={...initial},writes=[]
 const registry=request=>{
  if(request.operation==='read')return {ok:true,...current}
  writes.push({...request})
  if(request.operation==='delete')current={value:'',kind:'String',owner:current.owner,exists:false}
  else current={value:request.value,kind:request.kind,owner:current.owner,exists:true}
  return {ok:true}
 }
 return {registry,writes,get current(){return current},set current(v){current=v}}
}
test('installers write exact marked shims and preserve caller cwd',t=>{
 const root=fixture();t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
 const files=installLaunchers(root);assert.deepEqual(files,['pi.cmd','neopi.cmd'])
 for(const name of files){const text=fs.readFileSync(path.join(root,'bin',name),'utf8');assert.match(text,/REM NEOPI-LAUNCHER:v1/);assert.ok(text.includes('%~dp0'+path.win32.join('..','neopi.mjs')+'" cli'));assert.match(text,/%\*/);assert.doesNotMatch(text,/pwsh|powershell|\bcd\b/i)}
 assert.deepEqual(installLaunchers(root),files)
})
test('modified files bearing the launcher marker are preserved and block replacement',t=>{
 const root=fixture();t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const bin=path.join(root,'bin');fs.mkdirSync(bin);const pi=path.join(bin,'pi.cmd');fs.writeFileSync(pi,'REM NEOPI-LAUNCHER:v1\r\nREM user edit\r\n')
 assert.throws(()=>installLaunchers(root),/modified launcher/i);assert.equal(fs.readFileSync(pi,'utf8'),'REM NEOPI-LAUNCHER:v1\r\nREM user edit\r\n')
})
test('PATH planning is read-only and apply preserves raw Unicode value and registry type without disclosure',t=>{
 const root=fixture();t.after(()=>fs.rmSync(root,{recursive:true,force:true}));installLaunchers(root)
 const originalValue='%SystemRoot%\\System32;%USERPROFILE%\\工具;%APPDATA%\\Tail\\'
 const fake=fakeRegistry({value:originalValue,kind:'ExpandString',owner:'S-1-SYNTHETIC',exists:true})
 const env={SystemRoot:process.env.SystemRoot,PATH:'sensitive-user-path'}
 const plan=enablePath(root,{platform:'win32',env,registry:fake.registry})
 assert.equal(fake.writes.length,0);assert.equal(plan.applied,false);assert.equal('path' in plan,false);assert.equal(JSON.stringify(plan).includes('sensitive-user-path'),false)
 assert.equal(plan.entryCount,4)
 const applied=enablePath(root,{apply:true,platform:'win32',env,registry:fake.registry})
 assert.equal(fake.writes.length,1);assert.equal(applied.applied,true)
 assert.equal(fake.writes[0].value,path.win32.resolve(root,'bin')+';'+originalValue)
 assert.equal(fake.writes[0].kind,'ExpandString')
 assert.equal(JSON.stringify(applied).includes('S-1-SYNTHETIC'),false)
 const backup=JSON.parse(fs.readFileSync(path.join(root,'bin','path-backup.json'),'utf8'))
 assert.equal(backup.previousValue,originalValue);assert.equal(backup.previousKind,'ExpandString');assert.equal(backup.ownerHash.length,64)
})
test('PATH append handles a missing value and preserves existing duplicates without rewriting',t=>{
 const root=fixture();t.after(()=>fs.rmSync(root,{recursive:true,force:true}));installLaunchers(root)
 const fake=fakeRegistry({value:'',kind:'String',owner:'S-1-SYNTHETIC',exists:false})
 const result=enablePath(root,{apply:true,platform:'win32',registry:fake.registry})
 assert.equal(result.applied,true);assert.equal(fake.writes[0].value,path.win32.resolve(root,'bin'))
 const same=fakeRegistry({value:`${path.win32.resolve(root,'bin')};%APPDATA%\\Other`,kind:'String',owner:'S-1-SYNTHETIC',exists:true})
 assert.equal(enablePath(root,{apply:true,platform:'win32',registry:same.registry}).alreadyEnabled,true);assert.equal(same.writes.length,0)
})
test('PATH backup is bound to the Windows SID and a failed write restores original raw value',t=>{
 const root=fixture();t.after(()=>fs.rmSync(root,{recursive:true,force:true}));installLaunchers(root)
 const first=fakeRegistry({value:'%USERPROFILE%\\base',kind:'String',owner:'S-1-A',exists:true})
 enablePath(root,{apply:true,platform:'win32',registry:first.registry})
 const other=fakeRegistry({value:'%USERPROFILE%\\base',kind:'String',owner:'S-1-B',exists:true})
 assert.throws(()=>enablePath(root,{apply:true,platform:'win32',registry:other.registry}),/different Windows user/)
 const restore=fakeRegistry({value:'%USERPROFILE%\\base',kind:'String',owner:'S-1-C',exists:true})
 const originalRegistry=restore.registry
 let failed=false
 const flaky=request=>{if(request.operation==='write'&&!failed){failed=true;return {ok:false}}return originalRegistry(request)}
 const secondRoot=fixture();t.after(()=>fs.rmSync(secondRoot,{recursive:true,force:true}));installLaunchers(secondRoot)
 assert.throws(()=>enablePath(secondRoot,{apply:true,platform:'win32',registry:flaky}),/PATH write did not verify/)
 assert.equal(restore.current.value,'%USERPROFILE%\\base');assert.equal(restore.current.kind,'String')
 assert.equal(fs.existsSync(path.join(secondRoot,'bin','path-backup.json')),false)
})
test('original resolver skips NeoPi shim and identifies a prior Pi without running it on non-Windows',t=>{
 const root=fixture();t.after(()=>fs.rmSync(root,{recursive:true,force:true}));installLaunchers(root)
 const previous=path.join(root,'previous-pi');fs.mkdirSync(previous);const candidate=path.join(previous,'pi.cmd');fs.writeFileSync(candidate,'@echo off\n')
 const found=original(root,['two words'],{platform:'linux',env:{PATH:[path.join(root,'bin'),previous].join(path.delimiter)}})
 assert.equal(found.executable,candidate);assert.deepEqual(found.args,['two words'])
})
test('original Windows execution uses absolute cmd and rejects command metacharacters before spawn',t=>{
 const root=fixture();t.after(()=>fs.rmSync(root,{recursive:true,force:true}));installLaunchers(root)
 const previous=path.join(root,'previous-pi');fs.mkdirSync(previous);fs.writeFileSync(path.join(previous,'pi.cmd'),'@echo off\n')
 const env={SystemRoot:process.env.SystemRoot,PATH:[path.join(root,'bin'),previous].join(';')};let calls=[]
 const spawn=(file,args,options)=>{calls.push({file,args,options});return {status:7}}
 assert.equal(original(root,['two words','--mode','rpc'],{platform:'win32',env,spawn}),7)
 assert.equal(calls.length,1);assert.equal(calls[0].file,path.win32.join(env.SystemRoot,'System32','cmd.exe'));assert.ok(path.win32.isAbsolute(calls[0].file));assert.match(calls[0].args.at(-1),/"two words"/)
 assert.throws(()=>original(root,['safe','& whoami'],{platform:'win32',env,spawn}),/Unsafe original Pi argument/);assert.equal(calls.length,1)
 assert.throws(()=>original(root,['%PATH%'],{platform:'win32',env,spawn}),/Unsafe original Pi argument/);assert.equal(calls.length,1)
})
