import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getSubagentDisplayTitle } from "../agents/titles.ts";
import { clearSubagentExitSidecar } from "../session/exit-sidecar.ts";
import { getSubagentToolLaunchArgs } from "../tools/policy.ts";
import type { RunningSubagent, SubagentParamsInput } from "../types.ts";
import { buildAppendSystemInheritancePlan } from "./append-system.ts";
import { getPiInvocation, getSubagentChildProcessEnv } from "./child-command.ts";
import { resolveDenyEnvPatterns } from "./child-env.ts";
import { CHILD_CONTEXT_BOUNDARY_SYSTEM_PROMPT } from "./context-boundary.ts";
import { coordinateSubagentLaunch } from "./launch-coordinator.ts";
import { PI_SUBAGENT_TIMEOUT_STARTED_AT } from "../tools/timeout-reminders.ts";
import {
	resolveSubagentNoContextFiles,
	resolveSubagentParentClosePolicy,
	resolveSubagentReportContextUsage,
	resolveSubagentTimeoutState,
} from "./policy.ts";
import {
	getApprovalLaunchArgs,
	getFlagsLaunchArgs,
	getPreparedExtensionLaunchArgs,
	getPreparedModel,
	getPreparedRoleBlock,
	getPreparedSessionLaunchArgs,
	getPreparedSkillInjection,
	getPreparedSkillLaunchArgs,
	isPreparedChildSpawningAllowed,
	type SubagentLaunchContext,
} from "./prep.ts";
import { writeTaskArtifact } from "./prompt-artifacts.ts";
import { RESULT_CONTRACT_INSTRUCTION } from "../result-contract.ts";
import { expandSubagentTask } from "./task-expansion.ts";
import { prepareWindowsJobLaunch } from "./windows-child-job.ts";
import { BUDGET_HASH_ENV } from "../runtime/execution-budget-binding.ts";

export interface BackgroundLaunchRuntime {
	getContextWindow(modelRef: string | undefined): number | undefined;
	markLaunchAttempted(): void;
	markConfirmedPreSpawnFailure(): void;
}

export interface BackgroundLaunchPlan {
	launch: Awaited<ReturnType<typeof coordinateSubagentLaunch>>;
	/** Complete child argv after the executable. */
	args: string[];
	/** The composed prompt text (role block + task); the verifier `problem`. */
	fullTask: string;
	/** Local durable task artifact reference for supervisor bookkeeping only. */
	taskArg: string;
	invocation: ReturnType<typeof getPiInvocation>;
	denyPatterns: string[];
}

/**
 * Resolve one background launch up to (but not including) the spawn. The
 * verified fan-out orchestrator reuses this to build N launches: with a
 * frozen `taskArg` the task is not re-expanded and no new artifact is
 * written, so every candidate receives byte-identical prompt bytes.
 */
