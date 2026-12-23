import {join} from 'node:path'
import {lstatSync,realpathSync} from 'node:fs'
import {createServer} from 'node:http'
import {once} from 'node:events'
import assert from 'node:assert/strict'

// Let Pi own OAuth, callback validation, token exchange and storage.
// Authorization URLs and callback values never pass through chat or logs.
export async function loginChatGPT(agent){
  const authPath=join(agent,'auth.json')
  const stat=lstatSync(authPath,{throwIfNoEntry:false})
  if(stat)assert(stat.isFile()&&stat.nlink===1&&realpathSync.native(authPath)===authPath,'Unsafe credential store')
  const {ModelRuntime}=await import('./node_modules/@earendil-works/pi-coding-agent/dist/core/model-runtime.js')
  const {SettingsManager}=await import('./node_modules/@earendil-works/pi-coding-agent/dist/core/settings-manager.js')
  const settingsPath=join(agent,'settings.json')
  const settingsStat=lstatSync(settingsPath)
  assert(settingsStat.isFile()&&settingsStat.nlink===1&&realpathSync.native(settingsPath)===settingsPath,'Unsafe settings')
  const settings=SettingsManager.create(import.meta.dirname,agent)
  const deviceId=settings.getOrCreateDeviceId()
  await settings.flush()
  const runtime=await ModelRuntime.create({authPath,modelsPath:null,refreshOnCreate:false})
  const signal=AbortSignal.timeout(300000)
  let destination
  const server=createServer((req,res)=>{
    const host='127.0.0.1:'+server.address().port
    if(req.headers.host!==host||req.method!=='GET'||req.url!=='/login'||!destination){
      res.writeHead(404).end()
      return
    }
    res.writeHead(302,{Location:destination,'Cache-Control':'no-store','Referrer-Policy':'no-referrer'}).end()
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  try{
    await runtime.login('openai','oauth',{
      signal,
      notify(event){
        if(event.type!=='auth_url')return
        const url=new URL(event.url)
        assert(url.origin==='https://auth.openai.com'&&!url.username&&!url.password)
        destination=url.href
        console.log('Open in a local browser within five minutes: http://127.0.0.1:'+server.address().port+'/login')
      },
      prompt(request){
        if(request.type!=='manual_code')throw Error('Unsupported login prompt')
        return new Promise((_,reject)=>request.signal.addEventListener('abort',()=>reject(Error('Cancelled')),{once:true}))
      }
    },{getDeviceId:()=>deviceId})
  }catch{
    throw Error('ChatGPT sign-in did not complete. Retry login chatgpt or use /login in Pi.')
  }finally{
    server.close()
    server.closeAllConnections()
  }
  console.log('ChatGPT sign-in completed for this NeoPi profile.')
}
