import fs from 'node:fs'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {createConnectorEngine,registerConnectorTools} from './runtime/connectors.mjs'
import {codeWorkspace} from './runtime/code-workspace.mjs'

// This is the single allowlisted capability vocabulary. A capability only
// becomes effective when every input to the intersection contains its ID.
const definitions = [
  ['workspace.read','Read one assigned workspace file','safe','read'],
  ['workspace.grep','Search literal text in one assigned workspace file','safe','grep'],
  ['workspace.find','Find files beneath the assigned workspace','safe','find'],
  ['workspace.list','List one assigned workspace folder','safe','list'],
  ['workspace.write','Write a user-designated workspace file','safe','write'],
  ['workspace.edit','Replace text in a user-designated workspace file','safe','edit'],
  ['code.search','Bounded local source search and code analytics','safe','code-search'],
  ['memory.role.read','Read role scoped memory','safe','memory'],
  ['git.read','Read-only git status and diff metadata','missing','git'],
  ['context.search','Search indexed workspace context','builtin','context'],
  ['web.access','Web access','blocked','web'],
  ['ssh.access','SSH access','blocked','ssh'],
  ['mcp.access','MCP access','blocked','mcp'],
  ['shell.full','Full shell access','blocked','shell'],
  ['packages.install','Third party package installation','blocked','packages'],
].map(([id,description,status,adapter])=>Object.freeze({id,description,status,adapter}))
const byId = new Map(definitions.map(x=>[x.id,x]))
export const capabilityIds = Object.freeze(definitions.map(x=>x.id))
export function getCapabilityCatalog(){return definitions.map(x=>({...x}))}
export function evaluateCapabilityAccess({requested=[],installed=[],policy=[],approved=[]}={}) {
  const sets=[requested,installed,policy,approved].map(x=>new Set(Array.isArray(x)?x:[]))
  const rows=definitions.map(x=>({id:x.id,status:x.status==='blocked'?'blocked':x.status==='missing'?'missing':sets.every(s=>s.has(x.id))?'active':sets[0].has(x.id)?'denied':'unrequested'}))
  for(const id of sets[0])if(!byId.has(id))rows.push({id,status:'unknown-denied'})
  return rows
}
export function effectiveCapabilities(input={}){return evaluateCapabilityAccess(input).filter(x=>x.status==='active').map(x=>x.id)}
export function capabilityPlan({role,requested=[],installed=[],policy=[],approved=[]}={}) {
  const access=evaluateCapabilityAccess({requested,installed,policy,approved})
  const payload={schemaVersion:1,role,access}
  return {...payload,planHash:createHash('sha256').update(JSON.stringify(payload)).digest('hex')}
}
export function verifyCapabilityPlan(plan,hash){if(!plan||typeof hash!=='string'||!/^[a-f0-9]{64}$/.test(hash)||plan.planHash!==hash)return false;const payload={schemaVersion:plan.schemaVersion,role:plan.role,access:plan.access};return createHash('sha256').update(JSON.stringify(payload)).digest('hex')===hash}

function checkedRoot(root){const resolved=fs.realpathSync(root);if(resolved!==path.resolve(root))throw Error('Workspace root redirected');return resolved}
function safeTarget(root,rel,{mustExist=false,allowRoot=false}={}) {
  if(typeof rel!=='string'||!rel||rel.length>512||/[\0:\r\n]/.test(rel)||path.isAbsolute(rel)||path.win32.isAbsolute(rel))throw Error('A relative workspace path is required')
  if(rel.split(/[\\/]/).includes('..'))throw Error('Path outside workspace')
  const base=checkedRoot(root),candidate=path.resolve(base,rel),r=path.relative(base,candidate)
  if((!r&&!allowRoot)||r==='..'||r.startsWith('..'+path.sep)||path.isAbsolute(r))throw Error('Path outside workspace')
  if(r.split(path.sep).some(privateUsageName))throw Error('Private workspace paths are not accessible')
  let cur=base
  for(const part of r.split(path.sep)){cur=path.join(cur,part);if(fs.existsSync(cur)&&fs.lstatSync(cur).isSymbolicLink())throw Error('Links are not allowed')}
  if(mustExist){const st=fs.lstatSync(candidate);if(!st.isFile()||st.nlink!==1||st.size>32768||fs.realpathSync(candidate)!==candidate)throw Error('Unsafe workspace file')}
  return candidate
}

