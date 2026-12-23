import {queueActivity} from "./task-activity.mjs"
import { truncateToWidth,visibleWidth,stripTerminalSequences,wrapTextWithAnsi } from "@earendil-works/pi-tui";
import {ink,pair,clean,white,green,gold,red,violet} from "./panel.ts"

const decorated = new WeakMap<object, { state: any }>();
const purple = "\x1b[38;2;180;161;255m";
const cyan = "\x1b[38;2;133;215;249m";
const muted = "\x1b[38;2;161;172;188m";
const reset = "\x1b[0m";

function time(value: unknown): string {
  if (!value) return "";
  const date = new Date(value as string);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleTimeString("ru-RU", { hour12: false });
}

/** Decorate existing Pi messages, leaving message data and input handlers intact.
 * Call before chat.render(width), with the width already reduced for the journal.
 */
export function styleChat(chat: any, state: any): void {
  const outcomes = new Set(chat.children.map((c:any)=>c.entry?.customType==="pi-subagents.swarm-outcome"&&c.entry.data?.summary?c.entry.data.finish:null).filter(Boolean))
  state.outcomes=outcomes
  // Recompute turn membership each frame: streaming components and restored branches
  // reuse their identity, while the last answer can change as new messages arrive.
  const transcript = new Map<any,any>()
  let turn:any
  const turns:any[]=[]
  for(const c of chat.children){
    if(c.constructor?.name==="UserMessageComponent") { turn={user:c,items:[],assistants:[],workers:[],tools:[]};turns.push(turn) }
    if(!turn)continue
    turn.items.push(c)
    if(c.constructor?.name==="AssistantMessageComponent"&&c.lastMessage?.content?.some((t:any)=>t.type==="text"&&t.text?.trim()))turn.assistants.push(c)
    if(c.message?.customType==="subagent_result")turn.workers.push(c)
    if(c.constructor?.name==="ToolExecutionComponent")turn.tools.push(c)
  }
  for(const t of turns){
    const final=t.assistants.at(-1)
    const hasSummary=t.items.some((c:any)=>c.entry?.customType==="pi-subagents.swarm-outcome"&&c.entry.data?.summary)
    const progress=t.items.filter((c:any)=>t.workers.includes(c)||(t.assistants.includes(c)&&c!==t.assistants[0]&&(c!==final||hasSummary)))
    const start=new Date(t.user.timestamp).getTime()||0
    const finish=t.items.find((c:any)=>c.entry?.customType==="pi-subagents.swarm-outcome")?.entry
    const end=new Date(finish?.timestamp??final?.lastMessage?.timestamp).getTime()||0
    const elapsed=start&&end?Math.max(0,Math.round((end-start)/1000)):0
    const duration=elapsed>=60?Math.floor(elapsed/60)+" мин "+elapsed%60+" с":elapsed+" с"
    const counted=(n:number,forms:string[])=>n+" "+forms[n%100>=11&&n%100<=14?2:n%10===1?0:n%10>=2&&n%10<=4?1:2]
    const counts=[counted(t.workers.length,["исполнитель","исполнителя","исполнителей"]),counted(t.tools.length,["вызов","вызова","вызовов"]),elapsed?duration:""].filter(Boolean).join("  ·  ")
    for(const c of t.items)transcript.set(c,{progress:progress.includes(c),first:c===progress[0],final:c===final&&c!==t.assistants[0]&&!hasSummary,latest:t===turns.at(-1),heading:"Ход работы    "+muted+counts})
  }
  state.transcript=transcript
  const seen = new Set<object>();
  function visit(component: any): void {
    if (!component || typeof component !== "object" || seen.has(component)) return;
    seen.add(component);
    const name = component.constructor?.name;
    const role = name === "UserMessageComponent" ? "user"
      : name === "AssistantMessageComponent" ? "assistant"
      : name === "ToolExecutionComponent" ? "tool"
      : component.message?.customType==="subagent_result" ? "worker"
      : component.message?.customType==="pi-subagents.swarm-outcome-report" ? "report"
      : component.entry?.customType==="pi-subagents.swarm-outcome" ? "summary" : undefined;
    if (role && typeof component.render === "function") {
      const prior = decorated.get(component);
      if (prior) { prior.state = state; return; }
      const context = { state };
      decorated.set(component, context);
      const nativeRender = component.render;
      let cachedKey="";
      let cachedNative:readonly string[]=[];
      let cachedDecorated:readonly string[]|undefined;
      component.render = function (width: number): readonly string[] {
        if (!context.state.enabled||context.state.raw||width < 12||this._expanded||this.expanded) return nativeRender.call(this, width);
        const segment=context.state.transcript.get(this)
        const messageText=this.lastMessage?.content?.filter((x:any)=>x.type==="text").map((x:any)=>x.text).join("\n")||""
        const essential=!!this.lastMessage?.errorMessage||/[?？]|(?:ошибка|error|нужен ваш ответ|требуется ответ)/i.test(messageText)||this.message?.details?.status!==undefined&&this.message.details.status!=="completed"
        const progressHead=segment?.first?["",truncateToWidth(purple+(context.state.fold?"› ":"⌄ ")+segment.heading+reset,width)]:[]
        if(segment?.progress&&context.state.fold&&!essential)return progressHead
        if(role==="worker"){
          const d=this.message.details
          if(!d||d.status!=="completed")return nativeRender.call(this,width)
          const duration=Number.isFinite(d.elapsed)?(d.elapsed>=60?Math.floor(d.elapsed/60)+" мин ":"")+(d.elapsed%60)+" с":""
          return [...progressHead,"",pair(width,muted+"│ "+ink(green)+"● "+ink(white)+clean(d.name||d.agent)+"  "+ink(green)+"✓ результат получен",muted+duration,"10111A")]
        }
        if(role==="report"){
          if(context.state.outcomes.has(this.message.details?.finish))return []
          return nativeRender.call(this,width)
        }
        if(role==="summary"){
          const card=this.entry.data
          if(!card?.summary)return nativeRender.call(this,width)
          const ok=card.outcome==="SUCCESS"
          const rail=ink("10111A",true)+purple+"│"+ink(white)+" "
          const body:string[]=[]
          for(const part of String(card.summary).split("\n")){
            const value=clean(part);if(!value)continue
            const key=/^(Главный вывод|Вывод|Итого|Резюме)\s*:/i.test(value)
            body.push(rail)
            if(key)body.push(rail+ink(green)+"│"+ink("161D28",true)+" ".repeat(width-4)+reset)
            const wrap=wrapTextWithAnsi(value,width-7)
            for(const line of wrap)body.push(rail+(key?ink(green)+"│"+pair(width-4,ink("F0F3FA")+line,"","161D28"):"  "+ink(white)+line+reset))
            if(key)body.push(rail+ink(green)+"│"+ink("161D28",true)+" ".repeat(width-4)+reset)
          }
          for(const [label,value] of [["Ограничение",card.blocker],["Далее",card.next]])if(value)body.push(...wrapTextWithAnsi(ink(gold)+label+" · "+clean(value)+reset,width-4).map(l=>rail+l))
          const title=(ok?ink(green)+"✓ Итог":ink(gold)+"! "+clean(card.outcome))+"   "+ink("F0F3FA")+clean(card.title)
          return ["",ink("33384B")+"─".repeat(width)+reset,"",rail+pair(width-2,title,muted+time(this.entry.timestamp),"10111A"),...body.map(line=>line+ink("10111A",true)+" ".repeat(Math.max(0,width-visibleWidth(line)))+reset),""]
        }
        if (role === "tool") {
          // Render first: Pi applies pending arguments/results lazily here.
          const lines: readonly string[] = nativeRender.call(this, width);
          const text = lines.map(stripTerminalSequences).join("\n");
          const details = this.result?.details;
          if(["task_graph","team_execute","team_finish","team_review"].includes(this.toolName)&&this.result?.isError){
            const reason=this.result.content?.find((x:any)=>x.type==="text")?.text||""
            let parsed
            try{parsed=JSON.parse(reason)}catch{}
            const first=parsed?.blocked?.[0]
            const hint=first ? (first.reason==="no_consent" ? "Нужно согласие · /permissions "+first.role+" · "+first.model : first.role+" · "+first.reason+(first.reason==="model_unavailable"?" · /login, /model":"")) : parsed?.error
            const limit=reason.match(/request\.(\w+): expected at most (\d+) characters/)
            const msg=limit?"Поле "+limit[1]+" превышает лимит в "+limit[2]+" символов":clean(typeof hint==="string"?hint:reason.split("\n")[0])||"Операция отклонена"
            const fixed=context.state.calls.find((c:any)=>c.id===this.toolCallId)?.resolved
            if(fixed)return ["",pair(width,ink(gold)+"●  Граф  ·  "+msg,muted+"Повторная проверка пройдена","10111A")]
            return ["",pair(width,ink(red)+"!  Граф  ·  "+ink(white)+msg,muted+"/neo raw","241C28")]
          }
          if(["task_graph","agent_catalog","orchestrator_policy"].includes(this.toolName)&&!this.result?.isError&&!details?.warning&&!details?.warnings)return []
          const actionable = this.result?.isError || this.expanded ||
            details?.diff || details?.warning || details?.warnings ||
            /(?:^|\n)\s*(?:warning|error|ошибка|предупреждение|@@|[+−-]\s*\d+\s)/im.test(text);
          if (actionable || this.toolName === "edit" || this.toolName === "write" || this.imageComponents?.length || !context.state.sidebar) return lines;
          return [];
        }
        const inner = Math.max(1, width - (segment?.progress?4:2));
        const lines: string[] = [...nativeRender.call(this, inner)];
        const nativeLines=[...lines];
        const inProgress=segment?.latest&&segment?.final&&(context.state.busy||queueActivity(context.state).pending||
          context.state.tasks?.some((t:any)=>["active","waiting","verifying","ready"].includes(t.status)))
        const cacheKey=JSON.stringify([inProgress,width,inner,role,segment?.progress,segment?.first,segment?.final,segment?.heading,context.state.fold,this.timestamp??this.lastMessage?.timestamp,essential]);
        if(cacheKey===cachedKey&&nativeLines.length===cachedNative.length&&nativeLines.every((line,i)=>line===cachedNative[i])&&cachedDecorated)return [...cachedDecorated];
        if(role==="assistant"&&this.lastMessage?.content?.some((t:any)=>t.type==="thinking")){
          for(let i=lines.length-1;i>=0;i--)if(/^Thinking(?:\.\.\.|…)$/.test(clean(lines[i])))lines.splice(i,1)
        }
        while(lines.length&&!clean(lines[0]))lines.shift()
        while(lines.length&&!clean(lines.at(-1)))lines.pop()
        if (!lines.length) return [];
        const stamp = time(this.timestamp ?? this.lastMessage?.timestamp);
        const color = role === "user" ? cyan : purple;
        const label = role === "user" ? "Ваш запрос" : inProgress ? "Ход работы" : segment?.final ? "✓ Итог" : "Ответ Pi";
        const bg=role==="user"?"192636":"10111A"
        const prefix = ink(bg,true)+color+"│"+reset
        const header=prefix+pair(width-1,color+label,muted+stamp,bg)
        if(role==="assistant"&&segment?.progress){
          const timeline=lines.map((line,i)=>(i===0?purple+" ● "+muted:muted+" │ ")+line.replace(/\x1b\[[0-9;]*m/g,"")+reset)
          cachedDecorated=[...progressHead,"",...timeline]
        }else{
          const body=lines.map(line=>prefix+ink(bg,true)+ink(white)+" "+line.replace(/\x1b\[(?:48;[0-9;]+|4[0-7]|10[0-7])m/g,m=>role==="user"?ink(bg,true):m).replace(/\x1b\[(0|49|)m/g,m=>m+ink(bg,true)+ink(white))+ink(bg,true)+" ".repeat(Math.max(0,inner-visibleWidth(line)))+reset)
          const band=prefix+ink(bg,true)+" ".repeat(width-1)+reset
          cachedDecorated=role==="user"?["",band,header,...body,band]:["",header,prefix,...body]
        }
        cachedKey=cacheKey;cachedNative=nativeLines;return [...cachedDecorated];
      };
      return;
    }
    if (Array.isArray(component.children)) for (const child of component.children) visit(child);
  }
  visit(chat);
}
