import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'

// Pi's print mode exits at the first idle turn. In a team run that can be the
// coordinator's initial acknowledgement, while the actual job is still running.
function settledAssessment(data){
  if(!data||data.active!==0||!Array.isArray(data.unresolved)||data.unresolved.length||
    data.unresolvedMore!==0||data.pendingChecks!==false)return false
  if(['outstanding','pending','unsettled'].some(key=>typeof data[key]==='number'&&data[key]>0))return false
  const swarm=data.swarm
  return !swarm||!['active','unsettled','ready','waiting','scheduled'].some(key=>typeof swarm[key]==='number'&&swarm[key]>0)
}
export function printState(){
  let scheduled=false,terminal=false,summary='',text='',failed=false,idleAssessment,held=false,finishFailure,queuedOnly=false
  let retrying=false
  return event=>{
    // Pi owns retry delay, cancellation and session projection. Never submit the
    // prompt a second time: earlier tool results are already in the journal.
    if(event.type==='auto_retry_end'&&retrying&&event.success===false)
      return {error:'Provider retry stopped. Resume the current session to inspect saved results.'}
    if(event.type==='auto_retry_start'){retrying=true;return}
    if(event.type==='response' && event.id==='print' && !event.success)return {error:'Prompt rejected'}
    // Any new tool activity can be a recovery or automatic continuation.
    if(event.type==='agent_start'||event.type==='tool_execution_start')idleAssessment=undefined
    if(event.type==='tool_execution_start'){
      const read=event.toolName==='task_graph'&&['status','get','list','history','describe','receipts','assess'].includes(event.args?.request?.action)
      if(!read&&!['team_finish','team_status','agent_catalog'].includes(event.toolName))held=false
      if(!read&&!['team_status','agent_catalog'].includes(event.toolName))finishFailure=undefined
    }
    if(event.type==='message_end'&&event.message?.role==='assistant'){
      if(event.message.stopReason==='aborted')failed='cancelled'
      else if(event.message.stopReason==='error')failed=true
      else if(retrying){
        retrying=false
        if(failed===true)failed=false
      }
      const value=event.message.content?.filter(x=>x.type==='text').map(x=>x.text).join('\n')
      if(value)text=value
    }
    if(event.type==='tool_execution_end'){
      const data=event.result?.details
      idleAssessment=undefined
      const finishTool=event.toolName==='team_finish'||event.toolName==='task_graph'&&
        (data?.settlement?.authoritative===true||event.args?.request?.action==='finish')
      if(event.isError&&finishTool){
        scheduled=true
        text=''
        const state=data?.settlement
        finishFailure=state?.authoritative===true&&state.outstanding===0&&!!state.swarm&&settledAssessment(state)
          ?String(data.error||'Finish was refused') : undefined
      }
      if(!event.isError){
        if(event.toolName==='team_execute'&&data?.scheduled===true)scheduled=true
        if(event.toolName==='task_graph'&&data?.swarm){
          if(data.swarm.active>0||data.swarm.scheduled>0){scheduled=true;queuedOnly=false}
          // A ready packet can exist before scheduling. Report an unfinished
          // queue at idle without waiting for workers that were never launched.
          else if(data.swarm.ready>0&&typeof data.complete!=='boolean')queuedOnly=true
        }
        if(['team_finish','task_graph'].includes(event.toolName)&&typeof data?.summary==='string'&&['SUCCESS','BLOCKED','PARTIAL','FAILED'].includes(data.accepted)){
          terminal=true
          finishFailure=undefined
          summary=data.accepted==='SUCCESS'?data.summary:data.accepted+' — '+data.summary
          if(data.accepted!=='SUCCESS')failed=data.accepted
        }
      }
      const denied=['team_finish','task_graph'].includes(event.toolName)&&data?.denied==='open_work'
      const status=!event.isError&&['team_status','task_graph'].includes(event.toolName)&&typeof data?.complete==='boolean'
      if(status&&!settledAssessment(data))finishFailure=undefined
      if(status)held=settledAssessment(data)&&data.swarm?.held>0&&data.swarm.scheduled===0
      if(denied||status&&data.active>0)scheduled=true
      if((denied||scheduled&&status)&&settledAssessment(data)){
        idleAssessment=denied?'finish_denied':'status_settled'
      }
    }
    if(event.type!=='agent_end')return
    if(failed==='cancelled')return {error:'NeoPi model request was cancelled'}
    if(typeof failed==='string')return {error:summary}
    if(failed&&event.willRetry===true&&!terminal){
      retrying=true
      text=''
      return
    }
    if(failed&&!terminal)return {error:'NeoPi model request failed. Resume this session to check saved results before repeating work.'}
    if(terminal)return {text:summary||text}
    // Keep this across agent_start and read-only inspections. The coordinator
    // may emit final text after a refused finish without recording an outcome.
    if(finishFailure)return {error:'NeoPi stopped with an unaccepted objective: '+finishFailure+
      (text?'\nUnaccepted assistant text:\n'+text:'')+'\nResume this session to continue.'}
    // agent_end follows the settle/continuation decision. Do not treat a
    // refused finish or a settled worker as an accepted final result.
    if(scheduled&&held)return {error:'NeoPi stopped with held tasks and no runnable workers. Inspect the launch failure before retrying.'}
    if(idleAssessment)return {error:idleAssessment==='finish_denied'
      ?'NeoPi stopped with an unfinished objective after finish was refused'
      :'NeoPi stopped after worker settlement without a recorded final outcome'}
    if(scheduled)return
    if(queuedOnly)return {error:'NeoPi stopped with ready tasks that were not scheduled. Resume this session to continue.'}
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
