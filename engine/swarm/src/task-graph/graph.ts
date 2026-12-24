import { MAX_DISPATCHES, MAX_TASKS, type Blocker, type Event, type Evidence, type Packet, type Origin, type GateHold, type Settlement, type SlotBinding } from "./schema.ts";

type Action<A extends Event["action"]> = Extract<Event, { action: A }>;
interface Attempt {
	id: string; owner: string; role: string; taskRevision: number;
	binding?: { dispatch: number; index: number }; withdrawn?: string;
}
export interface Task extends Packet {
	parent?: string; dependencies: string[]; required: boolean; reason?: string; revision: number;
	artifact?: string; attempts: Attempt[]; evidence: Evidence[]; acceptance?: { revision: number; artifact: string; evidence: string[] };
	state?: "BLOCKED" | "FAILED"; blocker?: Blocker;
	swarm?: Action<"enqueue"> & { hold?: string; envelope?: Action<"enqueue">["budget"]; spend?: { toolCalls: number; elapsedMs: number; tokens: number; contextPercent: number; resultBytes: number; retries: number; stagnationCalls: number }; receipts?: string[]; unknownBudget?: boolean; exhausted?: boolean; adjustments?: { metric: string; value: number; reason: string; evidence: string[] }[] };
}
export interface Dispatch extends Omit<Action<"dispatch">, "action"> {
	result?: SlotBinding[]; settlement?: (Settlement | null)[];
}
export interface Graph {
	objective: string; root: string; tasks: Task[]; dispatches: Dispatch[]; paused: boolean; cancelled: boolean;
	finish?: Action<"finish">; corrected: boolean; nativeCoverage: boolean; origin?: Origin;
	overlay?: { id: string; attempt: string };
	swarm?: { enabled: boolean; width: number };
}
export type TaskState = "PENDING" | "READY" | "RUNNING" | "VERIFYING" | "COMPLETED" | "BLOCKED" | "FAILED" | "CANCELLED";
export const need: (ok: unknown, reason: string) => asserts ok = (ok, reason) => { if (!ok) throw new Error(reason); };
const unique = (ids: string[]) => new Set(ids).size === ids.length;
export function taskById(g: Graph, id: string): Task {
	const t = g.tasks.find(t => t.id === id);
	need(t, "Unknown task ID.");
	return t;
}
const children = (g: Graph, id: string) => g.tasks.filter(t => t.parent === id);
export function mandatory(g: Graph): Set<string> {
	const required = new Set<string>();
	function add(id: string) {
		if (required.has(id)) return;
		required.add(id);
		const t = taskById(g, id);
		if (t.parent) add(t.parent);
		for (const d of t.dependencies) add(d);
	}
	for (const t of g.tasks) if (t.required) add(t.id);
	return required;
}
function validateGraph(g: Graph) {
	const visited = new Set<string>(), stack = new Set<string>();
	function visit(t: Task) {
		need(!stack.has(t.id), "Hierarchy/dependency cycle.");
		if (visited.has(t.id)) return;
		stack.add(t.id);
		for (const d of t.dependencies) visit(taskById(g, d));
		for (const child of children(g, t.id)) visit(child);
		stack.delete(t.id);
		visited.add(t.id);
	}
	for (const t of g.tasks) visit(t); // Also catches cycles disconnected from the root.
	const rooted = new Set<string>();
	function descend(id: string) { rooted.add(id); for (const c of children(g, id)) descend(c.id); }
	descend(g.root);
	need(rooted.size === g.tasks.length, "Orphan task.");
}
function validatePacket(t: Packet) {
	need(unique(t.criteria.map(x => x.id)) && unique(t.outputs.map(x => x.id)), "Duplicate criterion or result ID.");
}
function invalidate(g: Graph, ids: string[]) {
	const seen = new Set<string>();
	while (ids.length) {
		const id = ids.pop()!;
		if (seen.has(id)) continue;
		seen.add(id);
		const t = taskById(g, id);
		delete t.acceptance;
		if (t.parent) ids.push(t.parent);
		for (const dependent of g.tasks) if (dependent.dependencies.includes(id)) ids.push(dependent.id);
	}
}
export function dispatchSettled(d: Dispatch): boolean {
	return !!d.result && d.result.every(((b, i) => b.notStarted || !!d.settlement?.[i]));
}
const attemptWaiting = (g: Graph, a: Attempt) => {
	if (a.withdrawn) return false;
	if (!a.binding) return true;
	const d = g.dispatches[a.binding.dispatch - 1];
	return !d.result?.[a.binding.index]?.notStarted && !d.settlement?.[a.binding.index];
};
export function requiredPrerequisiteIds(t: Task, g: Graph, required = mandatory(g)) {
	return [...t.dependencies, ...children(g, t.id).filter(c => required.has(c.id)).map(c => c.id)];
}
function prerequisites(t: Task, g: Graph, required: Set<string>) {
	return requiredPrerequisiteIds(t, g, required).filter(id => !taskById(g, id).acceptance);
}
function eligibleOverlayAttempt(g: Graph, t: Task, id: string) {
	return !t.acceptance && !t.state && !prerequisites(t, g, mandatory(g)).length &&
		t.attempts.find(a => a.id === id && !a.withdrawn && !a.binding && a.taskRevision === t.revision);
}
function evidenceFor(t: Task, kind: Evidence["kind"], target: string) {
	return t.evidence.findLast(e => e.taskRevision === t.revision && e.artifact === t.artifact && e.kind === kind && e.target === target);
}
export function missingProof(t: Task): string[] {
	return ([ ["criterion", t.criteria], ["result", t.outputs] ] as const).flatMap(([kind, items]) =>
		items.flatMap(item => evidenceFor(t, kind, item.id)?.status === "pass" ? [] : [`${kind}:${item.id}`]));
}
const evidenceTargets = (t: Task) => [...t.criteria.map(x => evidenceFor(t, "criterion", x.id)), ...t.outputs.map(x => evidenceFor(t, "result", x.id))];
export const hasPendingChecks = (g: Graph) => g.tasks.some(t => evidenceTargets(t).some(x => x?.status === "pending"));
export const waitingAssignments = (g: Graph, t: Task) => t.attempts.filter(a => attemptWaiting(g, a));
/** A native failure is evidence of execution failure, never proof of delivery. */
export function failedExecution(g: Graph, t: Task): number | undefined {
	if (t.swarm && !t.swarm.hold && t.swarm.taskRevision === t.revision && !t.attempts.some(a => a.id === t.swarm!.attempt)) return;
	const a = t.attempts.findLast(a => !a.withdrawn);
	if (!a?.binding) return;
	const d = g.dispatches[a.binding.dispatch - 1];
	const outcome = d?.settlement?.[a.binding.index]?.outcome;
	return d?.result?.[a.binding.index]?.notStarted || outcome && outcome !== "completed" ? a.binding.dispatch : undefined;
}
/** A bound execution must have completed before its packet can be accepted. */
export function requireCompletedExecution(g: Graph, t: Task) {
	const a = t.attempts.findLast(a => !a.withdrawn);
	if (!a) return;
	need(a.binding, "Assigned execution has not completed.");
	const d = g.dispatches[a.binding.dispatch - 1];
	need(d?.settlement?.[a.binding.index]?.outcome === "completed", "Assigned execution has no successful native settlement. Inspect its receipt before review or acceptance.");
}
export function taskState(g: Graph, t: Task, required = mandatory(g)): TaskState {
	if (t.acceptance) return "COMPLETED";
	if (g.cancelled) return "CANCELLED";
	if (t.state) return t.state;
	if (waitingAssignments(g, t).length) return "RUNNING";
	if (prerequisites(t, g, required).length) return "PENDING";
	if (failedExecution(g, t)) return "FAILED";
	if (t.artifact || t.attempts.some(a => a.binding)) return "VERIFYING";
	return "READY";
}
export function gateSummary(g: Graph) {
	const req = mandatory(g);
	const unresolved = g.dispatches.flatMap((d, i) => dispatchSettled(d) ? [] : [i + 1]);
	const open = g.tasks.filter(t => req.has(t.id) && !t.acceptance).map(t => ({ id: t.id, state: taskState(g, t, req),
		waitingFor: prerequisites(t, g, req).slice(0, 4), missing: missingProof(t).slice(0, 4),
		...(t.blocker ? { blocker: t.blocker.kind } : failedExecution(g, t) ? { blocker: "execution" } : {}),
	}));
	const ready = g.tasks.filter(t => req.has(t.id) && taskState(g, t, req) === "READY").map(t => t.id);
	return { open: open.slice(0, 8), openMore: Math.max(0, open.length - 8), ready: ready.slice(0, 8),
		unresolved: unresolved.slice(0, 8), unresolvedMore: Math.max(0, unresolved.length - 8), pendingChecks: hasPendingChecks(g),
		complete: !open.length && !unresolved.length && !hasPendingChecks(g) };
}
export function gateFrontier(g: Graph) {
	const required = mandatory(g);
	const tasks = g.tasks.filter(t => required.has(t.id) && !t.acceptance);
	const runnable: GateHold["runnable"] = [];
	for (const t of tasks) {
		if (t.state || failedExecution(g, t) || prerequisites(t, g, required).length) continue;
		if (t.attempts.some(a => !a.withdrawn && !a.binding && a.taskRevision === t.revision)) runnable.push({ id: t.id, kind: "PLANNED" });
		else if (t.artifact || t.attempts.some(a => a.binding)) runnable.push({ id: t.id, kind: "VERIFYING" });
		else if (!waitingAssignments(g, t).length) runnable.push({ id: t.id, kind: "READY" });
	}
	return { remaining: tasks.map(t => t.id), runnable,
		unresolved: g.dispatches.flatMap((d, i) => dispatchSettled(d) ? [] : [i + 1]), pendingChecks: hasPendingChecks(g) };
}
const acceptKey = (t: Task) => `accept:${t.id}`;
const proofKey = (task: string, kind: Evidence["kind"], id: string) => `proof:${task}:${kind}:${id}`;
const settlementKey = (proof: Settlement | null | undefined) => proof?.outcome === "completed" ? `settle:${proof.receipt}:${proof.generation}` : undefined;

