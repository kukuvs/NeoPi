import fs from 'node:fs'
import path from 'node:path'

const marker = 'neopi.outbound.guard.v1'
const missing = 'NeoPi outbound guard is not registered'
const wrapper = 'Object.assign((...args)=>handler(...args),{[Symbol.for("neopi.outbound.guard.v1")]:handler[Symbol.for("neopi.outbound.guard.v1")]===true})'
const bundleWrapper = 'Object.assign((...args)=>handler(...args),{[Symbol.for("neopi.outbound.guard.v1")]:handler[Symbol.for("neopi.outbound.guard.v1")]===true})'

function replaceOnce(source, needle, replacement, label) {
  if (source.includes(replacement)) return source
  if (source.split(needle).length !== 2) throw new Error(`Unexpected Pi SDK ${label} signature`)
  return source.replace(needle, replacement)
}

function targetFiles(release) {
  const root = path.join(release, 'node_modules', '@earendil-works', 'pi-coding-agent')
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  if (pkg.version !== '1.10.0') throw new Error('Unsupported pinned Pi SDK version')
  const coreDir = path.join(root, 'dist', 'core', 'extensions')
  const bundleDir = path.join(root, 'dist', 'bundle', 'chunks')
  const bundles = fs.readdirSync(bundleDir).filter(n => n.endsWith('.js')).map(n => path.join(bundleDir, n))
    .filter(f => fs.readFileSync(f, 'utf8').includes('emitBeforeProviderRequest(payload)'))
  if (bundles.length !== 1) throw new Error('Unexpected Pi SDK provider runner bundle signature')
  return {
    coreLoader: path.join(coreDir, 'loader.js'),
    coreRunner: path.join(coreDir, 'runner.js'),
    bundle: bundles[0]
  }
}

function patchLoader(source, bundled) {
  const needle = bundled ? 'registeredHandler=(...args)=>handler(...args),' : 'const registeredHandler = (...args) => handler(...args);'
  const replacement = bundled ? `registeredHandler=${bundleWrapper},` : `const registeredHandler = ${wrapper};`
  return replaceOnce(source, needle, replacement, 'extension handler registration')
}

function patchRunner(source, bundled) {
  if (source.includes(marker) && source.split('trustedGuard({type').length - 1 === 1) return source
  const guardCheck = bundled
    ? `const providerHandlers=snapshotEventHandlers(this.extensions,"before_provider_request"),trustedGuard=providerHandlers.flatMap(item=>item.handlers).find(handler=>handler[Symbol.for("${marker}")]===true);if(!trustedGuard)throw Object.assign(new Error("${missing}"),{code:"NEOPI_OUTBOUND_BLOCKED"});`
    : `        const providerHandlers = snapshotEventHandlers(this.extensions, "before_provider_request");\n        const trustedGuard = providerHandlers.flatMap(item => item.handlers).find(handler => handler[Symbol.for("${marker}")] === true);\n        if (!trustedGuard) throw Object.assign(new Error("${missing}"), { code: "NEOPI_OUTBOUND_BLOCKED" });\n`
  if (bundled) {
    let updated = replaceOnce(source,
      'emitBeforeProviderRequest(payload){let ctx=this.createContext(),currentPayload=payload;',
      `emitBeforeProviderRequest(payload){let ctx=this.createContext(),currentPayload=payload;${guardCheck}`,
      'bundled provider hook')
    updated = replaceOnce(updated,
      '"before_provider_request"))for(let handler of handlers)try{',
      '"before_provider_request"))for(let handler of handlers)if(handler!==trustedGuard)try{',
      'bundled provider handler loop')
    updated = replaceOnce(updated,
      'for(let{ext:ext2,handlers}of snapshotEventHandlers(this.extensions,"before_provider_request"))',
      'for(let{ext:ext2,handlers}of providerHandlers)',
      'bundled provider handler snapshot')
    return replaceOnce(updated,
      'return currentPayload}async emitBeforeProviderHeaders(headers)',
      'const finalPayload=await trustedGuard({type:"before_provider_request",payload:currentPayload},ctx);if(finalPayload!==void 0)currentPayload=finalPayload;return currentPayload}async emitBeforeProviderHeaders(headers)',
      'bundled final provider guard')
  }
  let updated = replaceOnce(source,
    '        const ctx = this.createContext();\n        let currentPayload = payload;\n        for (const { ext, handlers } of snapshotEventHandlers(this.extensions, "before_provider_request")) {',
    `        const ctx = this.createContext();\n        let currentPayload = payload;\n${guardCheck}        for (const { ext, handlers } of providerHandlers) {`,
    'core provider hook')
  updated = replaceOnce(updated,
    '            for (const handler of handlers) {\n                try {\n                    const event = {\n                        type: "before_provider_request",',
    '            for (const handler of handlers) {\n                if (handler === trustedGuard) continue;\n                try {\n                    const event = {\n                        type: "before_provider_request",',
    'core provider handler loop')
  return replaceOnce(updated,
    '        return currentPayload;\n    }\n    async emitBeforeProviderHeaders(headers) {',
    '        const finalPayload = await trustedGuard({ type: "before_provider_request", payload: currentPayload }, ctx);\n        if (finalPayload !== undefined) currentPayload = finalPayload;\n        return currentPayload;\n    }\n    async emitBeforeProviderHeaders(headers) {',
    'core final provider guard')
}

