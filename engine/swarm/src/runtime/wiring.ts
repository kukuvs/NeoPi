import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { loadAgentDefaults as loadAgentDefaultsFromDefinitions } from "../agents/definitions.ts";
import {
	bindAdmissionWindowsJob,
	canonicalizeWriteRoot,
	combineAdmissionRelease,
	localAdmission,
	releaseRetainedSessionAdmission,
	retainSessionAdmission,
} from "./local-admission.ts";
import {
	type BackgroundLaunchRuntime,
	launchBackgroundSubagent as launchBackgroundSubagentWithRuntime,
} from "../launch/background.ts";
import { getPiInvocation, getSubagentChildProcessEnv } from "../launch/child-command.ts";
import { type InteractiveLaunchRuntime, launchInteractiveSubagent } from "../launch/interactive.ts";
import type { LocalLaunchAttempt, SubagentLaunchContext } from "../launch/prep.ts";
import { resolveSubagentCwd } from "../launch/runtime-paths.ts";
import { resolveWriterProfileKind } from "../launch/worktree-isolation.ts";
import { cleanupNoSessionSessionFile } from "../launch/prep.ts";
import { closeSurfaceAsync } from "../mux/io.ts";
import { closeSurface } from "../mux.ts";
import type {
	CompletedSubagentResult,
	RunningSubagent,
	SubagentParamsInput,
	SubagentResult,
	WaitParams,
} from "../types.ts";
import {
	type BackgroundWatchRuntime,
	watchBackgroundSubagent as watchBackgroundSubagentWithRuntime,
} from "./background-watch.ts";
import { type InteractiveWatchRuntime, watchSubagent as watchSubagentWithRuntime } from "./interactive-watch.ts";
import {
	deliverCompletedSubagentResultViaSteer as deliverCompletedSubagentResultViaSteerWithDeps,
	findTrackedSubagent,
	getLaunchedSubagentResult as getLaunchedSubagentResultWithRuntime,
	getStartedSubagentDetails,
	routeDetachedSubagentCompletion as routeDetachedSubagentCompletionWithDeps,
	stopRunningSubagent as stopRunningSubagentWithDeps,
	wireSubagentSteerBack as wireSubagentSteerBackWithDeps,
} from "./running-registry.ts";
import {
	type ShutdownRuntime,
	type ShutdownSubagentsOptions,
	shutdownSubagentsForParentExit as shutdownSubagentsForParentExitWithRuntime,
	terminateBackgroundChildProcess,
} from "./shutdown.ts";
import {
	asSubagentToolResult,
	cacheCompletedSubagentResult,
	cleanupCompletedAgents,
	getSubagentCompletionStatus,
	completedSubagentResults,
	moduleAbortController,
	resetRuntimeStateForTest,
	runningSubagents,
	widgetManager,
} from "./state.ts";
import { type WaitRuntime, waitForSubagentResult as waitForSubagentResultWithRuntime } from "./wait.ts";
import { restartSubagentForTimeoutWrapUp } from "./timeout-wrap-up.ts";
import { requestVerifiedRunCancel } from "../vf/run/client.ts";
import { terminalAdmissionCleanup } from "./terminal-cleanup.ts";
import { receiptFor, type ExecutionReceipt } from "./execution-receipt.ts";
import { beginObservedExecution } from "./dispatch-observer.ts";
import { assertLaunchPreflight } from "../launch/launch-preflight.ts";
import { LaunchFailure } from "./launch-failure.ts";
import { settleConfirmedNoStart } from "./launch-resource-cleanup.ts";

export {
	getWatcherSignal,
	moduleAbortController,
	runningSubagents,
	widgetManager,
} from "./state.ts";

export function formatElapsed(seconds: number): string {
	const s = Math.round(seconds);
	const m = Math.floor(s / 60);
	return m > 0 ? `${m}m ${s % 60}s` : `${s}s`;
}

export function getShellReadyDelayMs(): number {
	const raw = process.env.PI_SUBAGENT_SHELL_READY_DELAY_MS;
	const parsed = raw ? Number.parseInt(raw, 10) : Number.NaN;
	return Number.isFinite(parsed) && parsed >= 0 ? parsed : 500;
}

function updateWidget() {
	widgetManager.update();
}

export function startWidgetRefresh() {
	widgetManager.startRefresh();
}

export function getPiInvocationForTest(args: string[]) {
	return getPiInvocation(args);
}

export function getSubagentChildProcessEnvForTest(
	invocation: { command: string; args: string[] },
	envVars: Record<string, string>,
) {
	return getSubagentChildProcessEnv(invocation, envVars);
}

