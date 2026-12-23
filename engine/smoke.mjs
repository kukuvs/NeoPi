import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import assert from 'node:assert/strict'
const child=spawn(process.execPath,['neopi.mjs','rpc'],{cwd:import.meta.dirname,env:{...process.env,PI_OFFLINE:'1',NEOPI_SMOKE:'1'},windowsHide:true,stdio:['pipe','pipe','pipe']})
let tools=[]
createInterface({input:child.stderr}).on('line',line=>{
  if(line.startsWith('NEOPI_ACTIVE '))tools=JSON.parse(line.slice(13))
  else console.error(line)
})
const timer=setTimeout(()=>{child.stdin.end();process.exitCode=2;console.error('Pi timeout')},25000)
const reader=createInterface({input:child.stdout})
let seen=false
reader.on('line',line=>{
  let event
  try{event=JSON.parse(line)}catch{return}
  if(event.type==='extension_error')console.error(event)
  if(event.id==='neo-smoke'){
    child.stdin.end()
    clearTimeout(timer)
    const commands=event.data?.commands?.map(c=>c.name)||[]
    console.log('Registered commands:',commands.join(', '))
    seen=['tasks','studio','admin','neo','context-fold','memory21','pi-inspect','pi-verify','todo','document','ponytail','exit','close','permissions','mode','policies'].every(key=>commands.includes(key))
  }
})
child.stdin.write(JSON.stringify({type:'get_commands',id:'neo-smoke'})+'\n')
child.on('close',code=>{
  clearTimeout(timer)
  console.log('Active tools:',tools.join(', '))
  assert(seen,'Missing Studio, Swarm, Fold, Memory Engine or UI')
  assert(['neopi_packages','neopi_policy','neopi_todo','neopi_doc_text_inspect','neopi_capability_lens','neopi_capability_preflight','task_graph','agent_catalog','neopi_studio','pi_admin','team_create','team_execute','team_review','team_finish','team_status'].every(k=>tools.includes(k)))
  assert(!tools.includes('subagent')&&!tools.includes('subagent_resume'))
  assert.equal(code,0)
  console.log('Pi RPC smoke PASS')
})
