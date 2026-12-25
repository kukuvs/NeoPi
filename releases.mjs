// Only accept the deterministic ZIP subset produced by scripts/build.py.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {inflateRawSync,crc32} from 'node:zlib'
import fs from 'node:fs'
import {join,dirname,resolve,isAbsolute} from 'node:path'

const repo='kukuvs/NeoPi'
const limit=32*1024*1024
export function newer(version,installed){
  const parse=v=>{
    assert(typeof v==='string'&&/^(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})(?:-(alpha|beta|rc)\.(0|[1-9]\d{0,7}))?$/.test(v),'Invalid release version')
    const m=v.match(/^(\d+)\.(\d+)\.(\d+)(?:-(alpha|beta|rc)\.(\d+))?$/)
    return [Number(m[1]),Number(m[2]),Number(m[3]),m[4]?({alpha:0,beta:1,rc:2}[m[4]]):3,m[5]?Number(m[5]):0]
  }
  const a=parse(version),b=parse(installed)
  for(let i=0;i<a.length;i++)if(a[i]!==b[i])return a[i]>b[i]
  return false
}
function versionParts(v){newer(v,'0.0.0');const m=v.match(/^(\d+)\.(\d+)\.(\d+)(?:-(alpha|beta|rc)\.(\d+))?$/);return [Number(m[1]),Number(m[2]),Number(m[3]),m[4]?({alpha:0,beta:1,rc:2}[m[4]]):3,m[5]?Number(m[5]):0]}
function compare(a,b){const x=versionParts(a),y=versionParts(b);for(let i=0;i<x.length;i++)if(x[i]!==y[i])return x[i]-y[i];return 0}

async function download(url,max,transport){
  const signal=AbortSignal.timeout(30000)
  for(let i=0;i<4;i++){
    const target=new URL(url)
    assert(['api.github.com','github.com','release-assets.githubusercontent.com','objects.githubusercontent.com'].includes(target.hostname)
      &&target.protocol==='https:'&&!target.port&&!target.username&&!target.password,'Untrusted release URL')
    const res=await transport(target,{signal,redirect:'manual',headers:{'user-agent':'NeoPi-update'}})
    if([301,302,303,307,308].includes(res.status)){
      await res.body?.cancel()
      url=new URL(res.headers.get('location'),target)
      continue
    }
    assert(res.status===200,'GitHub release unavailable (HTTP '+res.status+')')
    const chunks=[]
    let size=0
    for await(const chunk of res.body){
      size+=chunk.length
      assert(size<=max,'Oversized release')
      chunks.push(chunk)
    }
    return Buffer.concat(chunks)
  }
  throw Error('Too many release redirects')
}

export async function latest(installed,transport=fetch){
  const info=JSON.parse(await download('https://api.github.com/repos/'+repo+'/releases/latest',2**20,transport))
  assert(info.draft===false&&info.prerelease===false,'Expected a stable release')
  const version=info.tag_name.replace(/^v/,'')
  if(!newer(version,installed))return null
  const name='NeoPi-'+version+'.zip'
  const url='https://github.com/'+repo+'/releases/download/'+info.tag_name+'/'+name
  const asset=info.assets.find(a=>a.name===name&&a.browser_download_url===url)
  assert(asset&&/^sha256:[0-9a-f]{64}$/.test(asset.digest)&&asset.size>0&&asset.size<=limit,'Missing release asset or SHA-256 digest')
  return {version,url,digest:asset.digest,size:asset.size}
}

export async function latestPrerelease(installed,transport=fetch){
  newer(installed,'0.0.0')
  const releases=JSON.parse(await download('https://api.github.com/repos/'+repo+'/releases?per_page=100',4*1024*1024,transport))
  assert(Array.isArray(releases),'Invalid GitHub release list')
  const candidates=releases.filter(info=>info&&info.draft===false&&info.prerelease===true&&typeof info.tag_name==='string')
    .map(info=>({info,version:info.tag_name.replace(/^v/, '')})).filter(x=>{
      try{return /^v/.test(x.info.tag_name)&&x.version.includes('-')&&newer(x.version,installed)}catch{return false}
    }).sort((a,b)=>compare(b.version,a.version))
  const best=candidates[0];if(!best)return null
  const {info,version}=best,name='NeoPi-'+version+'.zip'
  const url='https://github.com/'+repo+'/releases/download/'+info.tag_name+'/'+name
  const asset=info.assets.find(a=>a.name===name&&a.browser_download_url===url)
  assert(asset&&/^sha256:[0-9a-f]{64}$/.test(asset.digest)&&asset.size>0&&asset.size<=limit,'Missing prerelease asset or SHA-256 digest')
  return {version,url,digest:asset.digest,size:asset.size}
}

