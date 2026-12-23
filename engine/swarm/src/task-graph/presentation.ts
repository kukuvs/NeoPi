import { stripVTControlCharacters } from "node:util";
import { mandatory, taskState, type Graph, type Task } from "./graph.ts";
import type { Journal } from "./journal.ts";

// Keep ZWJ/ZWNJ (emoji and script shaping); strip terminal commands, bidi overrides,
// line separators and fake acceptance marks from all operator/model-supplied text.
export const clean = (s: string) => stripVTControlCharacters(s)
	.replace(/\u001b[\]PX^_][^\u0007\u001b]*(?:\u0007|\u001b\\)?/gu, " ")
	.replace(/[^\P{Cf}\u200c\u200d]|[\p{Cc}\p{Zl}\p{Zp}✓✔☑✅]/gu, " ").replace(/\s+/gu, " ").trim();

export interface AgentView {
	id: string; execution?: string; title: string; name: string; role?: string; model?: string;
	status: "starting" | "running" | "completed" | "failed" | "cancelled" | "unknown" | "closing";
	elapsed?: number; tools?: number; context?: number; capacity?: number; activity?: string;
	budget?: { status: string; tools: number; tokens: number; contextPercent: number; resultBytes: number; retries: number;
		stagnationCalls: number; elapsedMs: number; checkpoint?: string };
}
export const activeAgent = (a: AgentView) => a.status === "starting" || a.status === "running";
export type Status = "accepted" | "running" | "verifying" | "waiting" | "ready" | "blocked" | "failed" | "cancelled" | "unknown" | "complete";
export interface Row {
	key: string; title: string; status: Status; label?: string; children: Row[]; priority: number;
	task?: Task; agent?: AgentView; attempts?: AttemptView[]; note?: string; defaultFold?: boolean;
}
interface AttemptView { attempt: Task["attempts"][number]; state: string; agent?: AgentView; execution?: string; primary?: string }
const runningFirst = (a: Row, b: Row) => a.priority - b.priority;
const statusPriority = (s: Status) => ({ running: 0, unknown: 1, verifying: 2, blocked: 2, failed: 2, ready: 3,
	waiting: 4, accepted: 5, complete: 5, cancelled: 5 })[s];
const agentRow = (a: AgentView): Row => {
	const status: Status = a.status === "starting" ? "running" : a.status === "completed" ? "complete" : a.status === "closing" ? "waiting" : a.status;
	return { key: `agent:${a.execution ?? a.id}`, title: clean(a.title) || clean(a.role ?? a.name) || "Agent",
		status, label: a.status, agent: a, children: [], priority: statusPriority(status) };
};

export const objectiveTitle = (g: Graph) => clean(g.tasks.find(t => t.id === g.root)?.title ?? "") || "Untitled objective";
export const outcomeLabel = (g: Graph) => !g.nativeCoverage ? "LEGACY" : g.cancelled ? "CANCELLED" : g.finish?.outcome ?? (g.paused ? "PAUSED" : "OPEN");

