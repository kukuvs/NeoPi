import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {spawnSync} from 'node:child_process'
import {generatePersonalLaunchers} from '../scripts/personal-launcher.mjs'

test('personal Windows shims route NeoPi start from the caller directory and preserve args', t => {
  const dir = fs.mkdtempSync(path.join(import.meta.dirname, '..', '.qa', 'personal-launcher-'))
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}))
  const root = path.join(dir, 'Neo Pi')
  const bin = path.join(dir, 'user bin')
  const pi = path.join(dir, 'Pi Original', 'pi.cmd')
  const profile = path.join(dir, 'NeoPi Profile')
  const files = generatePersonalLaunchers({directory:bin, installRoot:root, profilePath:profile, piExecutable:pi})
  const neopi = fs.readFileSync(files['neopi.cmd'], 'utf8')
  const piScript = fs.readFileSync(files['pi.ps1'], 'utf8')
  const neoPs = fs.readFileSync(files['neopi.ps1'], 'utf8')
  assert.match(neopi, /WindowsPowerShell\\v1\.0\\powershell\.exe.*-NoProfile -File/)
  assert.doesNotMatch(neopi, /pwsh/i)
  assert.match(neoPs, /NEOPI_HOME = '/)
  assert.match(neoPs, /NEOPI_LAUNCH_CWD = \(Get-Location\)\.Path/)
  assert.match(neoPs, /start -- @forward/)
  assert.doesNotMatch(neoPs, /shift/i)
  assert.match(piScript, /originalPi = '.*Pi Original\\pi\.cmd'/i)
  assert.match(piScript, /& \$originalPi @forward/)
  assert.match(piScript, /\$argv \+= '--github'/)
  assert.match(piScript, /Join-Path \$localRoot 'neopi\.mjs'\) update/)
  assert.match(piScript, /start -- @argv/)
  assert.doesNotMatch(piScript, /shift/i)
})

test('generated cmd launcher runs without pwsh on PATH and preserves route arguments', {skip: process.platform !== 'win32'}, t => {
  const dir = fs.mkdtempSync(path.join(import.meta.dirname, '..', '.qa', 'personal-launcher-run-'))
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}))
  const root = path.join(dir, 'Neo Pi')
  const bin = path.join(dir, 'user bin')
  const profile = path.join(dir, 'NeoPi Profile')
  fs.mkdirSync(root, {recursive:true})
  const output = path.join(dir, 'argv.json')
  fs.writeFileSync(path.join(root, 'neopi.mjs'), `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(output)}, JSON.stringify({args:process.argv.slice(2),home:process.env.NEOPI_HOME,cwd:process.env.NEOPI_LAUNCH_CWD}))`)
  const files = generatePersonalLaunchers({directory:bin, installRoot:root, profilePath:profile, piExecutable:path.join(dir,'Pi Original','pi.cmd')})
  const cmd = path.join(process.env.SystemRoot, 'System32', 'cmd.exe')
  const command = `""${files['neopi.cmd']}" status --help"`
  const result = spawnSync(cmd, ['/d','/s','/c', command], {cwd:dir,windowsVerbatimArguments:true,encoding:'utf8', env:{...process.env,PATH:dir}})
  assert.equal(result.status, 0, result.stderr || result.stdout)
  const launched = JSON.parse(fs.readFileSync(output,'utf8'))
  assert.deepEqual(launched.args, ['status','--help'])
  assert.equal(launched.home, profile)
  assert.equal(launched.cwd, dir)
  const nu=spawnSync('nu.exe',['--version'],{encoding:'utf8'})
  if(nu.status===0){
    const env={...process.env}
    for(const key of Object.keys(env))if(key.toLowerCase()==='path')delete env[key]
    env.PATH=bin
    const executable=spawnSync('where.exe',['nu.exe'],{encoding:'utf8'}).stdout.trim().split(/\r?\n/)[0]
    const viaNu=spawnSync(executable,['--no-config-file','-c','pi "two words"'],{cwd:dir,env,encoding:'utf8'})
    assert.equal(viaNu.status,0,viaNu.stderr)
    assert.deepEqual(JSON.parse(fs.readFileSync(output,'utf8')).args,['start','--','two words'])
  }
})

test('personal launcher paths must be absolute Windows paths without command quoting', () => {
  const drive = 'C' + String.fromCharCode(58)
  const profile = drive + String.raw`\profile`
  const pi = drive + String.raw`\Pi\pi.cmd`
  assert.throws(() => generatePersonalLaunchers({directory:'relative', installRoot:drive + String.raw`\NeoPi`, profilePath:profile, piExecutable:pi}), /absolute Windows path/)
  assert.throws(() => generatePersonalLaunchers({directory:drive + String.raw`\bin`, installRoot:drive + String.raw`\bad"root`, profilePath:profile, piExecutable:pi}), /absolute Windows path/)
})
