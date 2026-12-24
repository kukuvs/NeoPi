import { dispatchSettled, mandatory, taskState, type Graph, type Task } from "./graph.ts";
import type { Event, SwarmQueue } from "./schema.ts";
import { capacityRecovery, classifyLaunchFailure } from "./recovery-policy.ts";

export interface SwarmStatus {
	ready: number;
	active: number;
	available: number;
	waiting: number;
	held: number;
	scheduled: number;
}

const canonical = (path: string, cwd: string) => {
	const absolute = /^[a-zA-Z]:[\\/]|^\\\\/.test(path) ? path : `${cwd.replace(/[\\/]$/, "")}/${path}`;
	const parts: string[] = [];
	for (const part of absolute.replace(/\\/g, "/").split("/")) {
		if (!part || part === ".") continue;
		if (part === "..") parts.pop();
		else parts.push(part.toLowerCase());
	}
	return parts.join("/");
};
const overlaps = (a: string, b: string) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
function conflicts(a: SwarmQueue, b: SwarmQueue, cwd: string): boolean {
	const left = a.annotation.ownership?.map(x => ({ path: canonical(x.path, a.cwd ?? cwd), write: x.access === "write" })) ?? [];
	const right = b.annotation.ownership?.map(x => ({ path: canonical(x.path, b.cwd ?? cwd), write: x.access === "write" })) ?? [];
	return left.some(x => right.some(y => (x.write || y.write) && overlaps(x.path, y.path)));
}
function unresolvedAttempt(g: Graph, t: Task, attempt: string): boolean {
	const a = t.attempts.find(a => a.id === attempt);
	if (!a || a.withdrawn) return false;
	if (!a.binding) return true;
	const d = g.dispatches[a.binding.dispatch - 1];
	return !d || !d.result?.[a.binding.index]?.notStarted && !d.settlement?.[a.binding.index];
}
function mayQueue(g: Graph, t: Task, q: SwarmQueue): boolean {
	return !t.attempts.some(a => unresolvedAttempt(g, t, a.id) || a.id === q.attempt) &&
	t.attempts.every(a => {
		if (a.withdrawn) return true;
		if (!a.binding) return false;
		const d = g.dispatches[a.binding.dispatch - 1];
		return !!d && (!!d.result?.[a.binding.index]?.notStarted || !!d.settlement?.[a.binding.index]);
	});
}
function dispatchReady(g: Graph, t: Task, q: SwarmQueue, required: Set<string>): boolean {
	if (!required.has(t.id) || !mayQueue(g, t, q)) return false;
	const state = taskState(g, t, required);
	return state === "READY" || state === "VERIFYING" && t.attempts.length > 0;
}
function currentQueued(g: Graph, t: Task): SwarmQueue | undefined {
	const q = t.swarm;
	if (!q || q.hold || t.acceptance || t.state || q.taskRevision !== t.revision) return undefined;
	if (t.attempts.some(a => a.id === q.attempt)) return undefined;
	return q;
}

