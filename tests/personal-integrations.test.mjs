import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildPersonalIntegrations, writePersonalIntegrations } from '../engine/personal-integrations.mjs'

test('personal integration inventory contains names only and leaves every external integration inactive', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neopi-integrations-'))
  try {
    const source = path.join(root, 'user', '.pi', 'agent')
    const profile = path.join(root, 'profile')
    fs.mkdirSync(path.join(source, 'extensions'), { recursive: true })
    fs.mkdirSync(profile)
    fs.writeFileSync(path.join(source, 'extensions', 'my-secret-extension.ts'), 'never copied')
    fs.writeFileSync(path.join(source, 'settings.json'), JSON.stringify({
      extensions: ['extensions/neopi-ui.ts', 'extensions/unknown-extension.ts'],
      packages: ['@private/pkg'],
      mcpServers: { 'private-server': { command: 'secret-' + 'command', args: ['secret-' + 'arg'], env: { SAMPLE: 'secret-' + 'value' } } },
    }))
    const ssh = path.join(root, 'ssh-config')
    fs.writeFileSync(ssh, 'Host production-db backup\n  HostName private.' + 'example\n  User private-' + 'user\n  IdentityFile ' + 'C:' + '\\hidden\\key\n  ProxyCommand secret-command\nHost *\n  User wildcard\n')
    const inventory = writePersonalIntegrations({ sourceRoot: source, profile, sshConfigPath: ssh })
    const saved = fs.readFileSync(path.join(profile, 'migrations/personal-integrations/inventory.json'), 'utf8')
    assert.deepEqual(inventory.extensions.find(x => x.name === 'neopi-ui').equivalent, 'built-in NeoPi UI')
    assert.equal(inventory.extensions.find(x => x.name === 'unknown-extension').equivalent, null)
    assert.deepEqual(inventory.packages, [{ name: '@private/pkg', disposition: 'inactive', equivalent: null }])
    assert.deepEqual(inventory.mcpServers, [{ name: 'private-server', disposition: 'owner review required', enabled: false }])
    assert.deepEqual(inventory.sshHosts.map(x => x.name), ['production-db', 'backup'])
    assert.equal(inventory.sshHosts.every(x => x.enabled === false), true)
    for (const secret of ['secret-' + 'command', 'secret-' + 'arg', 'secret-' + 'value', 'private.' + 'example', 'private-' + 'user', 'C:' + '\\hidden\\key']) assert.equal(saved.includes(secret), false)
    assert.throws(() => writePersonalIntegrations({ sourceRoot: source, profile, sshConfigPath: ssh }), /already exists/)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('inventory builder maps confirmed built-ins and ignores wildcard SSH hosts', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neopi-integrations-'))
  try {
    const ssh = path.join(root, 'config')
    fs.writeFileSync(ssh, 'Host * ?host\nHost staging\n')
    const result = buildPersonalIntegrations({ sourceRoot: root, settings: { extensions: ['swarm.ts', 'mystery.ts'] }, sshConfigPath: ssh })
    assert.equal(result.extensions.find(x => x.name === 'swarm').equivalent, 'built-in NeoPi Swarm')
    assert.equal(result.sshHosts.length, 1)
    assert.equal(result.sshHosts[0].name, 'staging')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('separate MCP configuration, refresh conflict and package version mapping',()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'inventory-'))
  try{
    const sourceRoot=path.join(root,'src'),profile=path.join(root,'dst')
    fs.mkdirSync(sourceRoot)
    fs.mkdirSync(profile)
    fs.writeFileSync(path.join(sourceRoot,'settings.json'),JSON.stringify({packages:['npm:context-fold@1.2.3']}))
    fs.writeFileSync(path.join(sourceRoot,'mcp.json'),JSON.stringify({mcpServers:{local:{args:['omitted']}}}))
    const inv=writePersonalIntegrations({sourceRoot,profile})
    assert.equal(inv.mcpServers.length,1)
    assert.equal(inv.mcpServers[0].enabled,false)
    assert.equal(inv.packages[0].equivalent,'bundled Context Fold')
    assert.throws(()=>writePersonalIntegrations({sourceRoot,profile,refresh:'bad'}),/changed/)
  }finally{fs.rmSync(root,{recursive:true,force:true})}
})
