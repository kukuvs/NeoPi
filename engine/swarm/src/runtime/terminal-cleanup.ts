import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { join, resolve } from "node:path";
import type { CompletedSubagentResult, RunningSubagent } from "../types.ts";
import { receiptFor } from "./execution-receipt.ts";
import { hasAdmissionWindowsJobDrainProof } from "./admission-proof.ts";
import { hasOwnedStoppedNamedWindowsJob } from "./windows-job-recovery.ts";

interface TerminalAdmission {
	running: RunningSubagent;
	release: () => void;
	child: RunningSubagent["childProcess"];
	proofFile: string | undefined;
	proofToken: string | undefined;
	recoveryVersion: 2 | undefined;
	jobName: string | undefined;
}

/** Only watcher-settled generations enter this queue. Never discover/kill arbitrary processes. */
export class TerminalAdmissionCleanup {
	private pending = new Map<string, TerminalAdmission>();
	private readonly registry: () => string;
	private retryTimer?: ReturnType<typeof setTimeout>;
	private retryAttempt = 0;
	private readonly retryDelaysMs: readonly number[];
	constructor(registry: () => string, retryDelaysMs: readonly number[] = [250, 500, 1000, 2000, 4000, 8000]) {
		this.registry = registry;
		this.retryDelaysMs = retryDelaysMs;
	}

	settle(running: RunningSubagent, release: () => void): void {
		// A newly terminal generation always receives its own bounded retry window,
		// even when older entries have already exhausted theirs.
		this.retryAttempt = 0;
		this.pending.set(resolve(running.sessionFile), {
			running, release, child: running.childProcess,
			proofFile: running.windowsJobProofFile, proofToken: running.windowsJobProofToken,
			recoveryVersion: running.windowsJobRecoveryVersion, jobName: running.windowsJobName,
		});
		this.sweep();
		this.scheduleRetry();
	}

	private scheduleRetry(): void {
		if (this.retryTimer || this.pending.size === 0 || this.retryAttempt >= this.retryDelaysMs.length) return;
		const delay = this.retryDelaysMs[this.retryAttempt++];
		this.retryTimer = setTimeout(() => {
			this.retryTimer = undefined;
			this.sweep();
			this.scheduleRetry();
		}, delay);
		this.retryTimer.unref?.();
	}

	/** Oldest first, retry a failed native release on the next launch without losing the result. */
	sweep(): number {
		let released = 0;
		for (const [key, entry] of [...this.pending].sort((a, b) => a[1].running.startTime - b[1].running.startTime)) {
			const { running, child, proofFile, proofToken, recoveryVersion, jobName } = entry;
			if (running.childProcess !== child || running.windowsJobProofFile !== proofFile || running.windowsJobProofToken !== proofToken ||
				running.windowsJobRecoveryVersion !== recoveryVersion || running.windowsJobName !== jobName) continue;
			if (!(running.ownedProcessTreeStopped === true && running.timeoutKillFailed !== true)) {
				// A delayed exact Job ACK is positive evidence even after an earlier failed kill/probe.
				if (!proofFile || !proofToken || !child?.pid) continue;
				const proof = { proofFile, proofToken, helperPid: child.pid, recoveryVersion, jobName };
				try {
					const registry = this.registry();
					if (!hasAdmissionWindowsJobDrainProof(proof, registry) && !hasOwnedStoppedNamedWindowsJob(proof, registry)) continue;
				} catch {
					// Registry/proof access is not lifecycle evidence and must not escape
					// into watcher completion or the parent turn.
					continue;
				}
				running.ownedProcessTreeStopped = true;
				running.timeoutKillFailed = false;
			}
			receiptFor(running)?.stopped(running);
			try {
				entry.release();
				this.pending.delete(key);
				released++;
			} catch {
				// Registry contention is not a failed child result. Keep the callback for retry.
			}
		}
		if (this.pending.size === 0) {
			if (this.retryTimer) clearTimeout(this.retryTimer);
			this.retryTimer = undefined;
			this.retryAttempt = 0;
		} else this.scheduleRetry();
		return released;
	}

	get size(): number { return this.pending.size; }
}

export const terminalAdmissionCleanup = new TerminalAdmissionCleanup(() => join(getAgentDir(), "pi-subagents", "admission-v1"));

/** Evict only already delivered, settled records. Never touch files, leases, active or unread work. */
export function pruneCompletedAgents(
	completed: Map<string, CompletedSubagentResult>,
	running: ReadonlyMap<string, RunningSubagent>,
	isSettled: (record: CompletedSubagentResult) => boolean,
	limit: number,
	reserveForLaunch = 0,
): string[] {
	const removed: string[] = [];
	const budget = Math.max(0, limit - running.size - reserveForLaunch);
	for (const [id, record] of completed) {
		if (completed.size <= budget) break;
		if (!record.deliveredTo || running.has(id) || !isSettled(record)) continue;
		completed.delete(id);
		removed.push(id);
	}
	return removed;
}
