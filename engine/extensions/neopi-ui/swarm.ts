import { pathToFileURL } from "node:url";
import { join } from "node:path";
import { isAbsolute } from "node:path";
import { visibleTaskRows, prioritizeActiveTasks } from "./task-activity.mjs";

export function installSwarm(pi: any, state: any, refresh: () => void) {
  const runtime = process.env.NEOPI_SWARM_ROOT || (process.env.NEOPI_RUN ? join(process.env.NEOPI_RUN, "swarm") : "");
  if (!runtime || !isAbsolute(runtime)) return;
  const base = join(runtime, "src");
  let ctx: any, modules: any, previous = "", timer: ReturnType<typeof setInterval> | undefined;
  let journal: any, lastLeaf: any, lastEntry: any, lastLength = -1
  function load() {
    Promise.all(["task-graph/journal.ts", "task-graph/presentation.ts", "runtime/state.ts"].map(f => import(pathToFileURL(join(base, f)).href)))
      .then(m => { modules = m; update(); }).catch(() => { state.swarm=["SWARM —","Доступен /tasks"]; refresh() });
  }
  function update() {
    if (!ctx || !modules) return;
    try {
      const branch = ctx.sessionManager.getBranch();
      const leaf = ctx.sessionManager.getLeafId?.();
      const tail = branch.at(-1)?.id;
      if (!journal || leaf !== lastLeaf || tail !== lastEntry || branch.length !== lastLength) {
        journal = modules[0].readJournal(branch);
        lastLeaf = leaf; lastEntry = tail; lastLength = branch.length;
      }
      const view = modules[1].project(journal, modules[2].swarmAgentSnapshot(), ctx.sessionManager.getSessionId?.());
      const tasks: any[] = visibleTaskRows(view.rows, view.graph).map(row => {
          const t = row.task;
          const status = ({ running: "active", accepted: "done", complete: "done", cancelled: "failed", unknown: "waiting" } as any)[row.status] ?? row.status;
          const blocker = t.blocker;
          const attempt = t.attempts?.filter((a: any) => !a.withdrawn).at(-1);
          const agent = [attempt?.owner, attempt?.role].filter(Boolean).join(" / ");
          return { id: t.id, title: t.title || row.title, status, agent, description:t.description || t.goal, detail: [row.status === "unknown" ? "Статус запуска не подтверждён" : "", t.description && t.goal !== t.description ? t.goal : "",t.scope,t.reason, t.artifact, blocker?.reason, blocker?.nextInput].filter(Boolean).join(" · "),
            history:[...t.criteria.map((x:any)=>"Критерий · "+x.text),...t.attempts.map((a:any)=>"Запуск · "+a.owner+" / "+a.role),...t.evidence.map((e:any)=>e.status+" · "+e.ref)],
            ...(blocker?.kind === "user_input" ? { question: blocker.reason ?? blocker.ref } : {}) };
      });
      // The presentation tree sorts by live priority; keep numbering stable as statuses change.
      const prioritized = prioritizeActiveTasks(tasks, view.graph);
      const q = view.swarm;
      const g=view.graph
      const mode=journal.corrupt?"ОШИБКА":g?.finish?.outcome??(g?.cancelled?"CANCELLED":g?.paused?"PAUSED":journal.gateView?.code??(g?"OPEN":"IDLE"))
      const swarm = q ? [`SWARM ${mode}`, `Active ${q.active}  Held ${q.held}  Waiting ${q.waiting}`,`Ready ${q.ready}  Unsettled ${q.unsettled}  Width ${g.swarm.width}`] : [`SWARM ${mode}`,`Active ${view.active}  Ready ${prioritized.filter(t=>t.status==="ready").length}`];
      const next = JSON.stringify([prioritized, swarm]);
      if (next !== previous) { previous = next; state.tasks = prioritized; state.swarm = swarm; refresh(); }
    } catch { state.tasks=[];state.swarm=["SWARM —","Проверьте /tasks"];previous="";refresh() }
  }
  for (const event of ["session_start", "session_switch", "session_tree", "turn_end", "tool_result", "agent_end"]) {
    pi.on(event, (_event: any, context: any) => { if(context.mode!=="tui")return;ctx = context; update(); });
  }
  pi.on("session_start", (_:any,c:any) => { if(c.mode!=="tui")return; if(!modules)load(); if (!timer) { timer = setInterval(update, 1200); timer.unref?.(); } });
  pi.on("session_shutdown", () => { if (timer) clearInterval(timer); timer = undefined; ctx = undefined; });
}
