// Only accept the deterministic ZIP subset produced by scripts/build.py.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {inflateRawSync,crc32} from 'node:zlib'
import fs from 'node:fs'
import {join,dirname} from 'node:path'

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