// Metadata only. Directory sizes are sums of the files actually visited.
// Never open file contents or follow links while walking.
const privateUsageName=name=>name.startsWith('.')||name.includes(':')||/[\0-\x1f]/.test(name)||
  /(?:^|[^A-Za-z0-9])(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[A-Z0-9]{16})(?:$|[^A-Za-z0-9])/i.test(name)||
  /(?:^|[._-])(?:auth|credentials?|secrets?|tokens?|passwords?|private[-_]?key)(?:[._-]|$)/i.test(name)||
  /^(?:id_(?:rsa|dsa|ecdsa|ed25519)|authorized_keys|known_hosts)(?:\.|$)/i.test(name)||
  /\.(?:pem|key|p12|pfx|kdbx|jks|env)$/i.test(name)
function workspaceUsage(root,rel,recursive){
  if(typeof rel!=='string'||!rel||rel.length>512||/[\0:\r\n]/.test(rel)||path.isAbsolute(rel)||
    rel.split(/[\\/]/).some(part=>part==='..'||(part!=='.'&&privateUsageName(part))))throw Error('Unsafe usage path')
  const base=checkedRoot(root), start=safeTarget(base,rel,{allowRoot:true})
  const result={usage:true,basis:'logical-bytes',totalBytes:0,files:0,directories:0,scanned:0,
    truncated:false,accessGaps:0,skipped:0,unmeasuredDirectories:0,largest:[]}
  const entries=[]
  const scan=(dir,depth)=>{
    let bytes=0,partial=false,handle
    const snapshot={totalBytes:result.totalBytes,files:result.files,directories:result.directories,
      unmeasuredDirectories:result.unmeasuredDirectories,entries:entries.length}
    try{
      const st=fs.lstatSync(dir)
      if(!st.isDirectory()||st.isSymbolicLink()||fs.realpathSync.native(dir)!==dir)throw Error('Unsafe directory')
      handle=fs.opendirSync(dir)
      for(;;){
        const ent=handle.readSync()
        if(!ent)break
        if(result.scanned>=200){result.truncated=true;partial=true;break}
        result.scanned++
        if(privateUsageName(ent.name)||ent.isSymbolicLink()){result.skipped++;continue}
        const f=path.join(dir,ent.name)
        let st
        try{
          st=fs.lstatSync(f)
          if(st.isSymbolicLink()||fs.realpathSync.native(f)!==f||(!st.isDirectory()&&(!st.isFile()||st.nlink!==1))){result.skipped++;continue}
        }catch{result.accessGaps++;partial=true;continue}
        const name=path.relative(base,f)
        if(st.isFile()){
          result.files++;result.totalBytes+=st.size;bytes+=st.size
          entries.push({path:name,type:'file',bytes:st.size})
        }else{
          result.directories++
          if(!recursive){result.unmeasuredDirectories++;continue}
          if(depth>=4){result.truncated=true;result.unmeasuredDirectories++;partial=true;continue}
          const child=scan(f,depth+1)
          bytes+=child.bytes;partial ||= child.partial
          entries.push({path:name,type:'directory',bytes:child.bytes,...(child.partial?{partial:true}:{})})
        }
      }
      // Discard the result if the directory was redirected during traversal.
      let unchanged=false
      try{unchanged=fs.realpathSync.native(dir)===dir}catch{}
      if(!unchanged){
        result.totalBytes=snapshot.totalBytes;result.files=snapshot.files;result.directories=snapshot.directories
        result.unmeasuredDirectories=snapshot.unmeasuredDirectories;entries.length=snapshot.entries;bytes=0
        throw Error('Unsafe directory')
      }
    }catch{result.accessGaps++;result.truncated=true;partial=true}
    finally{if(handle)try{handle.closeSync()}catch{}}
    return {bytes,partial}
  }
  scan(start,0)
  result.largest=entries.sort((a,b)=>b.bytes-a.bytes||a.path.localeCompare(b.path)).slice(0,10)
  return result
}
// Adapters receive only the selected work root; no adapter invokes a process.
function buildCapabilityAdapter(id,root,options={}) {
  if(!byId.has(id)||byId.get(id).status==='blocked')throw Error('Capability adapter unavailable')
  if(id==='workspace.read')return ({path:p})=>fs.readFileSync(safeTarget(root,p,{mustExist:true}),'utf8')
  if(id==='workspace.write')return ({path:p,content})=>{if(typeof content!=='string'||content.length>65536)throw Error('Invalid content');const f=safeTarget(root,p);if(fs.existsSync(f))throw Object.assign(Error('Target exists; use workspace.edit'),{code:'EEXIST'});fs.writeFileSync(f,content,{flag:'wx',mode:0o600});return {written:true,path:p}}
  if(id==='workspace.edit')return ({path:p,find,replace})=>{if(typeof find!=='string'||!find||typeof replace!=='string'||find.length>4096||replace.length>8192)throw Error('Invalid edit');const f=safeTarget(root,p,{mustExist:true}),old=fs.readFileSync(f,'utf8');if(old.split(find).length!==2)throw Error('Edit must match exactly once');fs.writeFileSync(f,old.replace(find,replace),{flag:'w',mode:0o600});return {edited:true,path:p}}
  if(id==='workspace.grep')return ({path:p,query})=>{if(typeof query!=='string'||!query||query.length>200)throw Error('Invalid query');return fs.readFileSync(safeTarget(root,p,{mustExist:true}),'utf8').split(/\r?\n/).flatMap((text,i)=>text.includes(query)?[{line:i+1,text:text.slice(0,500)}]:[]).slice(0,100)}
  if(id==='memory.role.read')return async ()=>{const {memoryDir,role,session}=options;if(!memoryDir||!role||!session)throw Error('Role scoped memory unavailable');const {openBank}=await import('./runtime/bank.mjs');const project=createHash('sha256').update(checkedRoot(root)).digest('hex'),ctx={profile:'studio',project,role,branch:'owner',session};const db=openBank(memoryDir);try{return db.list(ctx).filter(x=>x.scope==='agent'||x.scope==='failure').slice(-30).map(({scope,text,keys,createdAt})=>({scope,text,keys,createdAt}))}finally{db.close()}}
  if(id==='code.search')return ({path:p='.'}={})=>{const start=safeTarget(root,p,{allowRoot:true}),out=[],decl=/\b(?:export\s+)?(?:async\s+)?(?:function|class|interface|type|const|let|var)\s+([A-Za-z_$][\w$]*)/g;function walk(dir,depth){if(depth>4||out.length>=200)return;for(const ent of fs.readdirSync(dir,{withFileTypes:true})){if(ent.name.startsWith('.')||ent.isSymbolicLink())continue;const f=path.join(dir,ent.name);if(ent.isDirectory())walk(f,depth+1);else if(ent.isFile()&&/\.(?:[cm]?[jt]sx?|py|rs|go)$/.test(ent.name)){const st=fs.lstatSync(f);if(st.size>65536)continue;const source=fs.readFileSync(f,'utf8');for(const m of source.matchAll(decl))out.push({file:path.relative(checkedRoot(root),f),symbol:m[1],line:source.slice(0,m.index).split(/\r?\n/).length});if(out.length>=200)return}}}walk(start,0);return out}
  if(id==='workspace.list'||id==='workspace.find')return ({path:p='.',usage}={})=>{
    if(usage!==undefined&&typeof usage!=='boolean')throw Error('Invalid usage mode')
    if(usage)return workspaceUsage(root,p,id==='workspace.find')
    const start=safeTarget(root,p,{allowRoot:true}),out=[]
    let scanned=0
    function walk(dir,depth){
      if(depth>4||scanned>=200)return
      const handle=fs.opendirSync(dir)
      try{
        while(scanned<200){
          const ent=handle.readSync()
          if(!ent)break
          scanned++
          if(privateUsageName(ent.name)||ent.isSymbolicLink())continue
          const relative=path.relative(checkedRoot(root),path.join(dir,ent.name))
          let f,st
          try{f=safeTarget(root,relative);st=fs.lstatSync(f)}catch{continue}
          if(st.isDirectory()){
            if(id==='workspace.find')walk(f,depth+1)
            else out.push({name:ent.name,type:'directory'})
          }else if(st.isFile()&&st.nlink===1){
            out.push(id==='workspace.list'?{name:ent.name,type:'file'}:relative)
          }
        }
      }finally{handle.closeSync()}
    }
    walk(start,0)
    return out
  }
  if(id==='git.read')return ()=>({status:'missing',reason:'Read-only git adapter not registered'})
  return ()=>({status:'missing',reason:'Adapter not implemented'})
}


