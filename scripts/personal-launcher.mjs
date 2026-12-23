import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

const safeWindowsPath = (value, label) => {
  if (typeof value !== 'string' || !path.win32.isAbsolute(value) || /["'\r\n%]/.test(value))
    throw new TypeError(`${label} must be an absolute Windows path without quotes or newlines`)
  return path.win32.normalize(value)
}

function neopiCommand(root, profile) {
  return `@echo off\r\n"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -File "%~dp0neopi.ps1" %*\r\nexit /b %errorlevel%\r\n`
}

function psLiteral(value) { return `'${value.replaceAll("'", "''")}'` }

function piPowerShell(root, profile, originalPi) {
  return `$ErrorActionPreference = 'Stop'\n$env:NEOPI_HOME = ${psLiteral(profile)}\n$env:NEOPI_LAUNCH_CWD = (Get-Location).Path\n$root = ${psLiteral(root)}\n$originalPi = ${psLiteral(originalPi)}\n$argv = @($args)\nif ($argv.Count -gt 0 -and $argv[0] -ieq 'original') {\n  $forward = @(); if ($argv.Count -gt 1) { $forward = $argv[1..($argv.Count - 1)] }\n  & $originalPi @forward\n  exit $LASTEXITCODE\n}\nif ($argv.Count -gt 0 -and $argv[0] -ieq 'update' -and -not ($argv -contains '--github') -and -not ($argv -contains '--check') -and -not ($argv -contains '--local')) { $argv += '--github' }\nif ($argv.Count -gt 1 -and $argv[0] -ieq 'update' -and $argv[1] -ieq '--local') {\n  if ($argv.Count -lt 3) { Write-Error 'update --local requires a folder'; exit 2 }\n  $localRoot = [IO.Path]::GetFullPath($argv[2])\n  & node (Join-Path $localRoot 'neopi.mjs') update @($argv | Select-Object -Skip 3)\n  exit $LASTEXITCODE\n}\nif ($argv.Count -gt 0 -and $argv[0] -ieq '--version') { $argv = @('version') }\nif ($argv.Count -gt 0 -and $argv[0] -in @('version','status','doctor','archive','update','rollback','onboard','connectors')) {\n  & node (Join-Path $root 'neopi.mjs') @argv\n} else {\n  & node (Join-Path $root 'neopi.mjs') start -- @argv\n}\nexit $LASTEXITCODE\n`
}

function neopiPowerShell(root, profile) {
  return `$ErrorActionPreference = 'Stop'\n$env:NEOPI_HOME = ${psLiteral(profile)}\n$env:NEOPI_LAUNCH_CWD = (Get-Location).Path\n$argv = @($args)\nif ($argv.Count -eq 0 -or $argv[0] -ieq 'start') {\n  $forward = @(); if ($argv.Count -gt 1) { $forward = $argv[1..($argv.Count - 1)] }\n  & node (Join-Path ${psLiteral(root)} 'neopi.mjs') start -- @forward\n} else {\n  & node (Join-Path ${psLiteral(root)} 'neopi.mjs') @argv\n}\nexit $LASTEXITCODE\n`
}

/** Generate user-local Windows command shims. Returns their absolute paths. */
export function generatePersonalLaunchers({ directory, installRoot, profilePath, piExecutable }) {
  const target = safeWindowsPath(directory, 'directory')
  const root = safeWindowsPath(installRoot, 'installRoot')
  const profile = safeWindowsPath(profilePath, 'profilePath')
  const originalPi = safeWindowsPath(piExecutable, 'piExecutable')
  fs.mkdirSync(target, { recursive: true })
  const files = {
    'neopi.cmd': neopiCommand(root, profile),
    'neopi.ps1': neopiPowerShell(root, profile),
    'pi.cmd': `@echo off\r\n"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -File "%~dp0pi.ps1" %*\r\nexit /b %errorlevel%\r\n`,
    'pi.ps1': piPowerShell(root, profile, originalPi),
  }
  const result = {}
  for(const name of Object.keys(files))if(fs.existsSync(path.win32.join(target,name)))throw Error('Launcher already exists')
  for (const [name, content] of Object.entries(files)) {
    const file = path.win32.join(target, name)
    const body=name.endsWith('.ps1')?
      "$priorHome=$env:NEOPI_HOME\n$priorProject=$env:NEOPI_LAUNCH_CWD\ntry {\n"+
      content.replaceAll('& node ',()=> '& '+psLiteral(process.execPath)+' ')+
      "} finally {\n$env:NEOPI_HOME=$priorHome\n$env:NEOPI_LAUNCH_CWD=$priorProject\n}\n":content
    fs.writeFileSync(file, body, { encoding: 'utf8', mode: 0o600, flag:'wx' })
    result[name] = file
  }
  return result
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const [directory, installRoot, profilePath, piExecutable] = process.argv.slice(2)
  if (!directory || !installRoot || !profilePath || !piExecutable) {
    console.error('Usage: node scripts/personal-launcher.mjs <directory> <install-root> <profile-home> <absolute-pi-executable>')
    process.exitCode = 2
  } else {
    try { console.log(JSON.stringify(generatePersonalLaunchers({ directory, installRoot, profilePath, piExecutable }), null, 2)) }
    catch (error) { console.error(error.message); process.exitCode = 1 }
  }
}