export function getCompletedSubagentResultForTest(id: string) {
	return completedSubagentResults.get(id);
}

export function resetSubagentStateForTest() {
	resetRuntimeStateForTest(() => {});
}

export function setRunningSubagentForTest(running: RunningSubagent) {
	runningSubagents.set(running.id, running);
}

export function renderSubagentWidgetForTest() {
	return widgetManager.renderForTest();
}

async function closeRunningSurface(running: RunningSubagent): Promise<void> {
	if (running.surfaceClosePromise) return running.surfaceClosePromise;
	if (!running.surface) return;
	const surface = running.surface;
	const closePromise = closeSurfaceAsync(surface, running.zellijTarget);
	running.surfaceClosePromise = closePromise;
	try {
		await closePromise;
		if (running.surface === surface) running.surface = undefined;
	} catch (error) {
		running.timeoutKillFailed = true;
		throw error;
	} finally {
		if (running.surfaceClosePromise === closePromise) running.surfaceClosePromise = undefined;
	}
}

export async function stopRunningSubagent(
	running: RunningSubagent,
	options: { operator?: boolean } = {},
): Promise<void> {
	// A verified fan-out has no child process in this parent: its candidates
	// belong to a detached supervisor. Kill = cancel the run (supervisor kills
	// the candidate groups and terminalizes the manifest).
	if (running.verifiedRunDir) {
		if (running.verifiedRunCancelDenied && !options.operator) {
			throw new Error(
				`Subagent "${running.name}" is a verified fan-out this session observes but is not an authorized ` +
					`recipient of (${running.verifiedRunId}). Cancel it from the /subagents overlay as the operator, ` +
					`or resume the run's originating session.`,
			);
		}
		try {
			requestVerifiedRunCancel(running.verifiedRunDir);
		} catch {
			// surfaced by the cancelled manifest state instead
		}
	}
	await stopRunningSubagentWithDeps(running, closeRunningSurface);
	updateWidget();
}

export async function getLaunchedSubagentResult(running: RunningSubagent, signal?: AbortSignal) {
	return getLaunchedSubagentResultWithRuntime(
		running,
		{
			formatElapsed,
			updateWidget,
			waitForSubagentResult,
			asSubagentToolResult,
		},
		signal,
	);
}

export function getStartedSubagentDetailsForTest(running: RunningSubagent) {
	return getStartedSubagentDetails(running);
}

export function getLaunchedSubagentResultForTest(running: RunningSubagent, signal?: AbortSignal) {
	return getLaunchedSubagentResult(running, signal);
}

export function routeDetachedSubagentCompletionForTest(
	pi: Pick<ExtensionAPI, "sendMessage">,
	running: RunningSubagent,
	result: SubagentResult,
): CompletedSubagentResult {
	return routeDetachedSubagentCompletion(pi as ExtensionAPI, running, result);
}

function deliverCompletedSubagentResultViaSteer(
	pi: Pick<ExtensionAPI, "sendMessage">,
	cached: CompletedSubagentResult,
): CompletedSubagentResult {
	return deliverCompletedSubagentResultViaSteerWithDeps(pi, cached, formatElapsed);
}

function routeDetachedSubagentCompletion(
	pi: ExtensionAPI,
	running: RunningSubagent,
	result: SubagentResult,
): CompletedSubagentResult {
	return routeDetachedSubagentCompletionWithDeps(pi, running, result, formatElapsed, updateWidget);
}

export function wireSubagentSteerBack(
	pi: ExtensionAPI,
	running: RunningSubagent,
	watchPromise: Promise<SubagentResult>,
): void {
	wireSubagentSteerBackWithDeps(pi, running, watchPromise, formatElapsed, updateWidget);
}

function getWaitRuntime(): WaitRuntime {
	return {
		runningSubagents,
		completedSubagentResults,
		findTrackedSubagent,
		cacheCompletedSubagentResult,
		updateWidget,
		deliverCompletedSubagentResultViaSteer,
		stopRunningSubagent: (running) => stopRunningSubagentWithDeps(running, closeRunningSurface),
		closeSurface,
	};
}

async function waitForSubagentResult(params: WaitParams, signal?: AbortSignal) {
	return waitForSubagentResultWithRuntime(params, getWaitRuntime(), signal);
}

export function waitForSubagentForTest(params: WaitParams, signal?: AbortSignal) {
	return waitForSubagentResult(params, signal);
}

function getBackgroundLaunchRuntime(attempt: LaunchAttemptMarker): BackgroundLaunchRuntime {
	return {
		getContextWindow: (modelRef) => widgetManager.resolveModelContextWindow(modelRef),
		markLaunchAttempted: attempt.markLaunchAttempted,
		markConfirmedPreSpawnFailure: attempt.markConfirmedPreSpawnFailure,
	};
}