// File system exceptions contain absolute paths in their messages. Keep those
// paths inside the adapter and expose only a fixed, portable error vocabulary.
const fsFailureMessages={
  ENOENT:'Workspace target not found',
  ENOTDIR:'Workspace target not found',
  EACCES:'Workspace access denied',
  EPERM:'Workspace access denied',
  EEXIST:'Workspace target already exists',
  ELOOP:'Unsafe workspace file',
  EISDIR:'Workspace target is not a file',
  EIO:'Workspace operation failed',
}
function safeFsError(error){
  if(!Object.hasOwn(fsFailureMessages,error?.code)&&!error?.syscall&&typeof error?.code!=='string')return error
  const code=Object.hasOwn(fsFailureMessages,error?.code)?error.code:'EIO'
  const safe=Error(fsFailureMessages[code])
  safe.code=code
  return safe
}
export function createCapabilityAdapter(id,root,options={}){
  const adapter=buildCapabilityAdapter(id,root,options)
  return (...args)=>{try{return adapter(...args)}catch(error){throw safeFsError(error)}}
}

// Discover names only in the requested file's immediate parent. No contents
// are opened, links are skipped, and the same workspace boundary applies.
function siblingNames(root,rel){
  try{
    if(typeof rel!=='string'||!rel||rel.length>512||/[\0:\r\n]/.test(rel)||
      path.isAbsolute(rel)||path.win32.isAbsolute(rel)||rel.split(/[\\/]/).includes('..'))return []
    const parent=path.dirname(rel),dir=safeTarget(root,parent,{allowRoot:true})
    if(!fs.lstatSync(dir).isDirectory()||fs.realpathSync(dir)!==dir)return []
    const names=[]
    const handle=fs.opendirSync(dir)
    try{
      for(let scanned=0;scanned<100;scanned++){
        const entry=handle.readSync()
        if(!entry)break
        if(privateUsageName(entry.name)||entry.isSymbolicLink()||/[\0:\r\n]/.test(entry.name))continue
        const relative=path.join(parent,entry.name)
        const candidate=safeTarget(root,relative)
        const stat=fs.lstatSync(candidate)
        if(stat.isFile()&&stat.nlink===1&&fs.realpathSync(candidate)===candidate)names.push(relative)
        if(names.length>=20)break
      }
    }finally{handle.closeSync()}
    return names.sort()
  }catch{return []}
}
function toolFileFailure(error,{id,args,root,canDiscover,singleReader}){
  if(!['workspace.read','workspace.grep','workspace.list','workspace.find','workspace.write','workspace.edit','code.search'].includes(id))return null
  const code=error?.code
  if(!Object.hasOwn(fsFailureMessages,code))return null
  const missing=code==='ENOENT'||code==='ENOTDIR'
  const candidates=missing&&canDiscover&&['workspace.read','workspace.grep','workspace.edit'].includes(id)?siblingNames(root,args?.path):[]
  const recovery=missing
    ? [singleReader?'Ask the owner to assign the correct relative file.':'Retry with a valid relative workspace path.',
       ...(canDiscover?['Use the available list or find tool to check names.']:[])]
    : code==='EEXIST'?['Use the edit tool if the file is assigned for editing.']:['Check workspace access with the owner.']
  return {error:{code:missing?'NOT_FOUND':code==='EEXIST'?'ALREADY_EXISTS':'ACCESS_DENIED',
    message:missing?'Workspace target was not found.':code==='EEXIST'?'Workspace target already exists.':'Workspace operation was denied or could not be completed.',
    recovery,...(candidates.length?{candidates}:{})}}
}

