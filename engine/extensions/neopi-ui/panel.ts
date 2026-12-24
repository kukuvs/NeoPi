import {visibleWidth,truncateToWidth,stripTerminalSequences} from "@earendil-works/pi-tui"
import {queueActivity} from "./task-activity.mjs"
export const reset="\x1b[0m", violet="B4A1FF", cyan="85D7F9", green="70DCAB", gold="FFCB72", muted="A1ACBC", white="CFD5DF", red="FF849A"
export function ink(hex:string,b=false){return "\x1b["+(b?48:38)+";2;"+hex.match(/../g)!.map(x=>parseInt(x,16)).join(";")+"m"}
export const clean=(v:any)=>stripTerminalSequences(String(v??"")).replace(/[\x00-\x1f\x7f-\x9f]/g," ").trim()
export function pair(w:number,a:string,b="",bg="1B1D2D"){
 const right=visibleWidth(b)+3<w?b:"", l=truncateToWidth(a,Math.max(0,w-visibleWidth(right)-(right?3:2)),"…"), back=ink(bg,true)
 return back+" "+l+back+" ".repeat(Math.max(0,w-2-visibleWidth(l)-visibleWidth(right)))+right+back+" "+reset
}
const labels:any={active:["● В работе",cyan],done:["✓ Принята",green],waiting:["◷ Ожидает",muted],ready:["◇ Готова",cyan],blocked:["! Блок",gold],failed:["× Ошибка",red],verifying:["◇ Проверка",violet]}
export function sidebar(s:any,tui:any){return {invalidate(){},render(w:number){
 if(w<4)return []
 const h=Math.max(1,Math.min(500,tui.terminal.rows-2)),out:string[]=[]
 const row=(a="",b="",bg?:string)=>{if(out.length<h)out.push(pair(w,a,b,bg))}
 s.callRows=[];s.taskRows=[];s.logRows=0;s.taskStartRow=0
 if(w<14){row(ink(violet)+"π");row(ink(cyan)+"›");row(ink(green)+s.calls.length);while(out.length<h)row();return out}
 const calls=s.calls||[],tasks=s.tasks||[], metrics=s.swarm||[]
 const spacious=h>=56, metricHeight=spacious?8:h>=44?6:4, trustHeight=s.trust?1:0, taskBudget=tasks.length?2+Math.min(5,tasks.length,Math.max(1,Math.floor((h-10)/3)))*2:3
 const n=Math.max(0,Math.min(10,calls.length,Math.floor((h-metricHeight-trustHeight-taskBudget-2-(h>=44?3:h>=43?1:0))/2)))
 const start=Math.max(0,Math.min(calls.length-n,s.focus==="calls"?s.sel-Math.floor(n/2):calls.length-n))
 if(spacious)row()
 row(ink(violet)+"ВЫЗОВЫ Pi",ink(muted)+(calls.length?n+" из "+calls.length:"—"))
 if(h>=44)row()
 for(let i=start;i<start+n;i++){
  const c=calls[i],bg=s.focus==="calls"&&s.sel===i?"30354A":i===calls.length-1?"202637":undefined,y=out.length+1
  row(ink(c.error?red:c.end?green:gold)+(c.error?"× ":c.end?"✓ ":"● ")+ink(c.error?red:white)+clean(c.name),ink(muted)+clean(c.time),bg)
  row(ink(muted)+"  "+clean(c.note||(!c.end?"Выполняется…":"Завершено")),"",bg)
  s.callRows.push({y,end:out.length,index:i});if(spacious&&i<start+n-1&&(tasks.length<5||i-start<h-53))row()
 }
 s.logRows=out.length
 if(!calls.length&&spacious)row(ink(muted)+"Нет вызовов")
 const question=tasks.findIndex((t:any)=>t.question)
 const done=metrics[0]==="SWARM SUCCESS"
 const pending=calls.findLast((c:any)=>!c.end&&!c.error)
 const queue=queueActivity(s)
 const activity=question>=0?"Pi ждёт ответа по задаче "+String(question+1).padStart(2,"0"):pending?clean(pending.name)+"…":s.busy?"Pi работает…":queue.failed?"Есть задача с ошибкой":queue.active?"Есть незавершённая работа":queue.held?"Работа удержана":done?"Pi завершил работу":tasks.some((t:any)=>t.status==="active")?"Исполнители работают":"Pi готов"
 row(ink(question>=0||queue.failed||queue.held&&!queue.active?gold:done?green:cyan)+(done?"✓ ":"● ")+activity,"","151824")
 if(h>=44&&(!spacious||h>=58))row()
 s.taskStartRow=out.length+1
 row(ink(violet)+"ЗАДАЧИ",ink(muted)+(tasks.length?tasks.filter((x:any)=>x.status==="done").length+" / "+tasks.length+" принято":"Без графа"),"131522")
 if(!tasks.length&&out.length<h-metricHeight-trustHeight){row(ink(white)+"π Pi · основной агент");if(out.length<h-metricHeight-trustHeight)row(ink(muted)+(s.busy?"● В работе":"Ожидание"))}
 if(h>=44)row()
 const step=spacious&&h-metricHeight-out.length>=Math.min(5,tasks.length)*3+1?3:2
 const cap=Math.max(0,Math.min(5,tasks.length,Math.floor((h-metricHeight-trustHeight-out.length-1)/step)))
 const selected=s.focus==="tasks"?s.sel:question>=0?question:0
 const offset=Math.max(0,Math.min(tasks.length-cap,selected-Math.floor(cap/2)))
 tasks.slice(offset,offset+cap).forEach((t:any,j:number)=>{
  const i=offset+j,sel=s.focus==="tasks"?i===s.sel:i===question,bg=sel?"30354A":undefined,y=out.length+1
  const [tag,col]=t.question?["? Вопрос",gold]:labels[t.status]||[clean(t.status),muted]
  row(ink(sel?gold:white)+String(i+1).padStart(2,"0")+" "+clean(t.title),"",bg)
  row(ink(muted)+"   "+clean(t.agent?.split(" / ")[0]||t.id),ink(col)+tag,bg)
  s.taskRows.push({y,end:out.length,index:i});if(step===3)row()
 })
 if(out.length<h-metricHeight-trustHeight&&tasks.length)row(ink(cyan)+(s.focus==="calls"?"↑↓ Выбор  Enter Подробнее":s.focus?"↑↓ Выбор  F6 Подробнее":"↑↓ Выбор  F6 Детали"),ink(muted)+(tasks.length>cap?(offset+cap===tasks.length?"↑ Ещё "+offset:"↓ Ещё "+(tasks.length-offset-cap)):""))
 while(out.length<h-metricHeight-trustHeight)row()
 if(s.trust){const active=Array.isArray(s.trust.active)?s.trust.active.length:s.trust.active??0
   row(ink(violet)+"ДОВЕРИЕ · "+clean(s.trust.mode||"—"),ink(active?green:muted)+"Активно "+clean(active),"161827")}
 if(metricHeight){if(metricHeight>4)row("","","151824");row(ink(violet)+"SWARM",ink(done?green:gold)+clean(metrics[0]==="SWARM OPEN"&&s.gate?s.gate:metrics[0]||"IDLE").replace(/^SWARM\s*/,""),"161827")
  const values:Record<string,string>={};for(const text of metrics.slice(1)){const re=/(Active|Held|Ready|Waiting|Unsettled|Width)\s+(\S+)/g;let m;while((m=re.exec(text)))values[m[1]]=m[2]}
  if(metricHeight>4)row("","","151824")
  for(const [a,b] of [["Active","Held"],["Ready","Waiting"],["Unsettled","Width"]])if(out.length<h){
    const val=(k:string)=>ink(k==="Waiting"&&Number(values[k])?gold:white)+(values[k]??"—").padStart(3)
    row(ink(muted)+a.padEnd(10)+val(a),ink(muted)+b.padEnd(8)+val(b),"151824")
    if(spacious&&out.length<h)row("","","151824")
  }
 }
 while(out.length<h)row();return out.slice(0,h)
}}}
