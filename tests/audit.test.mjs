import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import fs from 'node:fs'
import { audit } from '../scripts/audit.mjs'

function fixture(t) {
  const qa = join(import.meta.dirname, '..', '.qa')
  fs.mkdirSync(qa, {recursive:true})
  assert.equal(fs.lstatSync(qa).isSymbolicLink(), false)
  const root = fs.mkdtempSync(join(qa, 'audit-'))
  t.after(() => fs.rmSync(root, {recursive:true, force:true}))
  return root
}

test('preflight does not echo credentials and rejects local data in source', t => {
  const root = fixture(t)
  const file = join(root, 'text.md')
  const marker = 'x'.repeat(40)
  for (const value of [
    'sk-' + marker, 'ghp_' + marker, ['-----BEGIN', 'PRIVATE KEY-----'].join(' '),
    'OPENAI_API_KEY=' + marker, JSON.stringify({password:marker}),
    ['https://', marker, ':value@host'].join(''), ['Bearer', marker].join(' '),
    ['Z:', 'Documents', marker].join('\\'), ['', 'home', marker].join('/'),
    [192,168,1,3].join('.'), marker + '@example.invalid', Buffer.from([0,1]),
  ]) {
    fs.writeFileSync(file, value)
    assert.throws(() => audit(root), err => err.message.includes('text.md') && !err.message.includes(marker))
  }
})

test('preflight excludes only top-level build state and rejects nested private files', t => {
  const root = fixture(t)
  for (const name of ['.git','dist','node_modules','.qa']) {
    fs.mkdirSync(join(root,name))
    fs.writeFileSync(join(root,name,'auth.json'), '{}')
  }
  assert.deepEqual(audit(root), {files:0})
  const sub = join(root, 'src')
  fs.mkdirSync(sub)
  for (const name of ['.git','.env.test','auth.json','bank.sqlite-wal','private.key','history.jsonl','archive.zip']) {
    const path = join(sub,name)
    fs.writeFileSync(path,'')
    assert.throws(() => audit(root), /unsafe filename/)
    fs.unlinkSync(path)
  }
  fs.mkdirSync(join(sub,'dist'))
  fs.writeFileSync(join(sub,'dist','readme.md'), 'Hello')
  assert.deepEqual(audit(root), {files:1})
})

test('preflight rejects hard links and directory links even at an excluded path', t => {
  const root = fixture(t)
  const file = join(root,'README.md')
  fs.writeFileSync(file, 'Hello')
  fs.linkSync(file, join(root,'NOTICE'))
  assert.throws(() => audit(root), /hard link/)
  fs.unlinkSync(join(root,'NOTICE'))
  const source = join(root,'source')
  fs.mkdirSync(source)
  fs.symlinkSync(source,join(root,'dist'), process.platform === 'win32' ? 'junction' : 'dir')
  assert.throws(() => audit(root), /symbolic link/)
})
