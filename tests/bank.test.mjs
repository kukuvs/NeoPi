import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {openBank} from '../engine/runtime/bank.mjs'

const c={profile:'owner',project:'local',role:'coordinator',session:'current',branch:'main'}
const w={...c,role:'reader'}
const op=(scope,extra={})=>({scope,text:'same word',keys:['word'],source:'msg1',...extra})
const batch=(id,version=0)=>({id,version,from:null,to:'end-'+id,payload:{messages:['example']}})
function setup(t){
  const dir=mkdtempSync(join(tmpdir(),'test-bank-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return {dir,db:openBank(dir)}
}
test('bank SQL ACL across all scopes, expiry, revoke and isolated profile',t=>{
  const {db}=setup(t)
  try{
    const a=db.enqueue(c,batch('p'))
    const [user]=db.commit(c,a,[op('user'),op('project'),op('procedure'),op('knowledge',{roles:['reader']})])
    const b=db.enqueue(w,batch('w',db.version(w)))
    db.commit(w,b,[op('agent'),op('session'),op('failure'),op('session',{expiresAt:1})])
    const scopes=x=>db.list(x).map(r=>r.scope)
    assert.deepEqual(scopes(c),['user','project','procedure'])
    assert.deepEqual(scopes(w),['project','knowledge','agent','session','failure'])
    assert.deepEqual(scopes({...w,branch:'other'}),['project','knowledge','agent','failure'])
    assert.deepEqual(scopes({...w,session:'new'}),['project','knowledge','agent','failure'])
    assert.deepEqual(scopes({...w,project:'other'}),[])
    assert.deepEqual(scopes({...w,role:'other'}),['project'])
    assert.deepEqual(scopes({...c,profile:'other'}),[])
    const other={...c,project:'other'}
    assert.deepEqual(scopes(other),['user'])
    assert.equal(db.adminList(c).length,7)
    assert.throws(()=>db.revoke(w,user.id),/DENIED/)
    assert.throws(()=>db.adminPending(w),/DENIED/)
    assert.throws(()=>db.adminList(w),/DENIED/)
    assert(db.revoke(other,user.id))
    assert.deepEqual(scopes(other),[])
    assert(db.history(c)[0].revokedAt)
    assert(!db.revoke(c,user.id))
  }finally{db.close()}
})
test('two editors, durable pending and draft, changed branch, stale approval, idempotent receipt',t=>{
  const {db,dir}=setup(t)
  const peer=openBank(dir)
  const ops=[op('agent',{metadata:{version:'v3'}})]
  const a=db.enqueue(w,batch('a'))
  try{
    const b=peer.enqueue(c,batch('b'))
    assert.throws(()=>db.propose(w,a,[op('user')]),/DENIED/)
    db.propose(w,a,ops)
    assert.equal(db.version(w),0)
    assert.equal(db.pending(c).length,1)
    assert.equal(db.adminPending(c).length,2)
    assert.deepEqual(db.adminPending({...c,project:'other'}),[])
    assert.throws(()=>db.commit({...w,branch:'elsewhere'},a,ops),/BATCH_CONFLICT/)
    assert.throws(()=>db.commit(w,{...a,payload:{}},ops),/BATCH_CONFLICT/)
    assert.throws(()=>db.commit(w,a,[]),/DRAFT_CONFLICT/)
    peer.commit(c,b,[])
    assert.equal(db.checkpoint(c),b.to)
    assert.throws(()=>db.commit(w,a,ops),/VERSION_CONFLICT/)
    assert.equal(db.checkpoint(w),null)
    db.fail(w,a,'VERSION_CONFLICT')
  }finally{db.close();peer.close()}
  const restarted=openBank(dir)
  try{
    const [pending]=restarted.pending(w)
    assert.equal(pending.attempts,1)
    assert.equal(pending.code,'VERSION_CONFLICT')
    const updated=restarted.rebase(w,pending)
    assert.deepEqual(updated.draft,ops)
    const saved=restarted.commit(w,updated,ops)
    assert.deepEqual(restarted.commit(w,updated,ops),saved)
    assert.equal(restarted.list(w).length,1)
    assert.equal(restarted.list(w)[0].metadata.version,'v3')
    assert.equal(restarted.checkpoint(w),a.to)
    assert.deepEqual(restarted.pending(w),[])
    const retry=restarted.enqueue(w,batch('retry',restarted.version(w)))
    assert.deepEqual(restarted.commit(w,retry,ops),saved)
    assert.equal(restarted.list(w).length,1)
  }finally{restarted.close()}
})
test('rollback after interrupted publication and failed readback preserves queue across restart',t=>{
  const {db,dir}=setup(t)
  const a=db.enqueue(c,batch('a'))
  const raw=new DatabaseSync(join(dir,'memory-21.sqlite'))
  try{
    raw.exec("CREATE TRIGGER interrupt BEFORE INSERT ON cursors BEGIN SELECT RAISE(ABORT,'interrupted'); END")
    assert.throws(()=>db.commit(c,a,[op('user')]),/interrupted/)
    raw.exec("DROP TRIGGER interrupt; CREATE TRIGGER altertext AFTER INSERT ON records BEGIN UPDATE records SET value='{}'; END")
    assert.throws(()=>db.commit(c,a,[op('project')]),/READBACK_FAILED/)
    raw.exec("DROP TRIGGER altertext")
    assert.throws(()=>db.commit(c,a,[op('knowledge'),op('invalid')]),/INVALID_OPERATION/)
    assert.deepEqual(db.history(c),[])
    assert.equal(db.checkpoint(c),null)
  }finally{db.close();raw.close()}
  const restored=openBank(dir)
  try{
    assert.equal(restored.pending(c).length,1)
    assert.equal(restored.version(c),0)
    restored.commit(c,a,[op('project')])
    assert.equal(restored.list(c).length,1)
    const check=new DatabaseSync(join(dir,'memory-21.sqlite'),{readOnly:true})
    try{
      const {body,draft}=check.prepare('SELECT body,draft FROM queue WHERE id=?').get(a.id)
      assert(!body.includes('example'))
      assert.equal(draft,null)
    }finally{check.close()}
    const queued=restored.enqueue(w,batch('later',restored.version(w)))
    assert.equal(restored.discard(c,queued.id),false)
    assert(restored.discard(w,queued.id))
    assert.deepEqual(restored.pending(w),[])
  }finally{restored.close()}
})
test('new source or version receives distinct identity, stale retry cannot undo revocation',t=>{
  const {db}=setup(t)
  try{
    const add=(id,extra)=>db.commit(c,db.enqueue(c,batch(id,db.version(c))),[op('agent',extra)])[0]
    const r=add('first',{roleVersion:'a'})
    assert(db.revoke(c,r.id))
    assert.throws(()=>add('stale',{roleVersion:'a'}),/RECORD_REVOKED/)
    const next=add('next',{roleVersion:'b'})
    const source=add('source',{roleVersion:'a',source:'msg2'})
    const file=add('file',{roleVersion:'a',file:'notes',fileHash:'v2'})
    assert.equal(new Set([r.id,next.id,source.id,file.id]).size,4)
  }finally{db.close()}
})

test('legacy import is atomic across roles and requires the version shown in preview',t=>{
 const {db}=setup(t)
 const items=[{role:'reader',id:'a',op:op('agent')},{role:'writer',id:'b',op:op('user')}]
 try{
  assert.throws(()=>db.importNotes(c,items,0),/INVALID_OPERATION/)
  assert.equal(db.adminList(c).length,0)
  assert.equal(db.adminPending(c).length,0)
  assert.equal(db.checkpoint(w),null)
  assert.equal(db.version(c),0)
  items[1].op=op('agent')
  db.localWrite(c,'unrelated',[op('project')])
  assert.throws(()=>db.importNotes(c,items,0),/VERSION_CONFLICT/)
  assert.equal(db.importNotes(c,items,db.version(c)).length,2)
  assert.equal(db.adminList(c).length,3)
  assert.equal(db.adminPending(c).length,0)
 }finally{db.close()}
})
