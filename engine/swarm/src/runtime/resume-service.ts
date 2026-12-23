import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadAgentDefaults as loadAgentDefaultsFromDefinitions } from "../agents/definitions.ts";
import { getArtifactStorageRoot } from "../artifact-storage.ts";
import { buildAppendSystemInheritancePlan } from "../launch/append-system.ts";
import { readParentLaunchContract } from "../launch/launch-contract.ts";
import { launchResumedBackgroundProcess, resumeAdmissionFailureMessage, ResumeReceiptError } from "./resume-background.ts";
import { CHILD_CONTEXT_BOUNDARY_SYSTEM_PROMPT } from "../launch/context-boundary.ts";
import { parseEnvString } from "../launch/env.ts";
import { getSkillVisibilitySpec, PI_SUBAGENT_SKILL_VISIBILITY } from "../launch/skill-visibility.ts";
import { resolveSubagentTimeoutState } from "../launch/policy.ts";
import {
	getExtensionLaunchArgs,
	getPersistedPromptLaunchArgs,
	getPersistedSessionParityArgs,
} from "../launch/prep.ts";
import { writeResumeTaskArtifact } from "../launch/prompt-artifacts.ts";
import { buildResumePiArgs } from "../launch/resume.ts";
import { expandSubagentTask } from "../launch/task-expansion.ts";
import { resolveSubagentCwd } from "../launch/runtime-paths.ts";
import { buildInteractiveShellCommand } from "../launch/shell-command.ts";
import {
	canonicalizeWriteRoot,
	combineAdmissionRelease,
	getRetainedSessionAdmission,
	localAdmission,
	releaseRetainedSessionAdmission,
	retainSessionAdmission,
} from "./local-admission.ts";
import { claimSubagentSession } from "./session-claim.ts";
import { cleanupCompletedAgents, getSubagentCompletionStatus } from "./state.ts";
import type { ReceiptSession } from "./execution-receipt.ts";
import { beginObservedExecution, type ObserveNativeDispatch, type RecordNativeDispatch } from "./dispatch-observer.ts";
import { terminalAdmissionCleanup } from "./terminal-cleanup.ts";
import { BUDGET_CONTINUATION_ENV, BUDGET_HASH_ENV, recoverExecutionBudget } from "./execution-budget-binding.ts";
import { trackScheduledCompletion } from "./swarm-results.ts";
import { resolveWriterProfileKind } from "../launch/worktree-isolation.ts";
import { createZellijCommandSurface } from "../mux/zellij-placement.ts";
import { getZellijShellCommand, resolveZellijTarget } from "../mux/zellij-runtime.ts";
import {
	createSurface,
	getMuxBackend,
	muxSetupHint,
	resolveHerdrPlacementPolicy,
	resolveZellijPlacementPolicy,
	sendShellCommand,
} from "../mux.ts";
import { clearSubagentExitSidecar } from "../session/exit-sidecar.ts";
import { clearSubagentTimeoutSidecar, readSubagentTimeoutSidecar } from "../session/timeout-sidecar.ts";
import { getEntryCount } from "../session/session.ts";
import {
	getDoneSentinelFile,
	type PersistedSubagentLaunchMetadata,
	writeSubagentLaunchMetadataEntry,
	writeSubagentModelStateEntries,
} from "../session/session-files.ts";
import {
	buildResumeSpawnEnv,
	narrowSpawnBudget,
	parseSpawnEnv,
	resolveSpawnPolicy,
} from "../spawn/policy.ts";
import { PI_SUBAGENT_CONTEXT_WARN_STEP, PI_SUBAGENT_CONTEXT_WARN_THRESHOLD } from "../tools/context-reminders.ts";
import {
	PI_SUBAGENT_IDLE_TIMEOUT,
	PI_SUBAGENT_TIMEOUT,
	PI_SUBAGENT_TIMEOUT_STARTED_AT,
	PI_SUBAGENT_TIMEOUT_WARN_THRESHOLD,
} from "../tools/timeout-reminders.ts";
import type { RunningSubagent, SubagentResult } from "../types.ts";
export { resolveResumeLaunchMetadataForInvocation } from "./resume-model-pin.ts";
import { resolveResumeLaunchMetadataForInvocation } from "./resume-model-pin.ts";
import { assertResumeDefinitionSafe, assertResumeEnvironmentSafe, resolveResumeWorktree } from "./resume-safety.ts";
import {
	claimSpawnWidthSlot,
	getLiveSlotCount,
	getSpawnWidthLimit,
	releaseSlots,
	releaseSpawnWidthSlot,
	releaseSpawnWidthSlotOnCompletion,
	tryAcquireSlots,
} from "./spawn-width.ts";