export async function buildBackgroundLaunchPlan(
	params: SubagentParamsInput,
	ctx: SubagentLaunchContext,
	options: { frozenTaskArg?: string; frozenFullTask?: string; spawningDenied?: boolean } = {},
): Promise<BackgroundLaunchPlan> {
	const launch = await coordinateSubagentLaunch(params, { ...ctx, autoExit: true }, { mode: "background" });
	const { prepared, directTask } = launch;
	const subagentDonePath = join(dirname(dirname(fileURLToPath(import.meta.url))), "tools", "subagent-done.ts");
	let fullTask: string;
	if (options.frozenFullTask !== undefined) {
		// Byte-identical fan-out candidates: skip expansion entirely and reuse
		// the frozen text from candidate 1.
		fullTask = options.frozenFullTask;
	} else {
		const roleBlock = getPreparedRoleBlock(prepared);
		const modeHint = prepared.agentDefs?.autoExit
			? "Complete your task autonomously."
			: "Manual lifecycle: do not stop after your final text. After completing the task, you MUST call the subagent_done tool unless you intentionally need the human operator to terminate this session. If operator close is required, say exactly `MANUAL CLOSE REQUIRED:` followed by the reason and wait.";
		const summaryInstruction = (prepared.agentDefs?.autoExit
			? "Your FINAL assistant message should summarize what you accomplished."
			: "Your FINAL assistant message before calling subagent_done, or before asking for manual close, should summarize what you accomplished. After that final message, immediately call subagent_done.") + `\n${RESULT_CONTRACT_INSTRUCTION}`;
		const expandedTask = await expandSubagentTask(params.task, {
			enabled: prepared.agentDefs?.taskExpansion === "shell",
			cwd: prepared.runtimePaths.effectiveCwd ?? ctx.cwd,
		});
		fullTask = directTask ? expandedTask : `${roleBlock}\n\n${modeHint}\n\n${expandedTask}\n\n${summaryInstruction}`;
		const skillInjection = getPreparedSkillInjection(prepared);
		if (skillInjection) fullTask = `${skillInjection}\n\n${fullTask}`;
	}

	const args: string[] = [
		"-p",
		...getPreparedSessionLaunchArgs(prepared),
		...getPreparedExtensionLaunchArgs(prepared, subagentDonePath),
	];
	const model = getPreparedModel(prepared);
	if (model) args.push("--model", model);
	if (resolveSubagentNoContextFiles(prepared.agentDefs)) args.push("--no-context-files");

	const appendSystemPlan = buildAppendSystemInheritancePlan({
		inheritAppendSystem: launch.launchMetadata.inheritAppendSystem === true,
		systemPromptMode: launch.launchMetadata.systemPromptMode,
		systemPrompt: launch.launchMetadata.systemPrompt,
		boundarySystemPrompt: launch.boundarySystemPrompt ? CHILD_CONTEXT_BOUNDARY_SYSTEM_PROMPT : undefined,
	});
	args.push(...appendSystemPlan.promptArgs);
	args.push(...getApprovalLaunchArgs(prepared.agentDefs, "background"));
	args.push(
		...getSubagentToolLaunchArgs(
			prepared.effectiveTools,
			prepared.denySet,
			options.spawningDenied ? false : isPreparedChildSpawningAllowed(prepared),
		),
	);
	args.push(...getPreparedSkillLaunchArgs(prepared));
	args.push(...getFlagsLaunchArgs(prepared.agentDefs?.flags));

	// Preserve a durable artifact for verified-run bookkeeping/recovery while
	// sending only the task text to Pi. Absolute @file arguments leak local paths
	// into the outbound worker prompt and are rejected by the privacy guard.
	const taskArg = options.frozenTaskArg ?? `@${writeTaskArtifact(params.name, fullTask, ctx)}`;
	// Prompt text is delivered over stdin after spawn. Keeping it out of argv
	// avoids Windows command-line limits, flag injection and process-list exposure.

	return {
		launch,
		args,
		fullTask,
		taskArg,
		invocation: getPiInvocation(args),
		denyPatterns: resolveDenyEnvPatterns(prepared.agentDefs?.denyEnv),
	};
}