/** Branch journal + in-memory runtime snapshot in, view tree out. This never reconciles or reads receipts. */
export function project(journal: Journal, agents: readonly AgentView[] = [], session?: string, objective?: string) {
	const history = Object.values(journal.objectives ?? {}).flatMap(item => item.graph ? [{ id: item.graph.objective,
		title: objectiveTitle(item.graph), status: outcomeLabel(item.graph), current: item.graph.objective === journal.graph?.objective,
		credits: item.automatic?.assistants.length, openedAt: item.openedAt }] : []).reverse();
	const historical = Boolean(objective && objective !== journal.graph?.objective);
	const g = journal.corrupt ? undefined : historical ? journal.objectives?.[objective!]?.graph : journal.graph;
	const gate = historical ? undefined : journal.gateView;
	const visible = historical ? [] : [...new Map(agents.map(a => [a.execution ?? a.id, a])).values()];
	const live = new Map(visible.flatMap(a => a.execution ? [[a.execution, a] as const] : []));
	const active = visible.filter(activeAgent).length;
	const assigned = new Set<AgentView>();
	const rows: Row[] = [];
	let required = 0, accepted = 0, blocker = g?.finish?.blocker;
	if (g) {
		const must = mandatory(g);
		required = must.size;
		accepted = g.tasks.filter(t => must.has(t.id) && t.acceptance).length;
		blocker ??= g.tasks.find(t => must.has(t.id) && t.blocker)?.blocker ?? g.tasks.find(t => t.blocker)?.blocker;
		const primary = new Map<AgentView, Task>();
		const related = new Map<Task, AttemptView[]>();
		const linkable = !historical && gate?.code !== "REWOUND" && gate?.code !== "FOREIGN_ORIGIN";
		for (const t of g.tasks) related.set(t, t.attempts.map(attempt => {
			const b = attempt.binding;
			if (!b) return { attempt, state: attempt.withdrawn ? "withdrawn" : "planned" };
			const d = g.dispatches[b.dispatch - 1], slot = d?.result?.[b.index], proof = d?.settlement?.[b.index];
			const candidate = linkable && d?.session === session && slot?.receipt ? live.get(slot.receipt) : undefined;
			const a = candidate?.name === attempt.owner && candidate.role === attempt.role && (!slot?.child || slot.child === candidate.id) ? candidate : undefined;
			if (a) {
				assigned.add(a);
				const prior = primary.get(a);
				if (!prior || (prior.acceptance || prior.state) && !t.acceptance && !t.state) primary.set(a, t);
			}
			return { attempt, execution: slot?.receipt, agent: a,
				state: proof?.outcome ?? (slot?.notStarted ? "not started" : a && activeAgent(a) ? a.status : "settlement unknown") };
		}));
		const build = (t: Task): Row => {
			const attempts = related.get(t)!;
			const local = new Set<AgentView>();
			for (const a of attempts) if (a.agent) {
				const first = primary.get(a.agent)!;
				if (first !== t) a.primary = clean(first.title);
				else if (activeAgent(a.agent) && /^(running|starting)$/.test(a.state)) local.add(a.agent);
			}
			const raw = taskState(g, t, must);
			const running = attempts.some(a => a.state === "starting" || a.state === "running");
			const unknown = attempts.some(a => a.state === "settlement unknown");
			const status: Status = raw === "COMPLETED" ? "accepted" : raw === "VERIFYING" ? "verifying" : raw === "READY" ? "ready" :
				raw === "RUNNING" ? (running ? "running" : unknown ? "unknown" : "waiting") : raw === "PENDING" ? "waiting" :
				raw === "BLOCKED" ? "blocked" : raw === "FAILED" ? "failed" : "cancelled";
			const children = [...[...local].map(agentRow), ...g.tasks.filter(k => k.parent === t.id).map(build)].sort(runningFirst);
			return { key: `task:${t.id}`, title: clean(t.title) || "Untitled task", status,
				label: status === "unknown" ? "settlement unknown" : status === "waiting" && raw === "RUNNING" ? "planned" : status,
				note: [!must.has(t.id) && "optional", attempts.some(a => a.primary && a.agent && activeAgent(a.agent)) && "shared agent"].filter(Boolean).join(" · "),
				children, task: t, attempts, priority: Math.min(statusPriority(status), ...children.map(c => c.priority)),
				defaultFold: status === "accepted" && children.every(c => c.status === "accepted" && c.priority === 5) };
		};
		const root = g.tasks.find(t => t.id === g.root);
		if (root) rows.push(build(root));
	}
	const extras = visible.filter(a => !assigned.has(a)).map(agentRow).sort(runningFirst);
	if (extras.length) rows.push({ key: "unassigned", title: "Unassigned agents", label: `${extras.length}`, status: "waiting",
		children: extras, priority: extras[0].priority, defaultFold: !extras.some(a => a.status === "running" || a.status === "unknown") });
	// Prioritize an active branch, while keeping the objective title fixed in the header.
	rows.sort(runningFirst);
	const pending = g?.dispatches.reduce((sum, d) => sum + d.slots.filter((_, i) =>
		!d.result?.[i]?.notStarted && !d.settlement?.[i]).length, 0) ?? 0;
	const queuedActive = g?.tasks.filter(t => {
		const q = t.swarm, attempt = q && t.attempts.find(a => a.id === q.attempt);
		if (!q || !attempt || attempt.withdrawn) return false;
		if (!attempt.binding) return true;
		const d = g?.dispatches[attempt.binding.dispatch - 1];
		return !d || !d.result?.[attempt.binding.index]?.notStarted && !d.settlement?.[attempt.binding.index];
	}).length ?? 0;
	const enabled = !!g?.swarm?.enabled && !g.paused && !g.cancelled && !g.finish && !g.overlay;
	const queued = g?.tasks.filter(t => t.swarm && !t.acceptance) ?? [];
	const requiredTasks = g ? mandatory(g) : new Set<string>();
	const canQueue = (t: Task) => !!t.swarm && !t.swarm.hold && t.revision === t.swarm.taskRevision && !t.state && !t.acceptance &&
		!t.attempts.some(a => a.id === t.swarm?.attempt || !a.withdrawn && (!a.binding || (() => {
			const d = g?.dispatches[a.binding!.dispatch - 1];
			return !d || !d.result?.[a.binding!.index]?.notStarted && !d.settlement?.[a.binding!.index];
		})()));
	const ready = enabled && g ? g.tasks.filter(t => canQueue(t) && requiredTasks.has(t.id) && taskState(g, t, requiredTasks) === "READY").length : 0;
	const waiting = enabled && g ? queued.filter(t => canQueue(t) && requiredTasks.has(t.id) && taskState(g, t, requiredTasks) === "PENDING").length : 0;
	const held = queued.filter(t => !enabled || !!t.swarm?.hold || t.revision !== t.swarm?.taskRevision || !!t.state).length;
	return { rows, graph: g, history, historical, credits: historical ? journal.objectives?.[objective!]?.automatic?.assistants.length : undefined,
		gate, diagnostic: journal.diagnostic, corrupt: journal.corrupt, active, required, accepted, blocker,
		swarm: historical || !g?.swarm ? undefined : { ready, waiting, held, active: queuedActive,
			unsettled: Math.max(queuedActive, pending), available: undefined as number | undefined, scheduled: undefined as number | undefined } };
}
export type SwarmView = ReturnType<typeof project>;
export type QueueView = { ready: number; waiting: number; held: number; active: number; unsettled: number; available?: number; scheduled?: number };

export function flatten(rows: readonly Row[], folds?: ReadonlyMap<string, boolean>) {
	const result: { row: Row; prefix: string; folded: boolean; parent?: string }[] = [];
	const visit = (r: Row, bars: boolean[], last: boolean, parent?: string) => {
		const folded = !!r.children.length && (folds?.get(r.key) ?? r.defaultFold ?? false);
		const prefix = (bars.length > 3 ? "… " : "") + bars.slice(-3).map(continues => continues ? "│ " : "  ").join("") +
			(parent ? last ? "└─" : "├─" : "");
		result.push({ row: r, prefix, folded, parent });
		if (!folded) r.children.forEach((c, i) => visit(c, parent ? [...bars, !last] : bars, i === r.children.length - 1, r.key));
	};
	rows.forEach((r, i) => visit(r, [], i === rows.length - 1));
	return result;
}
