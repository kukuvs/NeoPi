import {HStack,VStack,matchesKey,wrapTextWithAnsi,visibleWidth} from "@earendil-works/pi-tui"
import {installBottom} from "./bottom.ts"
import {installSwarm} from "./swarm.ts"
import {styleChat} from "./chat.ts"
import {sidebar,ink,muted,white,cyan,violet,gold,clean,reset,pair} from "./panel.ts"
import {filterNativeWidgets} from "./widget-filter.mjs"
import {trustCommandArgs,trustView} from "./trust-view.mjs"
import {trustCLI} from "../../runtime/trust-cli.mjs"
import {profileRoot} from "../../profile.mjs"

function call(id:string,tool:string,args:any,ts:number){
 args=args?.request??args
 const op=clean(args?.action||args?.resource||args?.mode).slice(0,40)
 const hints:any={open:"Новый граф задач",enqueue:"Назначение исполнителей",schedule:"Запуск очереди",receipts:"Сверка запусков",review:"Проверка результата",finish:"Завершение графа",status:"Обновление состояния",update:"Обновление задачи"}
 const title=clean(args?.title||args?.role||args?.agent||args?.path?.split?.(/[\\/]/)?.pop()).slice(0,80)
 const graph=tool==="task_graph"
 const action=({open:"Создание графа",assess:"Оценка плана",enqueue:"Назначение",schedule:"Запуск Swarm",receipts:"Сверка запусков",review:"Проверка",finish:"Итог",status:"Состояние Swarm",update:"Обновление"} as any)[op]
 const hint=op==="enqueue"?[args.id,args.role].filter(Boolean).join(" → "):op==="schedule"&&args.width?"Параллельность · "+args.width:op==="assess"?"Проверка зависимостей":op==="receipts"?"Сверка результатов":""
 const note=graph?(hint||args?.id||args?.packet?.title||({SUCCESS:"Задача выполнена",PARTIAL:"Частичный результат",BLOCKED:"Есть препятствие"} as any)[args?.outcome]||hints[op]||op):title||args?.skill||op
 return {id,review:graph&&op==="review"?args.id:undefined,objective:args?.objective,name:graph?(action||op||"Граф"):clean(tool),time:new Date(ts).toLocaleTimeString("ru-RU",{hour12:false}),start:ts,
 detail:[tool,op].filter(Boolean).join(" · "),note:clean(note).slice(0,100)}
}
export default function neoPi(pi:any){
 if(process.env.PI_SUBAGENT_AGENT||process.env.NEOPI_UI==="0")return
 const s:any={calls:[],tasks:[],swarm:[],busy:false,sidebar:true,focus:"",sel:0,expanded:undefined}
 let ui:any,off:any,restore:any,ctx:any
 const failed=new Map()
 function settle(v:any,end:number,error:boolean){
   v.end=end;v.error=error
   if(!v.review)return
   const k=JSON.stringify([v.objective,v.review])
   if(error){v.name="Ошибка проверки";failed.set(k,v)}
   else if(failed.has(k)){v.name="Повторная проверка";failed.get(k).resolved=true;failed.delete(k)}
 }
 const refresh=()=>ui?.requestRender()
 function refreshTrust(){
   try{s.trust=trustCLI(profileRoot(),["status"])}catch{s.trust=undefined}
 }
 pi.registerCommand("trust",{description:"Доверие · /trust status, leases, stop <id>, history, explain",handler:async(arg:string,c:any)=>{
   try{
     const args=trustCommandArgs(arg),action=args[0]
     const result=action==="explain"?undefined:trustCLI(profileRoot(),args)
     refreshTrust();refresh()
     const view=trustView(action,result)
     if(c.mode==="tui"&&c.ui.custom)await detail(c,view)
     else c.ui.notify([view.title,view.description,...view.history].join("\n"),"info")
   }catch(error:any){c.ui.notify(clean(error?.message||"Не удалось прочитать состояние доверия"),"warning")}
 }})
 pi.registerCommand("neo",{description:"Интерфейс Pi · /neo fold, /neo raw, /neo log, /neo tasks, /neo side",handler:async(arg:string,c:any)=>{
   if(!ui||c.mode!=="tui")return
   const mode=arg.trim()
   if(mode==="raw"){s.raw=!s.raw;s.focus=""}
   else if(mode==="fold"){s.fold=!s.fold;s.raw=false;s.focus=""}
   else if(mode==="side"){s.expanded=!s.sidebar;s.focus=""}
   else if(mode==="log"||mode==="tasks"){
     s.expanded=true;s.focus=mode==="log"?"calls":"tasks";s.sel=mode==="log"?Math.max(0,s.calls.length-1):0
   }else c.ui.notify("/neo fold · ход работы   /neo raw · полный вывод   /neo log · вызовы   /neo tasks · задачи   /neo side · панель","info")
   refresh()
 }})
 const rebuild=(c:any)=>{
   s.focus="";s.calls=[];s.busy=false;s.sel=0;s.expanded=undefined;s.fold=false;s.raw=false;s.gate=undefined;failed.clear()
   const ids=new Map()
   for(const e of c.sessionManager.getBranch()){
     const m=e.message
     if(m?.role==="assistant"&&Array.isArray(m.content))for(const t of m.content){
       if(t.type!=="toolCall")continue
       const v=call(t.id,t.name,t.arguments,m.timestamp||Date.now());ids.set(t.id,v);s.calls.push(v)
     }
     if(m?.role==="toolResult"&&ids.has(m.toolCallId))settle(ids.get(m.toolCallId),m.timestamp||1,!!m.isError)
   }
   for(const v of s.calls)if(!v.end){v.note="Нет результата";v.error=true}
   refresh()
 }
 installSwarm(pi,s,refresh)
 pi.on("session_tree",(_:any,c:any)=>{if(ui)rebuild(c)})
 pi.on("agent_start",()=>{s.busy=true;refresh()})
 pi.on("agent_end",()=>{s.busy=false;refreshTrust();refresh()})
 pi.on("tool_execution_start",(e:any)=>{
   if(!ui)return
   s.calls.push(call(e.toolCallId,e.toolName,e.args,Date.now()));refresh()
 })
 pi.on("tool_execution_end",(e:any)=>{
   const v=s.calls.findLast((x:any)=>x.id===e.toolCallId)
   if(v){settle(v,Date.now(),!!e.isError);refresh()}
 })
 function stop(){off?.();off=undefined;restore?.();restore=undefined;ui=undefined}
 pi.on("session_shutdown",stop)
 pi.on("session_start",(_:any,c:any)=>{
   if(c.mode!=="tui")return
   stop();ctx=c;refreshTrust();rebuild(c)
   c.ui.setFooter((t:any)=>{ui=t;return {render:()=>[],invalidate(){}}})
   const native=ui?.layoutRoot, transcript=native?.entries?.[0]?.component, dock=native?.entries?.[1]?.component
   const doc=transcript?.child, chat=doc?.children?.[2]
   if(!chat||dock?.entries?.length!==6||!ui.setLayoutRoot){
     c.ui.setFooter(undefined);ui=undefined;return
   }
   const original=chat.render
   s.enabled=true
   chat.render=function(w:number){
     styleChat(this,s)
     const lines=original.call(this,w)
     if(s.raw)return lines
     const start=lines.findIndex((x:string)=>clean(x))
     if(start>=0&&/^Ponytail loaded: (full|lite|off)$/i.test(clean(lines[start])))lines.splice(0,start+1)
     return lines.filter((x:string)=>!x.includes("Reloaded")||!/^Reloaded keybindings, extensions, skills, prompts, themes, and context files\.?$/.test(clean(x)))
   }
   const [header,resources]=doc.children
   const docRender=doc.render
   doc.render=function(w:number){
     const inset=s.raw?0:w>=105?3:w>=60?1:0
     const lines=docRender.call(this,w-2*inset)
     const bg=ink("10111A",true)
     const min=Math.max(0,Math.min(transcript.viewportHeight||ui.terminal.rows-6,ui.terminal.rows-6))
     while(lines.length<min)lines.push("")
     return lines.map((x:string)=>bg+" ".repeat(inset)+x+bg+" ".repeat(Math.max(0,w-inset-visibleWidth(x)))+reset)
   }
   const top=header.render, list=resources.render
   header.render=function(w:number){
     const lines=top.call(this,w)
     return /^Model scope:/.test(clean(lines.join(" ")))?[]:lines
   }
   resources.render=function(w:number){
     const lines=list.call(this,w)
     const issue=lines.findIndex((x:string)=>/^\[[^\]]*(?:warning|conflict|issues|error|fail)[^\]]*\]|^(?:⚠|error:|failed:)/i.test(clean(x)))
     return issue<0?[]:lines.slice(issue)
   }
   const widgets=dock.entries[2].component, nativeWidgets=widgets.render
   widgets.render=function(w:number){
    if(!s.sidebar||s.raw)return nativeWidgets.call(this,w)
    return filterNativeWidgets(this.children.map((x:any)=>({render:()=>x.render(w)})),true,s.tasks,s)
   }
   const main=new VStack([native.entries[0],...dock.entries.slice(0,-1).map((e:any,i:number)=>i===3?{...e,minSize:1}:e)])
   const panels=new HStack([{component:sidebar(s,ui),basis:36,shrink:0},{component:main,basis:0,grow:1,minSize:1}])
   panels.entries[0].visible=({width,height}:any)=>{
     s.sidebar=width>=88&&height>=17&&(s.expanded??(s.tasks.length>0||s.calls.length>1||s.busy||!chat.children.length))
     panels.entries[0].basis=s.sidebar?Math.min(56,Math.max(32,Math.round(width*.21))):4
     if(!s.sidebar)s.focus=""
     return height>=15&&width>=72
   }
   const root=new VStack([{component:panels,grow:1,basis:0,minSize:1},dock.entries.at(-1)])
   ui.setLayoutRoot(root)
   restore=()=>{s.enabled=false;chat.render=original;doc.render=docRender;header.render=top;resources.render=list;widgets.render=nativeWidgets;if(ui?.layoutRoot===root)ui.setLayoutRoot(native)}
   c.ui.setHeader(()=>({render:()=>[],invalidate(){}}))
   installBottom(pi,c,s)
   off=c.ui.onTerminalInput((data:string)=>{
     if(!ui||ui.layoutRoot!==root||ui.hasOverlayEntries||s.dialog||ui.getFocusedComponent?.()!==dock.entries[3].component.children[0])return
     const key=(k:string)=>matchesKey(data,k as any)
     const taskUp=key("ctrl+alt+up")||data==="\x1b[1;7A"
     const taskDown=key("ctrl+alt+down")||data==="\x1b[1;7B"
     const taskOpen=key("f6")||data==="\x1b[17~"
     if(taskUp||taskDown||taskOpen){
       if(taskOpen&&!s.tasks.length&&s.trust){
         s.dialog=true
         void detail(ctx,trustView("status",s.trust)).catch(()=>ctx.ui.notify("Не удалось открыть состояние доверия","warning")).finally(()=>{s.dialog=false;refresh()})
         return {consume:true}
       }
       if(!s.tasks.length){ctx.ui.notify("В графе пока нет задач","info");return {consume:true}}
       if(s.focus!=="tasks")s.sel=Math.max(0,s.tasks.findIndex((t:any)=>t.question))
       else s.sel=Math.min(s.tasks.length-1,Math.max(0,s.sel+(taskUp?-1:taskDown?1:0)))
       s.expanded=true;s.focus="tasks"
       if(!taskOpen){refresh();return {consume:true}}
     }
     if(s.focus&&(key("escape")||key("enter"))&&!s[s.focus]?.[s.sel]){s.focus="";refresh();return {consume:true}}
     const mouse=/^\x1b\[<(0|64|65);(\d+);(\d+)M$/.exec(data)
     if(mouse&&mouse[1]==="0"&&!s.raw){
       const left=ui.terminal.columns>=72&&ui.terminal.rows>=15?panels.entries[0].basis:0
       const column=+mouse[2]-left
       if(column>0&&column<=20&&/[⌄›▸▾] Ход работы/.test(clean(ui.getScreenLines?.()[+mouse[3]-1]))){
         s.fold=!s.fold;s.focus="";refresh();return {consume:true}
       }
     }
     if(mouse&&s.sidebar&&Number(mouse[2])<=panels.entries[0].basis&&Number(mouse[3])<=ui.terminal.rows-2){
       const name=Number(mouse[3])<=s.logRows?"calls":"tasks"
       if(!s[name].length)return
       if(mouse[1]==="0"){
         const hit=(name==="calls"?s.callRows:s.taskRows)?.find((r:any)=>r.y<=+mouse[3]&&r.end>=+mouse[3]);if(!hit)return
         s.focus=name;s.sel=hit.index;refresh();return {consume:true}
       }
       if(s.focus!==name)s.sel=name==="calls"?s.calls.length-1:Math.max(0,s.tasks.findIndex((t:any)=>t.question))
       s.focus=name;s.sel=Math.max(0,Math.min(s[name].length-1,s.sel+(mouse[1]==="64"?-1:1)))
     }else if(key("f2")||(key("ctrl+b")&&!ctx.ui.getEditorText())){
       s.expanded=!s.sidebar;s.focus=""
     }else if(key("f3")||key("f4")||(key("tab")&&!ctx.ui.getEditorText()&&s.tasks.length)){
       const name=key("f4")?"calls":"tasks"
       if(!s[name].length||ui.terminal.columns<88||ui.terminal.rows<17)return
       s.expanded=true;s.focus=s.focus===name?"":name;s.sel=name==="calls"?s.calls.length-1:Math.max(0,s.tasks.findIndex((t:any)=>t.question))
     }else if(s.focus){
       const list=s[s.focus]
       if(key("escape"))s.focus=""
       else if(key("up")||key("down"))s.sel=Math.max(0,Math.min(list.length-1,s.sel+(key("up")?-1:1)))
       else if((taskOpen||key("enter"))&&list[s.sel]){
         const item=list[s.sel];s.dialog=true
         void detail(ctx,item).catch(()=>ctx.ui.notify("Не удалось открыть карточку. Граф доступен по /tasks.","warning")).finally(()=>{s.dialog=false;s.focus="";refresh()})
       }else{s.focus="";refresh();return}
     }else return
     refresh();return {consume:true}
   })
   refresh()
 })
}
async function detail(ctx:any,item:any){
 await ctx.ui.custom((tui:any,_theme:any,_keys:any,done:any)=>{
   let scroll=0
   return {invalidate(){},handleInput(data:string){
     if(matchesKey(data,"escape")||matchesKey(data,"enter"))done(undefined)
     else{scroll=Math.max(0,scroll+(matchesKey(data,"up")?-1:matchesKey(data,"down")?1:0));tui.requestRender()}
   },render(w:number){
     const n=Math.max(1,Math.floor(tui.terminal.rows*.85)-4)
     if(item.title){
       const lines:string[]=[]
       const add=(value:any,color=white)=>{
         for(const line of wrapTextWithAnsi(clean(value),Math.max(1,w-6)))lines.push(pair(w,ink(color)+"  "+line,"","161D28"))
       }
       add("Описание",cyan)
       add(item.description||"Описание не указано")
       if(item.question){add("");add(item.question,gold)}
       add("")
       const status=({done:"Принята",active:"В работе",ready:"Готова",waiting:"Ожидает",blocked:"Заблокирована",failed:"Ошибка",verifying:"Проверка"} as any)[item.status]||item.status
       add([status,item.agent].filter(Boolean).join("   ·   "),violet)
       if(item.detail)add(item.detail,muted)
       if(item.history?.length){add("");for(const entry of item.history)add(entry,muted)}
       const head=wrapTextWithAnsi(clean(item.title),Math.max(1,w-6))
       const count=Math.max(1,n-head.length+1)
       const fixed=head.length>n?head.slice(0,1):head
       if(head.length>n)lines.unshift(...head.slice(1).map(l=>pair(w,ink(white)+"  "+l)))
       scroll=Math.min(scroll,Math.max(0,lines.length-count))
       return [...fixed.map(l=>pair(w,ink(violet)+"  "+l,"","262D42")),pair(w,"","","161D28"),...lines.slice(scroll,scroll+count),pair(w,"","","161D28"),pair(w,ink(muted)+(lines.length>count?"  ↑ ↓  Прокрутка":"  /tasks  История графа"),ink(cyan)+"Esc  К диалогу")]
     }
     const rows=[item.agent,item.status,item.detail,item.question,item.note,item.time,...(item.history||[])].filter(Boolean).flatMap(x=>wrapTextWithAnsi(ink(white)+clean(x)+reset,Math.max(1,w-4))).map(x=>"  "+x)
     scroll=Math.min(scroll,Math.max(0,rows.length-n))
     return [pair(w,ink(violet)+"π Pi   /   "+clean(item.title||item.name),ink(cyan)+"Esc  К диалогу"),"",...rows.slice(scroll,scroll+n),"",pair(w,ink(muted)+(item.title?"История графа   /tasks":"Журнал вызовов"),ink(cyan)+"↑ ↓")]
   }}
 },{overlay:true,overlayOptions:{width:"82%",maxHeight:"85%",anchor:"center"}})
}
