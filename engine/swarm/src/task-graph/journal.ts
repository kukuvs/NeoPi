import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Check } from "typebox/value";
import { SUBAGENT_RESUME_TOOL_NAME, SUBAGENT_TOOL_NAME, TASK_GRAPH_TOOL_NAME } from "../tools/tool-names.ts";
import { gateFrontier, gateMilestones, gateScope, need, observedMilestones, reduce, type Graph } from "./graph.ts";
import { MAX_CONTINUATIONS, MAX_EVENTS, MAX_HOLDS, transitionSchema, type Event, type GateHold, type GateReserve, type Transition } from "./schema.ts";

export const JOURNAL = "pi-subagents.task-graph";
export const FEEDBACK = "pi-subagents.task-graph.feedback";
export type Branch = ReturnType<ExtensionContext["sessionManager"]["getBranch"]>;
type GateCode = GateHold["code"] | "REWOUND" | "FOREIGN_ORIGIN" | "EPHEMERAL" | "ALL_REQUIRED_ACCEPTED" | "PAUSED" | "CANCELLED" | "FINISHED" | "OPEN";
export interface GateView {
	code: GateCode; consumed: number | null; max: number; remaining: GateHold["remaining"]; runnable: GateHold["runnable"];
}
interface Automatic {
	assistants: string[]; credited: Set<string>; firstSeen: Map<string, number>; lastReservation: number;
	legacyFirstSeen?: Map<string, number>; // Only for replaying reservations written before the repair.
	scope?: Set<string>; hold?: GateHold; holds: number; holdCodes: Set<GateHold["code"]>;
}
const initial = "0".repeat(64);
const digest = ({ version, revision, prior, event }: Omit<Transition, "digest">) =>
	createHash("sha256").update(JSON.stringify([version, revision, prior, event])).digest("hex");
