import {test} from 'node:test'
import assert from 'node:assert/strict'
import {validateVersion,releaseChannel,validateTagBranch} from '../scripts/ci.mjs'
import {newer} from '../releases.mjs'

test('stable tags must agree with the updater and advance the published version',()=>{
  assert.equal(validateVersion('2.10.0','v2.10.0','v2.9.9'),'2.10.0')
  for(const tag of ['2.10.0','v2.10.1','v2.10.0-beta','v2.10.0+build'])
    assert.throws(()=>validateVersion('2.10.0',tag,'v2.9.9'))
  for(const latest of ['v2.10.0','v3.0.0'])assert.throws(()=>validateVersion('2.10.0','v2.10.0',latest))
  for(const bad of ['01.0.0','1.2','2.1.0-rc','2.0.999999999','../2.5.0'])
    assert.throws(()=>validateVersion(bad))
})

test('prerelease tags support alpha, beta and numbered RC while stable versions advance beyond them',()=>{
  for(const channel of ['alpha','beta','rc']){
    const version='3.0.0-'+channel+'.1'
    assert.equal(validateVersion(version,'v'+version,'v2.9.9'),version)
    assert.equal(releaseChannel(version),'prerelease')
    assert.equal(validateTagBranch(version,'packages-v3'),'packages-v3')
    assert.throws(()=>validateTagBranch(version,'master'))
  }
  assert(newer('3.0.0','3.0.0-rc.1'))
  assert(newer('3.0.0-rc.2','3.0.0-rc.1'))
  assert(newer('3.0.0-beta.1','3.0.0-alpha.9'))
  assert(!newer('3.0.0-alpha.1','3.0.0-beta.1'))
  assert.equal(releaseChannel('3.0.0'),'stable')
  assert.equal(validateTagBranch('3.0.0','master'),'master')
  assert.throws(()=>validateTagBranch('3.0.0','packages-v3'))
  for(const bad of ['3.0.0-rc','3.0.0-preview.1','3.0.0-rc.0.1'])assert.throws(()=>validateVersion(bad))
})
