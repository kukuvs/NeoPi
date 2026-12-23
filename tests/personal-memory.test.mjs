import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { inspect, importArchive, searchArchive } from '../engine/personal-memory.mjs'

test('memory import archives only selected stores, excludes locks, and searches locally', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'neopi-memory-'))
  const source = path.join(tmp, 'agent'), archive = path.join(tmp, 'pilot-profile', 'archives', 'memory')
  const store = path.join(source, 'pi-hermes-memory')
  fs.mkdirSync(store, { recursive: true }); fs.mkdirSync(path.join(source, 'projects-memory'))
  fs.writeFileSync(path.join(store, 'MEMORY.md'), 'local needle entry\n')
  fs.writeFileSync(path.join(source, 'projects-memory', '.pi-hermes-locks.sqlite'), 'lock bytes')
  fs.writeFileSync(path.join(source, 'settings.json'), 'do not archive')
  const dbPath = path.join(store, 'sessions.db')
  const db = new DatabaseSync(dbPath); db.exec("CREATE TABLE note (body TEXT, access_token TEXT); INSERT INTO note VALUES ('private fixture', 'needle-secret-fixture')"); db.close()
  try {
    const meta = inspect({ source })
    assert.equal(meta.files, 2)
    const manifest = await importArchive({ source, destination: archive })
    assert.equal(manifest.databases, 1)
    assert.deepEqual(searchArchive({ archive, query: 'needle' }).map(x => x.excerpt), ['local needle entry'])
    assert.deepEqual(searchArchive({ archive, query: 'private fixture' }).map(x => x.excerpt), ['private fixture'])
    assert.deepEqual(searchArchive({ archive, query: 'needle-secret-fixture' }), [])
    assert.equal(fs.existsSync(path.join(archive, 'projects-memory', '.pi-hermes-locks.sqlite')), false)
    const copy = new DatabaseSync(path.join(archive, 'pi-hermes-memory', 'sessions.db'), { readOnly: true })
    assert.equal(copy.prepare('SELECT body FROM note').get().body, 'private fixture'); copy.close()
    assert.equal(fs.readFileSync(path.join(store, 'MEMORY.md'), 'utf8'), 'local needle entry\n')
    assert.equal(fs.existsSync(path.join(archive, 'settings.json')), false)
  } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
})

test('import rejects destination reuse and source symlinks', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'neopi-memory-'))
  const source = path.join(tmp, 'agent'), archive = path.join(tmp, 'archive')
  fs.mkdirSync(path.join(source, 'pi-hermes-memory'), { recursive: true }); fs.mkdirSync(archive)
  try {
    await assert.rejects(importArchive({ source, destination: archive }), /already exists/)
    const outside = path.join(tmp, 'outside'); fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'x.md'), 'x')
    fs.symlinkSync(outside, path.join(source, 'pi-hermes-memory', 'linked'), 'junction')
    assert.throws(() => inspect({ source }), /link/)
  } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
})
