// The caller supplies a trusted host context. No identity is taken from a model response.
import {DatabaseSync} from 'node:sqlite'
import {createHash} from 'node:crypto'
import {join,resolve} from 'node:path'
import {lstatSync,realpathSync} from 'node:fs'

const requireThat=(ok,code)=>{if(!ok) throw Object.assign(new Error(code),{code})}
const valid=s=>typeof s==='string'&&s.length<=4096&&!!s.trim()&&!s.includes('\0')
const fields=['profile','project','role','branch','session']
function identity(ctx){
  requireThat(fields.every(k=>valid(ctx?.[k])),'INVALID_CONTEXT')
  return Object.fromEntries(fields.map(k=>[k,ctx[k]]))
}
const admin=c=>requireThat(identity(c).role==='coordinator','DENIED')
const canonical=value=>JSON.stringify(value,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)
  ?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a<b?-1:a>b?1:0)):v)
const digest=v=>createHash('sha256').update(canonical(v)).digest('hex')
function batchBody(b){
  requireThat(valid(b?.id)&&Number.isSafeInteger(b.version)&&b.version>=0&&
    b.from!==undefined&&b.to!==undefined&&b.payload!==undefined,'INVALID_BATCH')
  const body=canonical({id:b.id,from:b.from,to:b.to,payload:b.payload})
  requireThat(body.length<=1024*1024,'BATCH_TOO_LARGE')
  return body
}
const scopes=new Set(['user','project','agent','procedure','knowledge','session','failure'])
function record(ctx,op,now){
  const scope=op?.scope
  requireThat(scopes.has(scope)&&valid(op.text)&&Array.isArray(op.keys)&&op.keys.every(valid)&&
    (valid(op.source)||(op.source&&typeof op.source==='object'&&Object.keys(op.source).length>0)),'INVALID_OPERATION')
  requireThat(op.action===undefined||op.action==='add','INVALID_ACTION')
  if(['user','procedure','project','knowledge'].includes(scope))admin(ctx)
  if(op.roles!==undefined)requireThat(['project','knowledge'].includes(scope)&&Array.isArray(op.roles)&&op.roles.every(valid),'INVALID_ROLES')
  if(op.expiresAt!==undefined)requireThat(Number.isSafeInteger(op.expiresAt)&&op.expiresAt>0,'INVALID_EXPIRY')
  const key=[ctx.profile,scope,op.source,'add',op.text,op.keys,op.roles,op.expiresAt,
    op.roleVersion,op.fileHash,op.file]
  if(scope!=='user')key.push(ctx.project)
  if(!['user','project','knowledge'].includes(scope))key.push(ctx.role)
  if(scope==='session')key.push(ctx.session,ctx.branch)
  const result={...op,...ctx,id:digest(key),createdAt:now}
  if(scope==='session')result.expiresAt=Math.min(op.expiresAt??Infinity,now+86400000)
  return result
}
export function openBank(dir){
  dir=resolve(dir)
  requireThat(realpathSync.native(dir)===dir&&lstatSync(dir).isDirectory(),'UNSAFE_DIRECTORY')
  const path=join(dir,'memory-21.sqlite')
  for(const file of [path,path+'-wal',path+'-shm',path+'-journal']){
    const s=lstatSync(file,{throwIfNoEntry:false})
    if(s)requireThat(s.isFile()&&s.nlink===1&&realpathSync.native(file)===file,'UNSAFE_DATABASE')
  }
  const db=new DatabaseSync(path,{timeout:5000,allowExtension:false})
  try{
    db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      PRAGMA trusted_schema=OFF; PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS queue(
        id TEXT PRIMARY KEY, ctx TEXT NOT NULL, body TEXT NOT NULL, version INTEGER NOT NULL,
        state TEXT NOT NULL DEFAULT 'pending', code TEXT, attempts INTEGER NOT NULL DEFAULT 0,
        plan TEXT, ids TEXT, stamp INTEGER, draft TEXT);
      CREATE INDEX IF NOT EXISTS queue_status ON queue(state,ctx);
      CREATE TABLE IF NOT EXISTS records(
        id TEXT PRIMARY KEY, profile TEXT NOT NULL, project TEXT NOT NULL, role TEXT NOT NULL,
        scope TEXT NOT NULL, value TEXT NOT NULL, revoked INTEGER);
      CREATE INDEX IF NOT EXISTS by_project ON records(profile,project,scope,role);
      CREATE TABLE IF NOT EXISTS changes(
        seq INTEGER PRIMARY KEY, profile TEXT NOT NULL, project TEXT NOT NULL, shared INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS by_profile ON changes(profile,seq);
      CREATE TABLE IF NOT EXISTS cursors(ctx TEXT PRIMARY KEY, value TEXT NOT NULL);`)
  }catch(e){db.close();throw e}
  const get=(sql,...args)=>db.prepare(sql).get(...args)
  const run=(sql,...args)=>db.prepare(sql).run(...args)
  const all=(sql,...args)=>db.prepare(sql).all(...args)
  function transaction(fn){
    if(db.isTransaction)return fn() // Host writes combine enqueue and apply in one transaction.
    db.exec('BEGIN IMMEDIATE')
    try{const value=fn();db.exec('COMMIT');return value}
    catch(e){db.exec('ROLLBACK');throw e}
  }
  function version(ctx){
    const {profile,project}=identity(ctx)
    return get('SELECT coalesce(max(seq),0) AS v FROM changes WHERE profile=? AND (project=? OR shared=1)',profile,project).v
  }
  const bump=(c,shared)=>run('INSERT INTO changes(profile,project,shared) VALUES(?,?,?)',c.profile,c.project,+shared).lastInsertRowid
  const bound=c=>canonical(identity(c))
  const checkpoint=ctx=>JSON.parse(get('SELECT value FROM cursors WHERE ctx=?',bound(ctx))?.value??'null')
  const unpack=q=>({...JSON.parse(q.body),ctx:JSON.parse(q.ctx),version:q.version,code:q.code,attempts:q.attempts,
    state:q.state,draft:q.draft===null?null:JSON.parse(q.draft)})
  const queueRow=(c,b)=>{
    const row=get('SELECT * FROM queue WHERE id=? AND ctx=?',b.id,bound(c))
    const body=batchBody(b)
    requireThat(row&&row.version===b.version&&(row.state==='committed'?
      JSON.parse(row.body).fingerprint===digest(body):row.body===body),'BATCH_CONFLICT')
    return row
  }
  function enqueue(ctx,b){
    return transaction(()=>{
      const body=batchBody(b)
      run('INSERT INTO queue(id,ctx,body,version) VALUES(?,?,?,?) ON CONFLICT(id) DO NOTHING',b.id,bound(ctx),body,b.version)
      const row=queueRow(ctx,b)
      requireThat(row.state!=='discarded','BATCH_DISCARDED')
      return row.state==='committed'?{...unpack(row),payload:b.payload}:unpack(row)
    })
  }
  function pending(ctx){
    return all("SELECT * FROM queue WHERE ctx=? AND state='pending' ORDER BY rowid",bound(ctx)).map(unpack)
  }
  function adminPending(ctx){
    admin(ctx)
    return all("SELECT * FROM queue WHERE state='pending' AND json_extract(ctx,'$.profile')=? AND json_extract(ctx,'$.project')=? ORDER BY rowid",ctx.profile,ctx.project).map(unpack)
  }
  function fail(ctx,b,code){
    requireThat(typeof code==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(code),'INVALID_CODE')
    return transaction(()=>{
      requireThat(queueRow(ctx,b).state==='pending','BATCH_CLOSED')
      run('UPDATE queue SET attempts=attempts+1,code=? WHERE id=?',code,b.id)
      return unpack(queueRow(ctx,b))
    })
  }
  function propose(ctx,b,ops){
    requireThat(Array.isArray(ops)&&ops.length<=10000,'INVALID_PLAN')
    const draft=canonical(ops)
    return transaction(()=>{
      const row=queueRow(ctx,b)
      requireThat(row.state==='pending'&&(!row.draft||row.draft===draft),'BATCH_CONFLICT')
      requireThat(version(ctx)===b.version,'VERSION_CONFLICT')
      for(const op of JSON.parse(draft))record(identity(ctx),op,Date.now())
      run('UPDATE queue SET draft=?,code=NULL WHERE id=?',draft,b.id)
      return unpack(queueRow(ctx,b))
    })
  }
  function rebase(ctx,b){
    return transaction(()=>{
      requireThat(queueRow(ctx,b).state==='pending','BATCH_CLOSED')
      const v=version(ctx)
      run('UPDATE queue SET version=? WHERE id=?',v,b.id)
      return unpack(queueRow(ctx,{...b,version:v}))
    })
  }
  function discard(ctx,id){
    return run("UPDATE queue SET state='discarded',body='{}',draft=NULL WHERE id=? AND ctx=? AND state='pending'",id,bound(ctx)).changes===1
  }
  function commit(ctx,b,ops){
    const c=identity(ctx)
    requireThat(Array.isArray(ops)&&ops.length<=10000,'INVALID_PLAN')
    const normalized=JSON.parse(canonical(ops))
    const plan=digest(normalized)
    return transaction(()=>{
      const row=queueRow(c,b)
      if(row.state==='committed'){
        requireThat(row.plan===plan,'BATCH_CONFLICT')
        return JSON.parse(row.ids).map(id=>JSON.parse(get('SELECT value FROM records WHERE id=?',id).value))
      }
      requireThat(row.state==='pending','BATCH_CLOSED')
      requireThat(!row.draft||row.draft===canonical(normalized),'DRAFT_CONFLICT')
      requireThat(version(c)===b.version,'VERSION_CONFLICT')
      const now=Date.now(),saved=new Map()
      for(const op of normalized){
        const r=record(c,op,now)
        const value=canonical(r)
        const inserted=run('INSERT INTO records(id,profile,project,role,scope,value) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING',
          r.id,r.profile,r.project,r.role,r.scope,value).changes
        const stored=get('SELECT value,revoked FROM records WHERE id=?',r.id)
        requireThat(stored&&!stored.revoked,'RECORD_REVOKED')
        const verified=JSON.parse(stored.value)
        requireThat(inserted?stored.value===value:verified.id===r.id&&verified.text===r.text&&verified.scope===r.scope,'READBACK_FAILED')
        saved.set(r.id,verified)
      }
      const stamp=bump(c,normalized.some(op=>op.scope==='user'))
      const receipt=canonical({id:b.id,from:b.from,to:b.to,fingerprint:digest(row.body)})
      run("UPDATE queue SET state='committed',body=?,draft=NULL,code=NULL,plan=?,ids=?,stamp=? WHERE id=?",receipt,plan,JSON.stringify([...saved.keys()]),stamp,b.id)
      run('INSERT OR REPLACE INTO cursors(ctx,value) VALUES(?,?)',row.ctx,canonical(b.to))
      return [...saved.values()]
    })
  }
  // No model work in this synchronous transaction. A failed local mutation
  // cannot leave a pending batch that the model editor cannot recover.
  function localWrite(ctx,id,ops,observed=false){
    const c=identity(ctx)
    return transaction(()=>{
      if(observed)ops=ops.filter(op=>{
        const r=record(c,op,Date.now())
        return !get('SELECT id FROM records WHERE id=?',r.id)
      })
      if(!ops.length)return []
      const batch={id,version:version(c),from:checkpoint(c)??'start',to:id,payload:{ops}}
      enqueue(c,batch)
      return commit(c,batch,ops)
    })
  }
  function importNotes(ctx,items,expected){
    admin(ctx)
    return transaction(()=>{
      requireThat(version(ctx)===expected,'VERSION_CONFLICT')
      return items.flatMap(({role,id,op})=>{
        requireThat(op.scope==='agent','INVALID_OPERATION')
        return localWrite({...ctx,role},id,[op])
      })
    })
  }
  const scopeSql="profile=? AND (scope='user' OR project=?)"
  const active="revoked IS NULL AND coalesce(json_extract(value,'$.expiresAt'),9223372036854775807)>?"
  function list(ctx){
    const c=identity(ctx)
    return all(`SELECT value FROM records WHERE ${scopeSql} AND ${active} AND (
      (scope IN ('user','procedure') AND ?='coordinator') OR
      (scope IN ('project','knowledge') AND (json_type(value,'$.roles') IS NULL OR
        EXISTS(SELECT 1 FROM json_each(records.value,'$.roles') AS acl WHERE acl.value=?))) OR
      (scope IN ('agent','failure') AND role=?) OR
      (scope='session' AND role=? AND json_extract(value,'$.session')=? AND json_extract(value,'$.branch')=?))
      ORDER BY rowid`,c.profile,c.project,Date.now(),c.role,c.role,c.role,c.role,c.session,c.branch).map(r=>JSON.parse(r.value))
  }
  function adminList(ctx){
    admin(ctx)
    return all(`SELECT value FROM records WHERE ${scopeSql} AND ${active} ORDER BY rowid`,ctx.profile,ctx.project,Date.now()).map(r=>JSON.parse(r.value))
  }
  function history(ctx){
    admin(ctx)
    return all(`SELECT value,revoked FROM records WHERE ${scopeSql} ORDER BY rowid`,ctx.profile,ctx.project).map(r=>({...JSON.parse(r.value),revokedAt:r.revoked}))
  }
  function revoke(ctx,id){
    admin(ctx)
    return transaction(()=>{
      const r=get(`SELECT scope FROM records WHERE ${scopeSql} AND id=? AND revoked IS NULL`,ctx.profile,ctx.project,id)
      if(!r)return false
      run('UPDATE records SET revoked=? WHERE id=?',Date.now(),id)
      bump(ctx,r.scope==='user')
      return true
    })
  }
  return {version,checkpoint,localWrite,importNotes,enqueue,propose,commit,fail,pending,list,adminList,adminPending,rebase,discard,revoke,history,close:()=>db.close()}
}