const admissionReleases = new WeakMap<RunningSubagent, () => void>();

function releaseAdmission(running: RunningSubagent): void {
	// A failed kill is not evidence that the child stopped consuming capacity.
	const release = admissionReleases.get(running);
	if (!running.timeoutKillFailed && release) releaseRetainedSessionAdmission(running.sessionFile, release);
}

interface LaunchAttemptMarker extends LocalLaunchAttempt {
	markAttempted(): void;
}

export async function runAdmittedLaunchForTest<T>(
	release: () => void,
	launch: (attempt: LaunchAttemptMarker) => Promise<T>,
	receipt?: ExecutionReceipt,
): Promise<T> {
	let attempted = false;
	let confirmedPreSpawnFailure = false;
	let releaseSessionClaim: (() => void) | undefined;
	try {
		return await launch({
			markAttempted: () => { attempted = true; },
			markLaunchAttempted: () => { attempted = true; },
			markConfirmedPreSpawnFailure: () => { confirmedPreSpawnFailure = true; },
			setSessionClaimRelease: (claimRelease) => { releaseSessionClaim = claimRelease; },
		});
	} catch (error) {
		if (!attempted || confirmedPreSpawnFailure) {
			receipt?.outcome("not_started");
			// No claim callback means no claim was acquired. This is positive absence,
			// not an unknown resource, and must not hold dispatch inspection.
			const resources = settleConfirmedNoStart(release, releaseSessionClaim, receipt);
			const message = error instanceof Error ? error.message : String(error);
			throw new LaunchFailure(message, { process: "not_started", ...resources, cause: error });
		}
		receipt?.outcome("launch_uncertain");
		const message = error instanceof Error ? error.message : String(error);
		throw new LaunchFailure(
			`${message} Launch may have started; admission lease retained. Inspect the child session/process and stop it explicitly before removing the lease.`,
			{ process: "uncertain", admission: "retained", sessionClaim: releaseSessionClaim ? "retained" : "unknown", cause: error },
		);
	}
}

function resolveDirectWriterRoot(params: SubagentParamsInput, defs: ReturnType<typeof loadAgentDefaultsFromDefinitions>, parentCwd: string): string | undefined {
	if (resolveWriterProfileKind(params.agent) !== "direct") return undefined;
	const rawCwd = params.cwd ?? defs?.cwd ?? null;
	const cwdBase = params.cwd ? parentCwd : (defs?.cwdBase ?? parentCwd);
	return canonicalizeWriteRoot(resolveSubagentCwd(rawCwd, cwdBase));
}

async function launchWithAdmission(
	params: SubagentParamsInput,
	ctx: SubagentLaunchContext,
	launch: (attempt: LaunchAttemptMarker) => Promise<RunningSubagent>,
	withReceipt = false,
): Promise<RunningSubagent> {
	const receipt = beginObservedExecution(ctx.sessionManager, {
		kind: "launch", owner: params.name, role: params.agent, toolCall: ctx.launchToolCallId, batch: ctx.executionBatchItem, swarm: ctx.swarm,
	}, ctx.observeNativeDispatch?.(ctx.sessionManager), withReceipt);
	try { if (receipt) ctx.onExecutionId?.(receipt.id); } catch { /* telemetry only */ }
	let defs: ReturnType<typeof loadAgentDefaultsFromDefinitions>;
	try {
		defs = loadAgentDefaultsFromDefinitions(params.agent, params.cwd, ctx.cwd, resolveSubagentCwd);
		assertLaunchPreflight(params, defs, ctx.cwd);
	} catch (error) {
		receipt?.outcome("not_started");
		// No admission lease was acquired in this branch.
		receipt?.released("sessionClaim");
		const message = error instanceof Error ? error.message : String(error);
		throw new LaunchFailure(message, { phase: "preflight", process: "not_started", admission: "released", sessionClaim: "released", cause: error });
	}
	const release = (() => {
		try {
			cleanupCompletedAgents(1);
			return localAdmission.acquire(defs?.model, params.async ?? defs?.async !== false,
				resolveDirectWriterRoot(params, defs, ctx.cwd));
		} catch (error) {
			receipt?.outcome("not_started");
			receipt?.released("sessionClaim");
			const message = error instanceof Error ? error.message : String(error);
			throw new LaunchFailure(message, { phase: "admission", process: "not_started", admission: "released", sessionClaim: "released", cause: error });
		}
	})();
	receipt?.admitted(release.reservationId);
	let combinedRelease = release;
	const running = await runAdmittedLaunchForTest(release, async (attempt) => {
		const result = await launch({
			...attempt,
			setSessionClaimRelease: (claimRelease) => {
				attempt.setSessionClaimRelease(claimRelease);
				combinedRelease = combineAdmissionRelease(release, claimRelease, (resource) => receipt?.released(resource));
			},
		});
		return result;
	}, receipt);
	bindAdmissionWindowsJob(release, running);
	receipt?.bind(running);
	admissionReleases.set(running, combinedRelease);
	retainSessionAdmission(running.sessionFile, combinedRelease);
	runningSubagents.set(running.id, running);
	return running;
}

