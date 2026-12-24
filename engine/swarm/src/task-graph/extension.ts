import { retryLimit, explainFailure } from "./neopi-recovery.ts";
import { packetEvents, inspectReceipts, packetGuidance, historyPage, observationReplay } from "./packet-actions.ts";
import { isDeepStrictEqual } from "node:util";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Check } from "typebox/value";
import type { TSchema } from "typebox";
import type { ObserveNativeDispatch } from "../runtime/dispatch-observer.ts";
import { LaunchFailure } from "../runtime/launch-failure.ts";
import { lookupExecutionReceipt, onExecutionReceiptPublished } from "../runtime/execution-receipt.ts";
import { isSubagentChildEnvironment } from "../runtime/orchestrator-policy.ts";
import { SUBAGENT_RESUME_TOOL_NAME, SUBAGENT_TOOL_NAME, TASK_GRAPH_TOOL_NAME } from "../tools/tool-names.ts";
import { guidance, guidanceSummary, holdEvent, inspectGate, lineageHold, visibleGate } from "./continuation.ts";
import { clean, createTaskWidget } from "./dashboard.ts";
import { reconcileTaskReceipts, type OwnReconciliation } from "./receipt-reconciliation.ts";
import { normalizeEnqueueRequest } from "./time-budget.ts";
import { registerOutcomeDelivery } from "./outcome-delivery.ts";
import type { AgentView } from "./presentation.ts";
import { dispatchEvent, inspectDispatch, isLaunch, type ReceiptReader } from "./executions.ts";
import { dispatchSettled, gateSummary, mandatory, need, requireCompletedExecution, taskById, taskState } from "./graph.ts";
import { canRecordHold, eligibleAssistant, FEEDBACK, freshMilestones, JOURNAL, latestAssistant, prepare, readJournal, type Journal } from "./journal.ts";
import { classifyUserControl, parseOwnerCommand, type OwnerCommand } from "./owner-command.ts";
import { createSwarmPump, swarmStatus } from "./scheduler.ts";
import { scheduledPacketContext, verifyScheduledResume, type ScheduledPacketIdentity } from "./dependency-context.ts";
import type { BudgetSpend } from "./schema.ts";
import { swarmPreflight } from "./swarm-preflight.ts";
import { needsSwarmRoute } from "./dispatch-gate.ts";
import { getSpawnWidthLimit, getLiveSlotCount, onSpawnCapacityAvailable } from "../runtime/spawn-width.ts";
import { assessPlanning, compactPlanning, readPlanningCatalog, type PlanningCatalog } from "./planning-adapter.ts";
import { isGateHoldCode, taskToolSchema, taskActionIndex, describeAction, requestSchema, type Event, type GateHoldCode, type GateReserve, type Request, type Transition, type SwarmQueue } from "./schema.ts";
import { approveRole } from "../../../extensions/neopi-welcome.ts";
import { registerTeamTools } from "../../../team-tools.mjs";

interface Services {
	active: () => number;
	outstanding: () => number;
	lookup?: ReceiptReader;
	readSettledBudget?: (identity: Omit<ScheduledPacketIdentity, "evidenceHash">, receipt: string, ctx: ExtensionContext) => Promise<{ known: boolean; spend: BudgetSpend } | undefined>;
	planningCatalog?: PlanningCatalog;
	agents?: () => readonly AgentView[];
	listenAgents?: (ctx: ExtensionContext, refresh: () => void) => () => void;
	accepted?: (ctx: ExtensionContext, state: Journal, event: Extract<Event, { action: "accept" }>, stillCurrent: () => void) => Promise<unknown>;
	environment?: Readonly<Record<string, string | undefined>>;
	dispatch?: (queue: SwarmQueue, ctx: ExtensionContext, packet: { identity: ScheduledPacketIdentity; context: string }) => Promise<{ completion: Promise<unknown>; budgetUsage?: () => { toolCalls: number; elapsedMs: number; tokens: number; contextPercent: number; resultBytes: number; retries: number; stagnationCalls: number } | undefined }>;
}
const result = (data: object, flags?: { isError?: boolean; terminate?: boolean }) => ({
	content: [{ type: "text" as const, text: JSON.stringify(data) }],
	details: data,
	...flags,
});
const error = (e: unknown) => e instanceof Error ? e.message : "Task operation refused.";
const open = (s: Journal) => !!s.graph && !s.graph.paused && !s.graph.cancelled && !s.graph.finish;
function dispatchRefusal(s: Journal): string | undefined {
	if (s.corrupt) return "Task journal is invalid; native dispatch cannot be accounted for.";
	const g = s.graph;
	if (!g || g.cancelled || g.finish?.outcome === "SUCCESS") return;
	if (g.paused || g.finish) return "Task objective is paused or provisionally finished. Use confirmed /tasks resume before dispatch.";
	if (!g.nativeCoverage) return "Legacy Task Graph cannot account for earlier native work. Settle it and open a new tracked objective.";
}
const mutation = (r: Request) => !["list", "get", "status", "history", "assess", "receipts"].includes(r.action);
// Match getSubagentNameError at the native launch boundary without loading the
// launch tool's runtime dependencies into journal inspection.
const validQueueOwner = (owner: unknown): owner is string => typeof owner === "string" && owner.length <= 32 &&
	owner.trim() === owner && /^[a-z][a-z0-9]*(?:-[a-z0-9]+){1,3}$/.test(owner);
const planningHint = "Use task_graph assess for substantive multi-work plans: declare work-unit dependencies, exact ownership and reusable fact refs; pass minimal context. Justified indivisible work can stay with one suitable role. Advice never grants permission or changes a pin.";
const substantive = (e: Event, previous: Journal) => ["open", "create", "evidence", "accept", "settle"].includes(e.action) ||
	(e.action === "update" && !!(e.addCriteria || e.addDependencies || e.makeRequired ||
		(e.artifact && e.artifact !== previous.graph?.tasks.find(t => t.id === e.id)?.artifact)));

