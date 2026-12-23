import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { installProviderGuard, verifyProviderGuard } from '../engine/provider-guard-install.mjs'

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neopi-sdk-'))
  const sdk = path.join(root, 'node_modules/@earendil-works/pi-coding-agent')
  const ext = path.join(sdk, 'dist/core/extensions')
  const chunks = path.join(sdk, 'dist/bundle/chunks')
  fs.mkdirSync(ext, { recursive: true })
  fs.mkdirSync(chunks, { recursive: true })
  fs.writeFileSync(path.join(sdk, 'package.json'), JSON.stringify({ version: '1.10.0' }))
  fs.writeFileSync(path.join(ext, 'loader.js'), 'const registeredHandler = (...args) => handler(...args);')
  fs.writeFileSync(path.join(ext, 'runner.js'), [
    'async emitBeforeProviderRequest(payload) {',
    '        const ctx = this.createContext();',
    '        let currentPayload = payload;',
    '        for (const { ext, handlers } of snapshotEventHandlers(this.extensions, "before_provider_request")) {',
    '            for (const handler of handlers) {',
    '                try {',
    '                    const event = {',
    '                        type: "before_provider_request",',
    '                        payload: currentPayload,',
    '                    };',
    '                    const handlerResult = await handler(event, ctx);',
    '                    if (handlerResult !== undefined) currentPayload = handlerResult;',
    '                }',
    '                catch (err) {',
    '                    this.emitError({',
    '                        extensionPath: ext.path,',
    '                        event: "before_provider_request",',
    '                        error: message,',
    '                        stack,',
    '                    });',
    '                }',
    '            }',
    '        }',
    '        return currentPayload;',
    '    }',
    '    async emitBeforeProviderHeaders(headers) {'
  ].join('\n'))
  fs.writeFileSync(path.join(chunks, 'a.js'), [
    'async checkForPackageUpdates(){if(process.env.PI_OFFLINE)return[];return[]}',
    'registeredHandler=(...args)=>handler(...args),',
    'emitBeforeProviderRequest(payload){let ctx=this.createContext(),currentPayload=payload;',
    'for(let{ext:ext2,handlers}of snapshotEventHandlers(this.extensions,"before_provider_request"))for(let handler of handlers)try{',
    'currentPayload=await handler({type:"before_provider_request",payload:currentPayload},ctx)}catch(err){this.emitError({extensionPath:ext.path,event:"before_provider_request",error:err.message})}',
    'return currentPayload}async emitBeforeProviderHeaders(headers)'
  ].join(''))
  return root
}

test('provider guard survives SDK registration wrappers and runs once after ordinary hooks', () => {
  const root = fixture()
  try {
    installProviderGuard(root)
    assert.equal(verifyProviderGuard(root), true)
    const sdk = path.join(root, 'node_modules/@earendil-works/pi-coding-agent/dist')
    const loader = fs.readFileSync(path.join(sdk, 'core/extensions/loader.js'), 'utf8')
    const runner = fs.readFileSync(path.join(sdk, 'core/extensions/runner.js'), 'utf8')
    const bundle = fs.readFileSync(path.join(sdk, 'bundle/chunks/a.js'), 'utf8')
    assert.match(loader, /neopi\.outbound\.guard\.v1/)
    assert.equal((runner.match(/trustedGuard\(\{\s*type\s*:/gu) ?? []).length, 1)
    assert.match(runner, /if \(handler === trustedGuard\) continue/)
    assert.equal((bundle.match(/trustedGuard\(\{\s*type\s*:/gu) ?? []).length, 1)
    assert.match(bundle, /handler!==trustedGuard/)
    assert.match(bundle, /registeredHandler=Object\.assign/)
    fs.writeFileSync(path.join(sdk,'bundle/chunks/a.js'),bundle.replace('registeredHandler=Object.assign','broken=Object.assign'))
    assert.throws(()=>verifyProviderGuard(root),/bundled guard registration/)
    fs.writeFileSync(path.join(sdk,'bundle/chunks/a.js'),bundle)
    installProviderGuard(root)
    assert.equal(verifyProviderGuard(root), true)
    fs.writeFileSync(path.join(root, 'node_modules/@earendil-works/pi-coding-agent/package.json'), JSON.stringify({ version: '1.11.0' }))
    assert.throws(() => verifyProviderGuard(root), /Unsupported pinned Pi SDK version/)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})
