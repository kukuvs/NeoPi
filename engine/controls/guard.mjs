// Offline lab gate. Obtain role, cwd and profile ONLY from trusted launch state.
// False means this gate has no objection; native checks and leases still apply.
// This is not a sandbox. Keep MCP, unmanaged tools and network adapters disabled.
// Strict mode accepts only host-reviewed context invocations. localAnalysis is
// an opt-in heuristic for trusted test fixtures, never use with hostile data.
import {createHash} from 'node:crypto'
import {lstatSync,realpathSync,readdirSync} from 'node:fs'
import {resolve,relative,isAbsolute,sep} from 'node:path'

const denied=reason=>({block:true,reason})
const pass=Object.freeze({block:false})
const control=new Set(['task_graph','agent_catalog','subagent','subagent_kill','get_subagent_result','steer_subagent'])
const contextRoles=new Set(['mini-analyst'])
const sensitive=/(?:^|\/)(?:\.ssh|\.kube|\.pi|\.git|\.aws|\.env(?:\..*)?|\.codex|\.agents|auth\.json|mcp-auth\.json|credentials?[^/]*|id_(?:rsa|ed25519)|secrets?[^/]*|[^/]*kubeconfig[^/]*|[^/]*\.(?:pem|pfx|key))(?:\/|$)/i
const instructions=/(?:^|\/)(?:(?:agents?|skill|claude|system|instructions?|readme|rules|policy)\.md|polic(?:y|ies)|skills|procedures|instructions)(?:\/|$)/i
const dangerousTarget=/(?:^|[\\/])\.\.(?:$|[\\/])|^[\\/]{2}|[\x00-\x1f*?"<>|]|[. ](?:[\\/]|$)|(?:^|[\\/])(?:con|nul|prn|aux|com\d|lpt\d)(?:\.|$)/i
function localPath(cwd,target,mode) {
  if(typeof target!=='string'||!target||!isAbsolute(cwd))return null
  if(target==='.' && mode==='dir')return '.'
  target=target.replace(/^\.[\\/](?![\\/])/,'')
  if(dangerousTarget.test(target)||target.replace(/^[a-z]:[\\/]/i,'').includes(':'))return null
  const path=resolve(cwd,target),rel=relative(cwd,path)
  if(isAbsolute(rel)||rel==='..'||rel.startsWith('..'+sep))return null
  if(!rel)return mode==='dir'?'.':null
  const key=rel.split(sep).join('/')
  if(sensitive.test(key)||mode!=='read'&&instructions.test(key))return null
  const parts=rel.split(sep)
  let current=cwd
  for(const [i,name] of parts.entries()){
    current=resolve(current,name)
    const leaf=i===parts.length-1
    let stat
    try {stat=lstatSync(current)}
    catch(e){if(e.code==='ENOENT' && leaf && mode==='write')return key; throw e}
    if(stat.isSymbolicLink()||realpathSync.native(current)!==current)return null
    if(!leaf||mode==='dir'){if(!stat.isDirectory())return null}
    else if(!stat.isFile()||stat.nlink!==1)return null
  }
  return key
}

function safeSearch(cwd,target){
  if(!localPath(cwd,target,'dir'))return false
  const pending=[resolve(cwd,target)]
  let count=0
  while(pending.length){
    const dir=pending.pop()
    for(const entry of readdirSync(dir,{withFileTypes:true})){
      const path=resolve(dir,entry.name)
      if(++count>10000 || !localPath(cwd,path,entry.isDirectory()?'dir':'read'))return false
      if(entry.isDirectory())pending.push(path)
    }
  }
  return true
}

// Compute outside the model session, after reviewing the entire invocation.
// Includes the role, working directory, action and all arguments. A hash does
// not pin input-file contents. Use a private, immutable fixture tree in tests.
export function invocationHash({role,cwd,tool,args}){
  return createHash('sha256').update(JSON.stringify([role,resolve(cwd),tool,args])).digest('hex')
}

function localScript(code) {
  if(typeof code!=='string'||!code.trim()||code.length>50000)return false
  let body=code.normalize('NFKC')
    .replace(/\[(?:system\.)?console\]::writeline\s*\(/ig,'(')
    .replace(/\[(?:system\.)?environment\]::newline\b/ig,'')
    .replace(/\[(?:system\.)?array\]::indexof\b/ig,'')
    .replace(/"\x60[nt]"/g,'""')
    .replace(/\(\?<([!=])/g,'(?$1')
    .replace(/\[(?:system\.)?text\.utf8encoding\]::new\(\s*(?:\$false|\$true)?\s*\)/ig,'')
    .replace(/\[(?:system\.)?stringcomparison\]::ordinal(?:ignorecase)?\b|\[(?:system\.)?string\]::equals\b/ig,'')
    .replace(/\[(?:system\.)?text\.json\.jsondocument\]::parse\b/ig,'')
    .replace(/\[(?:system\.)?io\.file\]::readall(?:text|lines|bytes)\(\s*\$env:CTX_FILE\s*\)/gi,'')
    .replace(/\bget-content\s+(?:-raw\s+)?(?:-literalpath\s+)?\$env:CTX_FILE(?:\s+-raw)?(?=\s*[|;\r\n)]|\s*$)/gi,'')
    .replace(/\[System\.Security\.Cryptography\.SHA256\]::Create\(\)/ig,'')
  if(/[\x00&\x60]|(?:[<>]|(?:^|\s)\.\s)|\$\(|\$\{|\$env:|\$executioncontext|\$host|\$profile|\$pshome|(?:^|\s)env:|(?:[a-z]:[\\/]|\\\\)|(?:\.\.[\\/])|https?:|(?:^|[^\w])(?:ssh|scp|sftp|rsync|curl|wget|git|kubectl|helm|docker|powershell|pwsh|cmd|python\d*|node|bash|sh|iex|iwr|irm|saps|start|net|nc|tee|sc|ac|del|rm|cp|mv|mkdir|ni)(?:\b|\.exe)|\.(?:exe|bat|cmd|ps1)\b|invoke-|start-|import-|export-|new-|set-|add-|remove-|copy-|move-|rename-|clear-|out-file|system\.(?:net|diagnostics|reflection)|\.write|\.save|\.invoke|frombase64|scriptblock|webclient|tcpclient/i.test(body))return false
  // Only permit file-reading primitives on the tool-provided file descriptor.
  body=body.replace(/\[(?:(?:system\.)?(?:math|convert|bitconverter|text\.encoding|text\.regularexpressions\.regexoptions|security\.cryptography\.sha256)|regex|string)\]::(?:utf8|hashdata|tohexstring|tostring|ignorecase|matches|match|escape|split|join|round|max|min|abs)\b/gi,'')
  if(/::|\b(?:get-content|gc|cat|type|select-string)\b/i.test(body))return false
  return true
}

export function guard(request) {
  try {
    const {role,tool,args={},cwd,profile={}}=request
    if(typeof role!=='string'||!role||!args||Array.isArray(args)||typeof args!=='object')return denied('invalid-call')
    if(control.has(tool)){
      if(role!=='coordinator')return denied('nested-worker')
      const q=args.request??args
      if(['subagent','task_graph'].includes(tool)){
        if(q.cwd && resolve(q.cwd)!==resolve(cwd))return denied('changed-workspace')
        if([q.role,q.agent].some(r=>/^(?:ssh-operator|kubernetes-engineer|deployment-executor|sre-observer)$/i.test(r)))return denied('offline-only')
        if(q.environment && q.environment!=='local')return denied('offline-only')
      }
      return pass
    }
    if(['caller_ping','pi_capabilities'].includes(tool))return pass
    if(role==='coordinator')return denied('delegation-only')
    if(!cwd || !isAbsolute(cwd)||realpathSync.native(cwd)!==resolve(cwd))return denied('invalid-workspace')
    if(tool==='write'){
      if(!Array.isArray(profile.writers)||!profile.writers.includes(role)||typeof args.content!=='string')return denied('unassigned-writer')
      const out=localPath(cwd,args.path,'write')
      if(!out||!Array.isArray(profile.outputs)||!profile.outputs.includes(out))return denied('unassigned-output')
      return pass
    }
    if(tool==='grep'||tool==='find'){
      const target=args.path??'.'
      if(typeof args.pattern!=='string'||args.pattern.startsWith('-'))return denied('unsafe-search')
      for(const glob of [args.glob,tool==='find'?args.pattern:undefined]){
        if(glob!==undefined && (typeof glob!=='string'||/^[-/\\]|:|\.\.|[\r\n]/.test(glob)))return denied('unsafe-search')
      }
      if(tool==='grep' && target!=='.' && localPath(cwd,target,'read'))return pass
      return safeSearch(cwd,target)?pass:denied('protected-tree')
    }
    if(['read','ls','doc_pdf_extract','doc_pdf_inspect','doc_pdf_view'].includes(tool)){
      const path=tool.startsWith('doc_')?args.input:tool==='ls'?args.path??'.':args.path
      if(tool.startsWith('doc_')){
        const view=tool==='doc_pdf_view'
        const fields=view?['input','page','scale']:['input','pages']
        const pages=view?[args.page]:args.pages
        if(!/\.pdf$/i.test(path)||Object.keys(args).some(k=>!fields.includes(k)))return denied('unsupported-pdf-options')
        if(pages!==undefined && (!Array.isArray(pages)||!pages.length||pages.length>20||
          !pages.every(n=>Number.isSafeInteger(n)&&n>=1)))return denied('pages')
        if(view&&args.scale!==undefined&&!(Number.isFinite(args.scale)&&args.scale>=0.25&&args.scale<=2))return denied('scale')
      }
      return localPath(cwd,path,tool==='ls'?'dir':'read')?pass:denied('protected-path')
    }
    if(tool==='ctx_execute'||tool==='ctx_search'){
      if(!(contextRoles.has(role)||role?.startsWith('legacy-'))||!Array.isArray(profile.contextRoles)||!profile.contextRoles.includes(role))return denied('context-role')
      if(tool==='ctx_search')return !args.scope||args.scope==='session'?pass:denied('session-only')
      if(Object.keys(args).some(k=>!['language','code','file','timeoutMs','intent','label','summary'].includes(k)))return denied('analysis-options')
      if(!localPath(cwd,args.file,'context'))return denied('context-input: required top-level argument file must be the relative input filename. $env:CTX_FILE alone does not provide it.')
      // Only a dedicated runIsolated caller may set this profile field.
      if(Object.hasOwn(profile,'isolationLanguages')){
        const languages=profile.isolationLanguages
        if(profile.localAnalysis!==true||!Array.isArray(languages)||!languages.includes(args.language)||
          !Array.from(languages).every(lang=>['python','javascript','powershell'].includes(lang))||
          typeof args.code!=='string'||!args.code.trim()||Buffer.byteLength(args.code)>50000||args.code.includes('\0'))return denied('isolation-options')
        return {block:false,isolated:true}
      }
      if(args.language!=='powershell')return denied('analysis-options')
      if(profile.localAnalysis===true && typeof profile.auditScript==='function'){
        const verdict=profile.auditScript(args.code)
        return verdict.allow===true?pass:denied('powershell-'+verdict.reason)
      }
      if(profile.localAnalysis===true && localScript(args.code))return pass
      if(profile.localAnalysis!==true&&Array.isArray(profile.approvedHashes)&&profile.approvedHashes.includes(invocationHash(request)))return pass
      return denied('unapproved-analysis: use file with [IO.File]::ReadAllText($env:CTX_FILE), no other IO, shell, env, redirection or subexpressions')
    }
    return denied('offline-tool-denied')
  }catch{return denied('invalid-call')}
}
