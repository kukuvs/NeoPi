import fs from 'node:fs'
import {createHash,randomUUID} from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// This module records names and coarse metadata only. It never copies executable
// extension/package content, SSH directives, MCP commands, arguments or env.
const BUILTIN_EQUIVALENTS = new Map([
  ['neopi-ui', 'built-in NeoPi UI'], ['ui', 'built-in NeoPi UI'],
  ['swarm', 'built-in NeoPi Swarm'], ['fold', 'built-in Fold equivalent'],
  ['memory', 'built-in Memory equivalent'], ['context-mode', 'built-in Context Mode equivalent'],
  ['context-fold', 'bundled Context Fold'], ['local-subagents', 'built-in Swarm equivalent'],
])
const label = value => String(value ?? '').trim().replace(/\\/g, '/').split('/').filter(Boolean).at(-1)?.replace(/\.(mjs|cjs|js|ts|json)$/i, '') ?? ''
const safeName = value => label(value).replace(/[^a-zA-Z0-9@._ -]/g, '').slice(0, 100)
const safePackageName = value => String(value ?? '').trim().replace(/[^a-zA-Z0-9@._/-]/g, '').replace(/^\/+|\/+$/g, '').slice(0, 100)
const equivalent = name => BUILTIN_EQUIVALENTS.get(name.toLowerCase().replace(/^npm:/,'').replace(/@[^/]+$/,'')) ?? null

export function buildPersonalIntegrations({ sourceRoot, settings = {}, sshConfigPath } = {}) {
  const configuredExtensions = Array.isArray(settings.extensions) ? settings.extensions : []
  const extensionNames = new Set(configuredExtensions.filter(x => typeof x === 'string' && !x.startsWith('-')).map(label))
  const extensionDir = path.join(sourceRoot, 'extensions')
  if (fs.existsSync(extensionDir) && fs.statSync(extensionDir).isDirectory()) {
    for (const entry of fs.readdirSync(extensionDir, { withFileTypes: true })) {
      if (entry.isFile() && /\.[cm]?[jt]s$/i.test(entry.name) ||
        entry.isDirectory() && ['index.ts','index.js','index.mjs','package.json'].some(file=>fs.existsSync(path.join(extensionDir,entry.name,file))))
        extensionNames.add(label(entry.name))
    }
  }
  const extensions = [...extensionNames].filter(Boolean).map(name => {
    name = safeName(name)
    return { name, disposition: 'inactive', equivalent: equivalent(name) }
  }).filter(x => x.name)
  const packages = (Array.isArray(settings.packages) ? settings.packages : []).map(x => typeof x === 'string' ? x : x?.source).filter(x => typeof x === 'string').map(x => {
    const ref=x.replace(/^npm:/,'')
    const name = /[\\:]|^\/|[?#]/.test(ref) ? safeName(ref.split(/[?#]/)[0]) : safePackageName(ref)
    return { name, disposition: 'inactive', equivalent: equivalent(name) }
  }).filter(x => x.name)
  const mcpServers = Object.keys(settings.mcpServers && typeof settings.mcpServers === 'object' && !Array.isArray(settings.mcpServers) ? settings.mcpServers : {})
    .map(safeName).filter(Boolean).map(name => ({ name, disposition: 'owner review required', enabled: false }))

  const sshHosts = []
  if (sshConfigPath && fs.existsSync(sshConfigPath) && fs.statSync(sshConfigPath).isFile()) {
    const content = fs.readFileSync(sshConfigPath, 'utf8')
    for (const line of content.split(/\r?\n/)) {
      const m = line.match(/^\s*Host\s+(.+?)\s*(?:#.*)?$/i)
      if (!m) continue
      for (const host of m[1].split(/\s+/)) {
        if (!host || host.includes('*') || host.includes('?')) continue
        const name = safeName(host)
        if (name && !sshHosts.some(x => x.name === name)) sshHosts.push({ name, disposition: 'owner review required', enabled: false })
      }
    }
  }
  return { schema: 1, extensions, packages, mcpServers, sshHosts }
}

export function defaultSshConfigForSource(sourceRoot) {
  const userHome = path.dirname(path.dirname(path.resolve(sourceRoot)))
  return path.join(userHome, '.ssh', 'config')
}

export function writePersonalIntegrations({ sourceRoot, profile, sshConfigPath, refresh }) {
  if (!path.isAbsolute(sourceRoot) || !fs.statSync(sourceRoot).isDirectory()) throw new Error('Source must be an existing absolute directory')
  if (!path.isAbsolute(profile) || !fs.statSync(profile).isDirectory()) throw new Error('Profile must be an existing absolute directory')
  const settingsPath = path.join(sourceRoot, 'settings.json')
  let settings = {}
  if (fs.existsSync(settingsPath)) {
    try { settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8')) } catch { throw new Error('Invalid source settings JSON') }
  }
  const config = path.join(sourceRoot,'mcp.json')
  if(fs.existsSync(config)){
    if(!fs.lstatSync(config).isFile())throw Error('Invalid MCP config')
    const servers=JSON.parse(fs.readFileSync(config,'utf8')).mcpServers
    settings.mcpServers={...settings.mcpServers,...servers}
  }
  const inventory = buildPersonalIntegrations({ sourceRoot, settings, sshConfigPath })
  const outDir = path.join(profile, 'migrations', 'personal-integrations')
  fs.mkdirSync(outDir, { recursive: true, mode: 0o700 })
  const out = path.join(outDir, 'inventory.json')
  if(fs.realpathSync.native(outDir)!==outDir)throw Error('Redirected inventory')
  if (fs.existsSync(out) && !refresh) throw new Error('Personal integration inventory already exists')
  if(refresh && (!fs.lstatSync(out).isFile() || createHash('sha256').update(fs.readFileSync(out)).digest('hex')!==refresh))throw Error('Inventory changed')
  const target=refresh?out+'.'+randomUUID():out
  fs.writeFileSync(target, JSON.stringify(inventory, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  if(refresh)fs.renameSync(target,out)
  return inventory
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const value = key => { const i = args.indexOf(key); return i >= 0 ? args[i + 1] : undefined }
  try {
    const sourceRoot = value('--source'), profile = value('--profile')
    if (!sourceRoot || !profile) throw new Error('Usage: node engine/personal-integrations.mjs --source <absolute-pi-agent> --profile <absolute-neopi-profile> [--ssh-config <absolute-config>]')
    const inventory = writePersonalIntegrations({ sourceRoot, profile, refresh:value('--refresh'), sshConfigPath: value('--ssh-config') ?? defaultSshConfigForSource(sourceRoot) })
    console.log(JSON.stringify({ written: true, extensions: inventory.extensions.length, packages: inventory.packages.length, mcpServers: inventory.mcpServers.length, sshHosts: inventory.sshHosts.length, externalOperationsEnabled: false }))
  } catch (error) { console.error(error.message); process.exitCode = 1 }
}
