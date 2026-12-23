import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { gateFrontier } from "./graph.ts";
import { JOURNAL, type Branch, type GateView, type Journal } from "./journal.ts";
import { MAX_CONTINUATIONS, MAX_EVENTS, type GateHold } from "./schema.ts";

export function lineageHold(ctx: ExtensionContext, state: Journal, branch: Branch, fork: boolean) {
	const sm = ctx.sessionManager;
	// Never read a parent session. In this session, invisible graph metadata means the
	// selected branch cannot account for all prior obligations or allowance spends.
	const ids = new Set(branch.map(e => e.id));
	if (sm.getEntries().some(e => e.type === "custom" && e.customType === JOURNAL && !ids.has(e.id))) return "REWOUND";
	if (fork || sm.getHeader()?.parentSession || (state.graph?.origin && state.graph.origin.session !== sm.getSessionId())) return "FOREIGN_ORIGIN";
}

export interface GateEnvironment { active: number; outstanding: number; ui: boolean }
const empty = { remaining: [], runnable: [], unresolved: [], pendingChecks: false };
export function inspectGate(state: Journal, env: GateEnvironment, lineage: ReturnType<typeof lineageHold>, persistent: boolean): GateView | undefined {
	const g = state.graph;
	if (!lineage && !g?.origin) return;
	const f = g ? gateFrontier(g) : empty;
	const consumed = state.automatic?.assistants.length ?? 0;
	const view = (code: GateView["code"]): GateView => ({ code, consumed: lineage ? null : consumed,
		max: MAX_CONTINUATIONS, remaining: f.remaining, runnable: f.runnable });
	if (lineage) return view(lineage);
	if (!g) return;
	if (g.cancelled) return view("CANCELLED");
	if (g.paused) return view("PAUSED");
	if (g.finish) return view("FINISHED");
	if (g.tasks.some(t => t.blocker?.kind === "user_input")) return view("WAITING_INPUT");
	if (g.tasks.some(t => t.blocker?.kind === "authority")) return view("WAITING_AUTHORITY");
	if (env.ui) return view("WAITING_UI");
	if (g.overlay) return view("OVERLAY_ARMED");
	if (env.active) return view("WAITING_LIVE");
	if (f.unresolved.length) return view("UNKNOWN_EXECUTION");
	if (env.outstanding) return view("WAITING_DELIVERY");
	if (f.pendingChecks) return view("WAITING_CHECKS");
	if (!f.remaining.length) return view("ALL_REQUIRED_ACCEPTED");
	if (!persistent) return view("EPHEMERAL");
	if ((state.regular ?? 0) >= MAX_EVENTS) return view("JOURNAL_LIMIT");
	if (!f.runnable.length) return view("NO_RUNNABLE_WORK");
	if (consumed >= MAX_CONTINUATIONS) return view("CONTINUATION_LIMIT");
	return view("OPEN");
}

export function visibleGate(decision: GateView | undefined, state: Journal, interrupted: boolean) {
	if (!decision) return;
	const hold = state.automatic?.hold;
	// Keep the most recent interruption visible until a later eligible boundary. Never
	// obscure stronger live/lineage or owner holds, or a graph that no longer needs work.
	if (decision.code !== "OPEN") return decision;
	if (interrupted) return { ...decision, code: "INTERRUPTED" as const };
	if (hold?.code === "NO_PROGRESS" || hold?.code === "INTERRUPTED" || hold?.code === "WAITING_UI") return { ...decision, code: hold.code };
	return decision;
}

export function holdEvent(state: Journal, view: GateView, code: GateHold["code"]): GateHold | undefined {
	const origin = state.graph?.origin;
	if (!origin || view.consumed === null) return;
	return { action: "gate_hold", origin, code, consumed: view.consumed, max: MAX_CONTINUATIONS,
		remaining: view.remaining, runnable: view.runnable };
}

export const guidance = "When delegation is permitted and the selected mode requires tracked acceptance, use task_graph to open one scope-bound objective per independent user request before dispatch. A new request after SUCCESS/PARTIAL/BLOCKED opens a new unique objective, not resume of the old one. Use status/history to distinguish independent work from continuation. Continuation of paused or provisionally finished work requires confirmed /tasks resume [@OBJECTIVE] REASON, preserving its original budget. Do not relabel continuing work to mint a new budget. Never automatically resume paused or cancelled objectives. Ordinary discussion needs no graph. On an active objective, advance existing runnable required packets and verify current proof before stopping. Wait rather than poll or retry active/uncertain work. Record a typed user_input or authority blocker before requesting missing input or permission. Neither graph nor continuation grants authority. A natural stop with all required work accepted may settle, but only explicit finish records an accepted outcome.";
export function guidanceSummary(s: Journal, gate: GateView | undefined) {
	if (s.corrupt) return `Task journal invalid; do not claim structured acceptance. ${s.diagnostic?.code ?? "APPEND_FAULT"}: ${s.diagnostic?.message ?? "Restore the session before writing."}`;
	if (!s.graph) return gate ? `Automatic continuation unavailable: ${gate.code}.` : "No active task graph.";
	const f = gate ?? gateFrontier(s.graph);
	return `Objective ${s.graph.objective}; revision ${s.revision}; gate ${gate?.code ?? "LEGACY"}; required remaining ${f.remaining.length}; ` +
		`frontier ${f.runnable.slice(0, 8).map(x => `${x.id}:${x.kind}`).join(", ") || "none"}${f.runnable.length > 8 ? ` (+${f.runnable.length - 8})` : ""}.`;
}