const toolNames={'workspace.read':'neopi_read','workspace.grep':'neopi_grep','workspace.find':'neopi_find','workspace.list':'neopi_ls','workspace.write':'neopi_write','workspace.edit':'neopi_edit','code.search':'neopi_code_search','git.read':'neopi_git_read','memory.role.read':'neopi_role_memory','context.search':'ctx_search'}
const schemas={
 'workspace.read':{properties:{path:{type:'string',minLength:1,maxLength:512}},required:['path']},
 'workspace.grep':{properties:{path:{type:'string',minLength:1,maxLength:512},query:{type:'string',minLength:1,maxLength:200}},required:['path','query']},
 'workspace.find':{properties:{path:{type:'string',maxLength:512},usage:{type:'boolean'}}},'workspace.list':{properties:{path:{type:'string',maxLength:512},usage:{type:'boolean'}}},
 'workspace.write':{properties:{path:{type:'string',minLength:1,maxLength:512},content:{type:'string',maxLength:65536}},required:['path','content']},
 'workspace.edit':{properties:{path:{type:'string',minLength:1,maxLength:512},find:{type:'string',minLength:1,maxLength:4096},replace:{type:'string',maxLength:8192}},required:['path','find','replace']},
 'code.search':{properties:{path:{type:'string',maxLength:512}}},'git.read':{properties:{action:{type:'string',enum:['status','diff']}}},
 'memory.role.read':{properties:{}},
}
export function registerCapabilities(pi,{role,workRoot,memoryDir,session,requested=[],installed=[],policy=[],approved=[],assignedPaths=[],once,persistent=[]}={}) {
 const effective=new Set(effectiveCapabilities({requested,installed,policy,approved})),names=[]
 const persistentCaps=new Set(Array.isArray(persistent)?persistent:[])
 const code=persistentCaps.size?codeWorkspace(workRoot):null
 for(const id of effective){if(!toolNames[id]||!schemas[id])continue
  if(once?.only&&id==='workspace.edit')continue
  const adapter=createCapabilityAdapter(id,workRoot,{memoryDir,role,session}),write=id==='workspace.write'||id==='workspace.edit'
  const paths=new Set((Array.isArray(assignedPaths)?assignedPaths:[]).filter(p=>
    typeof p==='string'&&p.length>0&&p.length<=512&&!/[\0:\r\n]/.test(p)&&
    !path.isAbsolute(p)&&!path.win32.isAbsolute(p)&&!p.split(/[\\/]/).some(part=>part==='..'||(part!=='.'&&privateUsageName(part)))))
  const singleWrite=id==='workspace.write'&&once
  if(singleWrite&&once.only)paths.clear()
  const singleReader=role==='reader'&&id==='workspace.read'&&!persistentCaps.has(id)
  if(singleReader&&paths.size!==1)continue
  const schema=singleReader?{properties:{path:{type:'string',enum:[...paths]}},required:['path']}:schemas[id]
  pi.registerTool({name:toolNames[id],label:byId.get(id).description,description:`Role ${role} capability ${id}. Use relative workspace paths only. Access is bounded to the assigned workspace.`+(singleWrite?once.description:"")+(persistentCaps.has(id)&&id==='workspace.write'?' CREATE NEW source files only. Existing files require neopi_read followed by neopi_edit.':'')+(persistentCaps.has(id)&&id==='workspace.edit'?' Modify an existing source file only after neopi_read. Use the exact unique original text for find.':''),parameters:{type:'object',...schema,additionalProperties:false},async execute(_callId,args){
    const workspaceWrite=persistentCaps.has(id)&&(!paths.size||paths.has(args.path))
    if(singleWrite&&once.only&&args.path!==once.path||
      (write||role==='reader'&&id==='workspace.read')&&!paths.has(args.path)&&!workspaceWrite&&!(singleWrite&&args.path===once.path))throw Error('Path was not explicitly assigned by the owner')
    let result
    try{
      if(singleWrite&&args.path===once.path)result=await once.run(args)
      else if(code&&persistentCaps.has(id)&&id==='workspace.write')result=code.write(args.path,args.content)
      else if(code&&persistentCaps.has(id)&&id==='workspace.edit')result=code.edit(args.path,args.find,args.replace)
      else{
        // Search results must not expose a credential embedded in source.
        if(code&&id==='workspace.grep')code.inspect(await createCapabilityAdapter('workspace.read',workRoot)({path:args.path}))
        result=await adapter(args)
        if(code&&id==='workspace.read')code.observe(args.path,result)
      }
    }catch(error){
      const failure=toolFileFailure(error,{id,args,root:workRoot,canDiscover:effective.has('workspace.list')||effective.has('workspace.find'),singleReader})
      if(!failure)throw error
      return {content:[{type:'text',text:JSON.stringify(failure)}],details:{capability:id,code:failure.error.code}}
    }
    return {content:[{type:'text',text:typeof result==='string'?result:JSON.stringify(result)}],details:{capability:id}}
  }})
  names.push(toolNames[id])
 }
 return names
}

export {createConnectorEngine,registerConnectorTools}