export interface ResumeServiceRuntime {
	observeNativeDispatch?: ObserveNativeDispatch;
	stopRunningSubagent?(running: RunningSubagent): Promise<void>;
	getShellReadyDelayMs(): number;
	isMuxAvailable(): boolean;
	watchBackgroundSubagent(running: RunningSubagent, signal: AbortSignal): Promise<SubagentResult>;
	watchSubagent(running: RunningSubagent, signal: AbortSignal): Promise<SubagentResult>;
	getWatcherSignal(running: RunningSubagent, controller: AbortController): AbortSignal;
	startWidgetRefresh(): void;
	getContextWindow(modelRef: string | undefined): number | undefined;
	runningSubagents: Map<string, RunningSubagent>;
	modelRegistry?: {
		getAvailable(): Array<{
			provider: string;
			id: string;
			reasoning?: boolean;
			thinkingLevelMap?: unknown;
		}>;
	};
}

export interface ResumeSessionInput {
	sessionFile: string;
	task?: string;
	name?: string;
	agent?: string;
	mode?: "interactive" | "background";
	model?: string;
	thinking?: string;
	/** Trusted caller decision for headless parents that must await the resumed child. */
	forceSynchronous?: boolean;
	/** Trusted context of the parent invoking this resume, never the resumed child's transcript. */
	parentSession?: ReceiptSession;
	/** Trusted caller metadata; never tool parameters. */
	toolCall?: string;
	overlay?: true;
}

export function resolveResumeHerdrPlacementPolicy(
	launchMetadata: PersistedSubagentLaunchMetadata | undefined,
	parentPolicy: string | undefined,
): ReturnType<typeof resolveHerdrPlacementPolicy> | undefined {
	const agentPolicy = parseEnvString(launchMetadata?.env).PI_SUBAGENT_HERDR_PLACEMENT;
	if (agentPolicy !== undefined) return resolveHerdrPlacementPolicy(agentPolicy);
	if (parentPolicy !== undefined) return resolveHerdrPlacementPolicy(parentPolicy);
	return launchMetadata?.herdrPlacementPolicy;
}

export function resolveResumeZellijPlacementPolicy(
	launchMetadata: PersistedSubagentLaunchMetadata | undefined,
	parentPolicy: string | undefined,
): ReturnType<typeof resolveZellijPlacementPolicy> | undefined {
	const agentPolicy = parseEnvString(launchMetadata?.env).PI_SUBAGENT_ZELLIJ_PLACEMENT;
	if (agentPolicy !== undefined) return resolveZellijPlacementPolicy(agentPolicy);
	if (parentPolicy !== undefined) return resolveZellijPlacementPolicy(parentPolicy);
	return launchMetadata?.zellijPlacementPolicy;
}

/**
 * Shared resume logic used by both the LLM subagent_resume tool and the
 * /subagents TUI overlay. Handles validation, deduplication, environment
 * setup, process/pane spawning, and runtime registration.
 *
 * Callers must:
 * 1. Call wireSubagentSteerBack(pi, running, running.completionPromise!)
 * 2. Handle the result (await or return to user) as appropriate
 */