/** No process, timer, or model ownership. One session-bound coordinator registration. */
export function registerTaskGraph(pi: ExtensionAPI, services: Services) {
	const environment = services.environment ?? process.env;
	const childAtLoad = isSubagentChildEnvironment(environment);
	const child = () => childAtLoad || isSubagentChildEnvironment(environment);
	if (childAtLoad) {
		pi.on("tool_call", e => e.toolName === TASK_GRAPH_TOOL_NAME ? { block: true, reason: "Task Graph is coordinator-only." } : undefined);
		return;
	}
	const widget = createTaskWidget(services.agents, () => Math.max(0, getSpawnWidthLimit() - getLiveSlotCount()));
	const delivery = registerOutcomeDelivery(pi);
	let releaseWidget: (() => void) | undefined;
	const lookup = services.lookup ?? lookupExecutionReceipt;
	const planningCatalog = services.planningCatalog ?? readPlanningCatalog;
	let session: string | undefined, epoch = 0, progress = 0, userPrompt = false, uiOpen = false;
	let promptSerial = 0, inputSerial = 0;
	let fault = false, fork = false, interrupted = false;
	type Turn = { epoch: number; input: number };
	let turn: Turn | undefined, finalTurn: (Turn & { assistant: string }) | undefined;
	let denied: (Turn & { digest: string; assistant: string }) | undefined;
	let activeContext: ExtensionContext | undefined;
	let pump: ReturnType<typeof createSwarmPump> | undefined;
	let schedulerArmed = true;
	type PendingUserPause = { session: string; objective: string; reason: string; schedulerArmed: boolean };
	let pendingUserPause: PendingUserPause | undefined;
	let releaseCapacity: (() => void) | undefined;
	let releaseReceipts: (() => void) | undefined;
	const capacity = () => Math.max(0, getSpawnWidthLimit() - getLiveSlotCount());
	const branch = (ctx: ExtensionContext) => ctx.sessionManager.getBranch();
	const current = (ctx: ExtensionContext) => session !== undefined && session === ctx.sessionManager.getSessionId() &&
		ctx.sessionManager === activeContext?.sessionManager && !child();
	const read = (ctx: ExtensionContext): Journal => {
		const state = readJournal(branch(ctx));
		return fault ? { revision: state.revision, digest: state.digest, corrupt: true as const } : state;
	};
	const lineage = (ctx: ExtensionContext, s: Journal) => lineageHold(ctx, s, branch(ctx), fork);
	const decision = (ctx: ExtensionContext, s: Journal, ui = uiOpen) => s.corrupt ? undefined : inspectGate(s,
		{ active: services.active(), outstanding: services.outstanding(), ui }, lineage(ctx, s), !!ctx.sessionManager.getSessionFile());
	const repaintRuntime = () => { try { widget.refresh(); } catch { /* presentation is best-effort */ } };
	const paint = (ctx: ExtensionContext, state?: Journal) => {
		if (ctx.mode !== "tui") return;
		try {
			const s = state ?? read(ctx), ancestry = lineage(ctx, s), persistent = !!ctx.sessionManager.getSessionFile();
			// Capture lineage at branch/graph boundaries. Runtime ticks only refresh
			// in-memory values, never replay the branch or inspect persisted receipts.
			widget.update(ctx, s, () => s.corrupt ? undefined : visibleGate(inspectGate(s,
				{ active: services.active(), outstanding: services.outstanding(), ui: uiOpen }, ancestry, persistent), s, interrupted));
		} catch { /* rendering is not a journal transition */ }
	};
	const publishOutcome = (ctx: ExtensionContext) => {
		if (!current(ctx)) return;
		const s = read(ctx);
		if (s.graph?.finish) delivery.publish(ctx, s, branch(ctx), fork);
	};
	function restore(ctx: ExtensionContext) {
		epoch++;
		denied = turn = finalTurn = undefined;
		progress = 0;
		interrupted = false;
		if (current(ctx)) paint(ctx);
	}
	function append(ctx: ExtensionContext, state: Journal, event: Event) {
		need(current(ctx), "Task session changed.");
		const b = branch(ctx), verified = readJournal(b); need(!fault && !verified.corrupt && verified.digest === state.digest, "Task revision changed before journal append.");
		const { record, next } = prepare(verified, event, b);
		try { pi.appendEntry(JOURNAL, record); }
		catch { fault = true; throw new Error("Task journal append failed; acceptance disabled until restore."); }
		if (event.action === "finish") delivery.accepted(next);
		if (next.graph?.objective !== state.graph?.objective) interrupted = false;
		if (!next.graph?.origin && substantive(event, state)) progress++;
		paint(ctx, next);
		if (event.action !== "accept" || !services.accepted) queueMicrotask(() => pump?.request());
		return next;
	}
	async function reconcileReceipts(ctx: ExtensionContext, ids?: ReadonlySet<string>): Promise<OwnReconciliation | undefined> {
		const atEpoch = epoch, atInput = inputSerial;
		return reconcileTaskReceipts(ctx, { epoch: atEpoch, input: atInput,
			isCurrent: () => current(ctx) && epoch === atEpoch && inputSerial === atInput,
			getState: () => read(ctx), lineage: state => !!lineage(ctx, state), lookup,
			append: (state, event) => append(ctx, state, event), readSettledBudget: services.readSettledBudget, ids });
	}
	const publishedIds = new Set<string>(); let reconcilingPublished = false, acceptanceInFlight = false;
	function observePublishedReceipt(id: string) {
		publishedIds.add(id);
		if (reconcilingPublished) return;
		reconcilingPublished = true;
		queueMicrotask(async () => {
			try {
				while (publishedIds.size) {
					const ids = new Set(publishedIds); publishedIds.clear();
					if (activeContext) await reconcileReceipts(activeContext, ids);
				}
			} catch { if (activeContext) paint(activeContext); }
			finally { reconcilingPublished = false; pump?.request(); }
		});
	}
	function reconcileKnownReceipts(ctx: ExtensionContext) {
		const state = read(ctx);
		if (!current(ctx) || state.corrupt) return;
		for (const d of state.graph?.dispatches ?? []) if (!dispatchSettled(d))
			for (const slot of d.result ?? []) if (slot.receipt) observePublishedReceipt(slot.receipt);
	}
	function attachPump(ctx: ExtensionContext) {
		pump?.close();
		pump = createSwarmPump({
			get: () => !acceptanceInFlight && current(ctx) && schedulerArmed && !pendingUserPauseFor(ctx) && !uiOpen && !interrupted && !fault && !lineage(ctx, read(ctx)) &&
				!!ctx.sessionManager.getSessionFile() ? read(ctx).graph : undefined,
			capacity, cwd: () => ctx.cwd,
			append: event => {
				const state = read(ctx);
				append(ctx, state, event.action === "attempt" || event.action === "withdraw" || event.action === "enqueue" ? { ...event, expectedRevision: state.revision } : event);
			},
				launch: async q => {
				let packet;
				try {
					need(!acceptanceInFlight && services.dispatch && current(ctx) && schedulerArmed && !pendingUserPauseFor(ctx) && !uiOpen && !interrupted, "Scheduler dispatch unavailable or interrupted.");
					const state = read(ctx), graph = state.graph;
					need(!state.corrupt && graph && !lineage(ctx, state), "Scheduler requires the current owned objective.");
					packet = scheduledPacketContext(graph, taskById(graph, q.id), q);
				} catch (cause) {
					throw new LaunchFailure(error(cause), { phase: "preflight", process: "not_started", admission: "released", sessionClaim: "released", cause });
				}
					return services.dispatch(q, ctx, packet);
				},
			budgetCharge: (q, usage) => {
				if (services.readSettledBudget || !usage) return;
				const state = read(ctx), graph = state.graph;
					const task = graph?.tasks.find(t => t.id === q.id);
				const attempt = task?.attempts.find(a => a.id === q.attempt);
				const binding = attempt?.binding, receipt = binding && graph?.dispatches[binding.dispatch - 1]?.result?.[binding.index]?.receipt;
				const settlement = binding && graph?.dispatches[binding.dispatch - 1]?.settlement?.[binding.index];
				if (!graph || !receipt || settlement?.receipt !== receipt || settlement.outcome === "not_started" || !attempt || graph.objective !== q.objective) return;
				append(ctx, state, { action: "budget_charge", id: q.id, attempt: q.attempt, receipt, known: true, spend: usage });
				},
				reconcile: async () => { await reconcileReceipts(ctx); },
			fault: () => { if (current(ctx)) paint(ctx); },
		});
		pump.request();
	}
	pi.on("session_start", (e, ctx) => {
		session = ctx.sessionManager.getSessionId(); activeContext = ctx; fault = false; uiOpen = userPrompt = false;
		pendingUserPause = undefined;
		fork = e.reason === "fork";
		if (ctx.mode === "tui") releaseWidget = services.listenAgents?.(ctx, repaintRuntime);
		restore(ctx);
		schedulerArmed = true; attachPump(ctx);
		releaseCapacity?.(); releaseCapacity = onSpawnCapacityAvailable(() => pump?.request());
		releaseReceipts?.(); releaseReceipts = onExecutionReceiptPublished(observePublishedReceipt);
		void reconcileReceipts(ctx);
		publishOutcome(ctx);
	});
	pi.on("session_tree", (_e, ctx) => { clearPendingUserPause(ctx, true); widget.close(); restore(ctx); attachPump(ctx); void reconcileReceipts(ctx); publishOutcome(ctx); });
	pi.on("session_compact", (_e, ctx) => restore(ctx));
	pi.on("session_shutdown", (event, ctx) => {
		if (!event.reason || !current(ctx)) return;
		session = undefined; pendingUserPause = undefined;
		pump?.close(); pump = undefined;
		releaseCapacity?.(); releaseCapacity = undefined;
		releaseReceipts?.(); releaseReceipts = undefined;
		publishedIds.clear();
		activeContext = undefined;
		restore(ctx);
		try { widget.clear(ctx); } finally { releaseWidget?.(); releaseWidget = undefined; }
	});
	pi.on("before_agent_start", (event, ctx) => {
		denied = turn = finalTurn = undefined;
		progress = 0; userPrompt = uiOpen;
		if (!current(ctx)) return;
		const s = read(ctx);
		const section = `${guidance}\n${planningHint}\n${guidanceSummary(s, decision(ctx, s))}`;
		const options = event.systemPromptOptions;
		options.sections.task_graph_workflow = section;
		// The installed coordinator intentionally forces its owner prompt upstream.
		// Pi omits structured sections from a forced prompt, so preserve that exact
		// prefix and project only our bounded section there as well.
		if (options.forceSystemPrompt !== undefined)
			options.forceSystemPrompt += `\n\n<task_graph_workflow>\n${section}\n</task_graph_workflow>`;
	});
	function disarmScheduling(ctx: ExtensionContext) {
		schedulerArmed = false;
		if (!current(ctx)) return;
		const state = read(ctx), g = state.graph;
		if (!state.corrupt && g?.swarm?.enabled && !g.paused && !g.cancelled && !g.finish && !g.overlay && !lineage(ctx, state)) {
			try { append(ctx, state, { action: "schedule", objective: g.objective, expectedRevision: state.revision, enabled: false, width: g.swarm.width }); }
			catch { /* In-memory disarm remains fail-closed if persistence is unavailable. */ }
		}
	}
	function hasInputAttachments(event: unknown): boolean {
		if (!event || typeof event !== "object") return true;
		const input = event as { images?: unknown; attachments?: unknown; files?: unknown };
		return [input.images, input.attachments, input.files].some(value => Array.isArray(value) ? value.length > 0 : value !== undefined && value !== null && value !== false);
	}
	const userPauseReason = "Пользователь попросил приостановить работу";
	function isUserPauseReason(value: unknown): boolean {
		return typeof value === "string" && value.trim().toLocaleLowerCase("ru-RU").replace(/[.!?…]+$/u, "").trim() ===
			userPauseReason.toLocaleLowerCase("ru-RU");
	}
	function canNaturallyResume(state: Journal): boolean {
		const g = state.graph;
		if (state.corrupt || !g || g.cancelled) return false;
		if (g.paused && !g.finish) return true;
		return g.finish?.outcome === "BLOCKED" && g.finish.blocker?.kind === "user_input" && isUserPauseReason(g.finish.blocker.reason);
	}
	function commitOwnerCommand(ctx: ExtensionContext, state: Journal, parsed: OwnerCommand, verify: () => void = () => {}) {
		need(state.graph && !state.corrupt, "Use owner controls on a valid objective.");
		need(ctx.isIdle() && !ctx.hasPendingMessages(), "Use owner controls on an idle objective (Escape first if needed).");
		const { id, parent, attempt, reason } = parsed;
		const target = parent ?? attempt;
		if (parsed.objective && parsed.objective !== state.graph.objective)
			need(!services.active() && !services.outstanding(), "Settle and deliver native executions before selecting another objective.");
		const event = { action: "owner", ...parsed } as const;
		prepare(state, event, branch(ctx));
		need(lineage(ctx, state) !== "REWOUND", "Return to the tracked branch before using owner controls.");
		verify();
		denied = undefined;
		append(ctx, state, event);
		epoch++; // Retire outstanding asynchronous native/owner tickets on confirmed owner changes.
		if (parsed.operation === "resume") { schedulerArmed = true; interrupted = false; }
		if (parsed.operation === "pause") {
			schedulerArmed = false;
			const active = services.active();
			try { ctx.ui.notify(active
				? `Swarm приостановлен. Активных исполнителей: ${active}; текущие запуски завершатся, новые не запускаются.`
				: "Swarm приостановлен; новые задачи не запускаются.", "info"); } catch { /* owner transition is already durable */ }
		}
		pump?.request();
		return { id, target, reason };
	}
	function pendingUserPauseFor(ctx: ExtensionContext, state = read(ctx)): PendingUserPause | undefined {
		const pending = pendingUserPause;
		return pending && current(ctx) && pending.session === ctx.sessionManager.getSessionId() && pending.objective === state.graph?.objective ? pending : undefined;
	}
	function clearPendingUserPause(ctx?: ExtensionContext, restoreArming = false) {
		const pending = pendingUserPause;
		pendingUserPause = undefined;
		if (restoreArming && pending && ctx && current(ctx) && pending.session === ctx.sessionManager.getSessionId()) {
			schedulerArmed = pending.schedulerArmed;
			if (schedulerArmed) pump?.request();
		}
	}
	function applyPendingUserPause(ctx: ExtensionContext) {
		const pending = pendingUserPause;
		if (!pending) return;
		if (!current(ctx) || pending.session !== ctx.sessionManager.getSessionId()) { pendingUserPause = undefined; return; }
		const state = read(ctx);
		if (state.graph?.objective !== pending.objective) { clearPendingUserPause(ctx, true); return; }
		if (!ctx.isIdle() || ctx.hasPendingMessages()) return;
		if (state.corrupt || !state.graph || state.graph.cancelled || state.graph.finish) { clearPendingUserPause(ctx, true); return; }
		if (state.graph.paused) { clearPendingUserPause(ctx, false); return; }
		try {
			commitOwnerCommand(ctx, state, { operation: "pause", objective: pending.objective, reason: pending.reason }, () =>
				need(pendingUserPause === pending && current(ctx) && pendingUserPauseFor(ctx, read(ctx)) === pending &&
					read(ctx).digest === state.digest && ctx.isIdle() && !ctx.hasPendingMessages(),
					"Pending pause became stale before the current revision could be paused."));
			clearPendingUserPause(ctx, false);
		} catch (cause) {
			try { ctx.ui.notify(error(cause), "warning"); } catch { /* notification is best-effort */ }
			clearPendingUserPause(ctx, false);
		}
	}
	pi.on("input", (event, ctx) => {
		inputSerial++; denied = turn = finalTurn = undefined; progress = 0;
		const control = hasInputAttachments(event) ? undefined : classifyUserControl(event);
		if (control && current(ctx)) {
			const state = read(ctx);
			if (control === "resume" && pendingUserPauseFor(ctx, state)) {
				clearPendingUserPause(ctx, true);
				return { action: "continue" as const };
			}
			const resumeEligible = control === "resume" && canNaturallyResume(state);
			if (control === "pause" || resumeEligible) {
				if (!ctx.isIdle() || ctx.hasPendingMessages()) {
					if (control === "pause" && state.graph && !state.corrupt && !state.graph.paused && !state.graph.cancelled && !state.graph.finish) {
						if (!pendingUserPauseFor(ctx, state)) {
							pendingUserPause = { session: ctx.sessionManager.getSessionId(), objective: state.graph.objective,
								reason: (event as { text: string }).text, schedulerArmed };
							try { ctx.ui.notify("Пауза будет записана после текущего хода; активные исполнители продолжают работу.", "info"); } catch { /* notification is best-effort */ }
						}
						schedulerArmed = false;
						return { action: "continue" as const };
					}
					if (control === "pause") { try { ctx.ui.notify("Пауза Swarm будет записана после завершения текущего хода.", "info"); } catch { /* notification is best-effort */ } }
					disarmScheduling(ctx);
					return { action: "continue" as const };
				}
				try {
					const inputAtEntry = inputSerial, bound = epoch;
					commitOwnerCommand(ctx, state, { operation: control, reason: (event as { text: string }).text }, () => {
						need(current(ctx) && epoch === bound && inputSerial === inputAtEntry && read(ctx).digest === state.digest && !fault,
							"Task objective or revision changed before applying the user control.");
					});
					clearPendingUserPause(ctx, false);
					return control === "pause" ? { action: "handled" as const } : { action: "continue" as const };
				} catch (cause) {
					try { ctx.ui.notify(error(cause), "warning"); } catch { /* notification is best-effort */ }
					disarmScheduling(ctx);
					return { action: "handled" as const };
				}
			}
		}
		disarmScheduling(ctx);
		return { action: "continue" as const };
	});
	pi.on("ui_prompt_start", () => { uiOpen = userPrompt = true; promptSerial++; repaintRuntime(); });
	pi.on("ui_prompt_end", () => { uiOpen = false; repaintRuntime(); pump?.request(); });
	pi.on("turn_start", (_event, ctx) => {
		if (!current(ctx)) return;
		turn = { epoch, input: inputSerial }; finalTurn = undefined;
	});
	pi.on("turn_end", (event, ctx) => {
		if (current(ctx) && turn?.epoch === epoch && turn.input === inputSerial && event.outcome === "completed")
			finalTurn = { ...turn, assistant: event.messageEntryId };
	});
	function recordHold(ctx: ExtensionContext, s: Journal, view: NonNullable<ReturnType<typeof decision>>, code: GateHoldCode) {
		const hold = holdEvent(s, view, code);
		if (!hold || !s.automatic || !open(s) || !canRecordHold(s.automatic, hold)) return;
		try { append(ctx, s, hold); } catch { paint(ctx); }
	}
	pi.on("agent_settled", (event, ctx) => {
		denied = turn = finalTurn = undefined;
		progress = 0;
		if (!current(ctx)) return;
		reconcileKnownReceipts(ctx);
		const pendingPause = pendingUserPauseFor(ctx);
		if (event.aborted) {
			interrupted = true;
			if (!pendingPause) disarmScheduling(ctx);
			const s = read(ctx), view = decision(ctx, s);
			if (!pendingPause && view && s.graph?.origin && open(s) && !lineage(ctx, s) && ctx.sessionManager.getSessionFile()) recordHold(ctx, s, view, "INTERRUPTED");
		}
		applyPendingUserPause(ctx);
		paint(ctx);
		publishOutcome(ctx);
	});

	function solo(ctx: ExtensionContext, call: string) {
		const a = latestAssistant(branch(ctx));
		const tools = a?.message.content.filter(c => c.type === "toolCall");
		return a && tools?.length === 1 && tools[0].id === call && [TASK_GRAPH_TOOL_NAME, "team_execute", "team_review", "team_finish"].includes(tools[0].name) ? a : undefined;
	}
	pi.on("tool_call", (event, ctx) => {
		if (event.toolName === TASK_GRAPH_TOOL_NAME) {
			if (!current(ctx) || event.parentToolCallId) return { block: true, reason: "Task Graph requires a direct coordinator tool call." };
			const r = (event.input as { request?: Request }).request;
			if (r && mutation(r) && !solo(ctx, event.toolCallId)) return { block: true, reason: "Task mutations and finish require a tool call with no siblings." };
			return;
		}
		if (!current(ctx) || !isLaunch(event.toolName, event.input)) return;
		const s = read(ctx);
		if (pendingUserPauseFor(ctx, s)) return { block: true, reason: "User pause is pending; new native dispatch is blocked until the current turn settles." };
		const reason = lineage(ctx, s) === "REWOUND" ? "Task Graph has hidden branch obligations. Return to the tracked branch before dispatch." : dispatchRefusal(s);
		if (reason) return { block: true, reason };
	});

	const observeNativeDispatch: ObserveNativeDispatch = parent => {
		if (child()) return () => undefined; // Graph accounting does not change existing child launch policy.
		const ctx = activeContext;
		need(ctx && current(ctx) && parent === ctx.sessionManager, "Native dispatch has no current Task Graph parent.");
		const epochAtEntry = epoch;
		const anchor = ctx.sessionManager.getLeafId();
		function guard() {
			need(ctx && current(ctx) && epochAtEntry === epoch && (!anchor || branch(ctx).some(e => e.id === anchor)),
				"Task branch changed before native dispatch.");
			const s = read(ctx);
			need(!pendingUserPauseFor(ctx, s), "User pause is pending; native dispatch is blocked until the current turn settles.");
			const refusal = lineage(ctx, s) === "REWOUND" ? "Task Graph has hidden branch obligations. Return to the tracked branch before dispatch." : dispatchRefusal(s);
			need(!refusal, refusal ?? "Task dispatch refused.");
			return s;
		}
		const initial = guard();
		return facts => {
			const s = guard();
			need(open(initial) === open(s) && initial.graph?.origin?.opening === s.graph?.origin?.opening && initial.graph?.objective === s.graph?.objective,
				"Task objective changed before native dispatch.");
			need(!facts.overlay || isDeepStrictEqual(initial.graph?.overlay, s.graph?.overlay), "Overlay pairing changed before native dispatch; reopen the overlay.");
			const a = facts.toolCall && !facts.overlay ? latestAssistant(branch(ctx)) : undefined;
			const tool = facts.kind === "launch" ? SUBAGENT_TOOL_NAME : SUBAGENT_RESUME_TOOL_NAME;
			const assistant = a?.message.content.some(c => c.type === "toolCall" && c.id === facts.toolCall && c.name === tool) ? a.id : undefined;
			if (facts.scheduledResume) {
				need(facts.kind === "resume" && s.graph && open(s) && !lineage(ctx, s), "Scheduled continuation requires its active owned objective.");
				facts.scheduledResume.useContext(verifyScheduledResume(s.graph, facts.scheduledResume.identity, facts.owner, facts.role, !!facts.overlay, !!assistant));
			}
			if (!open(s)) return; // Canceled/accepted objectives cannot reopen. Untracked discussion/delegation is unchanged.
			if (s.graph && !facts.swarm && !facts.scheduledResume) {
				need(facts.swarm || !s.graph || !needsSwarmRoute(s.graph),
					"Swarm-first dispatch gate: this objective has multiple required steps. Enqueue bounded packets and use schedule(enabled:true,width) so dependencies and ownership are respected; direct launch cannot bypass the scheduler.");
			}
			const dispatch = dispatchEvent(ctx.sessionManager.getSessionId(), facts, assistant);
			const next = append(ctx, s, dispatch);
			const index = next.graph!.dispatches.length;
			return receipt => {
				const after = guard();
				need(after.digest === next.digest && after.graph?.dispatches[index - 1]?.call === dispatch.call,
					"Task revision changed before binding native execution.");
				append(ctx, after, { action: "native_result", dispatch: index, slots: [{ receipt }] });
			};
		};
	};

	const taskGraphExecute = async (call: string, params: unknown, signal: AbortSignal | undefined, ctx: ExtensionContext) => {
			let hint: ((message: string) => unknown) | undefined;
		let finishObjective: string | undefined;
			try {
				need(current(ctx) && !signal?.aborted && !ctx.signal?.aborted, "Task Graph requires a live coordinator session.");
				const description = describeAction(params);
				if (description) return result(description, {isError:"error" in description});
				const raw = (params as { request?: { action?: unknown; owner?: unknown } } | undefined)?.request;
				if (raw?.action === "enqueue") {
					need(validQueueOwner(raw.owner), "Invalid enqueue owner. Retry with a unique lower-kebab handle of 2-4 segments, at most 32 characters (for example auth-scout or diff-reviewer). Keep the role ID unchanged.");
				}
				if (!Check(taskToolSchema, params)) {
					const request = raw as Record<string, unknown> | undefined;
					const schema = requestSchema(raw?.action) as (TSchema & { properties: Record<string, TSchema>; required?: string[] }) | undefined;
					const fields = schema ? Object.entries(schema.properties).filter(([key, value]) =>
						(request && key in request) ? !Check(value, request[key]) : schema.required?.includes(key)).map(([key]) => key) : [];
					need(false, fields.length ? `Invalid task request. Check fields: ${fields.join(", ")}. Use describe for the action schema.` :
						"Invalid task request. Check action and allowed fields; use describe for the action schema.");
				}
				const r = (params as { request: Request }).request;
				if (r.action === "finish") finishObjective = r.objective;
				const ownReconciliation = r.action === "enqueue" ? await reconcileReceipts(ctx) : undefined;
				const s = read(ctx);
				if (pendingUserPauseFor(ctx, s) && mutation(r)) need(false, "User pause is pending; Task Graph mutations and finish are blocked until the current turn settles.");
				if (s.corrupt && r.action === "status") return result({ revision: s.revision, corrupt: true, diagnostic: s.diagnostic, acceptance: "disabled" });
				need(!s.corrupt, `Task journal is invalid on this branch; acceptance disabled. ${s.diagnostic?.message ?? ""}`);
				if (r.action === "history") return result(historyPage(s,r));
				function planningGuard(state: Journal) {
					const binding = epoch, inputAtEntry = inputSerial;
					return () => {
						need(current(ctx) && epoch === binding && inputSerial === inputAtEntry && !signal?.aborted && !ctx.signal?.aborted &&
							!fault && read(ctx).digest === state.digest && !lineage(ctx, state), "Task planning context changed or is not owned; refresh status.");
					};
				}
				if (r.action === "receipts") {
					need(s.graph?.objective === r.objective, "Not the current objective.");
					const atEpoch = epoch, atInput = inputSerial;
					try { return result(await inspectReceipts(s, ctx, lookup, planningGuard(s))); }
					catch (cause) {
						// A receipt query is read-only. Refresh once when native settlement
						// advanced this same owned objective during the inspection.
						const fresh = read(ctx);
						if (!current(ctx) || epoch !== atEpoch || inputSerial !== atInput || signal?.aborted || ctx.signal?.aborted ||
							fault || fresh.corrupt || fresh.digest === s.digest || fresh.graph?.objective !== r.objective || lineage(ctx, fresh)) throw cause;
						return result(await inspectReceipts(fresh, ctx, lookup, planningGuard(fresh)));
					}
				}
				if (r.action === "assess") {
					const graph = s.graph;
					need(graph && graph.objective === r.objective && s.revision === r.expectedRevision, "Stale objective or revision; refresh status.");
					const guard = planningGuard(s);
					guard();
					const assessment = await assessPlanning(ctx, graph, s.revision, r.annotations ?? [], planningCatalog, guard);
					guard();
					return result({ objective: graph.objective, revision: s.revision, advisory: true, ...assessment });
				}
				const selected = !mutation(r) && "objective" in r && r.objective ? s.objectives?.[r.objective] : undefined;
				need(mutation(r) || !("objective" in r) || !r.objective || selected, "Unknown objective ID.");
				const viewed = selected ? { ...s, ...selected } : s;
				const g = viewed.graph;
				const base = { objective: g?.objective ?? null, revision: s.revision };
				const gate = visibleGate(decision(ctx, viewed), viewed, interrupted);
				if (r.action === "status") {
					const lastUser = branch(ctx).findLast(e => e.type === "message" && e.message.role === "user")?.id;
					return result({ ...base, ...(g ? { paused: g.paused, cancelled: g.cancelled, finish: g.nativeCoverage ? g.finish : undefined,
							legacyTracking: !g.nativeCoverage, legacyContinuation: !g.origin, overlay: g.overlay, ...gateSummary(g), active: services.active(),
							swarm: swarmStatus(g, capacity(), ctx.cwd), schedulerArmed } : {}), lastUser, gate });
				}
				if (r.action === "list") {
					const offset = r.offset ?? 0;
					const req = g && mandatory(g);
					return result({ ...base, tasks: g?.tasks.slice(offset, offset + 8).map(t => ({ id: t.id, title: t.title, parent: t.parent,
						state: taskState(g, t, req), required: req?.has(t.id) })) ?? [], nextOffset: g && g.tasks.length > offset + 8 ? offset + 8 : undefined });
				}
				if (r.action === "get") {
					need(g, "No task objective on this branch.");
					const t = taskById(g, r.id);
					return result({ ...base, gate, packet: { ...t, state: taskState(g, t), attempts: t.attempts.map(a => ({ ...a,
						receipt: a.binding && g.dispatches[a.binding.dispatch - 1]?.result?.[a.binding.index],
						settlement: a.binding && g.dispatches[a.binding.dispatch - 1]?.settlement?.[a.binding.index],
					})) } });
				}
				const a = solo(ctx, call);
				need(a, "Task mutations and finish require a tool call with no siblings.");
				denied = undefined;
				need(gate?.code !== "REWOUND", "Task Graph has hidden branch obligations. Return to the tracked branch before mutation.");
				if (r.action === "finish" && g?.nativeCoverage && g.finish && isDeepStrictEqual(g.finish, r)) {
					return result({ ...base, accepted: r.outcome, summary: r.summary, replay: true }, { terminate: true });
				}
				hint = message => current(ctx) && !ctx.signal?.aborted && !signal?.aborted && !fault && read(ctx).digest === s.digest && !lineage(ctx,s) ? explainFailure(s,r,branch(ctx),message,!!services.active() || !!services.outstanding()) : undefined;
				need(observationReplay(s,r) || !retryLimit(s,r,branch(ctx)), "Retry limit for unchanged task state. Stop this action.");
				const reconciledExpectedRevision = r.action === "enqueue" && ownReconciliation?.uncontended &&
					ownReconciliation.priorRevision === r.expectedRevision && ownReconciliation.revision === s.revision && ownReconciliation.digest === s.digest &&
					ownReconciliation.epoch === epoch && ownReconciliation.input === inputSerial;
				// A grouped review only records observations. It can safely use the
				// current graph revision when the exact task revision is unchanged.
				// All packet, dependency and native receipt checks still run below.
				const refreshReview = r.action === "review" && g?.objective === r.objective && r.expectedRevision < s.revision &&
					g.tasks.some(t => t.id === r.id && (t.revision === r.taskRevision || !!t.acceptance && t.revision === r.taskRevision + 1));
				const refreshObservation = (r.action === "evidence" || r.action === "accept") && g?.objective === r.objective &&
					r.expectedRevision < s.revision && g.tasks.some(t => t.id === r.id && t.revision === r.taskRevision && t.artifact === r.artifact);
				need((r.expectedRevision === s.revision || reconciledExpectedRevision || refreshReview || refreshObservation) && (r.action === "open" || !g || g.objective === r.objective), "Stale objective or revision; refresh status.");
				const priorQueue = r.action === "enqueue" ? g?.tasks.find(task => task.id === r.id)?.swarm : undefined;
				const remainingMs = priorQueue?.budget.mode === "time-first" ? priorQueue.envelope!.elapsedMs.hard - (priorQueue.spend?.elapsedMs ?? 0) : undefined;
				const queueEvent = r.action === "enqueue" ? normalizeEnqueueRequest(r, remainingMs) : undefined;
				const binding = epoch, inputAtEntry = inputSerial;
				function stillCurrent(expectedDigest = s.digest) {
					need(current(ctx) && epoch === binding && inputAtEntry === inputSerial && read(ctx).digest === expectedDigest && !fault && solo(ctx, call)?.id === a?.id &&
						!signal?.aborted && !ctx.signal?.aborted, "Task branch, revision, or turn changed; refresh status.");
				}
				const readReceipt: ReceiptReader = (...args) => { stillCurrent(); return lookup(...args); };
				if (r.action === "enqueue" || r.action === "schedule") {
					need(g && services.dispatch && !lineage(ctx, s), "Scheduling requires a native service and owned graph.");
					const planning = r.action === "schedule" && !r.enabled ? undefined :
						await swarmPreflight(ctx, g, s.revision, queueEvent, planningCatalog, stillCurrent);
					stillCurrent();
					const next = append(ctx, s, (queueEvent ?? r) as Event);
					if (r.action === "schedule") { schedulerArmed = r.enabled; interrupted = false; }
					pump?.request();
					return result({ objective: g.objective, revision: next.revision, planning, swarm: swarmStatus(next.graph!, capacity(), ctx.cwd) });
				}
				if (r.action === "open") need(!services.active() && !services.outstanding(), "Settle and deliver existing executions before opening a task objective.");
				if (r.action === "reconcile") {
					const d = g?.dispatches[r.dispatch - 1];
					need(d, "Unknown dispatch number.");
					if (dispatchSettled(d)) return result({ ...base, dispatch: r.dispatch, settled: true });
					const slots = await inspectDispatch(d, ctx.sessionManager, readReceipt);
					stillCurrent();
					need(slots, "Exact native settlement not available; leave dispatch open. This is not a request to poll or retry.");
					return result({ ...base, revision: append(ctx, s, { action: "settle", dispatch: r.dispatch, slots }).revision,
						dispatch: r.dispatch, settled: true });
				}
				if (r.action === "finish") {
					need(g && open(s), "No open objective to finish.");
					const assessment = gateSummary(g);
					if (r.outcome === "SUCCESS") {
						need(g.nativeCoverage, "Legacy Task Graph lacks complete native dispatch accounting; SUCCESS denied.");
						const active = services.active();
						if (!assessment.complete || active) {
							if (!r.blocker && (g.origin || !active && a.message.content.every(c => c.type === "toolCall" || c.type === "thinking")))
								denied = { epoch, input: inputSerial, digest: s.digest, assistant: a.id };
							return result({ ...base, denied: "open_work", ...assessment, active }, { isError: true, terminate: true });
						}
						for (const d of g.dispatches) if (d.settlement) {
							const proof = await inspectDispatch(d, ctx.sessionManager, readReceipt);
							stillCurrent();
							need(isDeepStrictEqual(proof, d.settlement), "Settled receipt is stale, foreign or unavailable. SUCCESS denied.");
						}
						stillCurrent();
						need(!services.active(), "Native execution became active; SUCCESS denied.");
					}
					const next = append(ctx, s, r);
					return result({ ...base, revision: next.revision, accepted: r.outcome, summary: r.summary, blocker: r.blocker }, { terminate: true });
				}
				if ((r.action === "review" || r.action === "accept") && g) {
					const task = taskById(g, r.id);
					requireCompletedExecution(g, task);
					const binding = task.attempts.findLast(a => !a.withdrawn)?.binding;
					if (binding) {
						const dispatch = g.dispatches[binding.dispatch - 1];
						const observed = await inspectDispatch(dispatch, ctx.sessionManager, readReceipt);
						stillCurrent();
						need(observed && isDeepStrictEqual(observed, dispatch.settlement), "Native settlement is stale, foreign or unavailable. Review denied.");
					}
				}
				if (observationReplay(s, r)) return result({ ...base, action:r.action, replay:true });
				const events: Event[] = r.action === "open" || r.action === "review" ? packetEvents(s,
					r.action === "review" && refreshReview ? { ...r, expectedRevision:s.revision } : r, branch(ctx), ctx.sessionManager.getSessionId()) :
					[(r.action === "evidence" || r.action === "accept") && refreshObservation ? { ...r, expectedRevision:s.revision } : r];
				if (!events.length) return result({ ...base, action:r.action, accepted:true, replay:true });
				let next = s;
				for (const event of events) {
					stillCurrent(next.digest);
					next = append(ctx,next,event);
				}
				const command = events.at(-1)!;
				if (command.action === "accept" && services.accepted) {
					acceptanceInFlight = true;
					try {
						const experience = await services.accepted(ctx, next, command, () => stillCurrent(next.digest));
						stillCurrent(next.digest);
						return result({ objective: next.graph?.objective, revision: next.revision, action: r.action, experience });
					} catch (cause) {
						const code = cause instanceof Error ? cause.message : "capture_failed";
						return result({ objective: next.graph?.objective, revision: next.revision, action: r.action,
							experience: { status: "not_recorded", code: /^[a-z_]{1,64}$/.test(code) ? code : "capture_failed" }, accepted: true });
					} finally { acceptanceInFlight = false; pump?.request(); }
				}
				const saved = { objective: next.graph?.objective, revision: next.revision, action: r.action };
				if (r.action === "attempt" && next.graph) {
					let planning;
					try {
						const guard = planningGuard(next);
						guard();
						const assessment = await assessPlanning(ctx, next.graph, next.revision, [], planningCatalog, guard);
						guard();
						planning = compactPlanning(next.revision, next.graph, assessment);
					} catch {
						// The plan was already journaled. Advice cannot veto or authorize a later native launch.
						planning = { revision: next.revision, status: "advisoryUnavailable" };
					}
					return result({ ...saved, planning });
				}
				return result(saved);
			} catch (e) {
				let recovery, settlement;
				try { recovery = hint?.(error(e)); } catch { /* diagnostics cannot authorize a transition */ }
				// Only live, owned graph state can establish native settlement.
				try {
					if (finishObjective && current(ctx) && !fault && !signal?.aborted && !ctx.signal?.aborted) {
						const fresh = read(ctx), graph = fresh.graph;
						if (!fresh.corrupt && graph?.objective === finishObjective && !lineage(ctx, fresh)) {
							const gate = gateSummary(graph), swarm = swarmStatus(graph, capacity(), ctx.cwd);
							settlement = { authoritative: true, active: services.active(), outstanding: services.outstanding(),
								unresolved: gate.unresolved, unresolvedMore: gate.unresolvedMore, pendingChecks: gate.pendingChecks, swarm };
						}
					}
				} catch { /* unavailable state cannot establish settlement */ }
				return result({ error: error(e), ...(recovery ? { recovery } : {}), ...(settlement ? { settlement } : {}) },
					{ isError: true, ...(recovery && (recovery as {stop?:boolean}).stop ? {terminate:true} : {}) });
			}
	};
	pi.registerTool({
		name: TASK_GRAPH_TOOL_NAME, label: "Task Graph", exposure: "model-only",
		...packetGuidance,
		description: "Branch-local graph. Prefer team_execute, then after all workers return use request {action:'receipts',objective} once. Check verified, stale and unresolved. Use team_review on each verified child and the root before team_finish. For low-level actions obtain their exact fields via request {action:'describe',operation:'action name'}. Every mutation requires its current revision and full validation.",
		parameters: taskActionIndex,
		async execute(call, params, signal, _onUpdate, ctx) { return taskGraphExecute(call, params, signal, ctx); },
	});
	registerTeamTools(pi, (call, params, signal, ctx) => taskGraphExecute(call, params, signal, ctx), approveRole);

	pi.on("agent_before_settle", (event, ctx) => {
		const intent = denied, observed = finalTurn;
		denied = finalTurn = undefined;
		const queued = () => ctx.hasPendingMessages() || event.context.pendingMessages.length > 0;
		if (pendingUserPauseFor(ctx) && !queued()) return;
		if (!current(ctx) || ctx.signal?.aborted || event.outcome !== "completed" || event.continue || queued() ||
			event.entries.some(e => (e.type === "custom" || e.type === "custom_message") && (e.customType === JOURNAL || e.customType === FEEDBACK))) return;
		const leaf = ctx.sessionManager.getLeafId();
		const b = branch(ctx), s = read(ctx), g = s.graph;
		if (!g?.nativeCoverage || !open(s)) return;
		const bound = (x: Turn | undefined) => x?.epoch === epoch && x.input === inputSerial;
		const ancestry = lineageHold(ctx, s, b, fork);
		if (!g.origin) {
			// Preserve v2's one-shot behavior for existing journals; never mint a fresh six.
			if (!intent || !bound(intent) || s.digest !== intent.digest || !eligibleAssistant(b, "denied_finish", intent.assistant) ||
				ancestry === "FOREIGN_ORIGIN" || userPrompt || !progress || !event.context.canContinue || services.active() || services.outstanding() ||
				g.corrected || g.overlay || g.tasks.some(t => !!t.blocker || taskState(g, t) === "RUNNING") || g.dispatches.some(d => !dispatchSettled(d))) return;
			const opening = b.find(e => e.type === "custom" && e.customType === JOURNAL);
			if (!opening || ctx.sessionManager.getEntries().some(e => e.type === "custom" && e.customType === JOURNAL &&
				(e.data as Transition | undefined)?.event?.action === "correction" && ctx.sessionManager.getBranch(e.id).some(p => p.id === opening.id))) return;
			const gate = gateSummary(g);
			if (gate.pendingChecks || !gate.ready.length) return;
			const { record } = prepare(s, { action: "correction" }, b);
			return { entries: [...event.entries, { type: "custom", customType: JOURNAL, data: record },
				{ type: "custom_message", customType: FEEDBACK, display: false,
					content: `Task Graph denied SUCCESS. Ready: ${gate.ready.join(", ")}. Use only the authorized workflow; do not retry waiting or uncertain execution.` }], continue: true };
		}
		if (!observed || !bound(observed)) return;
		const assistant = observed.assistant;
		const mode: GateReserve["mode"] = intent && bound(intent) && intent.assistant === assistant && intent.digest === s.digest ? "denied_finish" : "natural";
		const raw = latestAssistant(b);
		const projected = event.context.contextEntries.find(e => e.sourceEntry.id === assistant);
		if (!raw || !eligibleAssistant(b, mode, assistant) || !projected?.messages.some(m => isDeepStrictEqual(m, raw.message)) ||
			event.entries.some(e => e.type === "context_edit" && (e.targetId === assistant || mode === "denied_finish"))) return;
		interrupted = false;
		const view = decision(ctx, s, userPrompt || uiOpen), a = s.automatic;
		if (!view || !a || ancestry) { paint(ctx); return; }
		if (view.code !== "OPEN") {
			if (ctx.sessionManager.getSessionFile() && isGateHoldCode(view.code)) recordHold(ctx, s, view, view.code);
			paint(ctx);
			return;
		}
		const credited = freshMilestones(g, a);
		if (view.consumed && !credited.length) { recordHold(ctx, s, view, "NO_PROGRESS"); return; }
		if (!current(ctx) || !bound(observed) || queued() || ctx.signal?.aborted || uiOpen || userPrompt ||
			ctx.sessionManager.getLeafId() !== leaf || read(ctx).digest !== s.digest) return;
		const ordinal = a.assistants.length + 1;
		// The append is synchronous and checked before exposing a runnable draft. If an SDK
		// subscriber or later handler aborts after append, the reservation is still spent.
		let saved: Journal;
		try { saved = append(ctx, s, { action: "gate_reserve", origin: g.origin, ordinal, assistant, mode, credited, creditPolicy: "first_observation" }); }
		catch { paint(ctx); return; }
		if (!current(ctx) || !bound(observed) || queued() || ctx.signal?.aborted || uiOpen || userPrompt ||
			services.active() || services.outstanding() || read(ctx).digest !== saved.digest || lineage(ctx, saved) || latestAssistant(branch(ctx))?.id !== assistant) return;
		const next = view.runnable.slice(0, 8).map(x => `${x.id}:${x.kind}`).join(", ");
		return { entries: [...event.entries, { type: "custom_message", customType: FEEDBACK, display: false,
			content: `Task Graph ${g.objective} remains open. Continuation ${ordinal}/${view.max}. Runnable: ${next}` +
				`${view.runnable.length > 8 ? ` (+${view.runnable.length - 8}; inspect status)` : ""}. Advance required work using existing authority only. Do not retry waiting or uncertain execution. Record exact current proof, or report the typed reason for holding.` }], continue: true };
	});

	pi.registerCommand("tasks", {
		description: "Task Dashboard: /tasks [id|history]. Owner controls require REASON: pause|resume|cancel [@OBJECTIVE]; select OBJECTIVE; reparent ID PARENT; overlay TASK ATTEMPT; overlay-clear",
		async handler(args, ctx) {
			if (ctx.mode !== "tui" || !current(ctx)) return;
			const operation = args.trim().split(/\s+/)[0] ?? "";
			const s = read(ctx);
			try {
				const parsed = parseOwnerCommand(args);
				if (!parsed) {
					paint(ctx, s);
					await widget.show(ctx, operation);
					return;
				}
				need(s.graph && !s.corrupt && ctx.isIdle() && !ctx.hasPendingMessages(), "Use owner controls on an idle, valid objective (Escape first if needed).");
				const { id, parent, attempt, reason } = parsed;
				const target = parent ?? attempt;
				const bound = epoch, inputAtEntry = inputSerial;
				const prompts = promptSerial;
				const approved = await ctx.ui.confirm(`Task Graph: ${parsed.operation} ${parsed.objective ?? s.graph!.objective}?`, `${id ? `${id} → ${target}: ` : ""}${clean(reason)}\nDoes not stop or start workers.`);
				if (!approved) return;
				commitOwnerCommand(ctx, s, parsed, () => need(current(ctx) && bound === epoch && inputSerial === inputAtEntry && read(ctx).digest === s.digest && !fault &&
					ctx.isIdle() && !ctx.hasPendingMessages() && promptSerial <= prompts + 1, "Task context changed; rerun the owner command."));
			} catch (e) { ctx.ui.notify(error(e), "warning"); }
		},
	});
	return observeNativeDispatch;
}