export async function unpack(asset,folder,transport=fetch){
  const zip=await download(asset.url,limit,transport)
  assert(zip.length===asset.size&&'sha256:'+createHash('sha256').update(zip).digest('hex')===asset.digest,'Release digest mismatch')
  const end=zip.length-22
  assert(end>0&&zip.readUInt32LE(end)===0x06054b50,'Invalid release ZIP')
  const count=zip.readUInt16LE(end+10), central=zip.readUInt32LE(end+16)
  assert(count>0&&count<=4096&&central+zip.readUInt32LE(end+12)===end,'Invalid ZIP index')
  let pos=0, total=0
  const seen=new Set()
  for(let i=0;i<count;i++){
    assert(zip.readUInt32LE(pos)===0x04034b50&&[0,2048].includes(zip.readUInt16LE(pos+6))&&zip.readUInt16LE(pos+8)===8,'Unsupported ZIP entry')
    const size=zip.readUInt32LE(pos+18), raw=zip.readUInt32LE(pos+22)
    total+=raw
    assert(raw<=8*1024*1024&&total<=64*1024*1024,'Oversized ZIP entry')
    const nameEnd=pos+30+zip.readUInt16LE(pos+26)
    const name=zip.toString('utf8',pos+30,nameEnd)
    const segments=name.split('/')
    assert(segments.shift()==='NeoPi'&&segments.length&&segments.every(part=>
      /^[\w.@+-]+$/.test(part)&&!part.endsWith('.')&&!/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part)
    )&&!seen.has(name.toLowerCase()),'Unsafe ZIP path')
    seen.add(name.toLowerCase())
    const start=nameEnd+zip.readUInt16LE(pos+28)
    assert(start+size<=central,'Truncated ZIP entry')
    const bytes=inflateRawSync(zip.subarray(start,start+size),{maxOutputLength:raw||1})
    assert(bytes.length===raw&&crc32(bytes)===zip.readUInt32LE(pos+14),'Invalid ZIP checksum')
    const dest=join(folder,...segments)
    fs.mkdirSync(dirname(dest),{recursive:true})
    fs.writeFileSync(dest,bytes,{flag:'wx'})
    pos=start+size
  }
  assert(pos===central,'Unexpected ZIP records')
  assert.equal(JSON.parse(fs.readFileSync(join(folder,'engine','package.json'))).version,asset.version,'Tag and package version differ')
}

