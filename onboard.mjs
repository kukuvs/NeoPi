import fs from 'node:fs'
import {join,delimiter,isAbsolute} from 'node:path'
import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import {createInterface} from 'node:readline/promises'
import {pathToFileURL} from 'node:url'

const hash=data=>createHash('sha256').update(data).digest('hex')
const flags={'--context':'contextMode','--memory':'memoryAuto','--auto-update':'autoUpdate'}
function read(file){
  const st=fs.lstatSync(file)
  assert(st.isFile()&&st.nlink===1&&st.size<=1024*1024&&fs.realpathSync.native(file)===file,'Unsafe profile file')
  return fs.readFileSync(file,'utf8')
}
function write(file,data){
  const tmp=file+'.'+randomUUID()
  fs.writeFileSync(tmp,data,{flag:'wx',mode:0o600,flush:true})
  fs.renameSync(tmp,file)
}
function detect(){
  const dirs=(process.env.PATH??'').split(delimiter).filter(d=>isAbsolute(d)&&!d.startsWith('\\\\'))
  const available=name=>dirs.some(d=>fs.statSync(join(d,name),{throwIfNoEntry:false})?.isFile())
  return {platform:process.platform,node:process.versions.node,npm:available('npm.cmd'),git:available('git.exe'),ssh:available('ssh.exe')}
}
export async function onboard({profile,engine,args,doctor}){
  const {modelName}=await import(pathToFileURL(join(engine,'profile.mjs')))
  const paths=[join(profile,'assignments.json'),join(profile,'agent','settings.json')]
  const original=paths.map(read)
  const [config,settings]=original.map(s=>JSON.parse(s))
  const environment=detect()
  const model=modelName(settings.defaultProvider+'/'+settings.defaultModel)
  const current=Object.fromEntries(Object.values(flags).map(key=>[key,config[key]===true]))
  const recommendations=[
    'Authorize the selected provider in Pi with /login. Never paste credentials into chat.',
    'Choose an available provider/model for coordinator and workers. After /login use /model and /permissions to review each role separately.',
    environment.ssh?'SSH client found. Approve individual destinations only if needed.':'No SSH client detected on PATH.',
    'Use context for large inputs. Enable automatic memory only for content you want retained.'
  ]
  const summary={environment,model,roles:Object.keys(config.roles),...current,recommendations}
  const interactive=args.length===0&&process.stdin.isTTY&&process.stdout.isTTY
  if(interactive){
    console.log(JSON.stringify(summary,null,2))
    const rl=createInterface({input:process.stdin,output:process.stdout})
    try{
      const choice=(await rl.question('Provider/model для координатора и встроенных ролей (Enter сохраняет назначения): ')).trim()
      args=['plan']
      if(choice){
        const same=await rl.question('Применить также ко встроенным исполнителям и редактору памяти? [yes/N] ')
        args.push(same.trim()==='yes'?'--model':'--coordinator',choice)
      }
      for(const [flag,label] of Object.entries({'--context':'Context Mode','--memory':'Автоматическая память','--auto-update':'Загрузка и установка стабильных релизов GitHub при старте'})){
        const answer=(await rl.question(label+' [on/off, Enter без изменений]: ')).trim()
        if(answer)args.push(flag,answer)
      }
      const plan=await onboard({profile,engine,args,doctor})
      if((await rl.question('Применить этот план? [yes/N] ')).trim()==='yes')
        await onboard({profile,engine,args:['apply',...args.slice(1),'--plan',plan],doctor})
    }finally{rl.close()}
    return
  }
  const [action='inspect',...opts]=args
  if(action==='inspect'){assert(!opts.length);console.log(JSON.stringify(summary,null,2));return}
  assert(['plan','apply'].includes(action)&&opts.length%2===0,'onboard inspect|plan|apply [--model provider/model | --coordinator provider/model] [--context on|off] [--memory on|off] [--auto-update on|off] [--plan hash]')
  const seen=new Set()
  let approval
  const changes={}
  for(let i=0;i<opts.length;i+=2){
    const key=opts[i],value=opts[i+1]
    assert(!seen.has(key),'Duplicate option')
    seen.add(key)
    if(key==='--plan'&&action==='apply'){approval=value;continue}
    if(key==='--model'||key==='--coordinator'){
      assert(!Object.hasOwn(changes,'model'),'Choose either --coordinator or --model')
      changes.model=modelName(value)
      ;[settings.defaultProvider,settings.defaultModel]=value.split('/')
      if(key==='--coordinator')continue
      config.memoryModel=value
      changes.roles=[]
      for(const [name,pin] of Object.entries(config.roles)){
        if(name.startsWith('user-')||name.startsWith('legacy-'))continue
        pin.model=value
        changes.roles.push(name)
      }
    }else{
      assert(Object.hasOwn(flags,key)&&['on','off'].includes(value),'Invalid onboarding option')
      changes[flags[key]]=config[flags[key]]=value==='on'
    }
  }
  const result=[config,settings].map((obj,i)=>JSON.stringify(JSON.parse(original[i]))===JSON.stringify(obj)?original[i]:JSON.stringify(obj,null,2)+'\n')
  const plan=hash(JSON.stringify([profile,engine,original,result]))
  if(action==='plan'){console.log(JSON.stringify({changes,plan},null,2));return plan}
  assert(approval===plan,'Stale or missing onboarding approval')
  const written=[]
  try{
    for(const [i,file] of paths.entries()){
      assert(read(file)===original[i],'Profile changed during setup')
      if(original[i]!==result[i]){write(file,result[i]);written.push(i)}
    }
    doctor()
  }catch(error){
    for(const i of written)if(read(paths[i])===result[i])write(paths[i],original[i])
    if(written.length)doctor()
    throw error
  }
  console.log('Configuration verified. Provider sign-in and outbound consent are separate.')
}
