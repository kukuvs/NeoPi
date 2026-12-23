import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const SKIP_DIRS = new Set(['node_modules', '.git', 'cache', 'caches', 'logs', 'tmp', 'temp'])
const TEXT_EXT = new Set(['.md', '.txt', '.json', '.jsonl', '.yaml', '.yml', '.toml', '.csv'])

function safeRoot(value, label) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) throw new Error(`${label} must be an absolute path`)
  const resolved = path.resolve(value)
  const stat = fs.lstatSync(resolved)
  if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync.native(resolved) !== resolved) throw new Error(`Unsafe ${label} directory`)
  return resolved
}

function inventory(root) {
  const files = []
  function walk(dir, rel) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) throw new Error('Memory source contains a link')
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name.toLowerCase())) walk(path.join(dir, entry.name), path.join(rel, entry.name))
      } else if (entry.isFile() && !/\.(?:db|sqlite3?)-(?:wal|shm|journal)$/i.test(entry.name)) {
        const stat=fs.lstatSync(path.join(dir,entry.name))
        if(stat.nlink!==1)throw Error('Memory source contains a hard link')
        files.push({rel:path.join(rel,entry.name),size:stat.size})
      }
    }
  }
  // Limit scope to the two personal-memory stores. Never sweep the whole Pi
  // profile or carry its runtime lock databases into the archive.
  for (const name of ['pi-hermes-memory', 'projects-memory']) {
    const dir = path.join(root, name)
    let stat
    try { stat = fs.lstatSync(dir) } catch { continue }
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('Memory source contains an unsafe store')
    walk(dir, name)
  }
  // Also tolerate direct use with one store as source.
  if (!files.length && /(?:pi-hermes-memory|projects-memory)$/i.test(root)) walk(root, '')
  const selected = files.filter(f => !/(?:^|[\\/])[^\\/]*lock[^\\/]*\.(?:sqlite|sqlite3|db)(?:-(?:wal|shm))?$/i.test(f.rel))
  return selected
}

/** Redacted metadata only. Never returns source names, paths, or contents. */
export function inspect({ source }) {
  const root = safeRoot(source, 'source'), files = inventory(root)
  const databases = files.filter(f => /\.(?:sqlite|sqlite3|db)$/i.test(f.rel)).length
  return { schema: 1, files: files.length, textFiles: files.filter(f => TEXT_EXT.has(path.extname(f.rel).toLowerCase())).length, databases, bytes: files.reduce((n, f) => n + f.size, 0), linksRejected: true }
}

/** Copy into a new local archive. SQLite files use SQLite's online backup API. */
export async function importArchive({ source, destination }) {
  const root = safeRoot(source, 'source')
  if (typeof destination !== 'string' || !path.isAbsolute(destination)) throw new Error('destination must be an absolute path')
  const target = path.resolve(destination)
  if (target === root || target.startsWith(root + path.sep) || root.startsWith(target + path.sep)) throw new Error('Source and archive must be separate')
  if (fs.existsSync(target)) throw new Error('Archive destination already exists')
  const files = inventory(root), { backup } = await import('node:sqlite')
  const parent = path.dirname(target)
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 })
  if (fs.realpathSync.native(parent) !== parent) throw new Error('Unsafe archive parent directory')
  fs.mkdirSync(target, { recursive: false, mode: 0o700 })
  try {
    for (const item of files) {
      const from = path.join(root, item.rel), to = path.join(target, item.rel)
      fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 })
      if (/\.(?:sqlite|sqlite3|db)$/i.test(item.rel)) {
        const db = new DatabaseSync(from, { readOnly: true })
        try { await backup(db, to) } finally { db.close() }
      }
      else fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL)
      try { fs.chmodSync(to, 0o400) } catch { /* Windows ACLs may supersede POSIX mode bits. */ }
    }
    const manifest = { schema: 1, mode: 'local-read-only-archive', importedFiles: files.length, databases: files.filter(f => /\.(?:sqlite|sqlite3|db)$/i.test(f.rel)).length }
    fs.writeFileSync(path.join(target, '.neopi-memory-archive.json'), JSON.stringify(manifest, null, 2), { flag: 'wx', mode: 0o400 })
    return manifest
  } catch (error) { fs.rmSync(target, { recursive: true, force: true }); throw error }
}

