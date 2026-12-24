import test from 'node:test'
import assert from 'node:assert/strict'
import {selectScopes} from '../engine/core/resolve.mjs'

test('opaque connector ids preserve relevant policy without spurious maintenance',()=>{
 const prompt='Выполни диагностику по OpenSSH'
 const tool='neopi_connector_0011223344556677'
 const call={prompt,tool,args:{operation:'ssh'}}
 const scopes=selectScopes(call)
 assert.deepEqual(scopes,selectScopes({prompt}))
 for(const key of ['ssh','remote','authorization','capabilities'])assert(scopes.includes(key))
 assert(!scopes.includes('maintenance'))
 assert(selectScopes({...call,prompt:'Настрой NeoPi через SSH'}).includes('maintenance'))
 assert(selectScopes({tool:'neopi_connector_0011223344556677'}).includes('maintenance'))
})
