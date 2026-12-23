import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const root = process.cwd()
const swarm = path.join(root, 'engine', 'swarm', 'src')
const { buildWorkerTaskPrompt } = await import(pathToFileURL(path.join(swarm, 'launch', 'worker-prompt.ts')))
const { compactScheduledResult } = await import(pathToFileURL(path.join(swarm, 'runtime', 'swarm-results.ts')))
const { hasVerifiedArtifacts } = await import(pathToFileURL(path.join(swarm, 'result-contract.ts')))

test('worker prompt is sent as text and does not inject an absolute @file path', () => {
  const privateText = `Review the supplied facts from ${path.join(os.tmpdir(), 'context.md')}`
  const prompt = buildWorkerTaskPrompt(privateText)
  assert.equal(prompt, privateText)
  assert.equal(prompt.startsWith('@'), false)
})

test('compact worker result preserves full result locally without sending its absolute path', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neopi-worker-result-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const session = path.join(dir, 'child.jsonl')
  const result = { name: 'worker', task: 'review', summary: 'Done', exitCode: 0, elapsed: 1 }
  const compact = compactScheduledResult(result, session, 500)
  assert.match(compact.summary, /Full worker result preserved locally/)
  assert.equal(compact.summary.includes(session), false)
  assert.equal(JSON.parse(fs.readFileSync(`${session}.swarm-result.json`, 'utf8')).summary, 'Done')
})

test('worker artifact claims require existing regular files within workspace', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neopi-worker-artifact-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.writeFileSync(path.join(dir, 'evidence.txt'), 'evidence')
  const contract = refs => ({ artifacts: refs })
  assert.equal(hasVerifiedArtifacts(contract(['evidence.txt']), dir), true)
  assert.equal(hasVerifiedArtifacts(contract(['missing.txt']), dir), false)
  assert.equal(hasVerifiedArtifacts(contract(['../outside.txt']), dir), false)
  assert.equal(hasVerifiedArtifacts(contract([path.join(dir, 'evidence.txt')]), dir), false)
})