export async function launchBackgroundSubagent(
	params: SubagentParamsInput,
	ctx: SubagentLaunchContext,
): Promise<RunningSubagent> {
	return launchWithAdmission(params, ctx, (attempt) =>
		launchBackgroundSubagentWithRuntime(
			params,
			{ ...ctx, localLaunchAttempt: attempt },
			getBackgroundLaunchRuntime(attempt),
		), true,
	);
}

function getBackgroundWatchRuntime(): BackgroundWatchRuntime {
	return {
		cleanupNoSessionSessionFile,
		terminateBackgroundChildProcess,
		restartForTimeoutWrapUp: (running, signal) =>
			restartSubagentForTimeoutWrapUp(running, { getShellReadyDelayMs }, signal),
	};
}

export function settleAdmissionAfterWatchForTest<T extends SubagentResult>(
	running: RunningSubagent,
	watchPromise: Promise<T>,
	release: () => void,
): Promise<T> {
	const receipt = receiptFor(running);
	return watchPromise.then((result) => {
		receipt?.recordResult(result);
		if (receipt) receipt.outcome(result.ping ? "pinged" : getSubagentCompletionStatus(result, running));
		terminalAdmissionCleanup.settle(running, release);
		return result;
	}, (error) => {
		receipt?.outcome("watcher_failed");
		terminalAdmissionCleanup.settle(running, release);
		const message = error instanceof Error ? error.message : String(error);
		throw new Error(
			`${message} Watcher outcome is uncertain; admission lease retained. Inspect and stop the child explicitly before removing the lease.`,
			{ cause: error },
		);
	});
}

export async function watchBackgroundSubagent(running: RunningSubagent, signal?: AbortSignal) {
	return settleAdmissionAfterWatchForTest(
		running,
		watchBackgroundSubagentWithRuntime(
			running,
			getBackgroundWatchRuntime(),
			signal ?? moduleAbortController.signal,
		),
		() => releaseAdmission(running),
	);
}

function getInteractiveLaunchRuntime(attempt: LaunchAttemptMarker): InteractiveLaunchRuntime {
	return {
		getContextWindow: (modelRef) => widgetManager.resolveModelContextWindow(modelRef),
		getShellReadyDelayMs,
		markLaunchAttempted: attempt.markLaunchAttempted,
	};
}

export async function launchSubagent(
	params: SubagentParamsInput,
	ctx: SubagentLaunchContext,
	options?: { surface?: string },
): Promise<RunningSubagent> {
	return launchWithAdmission(params, ctx, (attempt) =>
		launchInteractiveSubagent(
			params,
			{ ...ctx, localLaunchAttempt: attempt },
			getInteractiveLaunchRuntime(attempt),
			options,
		),
	);
}

function getInteractiveWatchRuntime(): InteractiveWatchRuntime {
	return {
		cleanupNoSessionSessionFile,
		closeRunningSurface,
		restartForTimeoutWrapUp: (running, signal) =>
			restartSubagentForTimeoutWrapUp(running, { getShellReadyDelayMs }, signal),
	};
}

export async function watchSubagent(running: RunningSubagent, signal?: AbortSignal) {
	return settleAdmissionAfterWatchForTest(
		running,
		watchSubagentWithRuntime(running, getInteractiveWatchRuntime(), signal ?? moduleAbortController.signal),
		() => releaseAdmission(running),
	);
}

function getShutdownRuntime(): ShutdownRuntime {
	return {
		runningSubagents,
		completedSubagentResults,
		parentCloseEscalationMs: 5000,
		updateWidget,
		closeRunningSurface,
	};
}

export function shutdownSubagentsForParentExit(options?: ShutdownSubagentsOptions) {
	return shutdownSubagentsForParentExitWithRuntime(getShutdownRuntime(), options);
}

export function shutdownSubagentsForTest(options?: ShutdownSubagentsOptions) {
	return shutdownSubagentsForParentExit(options);
}
