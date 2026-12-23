import { readSwarmBudgetView } from "./swarm-budget-view.ts";
import { pruneCompletedAgents, terminalAdmissionCleanup } from "./terminal-cleanup.ts";
import { getRetainedSessionAdmission, LOCAL_EXECUTION_LIMITS } from "./local-admission.ts";
import { copyExecutionReceipt, receiptFor } from "./execution-receipt.ts";
import type { AgentView } from "../task-graph/presentation.ts";
import { outstandingWork } from "./outstanding-work.ts";
import type { AgentToolResult } from "@earendil-works/pi-coding-agent";
import { getSubagentTerminalStopReason } from "../session/session.ts";
import type { CompletedSubagentResult, RunningSubagent, SubagentCompletionStatus, SubagentResult } from "../types.ts";
import { releaseSpawnWidthSlot, resetSpawnWidthForTest } from "./spawn-width.ts";
import { SubagentWidgetManager } from "./widget.ts";
import { hasVerifiedArtifacts, parseResultContract } from "../result-contract.ts";

export const runningSubagents = outstandingWork.running;
export const completedSubagentResults = new Map<string, CompletedSubagentResult>();
const completedExecutions = new WeakMap<CompletedSubagentResult, RunningSubagent>();

/** Display-only snapshot; never reads a transcript, result body, or persisted receipt. Budget ledger is telemetry only. */
export function swarmAgentSnapshot(now = Date.now()): AgentView[] {
	const elapsed = (ms: number) => Number.isFinite(ms) && ms >= 0 ? Math.floor(ms / 1000) : undefined;
	const live: AgentView[] = [...runningSubagents.values()].map(a => ({
		id: a.id, execution: receiptFor(a)?.id, name: a.name, title: a.title ?? a.agent ?? "Agent", role: a.agent,
		model: a.modelRef, elapsed: elapsed(now - a.startTime), tools: a.toolUses,
		context: a.contextTokens, capacity: a.widgetContextWindow, budget: readSwarmBudgetView(a.sessionFile, now),
		status: a.timeoutKillFailed ? "unknown" : a.ownedProcessTreeStopped ? "closing" : a.executionState,
		// The legacy activity field can include a preview of assistant prose/errors.
		// Only use tool activity when observed, never text, args, or result content.
		activity: a.pendingToolCount ? `${a.pendingToolCount} tool${a.pendingToolCount === 1 ? "" : "s"} in flight` : undefined,
	}));
	const completed: AgentView[] = [];
	for (const a of completedSubagentResults.values()) {
		if (runningSubagents.has(a.id)) continue;
		const last = completedExecutions.get(a);
		const stopped = last?.ownedProcessTreeStopped === true && !last.timeoutKillFailed && !getRetainedSessionAdmission(last.sessionFile);
		completed.push({ id: a.id, execution: receiptFor(a)?.id, name: a.name, title: last?.title ?? a.agent ?? "Agent", role: a.agent,
			model: last?.modelRef, elapsed: elapsed(a.elapsed * 1000), tools: last?.toolUses,
			context: a.contextTokens ?? last?.contextTokens, capacity: a.contextTokens !== undefined ? a.contextWindow : last?.widgetContextWindow,
			status: stopped ? a.status : "unknown", budget: readSwarmBudgetView(last?.sessionFile ?? a.sessionFile ?? "", last ? last.startTime + a.elapsed * 1000 : now) });
	}
	return [...live, ...completed.reverse()];
}

/** Prune only delivered, settled work before allocating a new child. */
export function cleanupCompletedAgents(reserveForLaunch = 0): string[] {
	terminalAdmissionCleanup.sweep();
	return pruneCompletedAgents(completedSubagentResults, runningSubagents, (record) => {
		const execution = completedExecutions.get(record);
		return execution?.ownedProcessTreeStopped === true && execution.timeoutKillFailed !== true &&
			!getRetainedSessionAdmission(execution.sessionFile);
	}, LOCAL_EXECUTION_LIMITS.total, reserveForLaunch);
}

export function getSubagentCompletionStatus(
	result: SubagentResult,
	running?: Pick<RunningSubagent, "mode" | "autoExit">,
): SubagentCompletionStatus {
	if (result.error === "cancelled") return "cancelled";
	// A runaway the runtime had to kill is never a completion, whatever it
	// managed to print before the signal. Without this an interactive child with
	// `auto-exit: false` and real output falls through to the operator-close
	// branch below and is filed as a success.
	if (result.timedOut) return "failed";
	// Provider/network errors may set errorMessage with exitCode 0
	// (Pi exits cleanly even when model calls fail after retry exhaustion).
	if (result.errorMessage) return "failed";
	if (getSubagentTerminalStopReason(result.summary)) return "failed";
	if (result.exitCode === 0) return "completed";
	// Manual interactive children (auto-exit: false) complete when the operator
	// closes the pane. A forced mux/pane close can leave the shell EXIT-trap with a
	// non-zero status; if the child already produced a real final assistant message
	// and the watcher did not hit an error path, that close is a successful operator
	// close rather than a crash.
	if (running?.mode === "interactive" && running.autoExit === false && !result.error && hasRealSubagentOutput(result)) {
		return "completed";
	}
	return "failed";
}

/** True when the summary came from the child rather than runtime diagnostics. */
export function hasRealSubagentOutput(result: Pick<SubagentResult, "summary" | "summarySource">): boolean {
	return result.summarySource !== "runtime" && result.summary.trim() !== "";
}

