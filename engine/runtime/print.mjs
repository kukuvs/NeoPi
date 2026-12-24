import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'

// Pi's print mode exits at the first idle turn. In a team run that can be the
// coordinator's initial acknowledgement, while the actual job is still running.
export function printState(){
  let scheduled=false,terminal=false,summary='',text='',failed=false
  return event=>{
    if(event.type==='response' && event.id==='print' && !event.success)return {error:'Prompt rejected'}
    if(event.type==='message_end'&&event.message?.role==='assistant'){
      if(['error','aborted'].includes(event.message.stopReason))failed=true
      const value=event.message.content?.filter(x=>x.type==='text').map(x=>x.text).join('\n')
      if(value)text=value
    }
    if(event.type==='tool_execution_end'&&!event.isError){
      const data=event.result?.details
      if(event.toolName==='team_execute'&&data?.scheduled===true)scheduled=true
      if(event.toolName==='task_graph'&&data?.swarm?.active>0)scheduled=true
      if(['team_finish','task_graph'].includes(event.toolName)&&typeof data?.summary==='string'&&['SUCCESS','BLOCKED','PARTIAL','FAILED'].includes(data.accepted)){
        terminal=true
        summary=data.accepted==='SUCCESS'?data.summary:data.accepted+' — '+data.summary
        if(data.accepted!=='SUCCESS')failed=data.accepted
      }
    }
    if(event.type!=='agent_end')return
    if(typeof failed==='string')return {error:summary}
    if(failed)return {error:'NeoPi model request failed or was cancelled'}
    if(scheduled&&!terminal)return
    return summary||text?{text:summary||text}:{error:'No final text received'}
  }
}

export async function printPrompt(args,cwd,message){
  const child=spawn(process.execPath,[...args,'--mode','rpc'],{cwd,stdio:['pipe','pipe','inherit'],windowsHide:true})
  const step=printState()
  let finished=false
  const stop=result=>{
    if(finished)return
    finished=true
    clearTimeout(deadline)
    if(result.error){console.error(result.error);process.exitCode=1}
    else console.log(result.text)
    child.stdin.end()
  }
  const deadline=setTimeout(()=>stop({error:'Swarm deadline reached without a final result'}),15*60*1000)
  const lines=createInterface({input:child.stdout})
  lines.on('line',line=>{
    let event
    try{event=JSON.parse(line)}catch{return}
    const result=step(event)
    if(result)stop(result)
  })
  child.stdin.on('error',()=>stop({error:'NeoPi input closed'}))
  child.on('error',()=>stop({error:'NeoPi launch failed'}))
  child.stdin.write(JSON.stringify({id:'print',type:'prompt',message})+'\n')
  await new Promise(resolve=>child.once('close',code=>{
    if(!finished)stop({error:'NeoPi closed without a final result'})
    if(code!==0)process.exitCode=1
    resolve()
  }))
}