/** Read-only queue projection. `ready` is policy-ready, before capacity and path conflicts. */
export function swarmStatus(g: Graph | undefined, capacity: number, cwd: string): SwarmStatus {
	if (!g) return { ready: 0, active: 0, available: Math.max(0, capacity), waiting: 0, held: 0, scheduled: 0 };
	const enabled = !!g.swarm?.enabled && !g.paused && !g.cancelled && !g.finish && !g.overlay;
	const queued = g.tasks.filter(t => t.swarm && !t.acceptance);
	const held = queued.filter(t => !enabled || !!t.swarm?.hold || t.revision !== t.swarm?.taskRevision || !!t.state).length;
	const req = mandatory(g);
	const activeTasks = queued.filter(t => !!t.swarm && unresolvedAttempt(g, t, t.swarm.attempt));
	const active = activeTasks.length;
	const pendingDispatches = g.dispatches.reduce((sum, d) => sum + d.slots.filter((_, i) =>
		!d.result?.[i]?.notStarted && !d.settlement?.[i]).length, 0);
	const unresolved = Math.max(active, pendingDispatches);
	const readyTasks = enabled ? g.tasks.filter(t => {
		const q = currentQueued(g, t);
		return !!q && dispatchReady(g, t, q, req);
	}) : [];
	const waiting = enabled ? queued.filter(t => currentQueued(g, t) && req.has(t.id) && taskState(g, t, req) === "PENDING").length : 0;
	// Existing unfinished queued writers reserve their annotation paths even before dispatch.
	const boundWriters = g.tasks.flatMap(t => {
		const q = t.swarm;
		return q && !q.hold && !t.acceptance && t.revision === q.taskRevision && unresolvedAttempt(g, t, q.attempt) ? [q] : [];
	});
	const ready = readyTasks.length;
	let slots = Math.max(0, Math.min(Math.max(0, (g.swarm?.width ?? 0) - unresolved), capacity));
	let scheduled = 0;
	const selected: SwarmQueue[] = [...boundWriters];
	if (enabled) for (const t of readyTasks) {
		if (slots <= 0) break;
		const q = currentQueued(g, t)!;
		if (selected.some(other => conflicts(q, other, cwd))) continue;
		selected.push(q);
		slots--;
		scheduled++;
	}
	return { ready, active, available: Math.max(0, Math.min(Math.max(0, (g.swarm?.width ?? 0) - unresolved), capacity)), waiting,
		held, scheduled };
}

export interface SwarmPumpServices {
	get(): Graph | undefined;
	capacity(): number;
	cwd(): string;
	append(event: Event): void;
	launch(q: SwarmQueue): Promise<{ completion: Promise<unknown>; budgetUsage?: () => { toolCalls: number; elapsedMs: number; tokens: number; contextPercent: number; resultBytes: number; retries: number; stagnationCalls: number } | undefined }>;
	budgetCharge?(q: SwarmQueue, usage: { toolCalls: number; elapsedMs: number; tokens: number; contextPercent: number; resultBytes: number; retries: number; stagnationCalls: number } | undefined): void;
	reconcile?(): Promise<void>;
	fault(error: unknown): void;
}