export interface ObjectiveState {
	graph?: Graph; automatic?: Automatic; regular?: number; openedAt?: number; user?: string; boundaryAt?: number;
}
export interface Journal extends ObjectiveState {
	revision: number; digest: string; corrupt?: true; version?: 1 | 2;
	objectives?: Record<string, ObjectiveState>; gateView?: GateView;
	diagnostic?: { entry: string; code: "UNSUPPORTED_VERSION" | "INVALID_RECORD" | "INVALID_TRANSITION"; message: string };
}
function refs(branch: Branch) {
	return (id: string) => branch.some(e => e.id === id && e.type === "message" && e.message.role === "user");
}
function validateEvidenceSource(event: Event, branch: Branch) {
	if (event.action !== "evidence" || !event.ref.startsWith("entry:")) return;
	const id = event.ref.slice(6);
	const e = branch.find(e => e.id === id);
	need(e?.type === "message" && e.message.role === "toolResult", "Evidence entry must be an exact tool result on this branch.");
	const m = e.message;
	if (event.status === "pass") {
		const details = m.details as { status?: unknown; exitCode?: unknown; error?: unknown; errorMessage?: unknown; timedOut?: unknown } | undefined;
		const rawStatus = details?.status;
		const status = typeof rawStatus === "string" ? rawStatus.toLowerCase() : undefined;
		const native = [SUBAGENT_TOOL_NAME, SUBAGENT_RESUME_TOOL_NAME, "subagent_wait"].includes(m.toolName);
		// Classify the immutable observed entry, not the current child/cache state.
		// Explicit statuses must positively identify a successful result; unknown statuses fail closed.
		const successful = native ? status === "completed" && details?.exitCode === 0 :
			rawStatus === undefined || ["completed", "pass", "passed", "ok", "success"].includes(status ?? "");
		need(m.toolName !== TASK_GRAPH_TOOL_NAME && !m.isError && successful && !details?.error && !details?.errorMessage && !details?.timedOut &&
			(details?.exitCode === undefined || details.exitCode === 0), "A failed, partial, pending or unclassified runtime result is not passing evidence.");
	}
}
export function eligibleAssistant(branch: Branch, mode: GateReserve["mode"], assistant: string): boolean {
	const last = latestAssistant(branch);
	if (last?.id !== assistant) return false;
	const calls = last.message.content.filter(c => c.type === "toolCall");
	if (mode === "natural") return last.message.stopReason === "stop" && calls.length === 0;
	if (!["stop", "toolUse"].includes(last.message.stopReason) || calls.length !== 1) return false;
	const call = calls[0];
	const args = call.arguments as { request?: { action?: unknown; outcome?: unknown }; outcome?: unknown } | undefined;
	const graphFinish = call.name === TASK_GRAPH_TOOL_NAME && args?.request?.action === "finish" && args.request.outcome === "SUCCESS";
	const teamFinish = call.name === "team_finish" && args?.outcome === "SUCCESS";
	if (!graphFinish && !teamFinish) return false;
	const tail = branch.slice(branch.findIndex(e => e.id === assistant) + 1).filter(e => e.type === "message");
	const m = tail[0]?.message;
	return tail.length === 1 && m?.role === "toolResult" && m.toolCallId === call.id && m.toolName === call.name &&
		m.isError && (m.details as { denied?: unknown } | undefined)?.denied === "open_work";
}
export function freshMilestones(g: Graph, a: Automatic, seen = a.firstSeen): string[] {
	return gateMilestones(g, a.scope ?? gateScope(g)).filter(key => !a.credited.has(key) && (seen.get(key) ?? 0) > a.lastReservation);
}
function remember(seen: Map<string, number>, observed: string[], revision: number) {
	const fresh = observed.filter(key => !seen.has(key));
	return fresh.length ? new Map([...seen, ...fresh.map(key => [key, revision] as const)]) : seen;
}
const criticalHolds = ["NO_PROGRESS", "CONTINUATION_LIMIT", "NO_RUNNABLE_WORK"] as const;
export function canRecordHold(a: Automatic, hold: GateHold): boolean {
	const reserved = criticalHolds.filter(code => !a.holdCodes.has(code));
	return !isDeepStrictEqual(a.hold, hold) && a.holds < MAX_HOLDS &&
		(a.holds < MAX_HOLDS - reserved.length || reserved.some(code => code === hold.code));
}
function apply(state: Journal, data: unknown, branch: Branch, before?: number): Journal {
	const version = data && typeof data === "object" && "version" in data ? data.version : undefined;
	need(version === 1 || version === 2, `Unsupported task journal version: ${typeof version === "number" ? version : "missing"}; supported: 1, 2. History retained; writes and acceptance disabled.`);
	need(!state.corrupt && Check(transitionSchema, data), "Invalid task journal record shape; history retained, acceptance disabled.");
	need(!(state.version === 2 && data.version === 1), "Task journal version downgrade is not supported.");
	const event = data.event;
	if (data.version === 1) {
		need(data.revision <= MAX_EVENTS + MAX_CONTINUATIONS + MAX_HOLDS &&
			!(event.action === "open" && event.user) && !(event.action === "owner" && (event.objective || event.operation === "select")),
			"Record uses unsupported version 1 features.");
	}
	need(data.revision === state.revision + 1 && data.prior === state.digest && data.digest === digest(data), "Broken task journal chain.");
	const relevant = branch.slice(0, before);
	if (event.action === "owner" && event.objective) {
		const target = state.objectives?.[event.objective];
		need(target?.graph, "Unknown objective ID.");
		if (target.graph.objective !== state.graph?.objective) {
			need(!state.graph || state.graph.paused || state.graph.cancelled || state.graph.finish,
				"Pause or finish the current objective before selecting another.");
			need(!state.graph?.overlay, "Disarm the current overlay before selecting another objective.");
		}
		state = { ...state, graph: target.graph, automatic: target.automatic, regular: target.regular, openedAt: target.openedAt, user: target.user, boundaryAt: target.boundaryAt };
	}
	if (event.action === "open") {
		need(!Object.hasOwn(state.objectives ?? {}, event.objective), "Objective ID already exists; use owner resume for continuation.");
		if (state.graph) {
			need(data.version === 2, "Version 1 supports only one objective.");
			need(state.graph.paused || state.graph.cancelled || state.graph.finish, "Pause or finish the current objective before opening independent work.");
			need(!state.graph.overlay, "Disarm the current overlay before opening independent work.");
			const index = relevant.findIndex(e => e.id === event.user && e.type === "message" && e.message.role === "user");
			need(index >= 0 && index > relevant.findIndex(e => e.type === "custom" && e.customType === JOURNAL &&
				(e.data as Transition | undefined)?.revision === (state.boundaryAt ?? state.openedAt)), "A new independent objective requires a newer user request; continuing work uses owner resume.");
			need(!Object.values(state.objectives ?? {}).some(s => s.user === event.user), "User request already belongs to an objective; use owner resume.");
		}
		if (event.user) need(refs(relevant)(event.user), "Objective must reference an observed user entry.");
		state = { ...state, graph: undefined, automatic: undefined, regular: 0, openedAt: data.revision, user: event.user, boundaryAt: undefined };
	}
	if (event.action === "owner" && event.operation === "select") {
		need(event.objective && !event.id && !event.parent && !event.attempt, "Select an explicit objective without task selectors.");
		return saveObjective({ ...state, revision: data.revision, digest: data.digest, version: data.version });
	}
	return saveObjective(applyEvent(state, data, branch, before));
}
function saveObjective(state: Journal): Journal {
	if (!state.graph) return state;
	const { graph, automatic, regular, openedAt, user, boundaryAt } = state;
	return { ...state, objectives: { ...state.objectives, [graph.objective]: { graph, automatic, regular, openedAt, user, boundaryAt } } };
}
function applyEvent(state: Journal, data: Transition, branch: Branch, before?: number): Journal {
	const event = data.event;
	if ("expectedRevision" in event) need(event.expectedRevision === state.revision, "Stale objective revision; refresh status.");
	const next = { ...state, revision: data.revision, digest: data.digest, version: data.version };
	const a = state.automatic, g = state.graph;
	if (event.action === "gate_reserve" || event.action === "gate_hold") {
		need(g?.origin && a && !g.cancelled && !g.paused && !g.finish && isDeepStrictEqual(event.origin, g.origin), "Invalid gate origin or objective state.");
		const frontier = gateFrontier(g);
		if (event.action === "gate_hold") {
			need(event.consumed === a.assistants.length && canRecordHold(a, event) && isDeepStrictEqual(event.remaining, frontier.remaining) &&
				isDeepStrictEqual(event.runnable, frontier.runnable), "Invalid, duplicate or exhausted gate hold.");
			return { ...next, automatic: { ...a, hold: event, holds: a.holds + 1, holdCodes: new Set([...a.holdCodes, event.code]) } };
		}
		// Old reservations keep their exact historical validation and spent ordinals.
		// Appending or continuing past the first repaired reservation cannot use the old rule.
		const seen = event.creditPolicy === "first_observation" ? a.firstSeen : before !== undefined ? a.legacyFirstSeen : undefined;
		need(seen, "Invalid gate reservation credit policy.");
		const credited = freshMilestones(g, a, seen);
		need(event.ordinal === a.assistants.length + 1 && event.ordinal <= MAX_CONTINUATIONS && !a.assistants.includes(event.assistant) &&
			eligibleAssistant(branch.slice(0, before), event.mode, event.assistant), "Invalid or repeated gate boundary.");
		need(frontier.runnable.length && !frontier.unresolved.length && !frontier.pendingChecks && !g.overlay &&
			!g.tasks.some(t => t.blocker?.kind === "user_input" || t.blocker?.kind === "authority") &&
			isDeepStrictEqual(event.credited, credited) && (event.ordinal === 1 || credited.length), "Gate reservation lacks runnable work or new verified progress.");
		return { ...next, automatic: { ...a, assistants: [...a.assistants, event.assistant], hold: undefined,
			lastReservation: data.revision, scope: a.scope ?? gateScope(g), credited: new Set([...a.credited, ...credited]),
			legacyFirstSeen: event.creditPolicy ? undefined : a.legacyFirstSeen } };
	}
	const regular = (state.regular ?? 0) + 1;
	need(regular <= MAX_EVENTS, "Task journal work limit reached.");
	need(event.action !== "correction" || !g?.origin, "Legacy correction is not available for this objective.");
	const relevant = (event.action === "evidence" || "blocker" in event) ? branch.slice(0, before) : branch;
	validateEvidenceSource(event, relevant);
	const graph = reduce(g, event, refs(relevant));
	let automatic = a;
	if (event.action === "open" && graph.origin) automatic = { assistants: [], credited: new Set(), firstSeen: new Map(),
		legacyFirstSeen: new Map(), lastReservation: 0, holds: 0, holdCodes: new Set() };
	if (a) {
		const observed = observedMilestones(graph, event);
		if (observed.length) {
			const legacy = a.legacyFirstSeen;
			const eligible = legacy ? gateMilestones(graph, a.scope ?? gateScope(graph)) : [];
			automatic = { ...a, firstSeen: remember(a.firstSeen, observed, data.revision),
				legacyFirstSeen: legacy && remember(legacy, observed.filter(key => eligible.includes(key)), data.revision) };
		}
	}
	return { ...next, regular, graph, automatic,
		boundaryAt: event.action === "finish" || event.action === "owner" && (event.operation === "pause" || event.operation === "cancel") ? data.revision : state.boundaryAt };
}
/** Use the raw branch, not the context projection (which drops pre-compaction entries). */
export function readJournal(branch: Branch): Journal {
	let state: Journal = { revision: 0, digest: initial };
	for (const [index, e] of branch.entries()) {
		if (e.type !== "custom" || e.customType !== JOURNAL) continue;
		try { state = apply(state, e.data, branch, index); }
		catch (error) {
			const version = e.data && typeof e.data === "object" && "version" in e.data ? e.data.version : undefined;
			return { revision: state.revision, digest: state.digest, corrupt: true, diagnostic: {
				entry: e.id, code: version !== 1 && version !== 2 ? "UNSUPPORTED_VERSION" : Check(transitionSchema, e.data) ? "INVALID_TRANSITION" : "INVALID_RECORD",
				message: error instanceof Error ? error.message : "Task journal replay failed; history retained.",
			} };
		}
	}
	return state;
}
export function prepare(state: Journal, event: Event, branch: Branch) {
	need(!state.corrupt, "Task journal is invalid on this branch; acceptance disabled.");
	const payload = { version: 2 as const, revision: state.revision + 1, prior: state.digest, event };
	// Detach from caller data and validate the actual JSON round-trip before publication.
	const record = JSON.parse(JSON.stringify({ ...payload, digest: digest(payload) })) as Transition;
	const next = apply(state, record, branch);
	return { record, next };
}
export function latestAssistant(branch: Branch) {
	for (let i = branch.length - 1; i >= 0; i--) {
		const e = branch[i];
		if (e.type === "custom_message") return undefined;
		if (e.type === "branch_summary" || e.type === "compaction") return undefined;
		if (e.type !== "message" || e.message.role === "toolResult" || e.message.role === "system") continue;
		if (e.message.role === "assistant") return { id: e.id, message: e.message };
		return undefined;
	}
	return undefined;
}
