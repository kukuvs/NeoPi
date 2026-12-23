import { createHash } from 'node:crypto'
// Offline preflight for a source tree or unpacked release. No shell, network,
// gitignore, user config or runtime imports. Never print matching content.
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const reviewedMedia = new Map([
  ['assets/swarm.gif', '948e1868ff2cf23acff9ffba1acd5092ed35a82259783f6e6e00e7594faf4517'],
  ['assets/detail.png', 'bf110d4c0b8dd6a830413a2d3d91191ad8f9f7602eafc256c5630761bacb857a'],
  ['assets/tasks.png', 'de09a4bd49ee5914fa615d7c75604e543c83a8de2fe99f372c1223a938d0cc91'],
])

const excludedRoots = new Set(['.git', 'node_modules', 'dist', '.qa'])
const forbidden = [
  /^(?:\.git|\.neopi|node_modules|\.svn|\.hg|\.pi|\.codex|\.agents|\.kube|\.ssh|\.aws|\.config|\.vscode|\.idea|\.venv|\.cache|\.npm|__pycache__|\.DS_Store|Thumbs\.db)$/i,
  /^(?:local|private|releases|profiles?|sessions|history|secrets?|credentials?|backups?|archives?|runs|workspace|sandbox|logs?|identity|\.env(?:\..*)?|\.npmrc|\.netrc|\.gitconfig|\.git-credentials|\.pypirc|known_hosts|authorized_keys|kubeconfig|id_(?:rsa|dsa|ed25519|ecdsa)(?:\..*)?)$/i,
  /^(?:(?:mcp-)?auth|settings|credentials?|secrets?|tokens?|history|cookies|models|profile|mcp|service[-_]account)\.(?:json5?|ya?ml|toml|txt|md|ini)$/i,
  /\.(?:pem|pfx|p12|crt|cer|der|key|ppk|jks|kdbx|sqlite3?|db|db3|sql|jsonl|ndjson|log|bak|tmp|zip|rar|tar|gz|7z|tgz|pdf|docx?|xlsx?|exe|dll|so|node|pyc)(?:[.-].*)?$/i,
]

const patterns = [
  ['private key', /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|openssh-key-v1\x00|PuTTY-User-Key-File-\d:/],
  ['credential', /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[\w]{20,}|npm_[\w]{20,}|xox[baprs]-[\w-]{12,}|(?:AKIA|ASIA)[A-Z0-9]{16}|AIza[\w-]{35}|eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,})/],
  ['authorization', /\b(?:Bearer|Basic)\s+[A-Za-z0-9_.+\/-]{12,}|[a-z][\w+.-]{0,20}:\/\/[^/@\s]+@/i],
  ['literal secret', /\b(?:\w+_)?(?:api[_-]?key|access[_-]?key|secret(?:[_-]?key)?|client[_-]?secret|(?:refresh|access|auth|id)?[_-]?token|passwd|password|private[_-]?key|authorization)["']?\s*[:=]\s*["'`](?!(?: ?<\/?score_[AB]>|pi_subagents_work_v1)["'`])[^"'$`\r\n]{4,}["'`]/i],
  ['credential assignment', /(?:^|[\s?&])(?:\w+_)?(?:api[_-]?key|access[_-]?key|client[_-]?secret|secret|password|passwd|(?:refresh|access|auth)?[_-]?token)=[\w.+\/-]{6,}(?=[\s&"']|$)/im],
  ['local path', /(?:^|[^\w])(?:(?!c:[\\/]+windows["'])[a-z]:[\\/]+[\w.\u0080-\uffff-]|\/(?:home|Users|root|mnt\/[a-z])\/[\w.\u0080-\uffff-]+|\\\\[\w.-]+\\[\w.$-]+)/imu],
  ['private network', /\b(?:10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3}\b/],
  ['email address', /[\w.+-]{1,64}@[\w.-]{1,253}\.[a-z]{2,}\b/i],
  ['SSH public key', /\b(?:ssh-(?:ed25519|rsa|dss)|ecdsa-sha2-\w+)\s+AAAA[\w+/=]{24,}/],
  ['private integration', /\bwork_(?:ssh|db|chrome)\b/i],
]

export function audit(root) {
  const start = resolve(root)
  let files = 0
  const violations = []
  function visit(path, relative) {
    const stat = lstatSync(path)
    const reject = reason => violations.push(`${JSON.stringify(relative || '.')}: ${reason}`)
    if (stat.isSymbolicLink()) return reject('symbolic link or junction')
    if (relative === '' && !stat.isDirectory()) return reject('expected a directory')
    if (excludedRoots.has(relative) && stat.isDirectory()) return
    if (patterns.some(([, re]) => re.test(relative))) {
      violations.push('Sensitive filename (redacted)')
      return
    }
    const name = relative.split('/').at(-1)
    if (forbidden.some(re => re.test(name)) || /[\x00-\x1f\\:]/.test(name)) return reject('private or unsafe filename')
    if (stat.isDirectory()) {
      for (const entry of readdirSync(path).sort()) {
        visit(join(path, entry), relative ? relative + '/' + entry : entry)
      }
      return
    }
    if (!stat.isFile() || stat.nlink !== 1) return reject('special file or hard link')
    if (stat.size > 4 * 1024 * 1024) return reject('oversized source file')
    if (reviewedMedia.has(relative)) {
      const digest = createHash('sha256').update(readFileSync(path)).digest('hex')
      if (digest !== reviewedMedia.get(relative)) return reject('unreviewed media change')
      files++
      return
    }
    let body
    try {
      body = new TextDecoder('utf-8', {fatal:true}).decode(readFileSync(path))
    } catch {
      return reject('unreadable or non-UTF8 file')
    }
    if (body.includes('\x00')) return reject('binary file')
    for (const [category, re] of patterns) {
      const pos = body.search(re)
      if (pos >= 0) reject(category + ' at line ' + body.slice(0, pos).split('\n').length)
    }
    files++
  }
  visit(start, '')
  if (violations.length) throw new Error('Privacy audit failed\n' + violations.join('\n'))
  return {files}
}

if (import.meta.main) {
  try {
    const {files} = audit(process.argv[2] ?? '.')
    console.log(`Privacy preflight passed for ${files} files`)
  } catch (err) {
    console.error(err.message)
    process.exitCode = 1
  }
}
