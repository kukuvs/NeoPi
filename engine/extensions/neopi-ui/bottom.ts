import { CustomEditor } from "@earendil-works/pi-coding-agent";
import { truncateToWidth,visibleWidth } from "@earendil-works/pi-tui";
import {clean,ink,muted,white,cyan,green,violet,gold,reset,pair} from "./panel.ts"
import {homedir} from "node:os"
import {queueActivity} from "./task-activity.mjs"

const compact = (n: number) => n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);
export function memoryStatusLabel(status: string, width = 120) {
  if(width<72)return ({ off: "П:выкл", "needs-permission": "П:согласие", watching: "П:авто", inactive: "П:неактивна", unknown: "П:?" } as Record<string,string>)[status] || "П:?";
  return ({ off: "Память выкл", "needs-permission": "Память: нужно согласие", watching: "Память: авто", inactive: "Память: неактивна", unknown: "Память: ?" } as Record<string,string>)[status] || "Память: ?";
}

export function summarizeUsage(entries: any[]) {
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
  let hit: number | undefined;
  for (const entry of entries) {
    const u = entry.type === "message" ? entry.message?.usage : entry.usage;
    if (!u) continue;
    usage.input += u.input || 0; usage.output += u.output || 0;
    usage.cacheRead += u.cacheRead || 0; usage.cacheWrite += u.cacheWrite || 0;
    usage.cost += typeof u.cost === "number" ? u.cost : u.cost?.total || 0;
    if (entry.message?.role === "assistant") {
      const prompt = (u.input || 0) + (u.cacheRead || 0) + (u.cacheWrite || 0);
      if (prompt) hit = (u.cacheRead || 0) / prompt * 100;
    }
  }
  return { usage, hit };
}

export function createUsageCache() {
  let cached: ReturnType<typeof summarizeUsage> | undefined;
  return {
    invalidate() { cached = undefined; },
    get(entries: any[]) { return cached ??= summarizeUsage(entries); },
  };
}

export function installBottom(pi: any, ctx: any, state: any) {
  const usageCache = createUsageCache();
  // Usage may be amended in place, so invalidate on agent lifecycle events as well as branch changes.
  for (const event of ["session_start", "session_switch", "session_tree", "message_end", "turn_end", "tool_result", "agent_end"]) {
    pi.on(event, () => usageCache.invalidate());
  }
  ctx.ui.setEditorComponent((tui: any, theme: any, keys: any) => {
    class Composer extends CustomEditor {
      render(w:number){
        if(w<36)return super.render(w)
        const rows=super.render(w-4)
        const bg=ink("1B1D2D",true)
        const content=rows.filter((row:string)=>!/^─+$/.test(clean(row)))
        const blank=!this.getText() && content.length===1
        const hint=state.focus?"↵ Детали  Esc Назад":"↵ Отправить"
        const out:string[]=[]
        const inner=Math.max(1,w-4)
        out.push(bg+" ".repeat(w)+reset)
        content.forEach((row:string,i:number)=>{
          const prompt=i===0?ink(cyan)+" ❯ ":"   "
          let body=row
          if(blank && i===0){
            const label=state.focus?(state.focus==="tasks"?"Выбор задачи":"Журнал вызовов"):state.tasks.some((x:any)=>x.question)?"Ответить Pi по задаче "+String(state.tasks.findIndex((t:any)=>t.question)+1).padStart(2,"0")+"…":state.busy?"Дополнить задачу…":state.calls.length?"Уточнить задачу…":"Написать Pi…"
            body=row.trimEnd()+bg+ink(muted)+label
          }
          const right=i===0 && visibleWidth(body)+visibleWidth(hint)+2<=inner ? hint : ""
          body=truncateToWidth(body,inner-visibleWidth(right)-(right?2:0))
          const gap=Math.max(0,w-4-visibleWidth(body)-visibleWidth(right))
          out.push(bg+prompt+ink(white)+body+bg+" ".repeat(gap)+ink(muted)+right+" "+reset)
        })
        out.push(bg+" ".repeat(w)+reset)
        return out
      }
    }
    return new Composer(tui,theme,keys)
  })
  ctx.ui.setFooter((tui: any, theme: any, data: any) => {
    const unsubscribe = data.onBranchChange?.(() => { usageCache.invalidate(); tui.requestRender(); });
    return {
      invalidate() {},
      dispose() { if (typeof unsubscribe === "function") unsubscribe(); },
      render(width: number) {
        const { usage, hit } = usageCache.get(ctx.sessionManager.getEntries());
        const context = ctx.getContextUsage?.();
        const branch = data.getGitBranch?.();
        const cwd = ctx.cwd || ctx.sessionManager.getCwd?.() || "";
        const model = ctx.model?.id || "модель не выбрана";
        const thinking = pi.getThinkingLevel?.() || "";
        const stats = [`↑${compact(usage.input)}`, `↓${compact(usage.output)}`, `R${compact(usage.cacheRead)}`, hit === undefined ? "" : `CH ${hit.toFixed(1)}%`, `$${usage.cost.toFixed(3)}`, context ? ink(violet)+`${context.percent == null ? "?" : context.percent.toFixed(1) + "%"} / ${compact(context.contextWindow || 0)}` : ""].filter(Boolean).join("  ");
        const statuses = [...(data.getExtensionStatuses?.()?.values?.() || [])].map(v=>clean(v).replace(/^[○●🐴🔌⚡⧉\s]+/u,"").replace(/⚡\s*/gu,"").replace(/MCP:\s*(\d+) servers enabled/,"MCP: $1")).filter(Boolean).join("  ·  ");
        const location=ink(violet)+"π Pi   "+ink(white)+clean(cwd.replace(homedir(),"~"))+(branch?ink(muted)+"  git "+clean(branch):"")
        const waiting=state.tasks.some((x:any)=>x.question)
        const blocked=state.tasks.some((x:any)=>["blocked","failed"].includes(x.status))
        const queue=queueActivity(state)
        const active=state.busy||state.tasks.some((x:any)=>x.status==="active")||queue.active
        const memory=memoryStatusLabel(process.env.NEOPI_MEMORY_STATUS||"unknown",width)
        const activity=ink(muted)+memory+" · "+ink(waiting||blocked||queue.held&&!active?gold:active?cyan:green)+(waiting?"? Жду решения":blocked?"! Есть блокировка":active?"● Есть незавершённая работа":queue.held?"◷ Работа удержана":"● Готов")+ink(muted)+"   "+clean(statuses)
        const right=ink(cyan)+clean(model)+(thinking?" · "+clean(thinking):"")
        if(width<12)return [truncateToWidth("π Pi",width)]
        return [pair(width,location,ink(white)+stats,"10111A"),pair(width,activity,right,"10111A")]
      },
    };
  });
}
