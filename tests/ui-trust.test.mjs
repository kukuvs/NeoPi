import test from 'node:test'
import assert from 'node:assert/strict'
import { trustCommandArgs, trustView } from '../engine/extensions/neopi-ui/trust-view.mjs'

test('trust commands allow only local views and explicit stop', () => {
  assert.deepEqual(trustCommandArgs(''), ['status'])
  for (const command of ['status', 'leases', 'history', 'explain']) assert.deepEqual(trustCommandArgs(command), [command])
  assert.deepEqual(trustCommandArgs('stop abc-123'), ['stop', 'abc-123'])
  for (const command of ['allow', 'stop', 'stop ../profile', 'status extra', 'stop x extra']) assert.throws(() => trustCommandArgs(command))
})
test('trust views show bounded summaries and omit tokens and scope', () => {
  const lease = { id: 'abc', role: 'reader', mode: 'safe', expiresAt: 1000, ['token']: 'private-token', scope: 'private-path' }
  const view = trustView('leases', [lease])
  assert.match(view.history[0], /abc.*reader.*safe/)
  assert.doesNotMatch(JSON.stringify(view), /private-token|private-path/)
  assert.match(trustView('status', { mode: 'balanced', configured: true, active: 2 }).history.join(' '), /2/)
  assert.match(trustView('explain').history.join(' '), /R4/)
  assert.equal(trustView('history', Array.from({ length: 120 }, () => ({ event: 'allowed' }))).history.length, 100)
})