// Called only after the reducer validates the event. Observation time must not
// depend on blockers, required closure, artifact names or the frozen spend scope.
export function observedMilestones(g: Graph, event: Event): string[] {
	if (event.action === "evidence" && event.status === "pass") return [proofKey(event.id, event.kind, event.target)];
	if (event.action === "accept") return [`accept:${event.id}`];
	if (event.action === "settle" && g.dispatches[event.dispatch - 1]?.session === g.origin?.session)
		return event.slots.flatMap(proof => settlementKey(proof) ?? []);
	return [];
}
export function gateScope(g: Graph): Set<string> {
	const required = mandatory(g);
	return new Set(g.tasks.filter(t => required.has(t.id)).flatMap(t => [acceptKey(t),
		...t.criteria.map(x => proofKey(t.id, "criterion", x.id)), ...t.outputs.map(x => proofKey(t.id, "result", x.id))]));
}
export function gateMilestones(g: Graph, scope: ReadonlySet<string>) {
	const required = mandatory(g), keys = new Set<string>();
	for (const t of g.tasks) {
		if (!required.has(t.id) || !scope.has(acceptKey(t)) || t.state) continue;
		if (t.acceptance) keys.add(acceptKey(t));
		for (const proof of evidenceTargets(t)) if (proof?.status === "pass") {
			const key = proofKey(t.id, proof.kind, proof.target);
			if (scope.has(key)) keys.add(key);
		}
		for (const a of t.attempts) if (a.binding && a.taskRevision === t.revision && !a.withdrawn) {
			const d = g.dispatches[a.binding.dispatch - 1], key = settlementKey(d.settlement?.[a.binding.index]);
			if (d.session === g.origin?.session && key) keys.add(key);
		}
	}
	return [...keys].sort();
}
export function validateBlocker(g: Graph, blocker: Blocker, userRef: (ref: string) => boolean) {
	const d = g.dispatches.find((_, i) => blocker.ref === `dispatch:${i + 1}`);
	const observed = blocker.kind === "user_input" || blocker.kind === "authority" ? userRef(blocker.ref) : blocker.kind === "execution" ? !!d && (!dispatchSettled(d) || g.tasks.some(t => !t.acceptance && failedExecution(g, t) === Number(blocker.ref.slice(9)))) :
		g.tasks.some(t => evidenceTargets(t).some(e => e && e.status !== "pass" && blocker.ref === `${t.id}:${e.evidence}`));
	need(observed, "Blocker must cite an observed branch user entry, unresolved or currently failed dispatch:N, or current failed/pending task:evidence.");
}