/** Serialized admission loop; launched children overlap and wake the loop on completion. */
export function createSwarmPump(services: SwarmPumpServices) {
	let closed = false, requested = false, pumping = false;
	const active = new Set<string>();
	const timers = new Set<ReturnType<typeof setTimeout>>();
	const wake = () => { if (!closed) { requested = true; void pump(); } };
	const settle = (q: SwarmQueue, completion: Promise<unknown>, usage?: () => { toolCalls: number; elapsedMs: number; tokens: number; contextPercent: number; resultBytes: number; retries: number; stagnationCalls: number } | undefined) => {
		completion.catch(services.fault).finally(async () => {
			active.delete(`${q.id}:${q.attempt}`);
			if (closed) return;
			try { await services.reconcile?.(); } catch (error) { services.fault(error); }
			let measured: ReturnType<NonNullable<typeof usage>> = undefined;
			try { measured = usage?.(); } catch (error) { services.fault(error); }
			try { services.budgetCharge?.(q, measured); } catch (error) { services.fault(error); }
			if (closed) return;
			wake();
		});
	};
	async function pump() {
		if (pumping || closed) return;
		pumping = true;
		try {
			do {
				requested = false;
				const before = services.get();
				if (!before?.swarm?.enabled || before.paused || before.cancelled || before.finish || before.overlay) continue;
				try { await services.reconcile?.(); } catch (error) { services.fault(error); continue; }
				if (closed) break;
				const g = services.get();
				if (!g || !g.swarm?.enabled || g.paused || g.cancelled || g.finish || g.overlay) continue;
				const status = swarmStatus(g, services.capacity(), services.cwd());
				if (!status.available) continue;
				const req = mandatory(g);
				const queued = g.tasks.filter(t => {
					const q = t.swarm;
					return !!q && !!currentQueued(g, t) && dispatchReady(g, t, q, req);
				});
				const reserved = g.tasks.flatMap(t => {
					const q = t.swarm;
					return q && !q.hold && !t.acceptance && t.revision === q.taskRevision && unresolvedAttempt(g, t, q.attempt) ? [q] : [];
				});
				let slots = status.available;
				const wave: SwarmQueue[] = [];
				for (const t of queued) {
					if (slots <= 0) break;
					const q = currentQueued(g, t)!;
					if (reserved.some(other => conflicts(q, other, services.cwd())) || wave.some(other => conflicts(q, other, services.cwd()))) continue;
					wave.push(q);
					slots--;
				}
				for (const q of wave) {
					if (closed) break;
					const currentGraph = services.get();
					if (!currentGraph || !currentGraph.swarm?.enabled || currentGraph.paused || currentGraph.cancelled || currentGraph.finish || currentGraph.overlay) break;
					if (!swarmStatus(currentGraph, services.capacity(), services.cwd()).available) break;
					const key = `${q.id}:${q.attempt}`;
					if (active.has(key)) continue;
					const latest = currentGraph.tasks.find(t => t.id === q.id);
					const latestRequired = mandatory(currentGraph);
					if (!latest || !latestRequired.has(latest.id) || latest.revision !== q.taskRevision || latest.swarm?.attempt !== q.attempt ||
						latest.swarm.hold || latest.attempts.some(a => unresolvedAttempt(currentGraph, latest, a.id) || a.id === q.attempt) ||
						!dispatchReady(currentGraph, latest, q, latestRequired)) continue;
					const attempt: Extract<Event, { action: "attempt" }> = { action: "attempt", objective: q.objective,
						expectedRevision: q.expectedRevision, id: q.id, attempt: q.attempt, owner: q.owner, role: q.role };
					// Attempt is durable before native admission. Never retry an uncertain launch.
					services.append(attempt);
					active.add(key);
					try {
						const launched = await services.launch(q);
						if (closed) continue;
						settle(q, launched.completion, launched.budgetUsage);
					} catch (error) {
						active.delete(key);
						if (closed) continue;
						services.fault(error);
						const failure = classifyLaunchFailure(error);
						try {
							const graph = services.get(), attempt = graph?.tasks.find(t => t.id === q.id)?.attempts.find(a => a.id === q.attempt);
							if (graph?.objective !== q.objective || !attempt) continue;
							if (failure.notStarted && !attempt.binding && !attempt.withdrawn) services.append({ action: "withdraw", objective: q.objective, expectedRevision: q.expectedRevision, id: q.id, attempt: q.attempt, reason: "Native dispatch confirmed not started." });
							services.append({ action: "swarm_hold", id: q.id, attempt: q.attempt,
								reason: failure.code === "CAPACITY" ? "CAPACITY: native admission refused before launch." :
									failure.code === "PREFLIGHT" && failure.retry ? "PREFLIGHT: native preflight refused before launch." : `${failure.code}: inspect native state before recovery.` });
							if (failure.retry && capacityRecovery(services.get(), q)) {
								const timer = setTimeout(() => {
									timers.delete(timer);
									if (closed) return;
									try {
										const next = capacityRecovery(services.get(), q);
										if (next) services.append(next);
									} catch (cause) { services.fault(cause); }
									wake();
								}, 500 * graph.tasks.find(t => t.id === q.id)!.attempts.length);
								timers.add(timer);
							}
							wake();
						} catch (holdError) { services.fault(holdError); }
					}
				}
				// Launch each allowed batch, then yield. Completions independently wake us.
				if (wave.length) break;
			} while (requested && !closed);
		} catch (error) { services.fault(error); }
		finally { pumping = false; if (requested && !closed) void pump(); }
	}
	return { request: wake, close() { closed = true; requested = false; for (const timer of timers) clearTimeout(timer); timers.clear(); }, };
}
