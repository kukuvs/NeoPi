import fs from 'node:fs'
import path from 'node:path'
import {spawnSync} from 'node:child_process'
import {randomUUID,createHash} from 'node:crypto'
import assert from 'node:assert/strict'

const marker='@REM NEOPI-LAUNCHER:v1'
const names=['pi.cmd','neopi.cmd']
const binName='bin'
function checkedHome(home){
 assert(typeof home==='string'&&path.isAbsolute(home),'Expected absolute NeoPi home')
 const full=path.resolve(home);assert(fs.existsSync(full)&&fs.lstatSync(full).isDirectory()&&!fs.lstatSync(full).isSymbolicLink(),'Unsafe NeoPi home')
 assert(fs.realpathSync.native(full)===full,'Redirected NeoPi home');const entry=fs.lstatSync(path.join(full,'neopi.mjs'));assert(entry.isFile()&&!entry.isSymbolicLink(),'Missing or unsafe NeoPi entry point');return full
}
function atomic(file,text){const tmp=path.join(path.dirname(file),'.launcher-'+randomUUID());try{fs.writeFileSync(tmp,text,{flag:'wx',mode:0o600});fs.renameSync(tmp,file)}finally{try{fs.rmSync(tmp,{force:true})}catch{}}}
function contents(){return {
 'pi.cmd':`${marker}\r\n@echo off\r\nnode "%~dp0..\\neopi.mjs" cli pi %*\r\nexit /b %errorlevel%\r\n`,
 'neopi.cmd':`${marker}\r\n@echo off\r\nnode "%~dp0..\\neopi.mjs" cli neopi %*\r\nexit /b %errorlevel%\r\n`
}}
export function installLaunchers(home){
 const root=checkedHome(home),bin=path.join(root,binName);if(!fs.existsSync(bin))fs.mkdirSync(bin,{mode:0o700})
 const st=fs.lstatSync(bin);assert(st.isDirectory()&&!st.isSymbolicLink()&&fs.realpathSync.native(bin)===bin,'Unsafe launcher directory')
 const files=contents()
 const present=new Set()
 for(const name of names){const file=path.join(bin,name),s=fs.lstatSync(file,{throwIfNoEntry:false});if(s){present.add(name);assert(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1,'Unsafe launcher file');assert(fs.readFileSync(file,'utf8')===files[name],'Refusing to overwrite a modified launcher: '+name)}}
 for(const name of names){const file=path.join(bin,name);if(!present.has(name))atomic(file,files[name])}
 return [...names]
}

