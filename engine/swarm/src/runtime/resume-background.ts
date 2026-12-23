import { spawn } from "node:child_process";
import { getPiInvocation, getSubagentChildProcessEnv } from "../launch/child-command.ts";
import { resolveDenyEnvPatterns } from "../launch/child-env.ts";
import { buildResumePiArgs } from "../launch/resume.ts";
import { prepareWindowsJobLaunch } from "../launch/windows-child-job.ts";
import type { RunningSubagent } from "../types.ts";
import { AdmissionRefusedError } from "./admission-refusal.ts";
import type { ExecutionReceipt } from "./execution-receipt.ts";
import { bindAdmissionWindowsJob, type AdmissionRelease } from "./local-admission.ts";

/** A failed resume for which the parent already has an exact receipt identity. */
export class ResumeReceiptError extends Error {
	readonly executionId: string;
	readonly status: "not_started" | "launch_uncertain";

	constructor(executionId: string, status: ResumeReceiptError["status"], message: string, cause: unknown) {
		super(message, { cause });
		this.name = "ResumeReceiptError";
		this.executionId = executionId;
		this.status = status;
	}

	get report(): string {
		return `${this.message}\nExecution ID: ${this.executionId}`;
	}

	withCleanupFailure(cause: unknown): ResumeReceiptError {
		return new ResumeReceiptError(this.executionId, this.status,
			`${this.message} Native cleanup also failed; verify ownership before taking further action.`, cause);
	}
}

export function resumeAdmissionFailureMessage(error: unknown): string {
	if (error instanceof AdmissionRefusedError) {
		const capacity = error.capacity;
		if (capacity) {
			return `Resume did not start: ${capacity.scope} ${capacity.resource} capacity reached (${capacity.active}/${capacity.limit} active reservations). Wait for capacity.`;
		}
		if (error.reason === "writer_conflict") return "Resume did not start: conflicting writer reservation. Wait for confirmed process-tree settlement.";
		if (error.reason === "model_policy") return "Resume did not start: local admission requires an approved pinned model.";
	}
	return "Resume did not start: native admission was unavailable.";
}

/** Start the already-authorized background resume and bind its distinct native generation. */
export function launchResumedBackgroundProcess(running: RunningSubagent, options: {
	cwd?: string;
	args: string[];
	task?: string;
	env: Record<string, string>;
	denyEnv?: string;
	admission: AdmissionRelease;
	receipt?: ExecutionReceipt;
	budgetDeadline?: number;
	markAttempted(): void;
	markConfirmedPreSpawnFailure(): void;
}): void {
	const invocation = getPiInvocation([...buildResumePiArgs(running.sessionFile, "background"), ...options.args]);
	const windowsJob = prepareWindowsJobLaunch(invocation, invocation.args, running.parentClosePolicy === "continue" ? 0 : process.pid);
	if (options.budgetDeadline !== undefined && Date.now() >= options.budgetDeadline)
		throw new Error("Cumulative execution deadline expired before continuation launch.");
	running.windowsJobCancelFile = windowsJob?.cancelFile;
	running.windowsJobProofFile = windowsJob?.proofFile;
	running.windowsJobProofToken = windowsJob?.proofToken;
	running.windowsJobRecoveryVersion = windowsJob?.recoveryVersion;
	running.windowsJobName = windowsJob?.jobName;
	running.ownedProcessTreeStopped = false;
	options.markAttempted();
	let child: ReturnType<typeof spawn>;
	try {
		child = spawn(windowsJob?.command ?? invocation.command, windowsJob?.args ?? invocation.args, {
			...(options.cwd ? { cwd: options.cwd } : {}),
			detached: true,
			windowsHide: true,
			stdio: running.parentClosePolicy === "continue" ? ["pipe", "ignore", "ignore"] : ["pipe", "pipe", "pipe"],
			env: getSubagentChildProcessEnv(invocation, options.env, resolveDenyEnvPatterns(options.denyEnv)),
		});
	} catch (error) {
		options.markConfirmedPreSpawnFailure();
		throw error;
	}
	if (options.task !== undefined) child.stdin?.end(options.task);
	else child.stdin?.end();
	child.unref();
	running.childProcess = child;
	bindAdmissionWindowsJob(options.admission, running);
	options.receipt?.bind(running);
	const rememberTail = (current: string | undefined, chunk: Buffer) => `${current ?? ""}${chunk.toString()}`.slice(-4000);
	child.stdout?.on("data", chunk => { running.stdoutTail = rememberTail(running.stdoutTail, chunk); });
	child.stderr?.on("data", chunk => { running.stderrTail = rememberTail(running.stderrTail, chunk); });
}
