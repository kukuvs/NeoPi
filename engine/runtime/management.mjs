import fs from 'node:fs'
import {join} from 'node:path'
import assert from 'node:assert/strict'
import {readMode,setMode,compose,readRules,saveRule} from '../core/prompt.mjs'
import {resolveOutboundInstructions,inspectOutbound} from '../outbound.mjs'
import {readiness} from './readiness.mjs'
import {installLaunchers,enablePath,original} from './launcher.mjs'
import {adopt} from './generated.mjs'

export async function manage({home,profile,action,args,cwd}){
  assert(fs.realpathSync.native(profile)===profile,'Unsafe profile')
  const [cmd,value]=args
  if(action==='original'){process.exitCode=original(home,args);return}
  if(action==='path'){
    assert(['enable','plan'].includes(cmd)&&args.length===1,'path plan | path enable')
    if(cmd==='enable')installLaunchers(home)
    const {supported,applied,alreadyEnabled,conflict,requiresNewShell}=enablePath(home,{apply:cmd==='enable'})
    return {supported,applied,alreadyEnabled,conflict,requiresNewShell}
  }
  if(action==='extensions')return readiness(profile).extensions
  if(action==='adopt')return adopt(profile,cmd,value)
  if(action==='mode')return {mode:cmd?setMode(profile,cmd):readMode(profile)}
  if(action==='policy'){
    if(!cmd||cmd==='list')return readRules(profile).rules.map(({id,scope,role,priority,kind,version})=>({id,scope,role,priority,kind,version:version??1}))
    if(cmd==='revise'){
      const [,id,version,text]=args
      const old=readRules(profile).rules.find(r=>r.id===id)
      assert(old&&inspectOutbound({text}).ok,'Unknown rule or private input')
      return {saved:saveRule(profile,{...old,text,version:Number(version)+1},version)}
    }
    assert(cmd==='add'&&args.length>=5,'policy add <id> <policy|procedure|preference> <global|project|role> <text> [role]')
    const [,id,kind,scope,text,role]=args
    assert(inspectOutbound({text}).ok,'Private information is not a distributable rule')
    return {saved:saveRule(profile,{id,scope,kind,text,role:scope==='role'?role:undefined,project:scope==='project'?cwd:undefined,version:1})}
  }
  if(action==='prompt'){
    assert(['inspect','explain','diff'].includes(cmd),'prompt inspect|explain|diff [--role name] [--text request] [--previous text] [--tool name] [--operation action] [--compare mode]')
    const opts={}
    for(let i=1;i<args.length;i+=2){
      assert(['--role','--text','--previous','--tool','--operation','--compare'].includes(args[i])&&typeof args[i+1]==='string','Invalid prompt preview option')
      opts[args[i].slice(2)]=args[i+1]
    }
    const role=opts.role||'coordinator'
    assert(/^[a-z][a-z0-9-]{0,47}$/.test(role),'Invalid role')
    const body=resolveOutboundInstructions(profile,role).replace(/\n\[policy [^\n]+\]$/u,'')
    const preview=mode=>compose({profile,cwd,role,body,mode,prompt:opts.text??'',previous:opts.previous??'',tool:opts.tool??'',args:{operation:opts.operation}}).diagnostics
    const active=preview()
    return {scope:'NeoPi instructions only. Excludes provider templates, tools, live memory and conversation. Token estimates are approximate.',active,...(cmd==='diff'?{comparison:preview(opts.compare||'balanced')}:{})}
  }
  throw Error('Unsupported NeoPi management action')
}