export async function resumeSubagentSession(
	input: ResumeSessionInput,
	runtime: ResumeServiceRuntime,
): Promise<RunningSubagent> {
	assertResumeEnvironmentSafe();
	// Verified candidates cannot resume into their discarded worktrees.
	const verifiedRunDir = process.env.PI_SUBAGENT_VF_RUN_DIR;
	if (verifiedRunDir && verifiedRunDir.trim()) {
		throw new Error(
			`Session ${input.sessionFile} was one finished attempt of an llm-as-a-verifier run; ` +
				"its worktree was removed after selection, so it cannot be resumed. " +
				"Start a new launch of the agent for follow-up work.",
		);
	}
	const observe = runtime.observeNativeDispatch?.(input.parentSession);
	const widthLimit = getSpawnWidthLimit();
	if (!tryAcquireSlots(1, widthLimit)) {
		throw new Error(
			`Spawn width limit reached (${getLiveSlotCount()}/${widthLimit} slots busy). Wait for a running subagent to finish, or use subagent_kill to free a slot. Interactive children with auto-exit: false keep their slot until the pane closes.`,
		);
	}

	let claimedRunning: RunningSubagent | undefined;
	try {
		const running = await resumeSubagentSessionWithoutWidth(input, runtime, observe);
		claimSpawnWidthSlot(running);
		claimedRunning = running;
		if (running.completionPromise) {
			running.completionPromise = releaseSpawnWidthSlotOnCompletion(running, running.completionPromise);
		}
		return running;
	} catch (error) {
		if (claimedRunning) releaseSpawnWidthSlot(claimedRunning);
		else releaseSlots(1);
		throw error;
	}
}

async function resumeSubagentSessionWithoutWidth(
	input: ResumeSessionInput,
	runtime: ResumeServiceRuntime,
	observe?: RecordNativeDispatch,
): Promise<RunningSubagent> {
	const { sessionFile } = input;
	if (!existsSync(sessionFile)) throw new Error(`Session file not found: ${sessionFile}`);
	const normalizedFile = resolve(sessionFile);
	for (const existing of runtime.runningSubagents.values()) {
		if (existing.sessionFile && resolve(existing.sessionFile) === normalizedFile && !existing.ownedProcessTreeStopped) {
			throw new Error(
				`Session "${existing.name}" (${existing.agent ?? "subagent"}) is already running with id ${existing.id}. ` +
					"Use subagent_kill first or wait for confirmed process-tree settlement.",
			);
		}
	}
	const releaseSessionClaim = claimSubagentSession(sessionFile);
	let claimRetained = false;
	try {
		return await resumeClaimedSubagentSessionWithoutWidth(input, runtime, releaseSessionClaim, () => {
			claimRetained = true;
		}, observe);
	} catch (error) {
		if (!claimRetained) {
			try { releaseSessionClaim(); }
			catch (cleanupError) {
				throw error instanceof ResumeReceiptError ? error.withCleanupFailure(cleanupError) : cleanupError;
			}
		}
		throw error;
	}
}

