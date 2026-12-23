import { writeFileSync, readFileSync, existsSync } from "node:fs";
import type { RunningSubagent, SubagentResult } from "../types.ts";
import { CHECKPOINT_SUFFIX, USAGE_SUFFIX } from "./execution-budget-binding.ts";

const utf8Prefix = (value: string, maximumBytes: number): string => {
	if (maximumBytes <= 0) return "";
	const bytes = Buffer.from(value, "utf8");
	if (bytes.length <= maximumBytes) return value;
	let end = maximumBytes;
	while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
	return bytes.subarray(0, end).toString("utf8");
};

/** Bounds worker-controlled payload bytes only. Native identity/status fields and receipt overhead are retained separately. */
export function scheduledWorkerPayloadBytes(result: SubagentResult): number {
	return Buffer.byteLength(result.summary, "utf8") +
		(result.resultContract === undefined ? 0 : Buffer.byteLength(JSON.stringify(result.resultContract), "utf8")) +
		(result.experienceCandidates === undefined ? 0 : Buffer.byteLength(JSON.stringify(result.experienceCandidates), "utf8")) +
		(result.error === "cancelled" ? 0 : result.error === undefined ? 0 : Buffer.byteLength(result.error, "utf8")) +
		(result.errorMessage === undefined ? 0 : Buffer.byteLength(result.errorMessage, "utf8")) +
		(result.ping === undefined ? 0 : Buffer.byteLength(JSON.stringify(result.ping), "utf8"));
}

/** Full results remain on disk. Only bounded worker-controlled payload travels to the coordinator. */
export function compactScheduledResult(result: SubagentResult, session: string, maximumBytes: number, continuationId?: string): SubagentResult {
	const artifact = session + (continuationId ? `.swarm-resume-result-${continuationId}.json` : ".swarm-result.json");
	writeFileSync(artifact, JSON.stringify(result), { mode: 0o600 });
	const limit = Number.isFinite(maximumBytes) ? Math.max(0, Math.floor(maximumBytes)) : 0;
	const packet: SubagentResult = { ...result };
	// Native receipt/header fields stay intact; free worker text fields live in the preserved artifact only.
	delete packet.error;
	delete packet.errorMessage;
	delete packet.ping;
	if (result.error === "cancelled") packet.error = "cancelled";
	else if (result.error || result.errorMessage) packet.exitCode = result.exitCode || 1;
	let structuredBytes = (packet.resultContract === undefined ? 0 : Buffer.byteLength(JSON.stringify(packet.resultContract), "utf8")) +
		(packet.experienceCandidates === undefined ? 0 : Buffer.byteLength(JSON.stringify(packet.experienceCandidates), "utf8"));
	// The full result is preserved at the runtime-owned artifact location above.
	// Never serialize that absolute host path into coordinator-bound worker text.
	const suffix = "\nFull worker result preserved locally. This is worker output, not coordinator acceptance.";
	const suffixBytes = Buffer.byteLength(suffix, "utf8");
	if (structuredBytes + suffixBytes > limit) {
		delete packet.resultContract;
		delete packet.experienceCandidates;
		delete packet.rejectedExperienceCandidates;
		delete packet.resultSourceVersion;
		delete packet.resultContractError;
		structuredBytes = 0;
	}
	const summaryBudget = Math.max(0, limit - structuredBytes);
	packet.summary = suffixBytes <= summaryBudget
		? utf8Prefix(result.summary, summaryBudget - suffixBytes) + suffix
		: utf8Prefix(result.summary, summaryBudget);
	return packet;
}

/** Last-resort parent evidence before native stop. Never claims an in-flight operation did not happen. */
export function preserveParentBudgetCheckpoint(session: string, reason: string) {
	const checkpoint = session + CHECKPOINT_SUFFIX;
	if (existsSync(checkpoint)) return checkpoint;
	let ledger: Record<string, unknown> = {};
	try { ledger = JSON.parse(readFileSync(session + USAGE_SUFFIX, "utf8")); } catch { /* unavailable remains unknown */ }
	writeFileSync(checkpoint, JSON.stringify({ version: 1, reason, at: Date.now(), session, binding: ledger.binding,
		completed: ledger.completed ?? [], facts: ledger.facts ?? [], changes: ledger.changes ?? [], checks: ledger.checks ?? [],
		remaining: ledger.remaining ?? ["Inspect task criteria and establish unknown operation outcomes before handoff."],
		artifacts: [session, session + USAGE_SUFFIX], snapshot: ledger.snapshot,
		uncertainOperations: ledger.inflight ?? ["Unknown: child ledger unavailable"],
		resumePolicy: "Do not repeat uncertain operations or reclaim reservations without native settlement proof." }), { flag: "wx", mode: 0o600 });
	return checkpoint;
}

/** Keep the same native wall-time backstop and compact delivery on launch and continuation. */
export function trackScheduledCompletion(running: RunningSubagent, completion: Promise<SubagentResult>, deadline: number,
	maximumBytes: number, stop: (running: RunningSubagent) => Promise<void>, continuationId?: string) {
	const timer = setTimeout(() => {
		try { preserveParentBudgetCheckpoint(running.sessionFile, "Parent enforced scheduled elapsed-time hard budget; operation outcomes may be uncertain."); }
		catch { /* stop is still required; missing evidence remains unknown */ }
		void stop(running).catch(() => {
			try { preserveParentBudgetCheckpoint(running.sessionFile, "Native stop outcome uncertain after scheduled hard budget."); } catch { /* fail closed */ }
		});
	}, Math.max(0, deadline - Date.now()));
	timer.unref();
	return completion.then(result => compactScheduledResult(result, running.sessionFile, maximumBytes, continuationId))
		.finally(() => clearTimeout(timer));
}