/** Search UTF-8 text and selected SQLite text columns locally. */
export function searchArchive({ archive, query, limit = 20 }) {
  const root = safeRoot(archive, 'archive')
  if (!fs.existsSync(path.join(root, '.neopi-memory-archive.json'))) throw new Error('Not a NeoPi memory archive')
  if (typeof query !== 'string' || !query.trim()) throw new Error('query must not be empty')
  const needle = query.toLocaleLowerCase(), results = []
  const maxResults = Math.max(1, Math.min(100, Number.isInteger(limit) ? limit : 20))
  for (const item of inventory(root)) {
    if (/\.(?:sqlite|sqlite3|db)$/i.test(item.rel)) {
      let db
      try {
        db = new DatabaseSync(path.join(root, item.rel), { readOnly: true })
        const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all()
        for (const { name } of tables) {
          if (/(?:secret|token|credential|auth|lock|key)/i.test(name)) continue
          const quotedTable = '"' + name.replaceAll('"', '""') + '"'
          const columns = db.prepare(`PRAGMA table_info(${quotedTable})`).all()
          for (const column of columns) {
            const col = String(column.name)
            if (!/^(?:content|body|text|summary|title|note|description|memory|message)$/i.test(col) || /(?:secret|token|credential|auth|password|key)/i.test(col)) continue
            const quotedColumn = '"' + col.replaceAll('"', '""') + '"'
            const rows = db.prepare(`SELECT CAST(${quotedColumn} AS TEXT) AS value FROM ${quotedTable} WHERE instr(lower(CAST(${quotedColumn} AS TEXT)), lower(?)) > 0 LIMIT ?`).all(query, maxResults - results.length)
            for (const row of rows) if (typeof row.value === 'string') results.push({ file: item.rel, table: name, column: col, excerpt: row.value.slice(0, 500) })
            if (results.length >= maxResults) break
          }
          if (results.length >= maxResults) break
        }
      } catch { /* Corrupt or unsupported databases do not stop other local search. */ }
      finally { db?.close() }
      if (results.length >= maxResults) break
      continue
    }
    if (!TEXT_EXT.has(path.extname(item.rel).toLowerCase()) || path.basename(item.rel) === '.neopi-memory-archive.json') continue
    let text
    try { text = fs.readFileSync(path.join(root, item.rel), 'utf8') } catch { continue }
    const lines = text.split(/\r?\n/)
    lines.forEach((line, index) => {
      if (line.toLocaleLowerCase().includes(needle) && results.length < maxResults) results.push({ file: item.rel, line: index + 1, excerpt: line.slice(0, 500) })
    })
    if (results.length >= maxResults) break
  }
  return results
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const [command, ...args] = process.argv.slice(2)
  const flag = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null }
  try {
    if (command === 'inspect') process.stdout.write(JSON.stringify(inspect({ source: flag('--source') }), null, 2) + '\n')
    else if (command === 'import') process.stdout.write(JSON.stringify(await importArchive({ source: flag('--source'), destination: flag('--destination') }), null, 2) + '\n')
    else if (command === 'search') process.stdout.write(JSON.stringify(searchArchive({ archive: flag('--archive'), query: flag('--query') }), null, 2) + '\n')
    else throw new Error('Usage: personal-memory.mjs inspect --source <absolute> | import --source <absolute> --destination <absolute> | search --archive <absolute> --query <text>')
  } catch (error) { process.stderr.write(`Personal memory operation failed: ${error.message}\n`); process.exitCode = 1 }
}