const psScript=`$ErrorActionPreference='Stop'
try {
  $request=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:NEOPI_LAUNCHER_REQUEST)) | ConvertFrom-Json
  $key=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment',$true)
  if ($null -eq $key) { throw 'registry' }
  try {
    $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    if ($request.operation -eq 'read') {
      if ($key.GetValueNames() -contains 'Path') {
        $kind=$key.GetValueKind('Path')
        $value=$key.GetValue('Path',$null,[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
        [ordered]@{ok=$true;exists=$true;kind=$kind.ToString();valueB64=[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes([string]$value));owner=$sid} | ConvertTo-Json -Compress
      } else { [ordered]@{ok=$true;exists=$false;kind='String';valueB64='';owner=$sid} | ConvertTo-Json -Compress }
    } elseif ($request.operation -eq 'write') {
      if ($request.kind -notin @('String','ExpandString')) { throw 'type' }
      $kind=[Enum]::Parse([Microsoft.Win32.RegistryValueKind],[string]$request.kind)
      $key.SetValue('Path',[string]$request.value,$kind)
      [ordered]@{ok=$true;owner=$sid} | ConvertTo-Json -Compress
    } elseif ($request.operation -eq 'delete') {
      $key.DeleteValue('Path',$false)
      [ordered]@{ok=$true;owner=$sid} | ConvertTo-Json -Compress
    } else { throw 'operation' }
  } finally { $key.Dispose() }
} catch { [ordered]@{ok=$false} | ConvertTo-Json -Compress; exit 1 }
`
function defaultRegistry(env=process.env,spawn=spawnSync){
 const systemRoot=env.SystemRoot??process.env.SystemRoot??'C:\\Windows'
 const powershell=path.win32.join(systemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
 assert(path.win32.isAbsolute(powershell),'Windows PowerShell path must be absolute')
 return request=>{
  const encoded=Buffer.from(psScript,'utf16le').toString('base64')
  const envCopy={...env,NEOPI_LAUNCHER_REQUEST:Buffer.from(JSON.stringify(request),'utf8').toString('base64')}
  const result=spawn(powershell,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',encoded],{encoding:'utf8',windowsHide:true,env:envCopy,timeout:10000,maxBuffer:1024*1024})
  if(result.error||result.status!==0)throw Error('Unable to access the Windows user PATH registry value')
  let value;try{value=JSON.parse(String(result.stdout??'').trim())}catch{throw Error('Windows user PATH registry response was invalid')}
  if(!value?.ok)throw Error('Unable to access the Windows user PATH registry value')
  if(request.operation==='read')value.value=Buffer.from(String(value.valueB64??''),'base64').toString('utf16le')
  return value
 }
}
const ownerHash=sid=>createHash('sha256').update(String(sid)).digest('hex')
function safePathEntries(value){return String(value??'').split(';').map(x=>x.trim()).filter(Boolean)}
function pathKey(value){return path.win32.normalize(String(value).trim()).replace(/[\\/]+$/,'').toLowerCase()}
function registryRead(reg){const result=reg({operation:'read'});assert(result?.ok!==false&&typeof result?.owner==='string','Unable to read user PATH');assert(result.kind==='String'||result.kind==='ExpandString','Unsupported user PATH registry type');return {value:String(result.value??''),kind:result.kind,owner:result.owner,exists:result.exists!==false}}
function registryWrite(reg,request){const result=reg(request);assert(result?.ok!==false,'Unable to update user PATH')}
function summary({applied=false,alreadyEnabled=false,entryCount,requiresNewShell=true}){return {supported:true,applied,alreadyEnabled,entryCount,requiresNewShell}}
export function enablePath(home,{apply=false,platform=process.platform,env=process.env,registry}={}){
 const root=checkedHome(home),bin=path.win32.resolve(root,binName),reg=registry??defaultRegistry(env)
 assert(typeof apply==='boolean','apply must be boolean')
 if(platform!=='win32')return {supported:false,applied:false,reason:'Windows user PATH is only supported on Windows'}
 const current=registryRead(reg),entries=safePathEntries(current.value),key=pathKey(bin),matches=entries.filter(x=>pathKey(x)===key)
 if(matches.length>1)return {supported:true,applied:false,conflict:'NeoPi bin appears multiple times in user PATH'}
 const backupFile=path.join(root,binName,'path-backup.json'),fingerprint=ownerHash(current.owner)
 const existedBackup=fs.existsSync(backupFile)
 if(existedBackup){
  const s=fs.lstatSync(backupFile);assert(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1,'Unsafe PATH backup')
  const backup=JSON.parse(fs.readFileSync(backupFile,'utf8'));assert(backup.schemaVersion===2,'Unsupported PATH backup format; preserve it and inspect');assert(backup.ownerHash===fingerprint,'PATH backup belongs to a different Windows user')
 }
 if(matches.length===1&&pathKey(entries[0])!==key)return {supported:true,applied:false,conflict:'NeoPi entry exists later in PATH. Check command precedence.'}
 if(matches.length===1)return summary({alreadyEnabled:true,entryCount:entries.length})
 const next=current.value?bin+';'+current.value:bin
 const plan={supported:true,applied:false,alreadyEnabled:false,entryCount:entries.length+1,requiresNewShell:true}
 if(!apply)return plan
 const backup={schemaVersion:2,ownerHash:fingerprint,previousExists:current.exists,previousValue:current.value,previousKind:current.kind,addedValue:bin}
 const backupText=JSON.stringify(backup)+'\n'
 if(fs.existsSync(backupFile)){
  const previous=JSON.parse(fs.readFileSync(backupFile,'utf8'))
  assert(previous.previousValue===current.value&&previous.previousKind===current.kind,'A different PATH change is already backed up; restore it first')
 }else atomic(backupFile,backupText)
 const createdBackup=!existedBackup
 let writeStarted=false
 try{
  writeStarted=true;registryWrite(reg,{operation:'write',value:next,kind:current.kind})
  const after=registryRead(reg)
  assert(after.value===next&&after.kind===current.kind&&after.exists&&ownerHash(after.owner)===fingerprint,'PATH write did not verify; original value restored')
 }catch(error){
  if(writeStarted){try{if(current.exists)registryWrite(reg,{operation:'write',value:current.value,kind:current.kind});else registryWrite(reg,{operation:'delete'});const restored=registryRead(reg);assert(restored.value===current.value&&restored.kind===current.kind&&restored.exists===current.exists&&ownerHash(restored.owner)===fingerprint);if(createdBackup)fs.unlinkSync(backupFile)}catch{throw Error('PATH update failed and automatic restoration could not be verified; inspect Windows user PATH before retrying')}}
  throw error instanceof assert.AssertionError?Error('PATH write did not verify; original value restored'):error
 }
 return {...plan,applied:true}
}
function locateOriginal(home,env=process.env,platform=process.platform){
 const own=path.win32.resolve(path.join(home,'bin')).toLowerCase(),dirs=String(env.PATH??env.Path??'').split(platform==='win32'?';':path.delimiter).filter(Boolean)
 for(const dir of dirs){let candidate=path.resolve(dir,'pi.cmd');if(path.win32.resolve(dir).toLowerCase()===own)continue
  try{const st=fs.lstatSync(candidate);if(st.isFile()&&!st.isSymbolicLink())return candidate}catch{}}
 return null
}
function safeCmdValue(value,label){
 assert(typeof value==='string'&&!/[\r\n\0"%&|<>^()!]/.test(value),`Unsafe ${label}`)
 return value
}
export function original(home,args=[],{env=process.env,spawn=spawnSync,platform=process.platform,cwd=process.cwd()}={}){
 const root=checkedHome(home);assert(Array.isArray(args)&&args.every(x=>typeof x==='string'),'Original Pi arguments must be strings')
 const executable=locateOriginal(root,env,platform);assert(executable,'No previous pi.cmd was found on PATH')
 if(platform!=='win32')return {executable,args:[...args]}
 safeCmdValue(executable,'original Pi path');for(const arg of args)safeCmdValue(arg,'original Pi argument')
 const systemRoot=env.SystemRoot??process.env.SystemRoot??'C:\\Windows',cmd=path.win32.join(systemRoot,'System32','cmd.exe')
 assert(path.win32.isAbsolute(cmd),'Windows command processor path must be absolute')
 const command=`call "${executable}"${args.length?' '+args.map(x=>`"${x}"`).join(' '):''}`
 const result=spawn(cmd,['/d','/v:off','/s','/c',`"${command}"`],{stdio:'inherit',windowsHide:true,env,cwd})
 if(result.error)throw Error('Unable to launch the existing Pi command')
 return result.status??1
}