/** Pure semantic reducer; both append and replay run exactly this validation. */
export function reduce(previous: Graph | undefined, event: Event, userRef: (ref: string) => boolean): Graph {
	if (event.action === "open") {
		need(!previous, "Open independent objectives through the session journal, not by replacing a graph.");
		need(!event.origin || event.nativeCoverage, "Automatic continuation requires native accounting.");
		validatePacket(event.packet);
		return { objective: event.objective, root: event.packet.id, tasks: [{ ...event.packet, revision: 1,
			dependencies: [], required: true, attempts: [], evidence: [] }], dispatches: [], paused: false, cancelled: false, corrected: false,
			nativeCoverage: event.nativeCoverage === true, origin: event.origin };
	}
	need(previous, "No task objective on this branch.");
	const g = structuredClone(previous);
	if ("objective" in event && event.objective) need(event.objective === g.objective, "Wrong objective.");
	if (event.action === "owner") {
		need(!g.cancelled && g.finish?.outcome !== "SUCCESS", "Objective is closed.");
		need(event.operation === "overlay" || !event.attempt, "Unexpected overlay attempt selector.");
		switch (event.operation) {
			case "select": throw new Error("Objective selection requires the session journal.");
			case "pause": need(!g.paused && !g.finish && !event.id && !event.parent, "Objective is not running."); g.paused = true; break;
			case "resume": need((g.paused || g.finish) && !event.id && !event.parent, "Objective is not paused or provisionally finished.");
				g.paused = false; delete g.finish; break;
			case "cancel": need(!event.id && !event.parent, "Invalid cancellation target."); g.cancelled = true; delete g.finish; delete g.overlay; break;
			case "overlay": {
				need(g.nativeCoverage && !g.paused && !g.finish && event.id && event.attempt && !event.parent, "Arm an explicit attempt on an open, tracked objective.");
				const t = taskById(g, event.id);
				need(eligibleOverlayAttempt(g, t, event.attempt), "Overlay pairing requires a current unused attempt on a runnable task.");
				g.overlay = { id: t.id, attempt: event.attempt };
				break;
			}
			case "overlay-clear": need(g.overlay && !event.id && !event.parent, "No overlay pairing to clear."); delete g.overlay; break;
			case "reparent": {
				need(!g.finish && event.id && event.parent && event.id !== g.root, "Reparent requires an open non-root task and a parent.");
				const t = taskById(g, event.id);
				need(t.parent && t.parent !== event.parent, "Parent did not change.");
				const old = t.parent;
				t.parent = taskById(g, event.parent).id;
				t.revision += 1;
				validateGraph(g);
				invalidate(g, [t.id, old]);
				break;
			}
		}
		return g;
	}
	if (event.action === "native_result" || event.action === "settle") {
		const d = g.dispatches[event.dispatch - 1];
		need(d && d.slots.length === event.slots.length, "Execution slots do not match dispatch.");
		if (event.action === "native_result") {
			need(!d.result, "Native result already bound.");
			const receipts = event.slots.flatMap(b => b.receipt ? [b.receipt] : []);
			need(unique(receipts) && !g.dispatches.some(other => other.result?.some(b => b.receipt && receipts.includes(b.receipt))), "Receipt already bound.");
			need(event.slots.every(s => !s.notStarted || (!s.receipt && !s.child)), "Inconsistent native no-start observation.");
			d.result = event.slots;
		} else {
			need(d.result && !d.settlement && !dispatchSettled(d), "Dispatch has no unresolved native result.");
			need(event.slots.every((s, i) => s ? d.result?.[i]?.receipt === s.receipt : d.result?.[i]?.notStarted), "Receipt does not bind this dispatch slot.");
			d.settlement = event.slots;
		}
		return g;
	}
	need(!g.cancelled && !g.finish && !g.paused, "Objective is closed or paused; inspect status or use native /tasks controls.");
		switch (event.action) {
		case "enqueue": {
			const t = taskById(g, event.id);
			need(g.nativeCoverage && g.origin && !g.overlay, "Swarm requires a tracked objective without overlay pairing.");
			need(!t.acceptance && !t.state && t.revision === event.taskRevision && event.annotation.id === t.id, "Queue requires a current unfinished packet and matching annotations.");
			need(!waitingAssignments(g, t).length, "An assigned or uncertain execution cannot be queued again.");
			const previousAttempt = t.attempts.find(a => a.id === t.swarm?.attempt);
			const previousBinding = previousAttempt?.binding;
			const previousDispatch = previousBinding && g.dispatches[previousBinding.dispatch - 1];
			for (const priorAttempt of t.attempts) {
				if (!priorAttempt.binding) continue;
				const priorDispatch = g.dispatches[priorAttempt.binding.dispatch - 1];
				const priorReceipt = priorDispatch?.settlement?.[priorAttempt.binding.index]?.receipt;
				const outcome = priorDispatch?.settlement?.[priorAttempt.binding.index]?.outcome;
				need(!priorReceipt || outcome === "not_started" || t.swarm?.receipts?.includes(priorReceipt), "Prior settled attempt has no durable budget charge; inspect its trusted ledger before retrying.");
			}
			need(!t.swarm || !!t.swarm.hold || (previousDispatch && dispatchSettled(previousDispatch)),
				"Task already queued; settle its exact execution before an explicit causal handoff.");
			need(!t.attempts.some(a => a.id === event.attempt), "Use a fresh attempt ID after explicit recovery.");
			need(!g.tasks.some(other => other.id !== t.id && (other.swarm?.owner === event.owner || other.attempts.some(a => a.owner === event.owner))), "Swarm ownership must identify one task, never several independent tasks.");
			const prior = t.swarm;
			const envelope = prior?.envelope ?? event.taskEnvelope ?? event.budget;
			const spend = prior?.spend ?? { toolCalls: 0, elapsedMs: 0, tokens: 0, contextPercent: 0, resultBytes: 0, retries: 0, stagnationCalls: 0 };
			need(!prior || (prior.budget.mode ?? "explicit") === (event.budget.mode ?? "explicit"), "Budget mode cannot change across fresh attempts.");
			need(!event.taskEnvelope || !prior?.envelope || JSON.stringify(event.taskEnvelope) === JSON.stringify(prior.envelope), "Task authorized budget ceiling is immutable.");
			need((!prior?.unknownBudget || prior.budget.mode === "time-first") && !prior?.exhausted,
				"Task budget is unknown or exhausted; inspect evidence and do not retry beyond the authorized ceiling.");
			if (prior && Object.values(prior.spend ?? {}).some(value => value > 0))
				need(event.review.trim().length >= 40, "Fresh attempt after prior spend requires a specific causal handoff review.");
			const additiveMetrics = event.budget.mode === "time-first" ? ["elapsedMs"] as const :
				["toolCalls", "elapsedMs", "tokens", "resultBytes", "retries", "stagnationCalls"] as const;
			for (const key of additiveMetrics)
				need(spend[key] < envelope[key].hard && event.budget[key].hard <= envelope[key].hard - spend[key], `Fresh attempt exceeds remaining cumulative ${key} ceiling.`);
			need(event.budget.contextPercent.hard <= envelope.contextPercent.hard, "Fresh attempt exceeds authorized peak context ceiling.");
			const allocation = structuredClone(event.budget);
			for (const adjustment of prior?.adjustments ?? []) {
				const metric = adjustment.metric as keyof typeof spend;
				const limit = metric === "contextPercent" ? envelope.contextPercent.hard : envelope[metric].hard - (spend[metric] ?? 0);
				const hard = Math.min(adjustment.value, limit), threshold = allocation[metric];
				threshold.hard = hard;
				threshold.warning = Math.min(threshold.warning, hard);
				threshold.recommended = Math.min(threshold.recommended, threshold.warning);
			}
			t.swarm = { ...event, budget: allocation, envelope, spend, receipts: prior?.receipts ?? [],
			...(prior?.unknownBudget ? { unknownBudget: true } : {}), adjustments: prior?.adjustments ?? [] };
			break;
		}
		case "budget_charge": {
			const t = taskById(g, event.id), q = t.swarm, a = t.attempts.find(a => a.id === event.attempt);
			need(q && a?.binding && q.attempt === event.attempt, "Budget charge must bind a queued task attempt.");
			const d = g.dispatches[a.binding.dispatch - 1], settlement = d?.settlement?.[a.binding.index];
			need(settlement?.receipt === event.receipt && !!settlement && !q.receipts?.includes(event.receipt), "Budget charge must bind a unique settled receipt.");
			q.receipts ??= []; q.receipts.push(event.receipt);
			if (!event.known) q.unknownBudget = true;
			q.spend ??= { toolCalls: 0, elapsedMs: 0, tokens: 0, contextPercent: 0, resultBytes: 0, retries: 0, stagnationCalls: 0 };
			for (const key of Object.keys(event.spend) as (keyof typeof event.spend)[]) {
				q.spend[key] = key === "contextPercent" ? Math.max(q.spend[key], event.spend[key]) : q.spend[key] + event.spend[key];
				if (key !== "contextPercent" && (q.budget.mode !== "time-first" || key === "elapsedMs") && q.spend[key] >= q.envelope![key].hard) q.exhausted = true;
			}
			break;
		}
		case "budget_adjust": {
			const t = taskById(g, event.id), q = t.swarm;
			need(q && t.revision === event.taskRevision && !waitingAssignments(g, t).length &&
				(!q.unknownBudget || q.budget.mode === "time-first" && event.metric === "elapsedMs") && !q.exhausted,
				"Budget correction requires settled known spend and current task revision.");
			need(q.budget.mode !== "time-first" || event.metric === "elapsedMs", "Time-first budgets adjust elapsed time only.");
			const ceiling = event.metric === "contextPercent" ? q.envelope!.contextPercent.hard : q.envelope![event.metric].hard - (q.spend?.[event.metric] ?? 0);
			need(event.value > 0 && event.value <= ceiling, "Budget adjustment exceeds the authorized remaining ceiling.");
			q.adjustments ??= []; q.adjustments.push({ metric: event.metric, value: event.value, reason: event.reason, evidence: event.evidence });
			const threshold = q.budget[event.metric];
			threshold.hard = event.value;
			threshold.warning = Math.min(threshold.warning, event.value);
			threshold.recommended = Math.min(threshold.recommended, threshold.warning);
			break;
		}
		case "schedule":
			need(g.nativeCoverage && g.origin && !g.overlay, "Scheduling requires a tracked objective without overlay pairing.");
			g.swarm = { enabled: event.enabled, width: event.width }; break;
		case "swarm_hold": {
			const q = taskById(g, event.id).swarm;
			need(q && q.attempt === event.attempt, "Queue entry changed before hold.");
			q.hold = event.reason; break;
		}
		case "create": {
			const p = event.packet;
			need(g.tasks.length < MAX_TASKS && !g.tasks.some(t => t.id === p.id), "Duplicate task ID or graph bound reached.");
			validatePacket(p);
			need(unique(p.dependencies), "Duplicate dependency.");
			g.tasks.push({ ...p, revision: 1, attempts: [], evidence: [] });
			validateGraph(g);
			break;
		}
		case "update": {
			const t = taskById(g, event.id);
			const { title, artifact, addCriteria, addDependencies, makeRequired, state, blocker } = event;
			need(!state ? !blocker : state === "clear" ? !blocker && !!t.state : !!blocker, "Invalid blocker/state change.");
			if (blocker) validateBlocker(g, blocker, userRef);
			need(!addDependencies || (t.dependencies.length + addDependencies.length <= 8 && unique([...t.dependencies, ...addDependencies])), "Duplicate dependency or bound reached.");
			need(!addCriteria || (t.criteria.length + addCriteria.length <= 6 && unique([...t.criteria, ...addCriteria].map(c => c.id))), "Duplicate criterion or bound reached.");
			need(!makeRequired || !t.required, "Already required.");
			const changedSpec = !!(addCriteria || addDependencies || makeRequired || (artifact && artifact !== t.artifact));
			need(changedSpec || (title && title !== t.title) || state, "No task change.");
			if (title) t.title = title;
			if (artifact) t.artifact = artifact;
			if (addCriteria) t.criteria.push(...addCriteria);
			if (addDependencies) t.dependencies.push(...addDependencies);
			if (makeRequired) t.required = true;
			if (state === "clear") { delete t.state; delete t.blocker; }
			else if (state) { t.state = state; t.blocker = blocker; }
			validateGraph(g);
			if (changedSpec) t.revision += 1;
			if (changedSpec || blocker) invalidate(g, [t.id]);
			break;
		}
		case "attempt": {
			const t = taskById(g, event.id);
			need(!t.acceptance && !t.state && !prerequisites(t, g, mandatory(g)).length, "Task is not runnable.");
			need(t.attempts.length < 6 && !t.attempts.some(a => a.id === event.attempt || (!a.withdrawn && !a.binding && a.owner === event.owner && a.role === event.role)), "Duplicate attempt or attempt bound reached.");
			t.attempts.push({ id: event.attempt, owner: event.owner, role: event.role, taskRevision: t.revision });
			break;
		}
		case "withdraw": {
			const a = taskById(g, event.id).attempts.find(a => a.id === event.attempt);
			need(a && !a.binding && !a.withdrawn, "Only an unused plan can be withdrawn.");
			a.withdrawn = event.reason;
			break;
		}
		case "dispatch": {
			need(g.nativeCoverage === !!event.source && (!event.source || event.slots.length === 1), "Invalid native dispatch provenance.");
			need(event.source !== "overlay" || event.kind === "resume", "Overlay only observes native resume.");
			need(event.source !== "model" || (event.assistant && event.toolCall), "Missing model dispatch identity.");
			need(event.kind === "launch" || !event.batch, "Resume may not carry a launch batch.");
			need(g.dispatches.reduce((sum, d) => sum + d.slots.length, event.slots.length) <= MAX_DISPATCHES && !g.dispatches.some(d => d.assistant === event.assistant && d.call === event.call), "Duplicate dispatch or execution bound reached.");
			const { action: _, ...d } = event;
			g.dispatches.push(d);
			if (d.source === "overlay" && g.overlay) {
				const t = taskById(g, g.overlay.id);
				const a = eligibleOverlayAttempt(g, t, g.overlay.attempt);
				need(a && a.owner === d.slots[0].owner && a.role === d.slots[0].role, "Overlay resume does not match the armed attempt; clear or re-arm it explicitly.");
				a.binding = { dispatch: g.dispatches.length, index: 0 };
				delete g.overlay;
			} else if (!d.source || d.source === "model" || d.source === "swarm") {
				d.slots.forEach((s, index) => {
					for (const t of g.tasks) {
						if (t.state || prerequisites(t, g, mandatory(g)).length) continue;
						const a = t.attempts.find(a => a.owner === s.owner && a.role === s.role && !a.binding && !a.withdrawn && a.taskRevision === t.revision &&
							!(g.overlay?.id === t.id && g.overlay.attempt === a.id));
						if (d.source === "swarm" && a) need(t.swarm?.attempt === a.id && !t.swarm.hold, "Swarm dispatch does not match queued attempt.");
						if (a) a.binding = { dispatch: g.dispatches.length, index };
					}
				});
			}
			break;
		}
		case "evidence": {
			const t = taskById(g, event.id);
			need(t.revision === event.taskRevision && t.artifact === event.artifact && !t.acceptance, "Evidence does not match the current unaccepted task/artifact revision.");
			const items = event.kind === "criterion" ? t.criteria : t.outputs;
			need(items.some(x => x.id === event.target), "Unknown evidence target.");
			need(t.evidence.length < 30 && !t.evidence.some(e => e.evidence === event.evidence ||
				(e.taskRevision === t.revision && e.kind === event.kind && e.target === event.target && e.ref === event.ref)), "Duplicate evidence ID/reference or evidence bound reached.");
			const prior = evidenceFor(t, event.kind, event.target);
			need(prior ? (prior.status !== "pass" && prior.evidence === event.supersedes && event.reason && prior.ref !== event.ref) : (!event.supersedes && !event.reason), "Replacement requires a distinct observation, prior pending/failed ID and reason.");
			const { action: _, objective: _o, expectedRevision: _r, id: _i, ...proof } = event;
			t.evidence.push(proof);
			break;
		}
		case "accept": {
			const t = taskById(g, event.id);
			requireCompletedExecution(g, t);
			need(!t.acceptance && !t.state && t.revision === event.taskRevision && t.artifact === event.artifact, "Task is blocked, already accepted, or revision does not match.");
			need(!prerequisites(t, g, mandatory(g)).length && !waitingAssignments(g, t).length, "Dependencies, children or assignments remain open.");
			const proof = evidenceTargets(t);
			need(unique(event.evidence) && proof.length === event.evidence.length && proof.every(e => e?.status === "pass" && event.evidence.includes(e.evidence)), "Require exactly the current passing evidence for every criterion and result.");
			t.acceptance = { revision: event.taskRevision, artifact: event.artifact, evidence: event.evidence };
			break;
		}
		case "finish": {
			const summary = gateSummary(g);
			if (event.outcome === "SUCCESS") need(summary.complete && !event.blocker, "Mandatory acceptance, checks, or executions remain open.");
			else {
				need(!summary.complete && event.blocker, "Non-success requires unresolved work and a typed blocker.");
				validateBlocker(g, event.blocker, userRef);
				if (event.outcome === "PARTIAL") need(g.tasks.some(t => t.acceptance), "PARTIAL requires at least one accepted deliverable.");
			}
			g.finish = event;
			break;
		}
		case "correction":
			need(!g.corrected, "Correction budget exhausted."); g.corrected = true; break;
	}
	if (event.action === "create" || event.action === "update") {
		const before = mandatory(previous);
		invalidate(g, g.tasks.filter(t => t.parent && !before.has(t.id) && mandatory(g).has(t.id)).map(t => t.parent!));
	}
	return g;
}