async function resumeClaimedSubagentSessionWithoutWidth(
	input: ResumeSessionInput,
	runtime: ResumeServiceRuntime,
	releaseSessionClaim: () => void,
	markClaimRetained: () => void,
	observe?: RecordNativeDispatch,
): Promise<RunningSubagent> {
	const { sessionFile, task } = input;
	const contract = readParentLaunchContract(sessionFile);
	const budget = recoverExecutionBudget(sessionFile, contract);
	const stop = runtime.stopRunningSubagent;
	if (budget && (!observe || !stop)) throw new Error("Scheduled continuation requires graph accounting and native stop control.");
	const launchMetadata = contract.launchMetadata;
	const metadata = {
		mode: launchMetadata.mode,
		agent: launchMetadata.agent,
		name: launchMetadata.name,
		autoExit: launchMetadata.autoExit,
		parentClosePolicy: launchMetadata.parentClosePolicy,
		blocking: launchMetadata.blocking,
		async: launchMetadata.async,
	};
	const worktree = resolveResumeWorktree(contract);
	const invocationMetadataSource = worktree
		? { ...launchMetadata, agent: worktree.agent ?? launchMetadata.agent, cwd: worktree.worktreePath }
		: launchMetadata;
	const invocationMetadata = resolveResumeLaunchMetadataForInvocation(
		invocationMetadataSource,
		input.model,
		input.thinking,
		runtime.modelRegistry,
	);
	const resumedAutoExit = metadata.mode === "background" ? true : invocationMetadata?.autoExit ?? metadata.autoExit ?? true;
	const resumedInvocationMetadata =
		metadata.mode === "background" && invocationMetadata
			? { ...invocationMetadata, autoExit: resumedAutoExit }
			: invocationMetadata;
	const shouldPersistInvocationMetadata = invocationMetadata && invocationMetadata !== invocationMetadataSource;
	const targetAgent = worktree?.agent ?? launchMetadata.agent;
	const targetCwd = worktree?.worktreePath ?? launchMetadata.cwd;
	const writerProfile = resolveWriterProfileKind(targetAgent);
	const directWriteRoot = writerProfile === "direct" ? canonicalizeWriteRoot(targetCwd) : undefined;
	if (writerProfile === "direct" && contract.directWriteRoot !== directWriteRoot) {
		throw new Error(`Cannot resume direct writer '${targetAgent}': its canonical cwd differs from the trusted launch contract.`);
	}
	if (writerProfile !== "direct" && contract.directWriteRoot !== undefined) {
		throw new Error(`Cannot resume session ${sessionFile}: unexpected direct-writer root in its launch contract.`);
	}
	const targetDefs = targetAgent
		? loadAgentDefaultsFromDefinitions(targetAgent, undefined, targetCwd, resolveSubagentCwd)
		: null;
	assertResumeDefinitionSafe(contract, targetDefs);
	const callerEnv = parseSpawnEnv(process.env);
	const targetSpawning =
		launchMetadata?.spawnableAgents === true ? true : (launchMetadata?.spawnableAgents ?? false);
	const spawnPolicy = resolveSpawnPolicy({
		callerAgent: callerEnv.callerAgent,
		targetAgent: targetAgent ?? "",
		callerBudget: callerEnv.callerBudget,
		callerSpawnable: callerEnv.callerSpawnable,
		targetSpawning,
		targetSpawnDepth: launchMetadata?.spawnBudget ?? 0,
		targetSpawnWidth: undefined,
		targetVisibleTo: ["all"],
		envDepthCeiling: callerEnv.envDepthCeiling,
		envWidthCeiling: callerEnv.envWidthCeiling,
	});
	if (!spawnPolicy.allowed) {
		throw new Error(`Error: ${spawnPolicy.reason ?? "Spawn policy denied this target."}`);
	}
	const narrowedSpawnBudget = narrowSpawnBudget(
		launchMetadata,
		callerEnv.callerBudget,
		callerEnv.envDepthCeiling,
	);
	const resumeSpawnEnv = buildResumeSpawnEnv(launchMetadata, narrowedSpawnBudget, spawnPolicy.effectiveWidth);
	const name = invocationMetadata?.name ?? metadata.name ?? input.name ?? "Resume";
	const displayName = input.name ?? name;

	if (metadata.mode === "interactive" && !runtime.isMuxAvailable()) {
		throw new Error(`Subagents require a supported terminal multiplexer. ${muxSetupHint()}`);
	}

	const entryCountBefore = getEntryCount(sessionFile);
	const previousTimeout = readSubagentTimeoutSidecar(sessionFile);
	const subagentDonePath = join(dirname(fileURLToPath(import.meta.url)), "..", "tools", "subagent-done.ts");
	const savedExtensions = invocationMetadata?.extensions;
	const extensionArgs = getExtensionLaunchArgs(savedExtensions, subagentDonePath, narrowedSpawnBudget > 0);
	const parityArgs = [
		...getPersistedPromptLaunchArgs(invocationMetadata),
		...(await getPersistedSessionParityArgs(invocationMetadata, metadata.mode, narrowedSpawnBudget > 0)),
		...(invocationMetadata ? [] : ["--no-approve"]),
	];
	const resumeCwd = worktree?.worktreePath ?? invocationMetadata?.cwd;
	let expandedTask = task
		? await expandSubagentTask(task, {
				enabled: invocationMetadata?.taskExpansion === "shell",
				cwd: resumeCwd ?? process.cwd(),
			})
		: undefined;

	const resumedAgent = invocationMetadata?.agent ?? metadata.agent ?? input.agent;
	const resumeEnvVars: Record<string, string> = {};
	// Restore configured env first, excluding stale spawn grants.
	if (invocationMetadata?.env) {
		const configuredEnv = parseEnvString(invocationMetadata.env);
		for (const key of [
			"PI_SUBAGENT_SPAWN_DEPTH",
			"PI_SUBAGENT_SPAWN_WIDTH",
			"PI_SUBAGENT_SPAWN_WIDTH_EFFECTIVE",
			"PI_SUBAGENT_SPAWN_BUDGET",
			"PI_SUBAGENT_SPAWNABLE",
		]) {
			delete configuredEnv[key];
		}
		Object.assign(resumeEnvVars, configuredEnv);
	}
	Object.assign(
		resumeEnvVars,
		buildAppendSystemInheritancePlan({
			inheritAppendSystem: invocationMetadata?.inheritAppendSystem === true,
			systemPromptMode: invocationMetadata?.systemPromptMode,
			systemPrompt: invocationMetadata?.systemPrompt,
			boundarySystemPrompt: invocationMetadata?.boundarySystemPrompt ? CHILD_CONTEXT_BOUNDARY_SYSTEM_PROMPT : undefined,
		}).env,
	);
	if (invocationMetadata?.agentConfigDir) {
		resumeEnvVars.PI_CODING_AGENT_DIR = invocationMetadata.agentConfigDir;
	} else if (process.env.PI_CODING_AGENT_DIR) {
		resumeEnvVars.PI_CODING_AGENT_DIR = process.env.PI_CODING_AGENT_DIR;
	}
	const denyTools = new Set<string>();
	if (launchMetadata?.denyTools?.length) {
		for (const toolName of launchMetadata.denyTools) denyTools.add(toolName);
	} else if (process.env.PI_DENY_TOOLS) {
		for (const toolName of process.env.PI_DENY_TOOLS.split(",").map((name) => name.trim()).filter(Boolean)) {
			denyTools.add(toolName);
		}
	}
	for (const toolName of resumeSpawnEnv.denyToolsToAdd) denyTools.add(toolName);
	if (denyTools.size > 0) resumeEnvVars.PI_DENY_TOOLS = [...denyTools].join(",");
	// Unconditional overrides prevent inheriting the parent's grant.
	resumeEnvVars.PI_SUBAGENT_SPAWN_BUDGET = resumeSpawnEnv.PI_SUBAGENT_SPAWN_BUDGET;
	resumeEnvVars.PI_SUBAGENT_SPAWNABLE = resumeSpawnEnv.PI_SUBAGENT_SPAWNABLE;
	resumeEnvVars.PI_SUBAGENT_SPAWN_WIDTH_EFFECTIVE = resumeSpawnEnv.PI_SUBAGENT_SPAWN_WIDTH_EFFECTIVE;
	if (savedExtensions !== undefined) {
		resumeEnvVars.PI_SUBAGENT_EXTENSIONS = savedExtensions.join(",");
	} else if (process.env.PI_SUBAGENT_EXTENSIONS) {
		resumeEnvVars.PI_SUBAGENT_EXTENSIONS = process.env.PI_SUBAGENT_EXTENSIONS;
	}
	resumeEnvVars[PI_SUBAGENT_SKILL_VISIBILITY] = getSkillVisibilitySpec(invocationMetadata?.skills);
	if (process.env.PI_SUBAGENT_ENABLE_SET_TAB_TITLE === "1") {
		resumeEnvVars.PI_SUBAGENT_ENABLE_SET_TAB_TITLE = "1";
	}
	resumeEnvVars[PI_SUBAGENT_CONTEXT_WARN_THRESHOLD] = invocationMetadata?.contextWarnThreshold ?? "";
	resumeEnvVars[PI_SUBAGENT_CONTEXT_WARN_STEP] = invocationMetadata?.contextWarnStep ?? "";
	// Restore role timeout policy; only fall back to the prior verdict if it was not persisted.
	const resumeStartTime = Date.now();
	const resumedTimeout = invocationMetadata?.timeout ?? previousTimeout?.budget?.timeoutSeconds;
	const resumedIdleTimeout = invocationMetadata?.idleTimeout ?? previousTimeout?.budget?.idleTimeoutSeconds;
	resumeEnvVars[PI_SUBAGENT_TIMEOUT] = resumedTimeout ? String(resumedTimeout) : "";
	resumeEnvVars[PI_SUBAGENT_IDLE_TIMEOUT] = resumedIdleTimeout ? String(resumedIdleTimeout) : "";
	resumeEnvVars[PI_SUBAGENT_TIMEOUT_WARN_THRESHOLD] = invocationMetadata?.timeoutWarnThreshold ?? "";
	if (resumedTimeout || resumedIdleTimeout) {
		resumeEnvVars[PI_SUBAGENT_TIMEOUT_STARTED_AT] = String(resumeStartTime);
	}
	resumeEnvVars.PI_SUBAGENT_NAME = invocationMetadata?.name ?? name;
	resumeEnvVars.PI_SUBAGENT_AGENT = resumedAgent ?? "";
	resumeEnvVars.PI_SUBAGENT_CAPABILITY_HASH = contract.capabilityBinding?.sha256 ?? "";
	resumeEnvVars[BUDGET_HASH_ENV] = budget?.sha256 ?? "";
	resumeEnvVars[BUDGET_CONTINUATION_ENV] = budget ? "1" : "";
	resumeEnvVars.PI_SUBAGENT_SESSION = sessionFile;

	const resumedAsync = input.forceSynchronous ? false : (invocationMetadata?.async ?? metadata.async ?? true);
	resumeEnvVars.PI_SUBAGENT_AUTO_EXIT = resumedAutoExit ? "1" : "";
	resumeEnvVars.PI_PACKAGE_DIR = "";
	resumeEnvVars.PI_ARTIFACT_PROJECT_ROOT = getArtifactStorageRoot();

	const id = Math.random().toString(16).slice(2, 10);
	const running: RunningSubagent = {
		id,
		name,
		task: task ?? "resumed session",
		agent: resumedAgent,
		mode: metadata.mode,
		executionState: "running",
		deliveryState: "detached",
		parentClosePolicy: invocationMetadata?.parentClosePolicy ?? metadata.parentClosePolicy ?? "terminate",
		async: resumedAsync,
		blocking: resumedAsync === false,
		autoExit: resumedAutoExit,
		reportContextUsage: invocationMetadata?.reportContextUsage ?? true,
		...resolveSubagentTimeoutState({
			timeout: resumedTimeout,
			idleTimeout: resumedIdleTimeout,
			timeoutWarnThreshold: invocationMetadata?.timeoutWarnThreshold,
			onTimeout: invocationMetadata?.onTimeout ?? (previousTimeout?.blocksResume ? "block-resume" : undefined),
		}),
		startTime: resumeStartTime,
		scheduledBudgetHash: budget?.sha256,
		ownedProcessTreeStopped: false,
		sessionFile,
		launchEntryCount: entryCountBefore,
		modelContextWindow: runtime.getContextWindow(invocationMetadata?.modelRef),
		modelRef: invocationMetadata?.modelRef,
		launchMetadata: resumedInvocationMetadata,
		...(worktree
			? {
					worktree: {
						repoRoot: worktree.repoRoot,
						baseRevision: worktree.baseRevision,
						worktreePath: worktree.worktreePath,
					},
				}
			: {}),
	};

	cleanupCompletedAgents(1);
	if (getRetainedSessionAdmission(sessionFile)) {
		throw new Error(`Session ${sessionFile} has an unsettled retained execution lease; confirmed process-tree stop proof is required before resume.`);
	}
	let confirmedContext = false;
	const receipt = beginObservedExecution(input.parentSession, {
		kind: "resume", owner: name, role: resumedAgent, toolCall: input.toolCall, overlay: input.overlay,
		...(budget ? { scheduledResume: { identity: budget.identity, useContext: context => {
			expandedTask = (expandedTask ?? "Continue the same unfinished scheduled task without repeating completed operations.") + context;
			confirmedContext = true;
		} } } : {}),
	}, budget ? facts => {
		if (budget.deadline <= Date.now()) throw new Error("Cumulative execution deadline expired before continuation.");
		const bind = observe!(facts);
		if (!confirmedContext || !bind) throw new Error("Scheduled continuation has no trusted task and receipt binding.");
		return bind;
	} : observe, metadata.mode === "background");
	if (budget && !receipt) throw new Error("Scheduled continuation requires a native execution receipt.");
	const releaseAdmission = (() => {
		try { return localAdmission.acquire(invocationMetadata?.modelRef, resumedAsync, directWriteRoot); }
		catch (error) {
			if (!receipt) throw error;
			receipt.outcome("not_started");
			throw new ResumeReceiptError(receipt.id, "not_started", resumeAdmissionFailureMessage(error), error);
		}
	})();
	receipt?.admitted(releaseAdmission.reservationId);
	const releaseExecutionResources = combineAdmissionRelease(releaseAdmission, releaseSessionClaim,
		(resource) => receipt?.released(resource));
	const releaseSessionExecution = () =>
		releaseRetainedSessionAdmission(sessionFile, releaseExecutionResources);
	retainSessionAdmission(sessionFile, releaseExecutionResources);
	let launchAttempted = false;
	let confirmedPreSpawnFailure = false;
	try {
	// Clear stale exit/timeout verdicts only after the plan and admission were authorized.
	clearSubagentExitSidecar(sessionFile);
	clearSubagentTimeoutSidecar(sessionFile);
	if (metadata.mode === "background") {
		launchResumedBackgroundProcess(running, {
			cwd: resumeCwd ?? undefined, args: [...extensionArgs, ...parityArgs], task: expandedTask,
			env: resumeEnvVars, denyEnv: invocationMetadata?.denyEnv, admission: releaseAdmission, receipt, budgetDeadline: budget?.deadline,
			markAttempted: () => { launchAttempted = true; },
			markConfirmedPreSpawnFailure: () => { confirmedPreSpawnFailure = true; },
		});
	} else {
		const surfaceName = invocationMetadata?.sessionTitle ?? displayName;
		const backend = getMuxBackend();
		const herdrContext =
			backend === "herdr"
				? {
						policy: resolveResumeHerdrPlacementPolicy(invocationMetadata, process.env.PI_SUBAGENT_HERDR_PLACEMENT),
					}
				: undefined;
		const parentPaneId = Number(process.env.ZELLIJ_PANE_ID);
		const configuredZellijPolicy = resolveResumeZellijPlacementPolicy(
			invocationMetadata,
			process.env.PI_SUBAGENT_ZELLIJ_PLACEMENT,
		);
		const zellijContext =
			invocationMetadata?.zellijPlacementGroupKey && Number.isInteger(parentPaneId)
				? {
						groupKey: invocationMetadata.zellijPlacementGroupKey,
						parentPaneId,
						policy: configuredZellijPolicy,
					}
				: undefined;
		// Any mux action from here may start or expose the child.
		launchAttempted = true;
		const zellijTarget = backend === "zellij" ? await resolveZellijTarget() : undefined;
		const ordinarySurface = zellijTarget
			? undefined
			: await createSurface(surfaceName, {
					herdr: herdrContext,
					zellij: zellijContext,
				});
		const doneSentinelFile = getDoneSentinelFile(sessionFile, id);
		const piArgs = buildResumePiArgs(sessionFile, "interactive");
		piArgs.push(...extensionArgs, ...parityArgs);
		if (expandedTask !== undefined) {
			const taskPath = writeResumeTaskArtifact(name, expandedTask, sessionFile, resumeCwd ?? process.cwd());
			piArgs.push(`@${taskPath}`);
		}
		if (zellijTarget) resumeEnvVars.ZELLIJ_SESSION_NAME = zellijTarget.sessionName;
		if (ordinarySurface) resumeEnvVars.PI_SUBAGENT_SURFACE = ordinarySurface;
		const { command, dispose } = buildInteractiveShellCommand({
			cwd: resumeCwd ?? undefined,
			piArgs,
			envOverrides: resumeEnvVars,
			denyEnv: invocationMetadata?.denyEnv,
			doneSentinelFile,
			...(zellijTarget ? { deriveZellijPaneSurface: true } : {}),
		});
		try {
			const surface =
				ordinarySurface ??
				(await createZellijCommandSurface(surfaceName, zellijTarget!, getZellijShellCommand(command), zellijContext));
			if (!zellijTarget) {
				await new Promise<void>((resolve) => setTimeout(resolve, runtime.getShellReadyDelayMs()));
				sendShellCommand(surface, command);
			}
			running.surface = surface;
			running.doneSentinelFile = doneSentinelFile;
			running.zellijTarget = zellijTarget;
		} catch (error) {
			// Nothing consumed the capsule; do not leave credentials behind.
			dispose();
			throw error;
		}
	}

	if (shouldPersistInvocationMetadata) {
		if (invocationMetadata.modelSource === "resume-override") {
			writeSubagentModelStateEntries(sessionFile, invocationMetadata);
		}
		if (resumedInvocationMetadata) writeSubagentLaunchMetadataEntry(sessionFile, resumedInvocationMetadata);
	}
	runtime.runningSubagents.set(id, running);
	runtime.startWidgetRefresh();

	const watcherAbort = new AbortController();
	running.abortController = watcherAbort;
	const completion = (
		metadata.mode === "background"
			? runtime.watchBackgroundSubagent(running, runtime.getWatcherSignal(running, watcherAbort))
			: runtime.watchSubagent(running, runtime.getWatcherSignal(running, watcherAbort))
	).then((result) => {
		receipt?.recordResult(result);
		if (receipt) receipt.outcome(result.ping ? "pinged" : getSubagentCompletionStatus(result, running));
		terminalAdmissionCleanup.settle(running, releaseSessionExecution);
		return result;
	}, (error: unknown) => {
		receipt?.outcome("watcher_failed");
		throw error;
	});

	running.completionPromise = budget && stop ? trackScheduledCompletion(running, completion, budget.deadline, budget.resultBytes, stop, receipt?.id ?? id) : completion;
	markClaimRetained();
	return running;
	} catch (error) {
		if (!launchAttempted || confirmedPreSpawnFailure) {
			receipt?.outcome("not_started");
			const failure = receipt && new ResumeReceiptError(receipt.id, "not_started", "Resume failed before the child started.", error);
			try { releaseSessionExecution(); }
			catch (cleanupError) { throw failure ? failure.withCleanupFailure(cleanupError) : cleanupError; }
			throw failure ?? error;
		}
		receipt?.outcome("launch_uncertain");
		markClaimRetained();
		const warning = "Resume may have started the child; admission lease retained. Inspect and stop the child explicitly before removing the lease.";
		if (receipt) throw new ResumeReceiptError(receipt.id, "launch_uncertain", `${warning} Do not retry.`, error);
		const message = error instanceof Error ? error.message : String(error);
		throw new Error(`${message} ${warning}`, { cause: error });
	}
}
