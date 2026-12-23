import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {join,resolve} from 'node:path'
import {createHash} from 'node:crypto'
import {deflateRawSync,crc32} from 'node:zlib'
import {latest,latestPrerelease,newer,unpack} from '../releases.mjs'
import {onboard} from '../onboard.mjs'
import {initNeoPiAdmin} from '../engine/extensions/neopi-admin.ts'

const engine=resolve(import.meta.dirname,'../engine')
function temp(t){
  const base=resolve(import.meta.dirname,'../.qa')
  fs.mkdirSync(base,{recursive:true})
  const dir=fs.mkdtempSync(join(base,'bootstrap-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  return dir
}
function archive(name){
  const content=Buffer.from('{"version":"2.2.0"}')
  const compressed=deflateRawSync(content)
  const local=Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50)
  local.writeUInt16LE(8,8)
  local.writeUInt32LE(crc32(content),14)
  local.writeUInt32LE(compressed.length,18)
  local.writeUInt32LE(content.length,22)
  local.writeUInt16LE(name.length,26)
  const body=Buffer.concat([local,Buffer.from(name),compressed])
  const end=Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(1,10)
  end.writeUInt32LE(body.length,16)
  return Buffer.concat([body,end])
}
function metadata(bytes){
  return {tag_name:'v2.2.0',draft:false,prerelease:false,assets:[{
    name:'NeoPi-2.2.0.zip',browser_download_url:'https://github.com/kukuvs/NeoPi/releases/download/v2.2.0/NeoPi-2.2.0.zip',
    digest:'sha256:'+createHash('sha256').update(bytes).digest('hex'),size:bytes.length
  }]}
}
test('stable GitHub release checks version, host, digest, size and paths without network',async t=>{
  const dir=temp(t)
  assert(newer('2.10.0','2.9.9'))
  const data=archive('NeoPi/engine/package.json')
  const info=metadata(data)
  const mock=async()=>Response.json(info)
  assert.equal(await latest('2.2.0',mock),null)
  assert.equal((await latest('2.2.0-rc.1',mock)).version,'2.2.0')
  assert.equal(await latest('3.0.0-rc.1',mock),null,'Stable updater must not downgrade a newer installed prerelease')
  const asset=await latest('2.1.0',mock)
  await assert.rejects(unpack(asset,dir,async()=>new Response('bad')),/digest/)
  await assert.rejects(unpack(asset,dir,async()=>Response.redirect('https://example.invalid/file')),/Untrusted/)
  const invalid=archive('NeoPi/../escape')
  await assert.rejects(unpack(await latest('2.1.0',async()=>Response.json(metadata(invalid))),dir,async()=>new Response(invalid)),/Unsafe/)
  await unpack(asset,dir,async()=>new Response(data))
  assert.equal(JSON.parse(fs.readFileSync(join(dir,'engine/package.json'))).version,'2.2.0')
  info.assets[0].digest=null
  await assert.rejects(latest('2.1.0',mock),/Missing/)
})
test('latest prerelease selects the newest eligible tag and validates release asset metadata',async()=>{
  const release=(version,{prerelease=true,draft=false,digest='sha256:'+'a'.repeat(64),url}={})=>({tag_name:'v'+version,prerelease,draft,assets:[{name:'NeoPi-'+version+'.zip',browser_download_url:url||`https://github.com/kukuvs/NeoPi/releases/download/v${version}/NeoPi-${version}.zip`,digest,size:123}]})
  const entries=[release('3.0.0-alpha.9'),release('3.0.0-rc.1'),release('3.0.0-rc.2'),release('3.0.0-rc.3',{draft:true})]
  const asset=await latestPrerelease('3.0.0-rc.1',async url=>{assert.equal(String(url),'https://api.github.com/repos/kukuvs/NeoPi/releases?per_page=100');return Response.json(entries)})
  assert.equal(asset.version,'3.0.0-rc.2');assert.equal(asset.size,123);assert.match(asset.digest,/^sha256:[a-f0-9]{64}$/)
  assert.equal(await latestPrerelease('3.0.0-rc.2',async()=>Response.json(entries)),null)
  const bad=[release('3.0.0-rc.3',{url:'https://example.invalid/package.zip'})]
  await assert.rejects(latestPrerelease('3.0.0-rc.1',async()=>Response.json(bad)),/Missing prerelease asset/)
})
test('onboarding preserves user pins, rejects stale approval and restores settings on doctor failure',async t=>{
  const profile=temp(t)
  fs.mkdirSync(join(profile,'agent'))
  const config=join(profile,'assignments.json'), settings=join(profile,'agent/settings.json')
  const pin={model:'local/old',thinking:'off'}
  fs.writeFileSync(config,JSON.stringify({roles:{reader:pin,'user-owned':pin}}))
  fs.writeFileSync(settings,JSON.stringify({defaultProvider:'local',defaultModel:'old',other:42}))
  const run=(action,plan,doctor=()=>{})=>onboard({profile,engine,doctor,args:[action,'--model','local/new','--auto-update','on',...(plan?['--plan',plan]:[])]})
  const stale=await run('plan')
  fs.appendFileSync(config,' ')
  await assert.rejects(run('apply',stale),/Stale/)
  const plan=await run('plan')
  await assert.rejects(run('apply',plan,()=>{throw Error('invalid')}),/invalid/)
  assert.equal(await run('plan'),plan)
  await run('apply',plan)
  const active=JSON.parse(fs.readFileSync(config))
  assert.equal(active.autoUpdate,true)
  assert.deepEqual(active.roles['user-owned'],pin)
  assert.equal(active.roles.reader.model,'local/new')
  assert.equal(JSON.parse(fs.readFileSync(settings)).other,42)
  const coordinator=(action,...flags)=>onboard({profile,engine,doctor:()=>{},args:[action,'--coordinator','local/main',...flags]})
  const before=fs.readFileSync(config,'utf8')
  await assert.rejects(coordinator('plan','--model','local/all'),/either/)
  await coordinator('apply','--plan',await coordinator('plan'))
  assert.equal(JSON.parse(fs.readFileSync(settings)).defaultModel,'main')
  assert.equal(fs.readFileSync(config,'utf8'),before)
})

test('Pi Admin presents the actual change to the owner and never applies through the tool',async t=>{
  const dir=temp(t)
  fs.mkdirSync(join(dir,'instructions'))
  let tool,command,preview,notice
  initNeoPiAdmin({registerTool:x=>tool=x,registerCommand:(name,x)=>command=x.handler},dir)
  const change={kind:'instruction',name:'reader',text:'Keep the source order.'}
  const f=join(dir,'instructions','reader.md')
  const proposed=await tool.execute('id',{action:'plan',changes:[change]})
  const approve='approve '+JSON.parse(proposed.content[0].text).confirmation
  await assert.rejects(tool.execute('id',{action:'apply'}))
  await assert.rejects(command(approve,{hasUI:false}))
  const ctx={hasUI:true,ui:{confirm:async(_title,s)=>{preview=s;return false},notify:s=>{notice=s}}}
  await command(approve,ctx)
  assert(preview.includes(change.text))
  assert(!fs.existsSync(f))
  ctx.ui.confirm=async()=>true
  await command(approve,ctx)
  assert.equal(fs.readFileSync(f,'utf8'),change.text)
  const undo=notice.match(/rollback [a-f0-9]{64}/)[0]
  await command(undo,ctx)
  assert(!fs.existsSync(f))
})
