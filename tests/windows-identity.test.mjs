import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import childProcess from 'node:child_process'
import {syncBuiltinESMExports} from 'node:module'
import {acquire,lockStatus} from '../neopi.mjs'

test('cold PowerShell start, self cache and uncertain external lock', {skip:process.platform!=='win32'}, t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'neopi-cold-'))
  const file=path.join(dir,'running.lock')
  const original=childProcess.spawnSync
  let calls=0
  const mock=t.mock.method(childProcess,'spawnSync',(exe,args,options)=>{
    calls++
    if(calls===1){
      // Exercise the real child process timeout with a startup delay beyond 3s.
      const delayed=[...args]
      delayed[delayed.length-1]='Start-Sleep -Milliseconds 3200; '+delayed.at(-1)
      return original(exe,delayed,options)
    }
    return {error:Object.assign(new Error('timeout'),{code:'ETIMEDOUT'}),status:null}
  })
  t.after(()=>{
    mock.mock.restore()
    syncBuiltinESMExports()
    fs.rmSync(dir,{recursive:true,force:true})
  })
  syncBuiltinESMExports()
  const release=acquire(dir,'update')
  assert.equal(lockStatus(dir).locked,true)
  assert.equal(calls,1)
  release()
  const external=JSON.stringify({pid:process.ppid,action:'start'})
  fs.writeFileSync(file,external)
  assert.equal(lockStatus(dir).uncertain,true)
  assert.throws(()=>acquire(dir,'update'),/cannot be safely recovered/)
  assert.equal(calls,3)
  assert.equal(fs.readFileSync(file,'utf8'),external)
})