export function buildCompletedSubagentResult(
	running: RunningSubagent,
	result: SubagentResult,
): CompletedSubagentResult {
	const parsed = result.summarySource === "runtime" ? undefined : parseResultContract(result.summary);
	const artifactsVerified = parsed?.contract ? hasVerifiedArtifacts(parsed.contract, running.workspaceCwd ?? running.worktree?.worktreePath ?? process.cwd()) : false;
	const normalized: SubagentResult = parsed?.contract && artifactsVerified ? {
		...result,
		summary: parsed.summary,
		resultContract: parsed.contract,
		resultSourceVersion: parsed.sourceVersion,
		experienceCandidates: parsed.contract.experience_candidates,
		rejectedExperienceCandidates: parsed.rejectedCandidates,
	} : parsed?.contract && !artifactsVerified ? {
		...result,
		summary: parsed.summary,
		resultContractError: "invalid",
	} : parsed && parsed.error !== "missing" ? {
		...result,
		summary: parsed.summary,
		rejectedExperienceCandidates: parsed.rejectedCandidates,
		resultContractError: parsed.error,
	} : result;
	const completed: CompletedSubagentResult = {
		...normalized,
		...(running.worktree ? { worktree: running.worktree } : {}),
		id: running.id,
		agent: running.agent,
		modelRef: running.modelRef,
		mode: running.mode,
		status: getSubagentCompletionStatus(normalized, running),
		deliveryState: running.deliveryState,
		parentClosePolicy: running.parentClosePolicy,
		async: running.async !== false,
		autoExit: running.autoExit,
		reportContextUsage: running.reportContextUsage,
		deliveredTo: null,
	};
	copyExecutionReceipt(running, completed);
	return completed;
}

export function cacheCompletedSubagentResult(
	running: RunningSubagent,
	result: SubagentResult,
): CompletedSubagentResult {
	const cached = buildCompletedSubagentResult(running, result);
	completedSubagentResults.set(running.id, cached);
	completedExecutions.set(cached, running);
	cleanupCompletedAgents();
	return cached;
}

export function clearSubagentShutdownTimer(running: RunningSubagent): void {
	if (!running.shutdownTimer) return;
	clearTimeout(running.shutdownTimer);
	running.shutdownTimer = undefined;
}

export const widgetManager = new SubagentWidgetManager(() => runningSubagents.values());

const WIDGET_MANAGER_KEY = Symbol.for("pi-subagents/widget-manager");
const MODULE_ABORT_KEY = Symbol.for("pi-subagents/poll-abort-controller");

function initializeModuleReloadState(): AbortController {
	const previousWidgetManager = (globalThis as Record<PropertyKey, unknown>)[WIDGET_MANAGER_KEY] as
		| SubagentWidgetManager
		| undefined;
	previousWidgetManager?.reset();

	const previousAbortController = (globalThis as Record<PropertyKey, unknown>)[MODULE_ABORT_KEY] as
		| AbortController
		| undefined;
	previousAbortController?.abort();

	const controller = new AbortController();
	(globalThis as Record<PropertyKey, unknown>)[WIDGET_MANAGER_KEY] = widgetManager;
	(globalThis as Record<PropertyKey, unknown>)[MODULE_ABORT_KEY] = controller;
	return controller;
}

export type SubagentToolResult = AgentToolResult<unknown> & {
	terminate?: true;
};

export function asSubagentToolResult(result: unknown): SubagentToolResult {
	return result as SubagentToolResult;
}

export let moduleAbortController = initializeModuleReloadState();
export let stopAfterCurrentSubagentBatch = false;
let currentSubagentBatchHasBlocking = false;

export function resetSubagentBatchStopRequest(): void {
	stopAfterCurrentSubagentBatch = false;
	currentSubagentBatchHasBlocking = false;
}

export function markSubagentBatchBlocking(): void {
	currentSubagentBatchHasBlocking = true;
}

export function isSubagentBatchBlocking(): boolean {
	return currentSubagentBatchHasBlocking;
}

function isCoordinatorOnlyTurnDisabled(): boolean {
	return process.env.PI_SUBAGENT_DISABLE_COORDINATOR_ONLY_TURN === "1";
}

export function requestSubagentBatchStop(): void {
	if (isCoordinatorOnlyTurnDisabled()) return;
	stopAfterCurrentSubagentBatch = true;
}

export function getCoordinatorOnlyTurnPrompt(): string {
	if (isCoordinatorOnlyTurnDisabled()) {
		return "You may continue with non-overlapping work after launching a tool_return=later_message helper. Do not redo delegated work or claim results before the later report appears.";
	}
	return "For helpers with tool_return=later_message, the runtime may stop after this tool batch so the helper's later report can be inserted into this chat. Do not redo delegated work or claim results before the later report appears.";
}

export function getSubagentBatchStopMetadata(): { terminate?: true } {
	return stopAfterCurrentSubagentBatch && !currentSubagentBatchHasBlocking ? { terminate: true } : {};
}

export function getWatcherSignal(_running: RunningSubagent, watcherAbort: AbortController): AbortSignal {
	return watcherAbort.signal;
}

export function resetRuntimeStateForTest(resetAmbient: () => void): void {
	resetAmbient();
	// A test may abort the module controller; the next test needs a live one.
	moduleAbortController = initializeModuleReloadState();
	for (const agent of runningSubagents.values()) {
		clearSubagentShutdownTimer(agent);
		agent.abortController?.abort();
		releaseSpawnWidthSlot(agent);
	}
	runningSubagents.clear();
	outstandingWork.reset();
	completedSubagentResults.clear();
	resetSpawnWidthForTest();
	resetSubagentBatchStopRequest();
	widgetManager.reset();
}
