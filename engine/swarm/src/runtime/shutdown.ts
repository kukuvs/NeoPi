import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { CompletedSubagentResult, ParentClosePolicy, ParentShutdownAction, RunningSubagent } from "../types.ts";
import { clearSubagentShutdownTimer } from "./state.ts";

export type ShutdownSubagentsOptions = {
	escalationMs?: number;
};

export interface ShutdownRuntime {
	runningSubagents: Map<string, RunningSubagent>;
	completedSubagentResults: Map<string, CompletedSubagentResult>;
	parentCloseEscalationMs: number;
	updateWidget(): void;
	closeRunningSurface(running: RunningSubagent): Promise<void>;
}

export function terminateBackgroundChildProcess(running: RunningSubagent, signal: NodeJS.Signals): void {
	const windowsRunning = running as RunningSubagent & {
		windowsJobCancelFile?: string;
		ownedProcessTreeStopped?: boolean;
	};
	const pid = running.childProcess?.pid;
	if (pid === undefined) return;
	if (!Number.isSafeInteger(pid) || pid <= 0) {
		running.timeoutKillFailed = true;
		return;
	}
	if (process.platform === "win32") {
		if (!windowsRunning.windowsJobCancelFile) running.timeoutKillFailed = true;
		if (windowsRunning.windowsJobCancelFile && windowsRunning.ownedProcessTreeStopped !== true) {
			try {
				writeFileSync(windowsRunning.windowsJobCancelFile, "cancel\n", { encoding: "utf8", flag: "wx" });
				if (signal !== "SIGKILL") return;
			} catch (error) {
				if (!(typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST")) {
					running.timeoutKillFailed = true;
				}
				if (signal !== "SIGKILL" && running.timeoutKillFailed !== true) return;
			}
			// The helper did not acknowledge cancellation before escalation. taskkill
			// is only a last resort and cannot prove that Job Object teardown drained.
			running.timeoutKillFailed = true;
		}
		const configuredRoot = process.env.SystemRoot;
		const systemRoot = configuredRoot && isAbsolute(configuredRoot) ? configuredRoot : "C:\\Windows";
		const taskkillPath = join(systemRoot, "System32", "taskkill.exe");
		const result = spawnSync(taskkillPath, ["/PID", String(pid), "/T", "/F"], {
			shell: false,
			timeout: 10_000,
			windowsHide: true,
			stdio: "ignore",
		});
		if (result.error || result.status !== 0) running.timeoutKillFailed = true;
		return;
	}
	try {
		process.kill(-pid, signal);
	} catch {
		running.childProcess!.kill(signal);
	}
}

function abortBackgroundSubagent(running: RunningSubagent, escalationMs: number): void {
	if (running.abortController) {
		running.abortController.abort();
		return;
	}

	terminateBackgroundChildProcess(running, "SIGTERM");
	if (!running.childProcess?.pid) return;
	clearSubagentShutdownTimer(running);
	running.shutdownTimer = setTimeout(() => {
		running.shutdownTimer = undefined;
		terminateBackgroundChildProcess(running, "SIGKILL");
	}, escalationMs);
	running.shutdownTimer.unref?.();
}

async function terminateInteractiveSubagent(running: RunningSubagent, runtime: ShutdownRuntime): Promise<void> {
	running.abortController?.abort();
	try {
		await runtime.closeRunningSurface(running);
	} catch {
		running.timeoutKillFailed = true;
	}
}

export async function shutdownSubagentsForParentExit(
	runtime: ShutdownRuntime,
	options: ShutdownSubagentsOptions = {},
): Promise<
	Array<{
		id: string;
		policy: ParentClosePolicy;
		action: ParentShutdownAction;
	}>
> {
	const escalationMs = options.escalationMs ?? runtime.parentCloseEscalationMs;
	const actions: Array<{
		id: string;
		policy: ParentClosePolicy;
		action: ParentShutdownAction;
	}> = [];

	const agents = [...runtime.runningSubagents.values()];
	// Revoke every child's delivery before the first asynchronous surface close.
	// A later child may finish while an earlier interactive child is closing.
	for (const agent of agents) {
		clearSubagentShutdownTimer(agent);
		agent.allowSteerDelivery = false;
		agent.resultOwner = undefined;
		agent.deliveryState = "detached";
	}

	for (const agent of agents) {
		if (agent.parentClosePolicy === "continue") {
			actions.push({
				id: agent.id,
				policy: agent.parentClosePolicy,
				action: "continue",
			});
			continue;
		}

		actions.push({
			id: agent.id,
			policy: agent.parentClosePolicy,
			action: "terminate",
		});
		if (agent.mode === "interactive") {
			await terminateInteractiveSubagent(agent, runtime);
		} else {
			abortBackgroundSubagent(agent, escalationMs);
		}
	}

	runtime.runningSubagents.clear();
	runtime.completedSubagentResults.clear();
	runtime.updateWidget();
	return actions;
}