export async function launchBackgroundSubagent(
	params: SubagentParamsInput,
	ctx: SubagentLaunchContext,
	runtime: BackgroundLaunchRuntime,
): Promise<RunningSubagent> {
	const id = Math.random().toString(16).slice(2, 10);
	const plan = await buildBackgroundLaunchPlan(params, ctx);
	const { launch, invocation, denyPatterns } = plan;
	const { prepared, noSession } = launch;

	const startTime = Date.now();
	const { envVars, launchEntryCount } = launch;
	// The child receives the parent's clock so its launch contract and any
	// report-only continuation match the deadline the watcher enforces.
	if (prepared.agentDefs?.timeout || prepared.agentDefs?.idleTimeout) {
		envVars[PI_SUBAGENT_TIMEOUT_STARTED_AT] = String(startTime);
	}
	clearSubagentExitSidecar(prepared.subagentSessionFile);
	// Compilation and descriptor creation are preparation: a failure here proves
	// that no child model process could have started.
	const windowsJob = prepareWindowsJobLaunch(invocation, invocation.args, resolveSubagentParentClosePolicy(prepared.agentDefs) === "continue" ? 0 : process.pid);
	if (ctx.executionBudget && Date.now() >= ctx.executionBudget.startedAt + ctx.executionBudget.profile.elapsedMs.hard)
		throw new Error("Cumulative execution deadline expired before launch.");
	runtime.markLaunchAttempted();
	let child: ReturnType<typeof spawn>;
	try {
		child = spawn(windowsJob?.command ?? invocation.command, windowsJob?.args ?? invocation.args, {
			cwd: launch.forcedCwd ?? prepared.runtimePaths.effectiveCwd ?? ctx.cwd,
			detached: true,
			windowsHide: true,
			stdio:
				resolveSubagentParentClosePolicy(prepared.agentDefs) === "continue"
					? ["pipe", "ignore", "ignore"]
					: ["pipe", "pipe", "pipe"],
			env: getSubagentChildProcessEnv(invocation, envVars, denyPatterns),
		});
	} catch (error) {
		runtime.markConfirmedPreSpawnFailure();
		throw error;
	}
	child.stdin?.end(plan.fullTask);
	child.unref();
	const running: RunningSubagent & {
		ownedProcessTreeStopped?: boolean;
		windowsJobCancelFile?: string;
		windowsJobProofFile?: string;
		windowsJobProofToken?: string;
	} = {
		id,
		name: params.name,
		task: params.task,
		title: getSubagentDisplayTitle(params),
		agent: params.agent,
		mode: "background",
		executionState: "running",
		deliveryState: "detached",
		parentClosePolicy: resolveSubagentParentClosePolicy(prepared.agentDefs),
		blocking: params.blocking ?? false,
		async: params.async ?? !(params.blocking ?? false),
		autoExit: prepared.agentDefs?.autoExit ?? false,
		noSession,
		reportContextUsage: resolveSubagentReportContextUsage(prepared.agentDefs),
		...resolveSubagentTimeoutState(prepared.agentDefs),
		childProcess: child,
		startTime,
		...(ctx.executionBudget ? { scheduledBudgetHash: envVars[BUDGET_HASH_ENV] } : {}),
		sessionFile: prepared.subagentSessionFile,
		workspaceCwd: launch.forcedCwd ?? prepared.runtimePaths.effectiveCwd ?? ctx.cwd,
		launchEntryCount,
		modelContextWindow: runtime.getContextWindow(prepared.effectiveModelRef),
		modelRef: prepared.effectiveModelRef,
		launchMetadata: launch.launchMetadata,
		...(windowsJob
			? {
					ownedProcessTreeStopped: false,
					windowsJobCancelFile: windowsJob.cancelFile,
					windowsJobProofFile: windowsJob.proofFile,
					windowsJobProofToken: windowsJob.proofToken,
					windowsJobRecoveryVersion: windowsJob.recoveryVersion,
					windowsJobName: windowsJob.jobName,
				}
			: {}),
		...(launch.worktree
			? {
					worktree: {
						repoRoot: launch.worktree.repoRoot,
						baseRevision: launch.worktree.baseRevision,
						worktreePath: launch.worktree.worktreePath,
					},
				}
			: {}),
	};
	const rememberTail = (current: string | undefined, chunk: Buffer | string) =>
		`${current ?? ""}${chunk.toString()}`.slice(-4000);
	child.stdout?.on("data", (chunk) => {
		running.stdoutTail = rememberTail(running.stdoutTail, chunk);
	});
	child.stderr?.on("data", (chunk) => {
		running.stderrTail = rememberTail(running.stderrTail, chunk);
	});
	return running;
}