// The installer owns only releases with a content-addressed checksums.json.
// npm ci owns node_modules within such a release. Never follow links while
// inspecting or removing either tree. The caller holds the installer lock.
const releaseId=/^[a-f0-9]{64}$/
const releaseName=/^[a-f0-9]{20}$/
const digest=data=>createHash('sha256').update(data).digest('hex')
const ordered=(a,b)=>a<b?-1:a>b?1:0
function safeEntry(file,dir=false){
  const stat=fs.lstatSync(file)
  assert(!stat.isSymbolicLink()&&(dir?stat.isDirectory():stat.isFile()&&stat.nlink===1)
    &&fs.realpathSync.native(file)===file,'Unsafe release entry')
  return stat
}
function checkedFile(file){
  safeEntry(file)
  return fs.readFileSync(file)
}
function inspectRelease(dir,name){
  safeEntry(dir,true)
  const manifestBytes=checkedFile(join(dir,'checksums.json'))
  const id=digest(manifestBytes)
  assert.equal(id.slice(0,20),name,'Unrecognized release manifest')
  const manifest=JSON.parse(manifestBytes.toString('utf8'))
  assert(manifest&&typeof manifest==='object'&&!Array.isArray(manifest),'Invalid release manifest')
  for(const required of ['package.json','package-lock.json','neopi.mjs'])
    assert(Object.hasOwn(manifest,required),'Missing release payload')
  const expectedDirs=new Set()
  for(const [file,hash] of Object.entries(manifest)){
    assert(/^(?:[\w.@+-]+\/)*[\w.@+-]+$/.test(file)&&
      file.split('/').every(p=>p!=='.'&&p!=='..'&&!p.endsWith('.')&&!/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p))&&
      /(\.(ts|mjs|json|cs|py)|^agents\/[a-z][a-z0-9-]{0,47}\/(?:agent\.yaml|INSTRUCTIONS\.md)|^swarm\/LICENSE)$/.test(file)&&
      file!=='checksums.json'&&!file.startsWith('node_modules/')&&releaseId.test(hash),'Invalid release manifest entry')
    const parts=file.split('/')
    for(let i=1;i<parts.length;i++)expectedDirs.add(parts.slice(0,i).join('/'))
  }
  const files=[],dirs=[],seen=new Set(),snapshot=createHash('sha256')
  let bytes=0
  function walk(folder,prefix='',dependency=false){
    for(const entry of fs.readdirSync(folder,{withFileTypes:true}).sort((a,b)=>ordered(a.name,b.name))){
      const rel=prefix+entry.name, file=join(folder,entry.name)
      const stat=fs.lstatSync(file)
      assert(!stat.isSymbolicLink()&&fs.realpathSync.native(file)===file,'Unsafe release entry')
      if(stat.isDirectory()){
        const dep=dependency||rel==='node_modules'
        assert(dep||expectedDirs.has(rel),'Unmanaged release directory')
        dirs.push(file)
        snapshot.update(JSON.stringify(['dir',rel])+'\n')
        walk(file,rel+'/',dep)
      }else{
        assert(stat.isFile()&&stat.nlink===1,'Unsafe release file')
        const hash=dependency?null:digest(fs.readFileSync(file))
        if(!dependency&&rel!=='checksums.json'){
          assert(Object.hasOwn(manifest,rel)&&manifest[rel]===hash,'Modified or unmanaged release file')
          seen.add(rel)
        }
        files.push(file)
        bytes+=stat.size
        snapshot.update(JSON.stringify(['file',rel,stat.size,dependency?stat.mtimeMs:hash])+'\n')
      }
    }
  }
  walk(dir)
  assert.equal(seen.size,Object.keys(manifest).length,'Missing release files')
  safeEntry(join(dir,'node_modules'),true)
  return {id,bytes,signature:snapshot.digest('hex'),files,dirs}
}
function inspectStorage(home){
  assert(typeof home==='string'&&isAbsolute(home)&&resolve(home)===home,'Absolute installation folder required')
  safeEntry(home,true)
  const activeBytes=checkedFile(join(home,'active.json'))
  const state=JSON.parse(activeBytes.toString('utf8'))
  assert.equal(state.profileSchema,1,'Unsupported installation')
  assert(releaseId.test(state.current)&&(state.previous===null||releaseId.test(state.previous)),'Invalid release selection')
  const root=join(home,'releases')
  safeEntry(root,true)
  // A broken selection must never make another release eligible for removal.
  for(const id of [state.current,state.previous].filter(Boolean)){
    const dir=join(root,id.slice(0,20))
    safeEntry(dir,true)
    assert.equal(digest(checkedFile(join(dir,'checksums.json'))),id,'Invalid selected release')
  }
  const removable=[],skipped=[],details=new Map(),signatures=[]
  let totalBytes=0
  for(const name of fs.readdirSync(root).sort(ordered)){
    if(!releaseName.test(name)){skipped.push({name,reason:'Unmanaged entry'});continue}
    try{
      const info=inspectRelease(join(root,name),name)
      totalBytes+=info.bytes
      signatures.push([name,info.signature])
      if(info.id===state.current||info.id===state.previous){
        skipped.push({name,reason:info.id===state.current?'Current release':'Previous release'})
      }else{
        removable.push({name,bytes:info.bytes})
        details.set(name,{signature:info.signature})
      }
    }catch{
      skipped.push({name,reason:'Modified or unsafe release'})
    }
  }
  const bytes=removable.reduce((sum,item)=>sum+item.bytes,0)
  const plan={current:state.current,previous:state.previous,removable,skipped,bytes,totalBytes}
  const confirmation=digest(JSON.stringify([home,digest(activeBytes),plan,signatures]))
  return {plan:{...plan,confirmation},details}
}
export function storagePlan(home){return inspectStorage(home).plan}
export function cleanupStorage(home,confirmation){
  const {plan,details}=inspectStorage(home)
  assert(typeof confirmation==='string'&&confirmation===plan.confirmation,'Storage confirmation does not match the current plan')
  const removed=[]
  for(const item of plan.removable){
    const dir=join(home,'releases',item.name)
    const info=inspectRelease(dir,item.name)
    assert.equal(info.signature,details.get(item.name).signature,'Release changed during cleanup')
    // Delete only the files enumerated and verified above. An unexpected new
    // entry prevents rmdir and is never recursively removed.
    for(const file of info.files){safeEntry(file);fs.unlinkSync(file)}
    for(const folder of info.dirs.reverse()){safeEntry(folder,true);fs.rmdirSync(folder)}
    safeEntry(dir,true);fs.rmdirSync(dir)
    removed.push(item)
  }
  return {removed,bytes:removed.reduce((sum,item)=>sum+item.bytes,0)}
}