// The bundled interactive client checks extensions separately from Pi itself.
// Restrict the change to the SDK copy staged by the NeoPi installer.
const packageCheck='async checkForPackageUpdates(){if(process.env.PI_OFFLINE)return[];'
const quietCheck='async checkForPackageUpdates(){if(process.env.PI_SKIP_VERSION_CHECK||process.env.PI_OFFLINE)return[];'
export function installProviderGuard(release) {
  const files = targetFiles(release)
  for (const [file, kind] of [[files.coreLoader, 'loader'], [files.coreRunner, 'runner'], [files.bundle, 'bundle']]) {
    const source = fs.readFileSync(file, 'utf8')
    const updated = kind === 'loader' ? patchLoader(source, false) :
      kind === 'bundle' ? replaceOnce(patchRunner(patchLoader(source,true),true),packageCheck,quietCheck,'package notification') : patchRunner(source,false)
    if (updated !== source) fs.writeFileSync(file, updated, 'utf8')
  }
  verifyProviderGuard(release)
}

export function verifyProviderGuard(release) {
  const files = targetFiles(release)
  const coreLoader = fs.readFileSync(files.coreLoader, 'utf8')
  if (!coreLoader.includes(wrapper) || !coreLoader.includes(marker)) throw new Error('Pi SDK provider guard registration missing')
  for (const [file, bundled] of [[files.coreRunner, false], [files.bundle, true]]) {
    const text = fs.readFileSync(file, 'utf8')
    if(bundled&&!text.includes(quietCheck))throw new Error('Pi package notification guard missing')
    if(bundled&&!text.includes('registeredHandler='+bundleWrapper+','))throw new Error('Pi SDK bundled guard registration missing')
    const guardCount = (text.match(/trustedGuard\(\{\s*type\s*:/gu) ?? []).length
    if (!text.includes(marker) || !text.includes(missing) || guardCount !== 1 || (!text.includes('handler!==trustedGuard') && bundled) || (!/handler\s*===\s*trustedGuard/u.test(text) && !bundled)) {
      throw new Error(`Pi SDK provider fail-closed guard missing (${bundled ? 'bundle' : 'core runner'}; marker=${text.includes(marker)}; error=${text.includes(missing)}; calls=${guardCount}; skipped=${text.includes(bundled ? 'handler!==trustedGuard' : 'handler===trustedGuard')})`)
    }
  }
  return true
}
