import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {newer,unpack} from '../releases.mjs'
import {audit} from './audit.mjs'

const read = file => fs.readFileSync(file, 'utf8')
const json = file => JSON.parse(read(file))
const sha = data => createHash('sha256').update(data).digest('hex')

export function validateVersion(version, tag, latest) {
  newer(version, '0.0.0') // Use exactly the version grammar accepted by pi update.
  if (tag !== undefined) assert.equal(tag, 'v' + version, 'Tag must match the package version')
  if (latest !== undefined && !version.includes('-')) assert(newer(version, latest.replace(/^v/, '')), 'The stable release must advance')
  return version
}

export function releaseChannel(version) { newer(version,'0.0.0'); return version.includes('-') ? 'prerelease' : 'stable' }
export function validateTagBranch(version,branch) { const expected=releaseChannel(version)==='stable'?'master':'packages-v3';assert.equal(branch,expected,'Release tag must be on '+expected);return expected }

function version() {
  const v = validateVersion(json('package.json').version)
  const lock = json('engine/package-lock.json')
  for (const p of [json('engine/package.json'), lock, lock.packages['']]) assert.equal(p.version, v)
  return v
}

async function verifyPackage() {
  const v = version()
  const name = 'NeoPi-' + v + '.zip'
  const file = path.join('dist', name)
  const bytes = fs.readFileSync(file)
  const digest = sha(bytes)
  assert.equal(read(file + '.sha256'), digest + '  ' + name + '\n')
  const target = path.resolve('.qa/candidate')
  assert(!fs.existsSync(target), 'Use a fresh workspace for ZIP verification')
  fs.mkdirSync(target, {recursive:true})
  await unpack({url:'https://github.com/',digest:'sha256:'+digest,version:v,size:bytes.length},
    target, async () => new Response(bytes))
  const names = read('scripts/payload.txt').trim().split(/\r?\n/)
  const {files} = audit(target)
  assert.equal(files, names.length)
  for(const entry of names){
    const checked = fs.readFileSync(path.join(target,entry))
    assert(checked.equals(fs.readFileSync(entry)), 'Unexpected archive content: ' + entry)
  }
  if(process.env.GITHUB_OUTPUT)fs.appendFileSync(process.env.GITHUB_OUTPUT,'sha256='+digest+'\nversion='+v+'\n')
  console.log(files+' release files verified. SHA-256 '+digest)
}

function checkLinks() {
  const dir = path.resolve('.qa/pages')
  const pages = fs.readdirSync(dir).filter(n=>n.endsWith('.html'))
  assert(pages.includes('index.html') && pages.includes('en.html'))
  for(const name of pages){
    const html = read(path.join(dir,name))
    for(const [,url] of html.matchAll(/(?:href|src)="([^"]+)"/g)){
      if(/^(?:https?:|#)/.test(url))continue
      const file = path.resolve(dir,decodeURIComponent(url.split('#')[0]))
      assert(file.startsWith(dir+path.sep) && fs.statSync(file,{throwIfNoEntry:false})?.isFile(), name+' → '+url)
    }
  }
  for(const lang of ['en','ru']){
    const index = read(path.join(dir,lang+'-search.js'))
    const items = JSON.parse(index.slice('window.guides='.length))
    assert.equal(items.length*2,pages.length)
    for(const item of items)assert(item.body && pages.includes(item.href))
  }
  console.log('Verified '+pages.length+' HTML pages and both local indexes')
}

if(import.meta.main){
  const [action,tag,latest] = process.argv.slice(2)
  switch(action){
    case 'version':
      validateVersion(version(),tag,latest)
      if(tag){
        const branch=validateTagBranch(version(),releaseChannel(version())==='stable'?'master':'packages-v3')
        execFileSync('git',['merge-base','--is-ancestor','HEAD','origin/'+branch])
        assert.equal(execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),
          execFileSync('git',['rev-parse',tag+'^{commit}'],{encoding:'utf8'}).trim())
      }
      break
    case 'package': await verifyPackage(); break
    case 'docs': checkLinks(); break
    default: throw Error('Expected version, package or docs')
  }
}
