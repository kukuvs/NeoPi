import {test} from 'node:test'
import assert from 'node:assert/strict'
import {validateVersion} from '../scripts/ci.mjs'

test('stable tags must agree with the updater and advance the published version',()=>{
  assert.equal(validateVersion('2.10.0','v2.10.0','v2.9.9'),'2.10.0')
  for(const tag of ['2.10.0','v2.10.1','v2.10.0-beta','v2.10.0+build'])
    assert.throws(()=>validateVersion('2.10.0',tag,'v2.9.9'))
  for(const latest of ['v2.10.0','v3.0.0'])assert.throws(()=>validateVersion('2.10.0','v2.10.0',latest))
  for(const bad of ['01.0.0','1.2','2.1.0-rc','2.0.999999999','../2.5.0'])
    assert.throws(()=>validateVersion(bad))
})
