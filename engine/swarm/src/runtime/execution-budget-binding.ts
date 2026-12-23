import { createHash } from "node:crypto";
import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ParentLaunchContract } from "../launch/launch-contract.ts";
import type { SwarmQueue } from "../task-graph/schema.ts";
import { createExecutionBudget, type BudgetMetric, type BudgetProfile, type BudgetSnapshot } from "./execution-budget.ts";

export const BUDGET_SUFFIX = ".swarm-budget.json";
export const USAGE_SUFFIX = ".swarm-usage.json";
export const CHECKPOINT_SUFFIX = ".swarm-checkpoint.json";
export const BUDGET_HASH_ENV = "PI_SUBAGENT_EXECUTION_BUDGET_HASH";
export const BUDGET_CONTINUATION_ENV = "PI_SUBAGENT_EXECUTION_BUDGET_CONTINUATION";
export const budgetMetrics: BudgetMetric[] = ["toolCalls", "elapsedMs", "tokens", "contextPercent", "resultBytes", "retries", "stagnationCalls"];
export const budgetHash = (value: string) => createHash("sha256").update(value).digest("hex");
/** Normalize only lexical spelling. Never equate different files via symlinks or case folding. */
export const sameBudgetSession = (left: string, right: string) =>
	typeof left === "string" && typeof right === "string" && resolve(left) === resolve(right);
const exactHash = /^[a-f0-9]{64}(?![\s\S])/;

function marker(path: string) {
	try { return lstatSync(path); } catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
}
function readSidecar(path: string, maximumBytes: number) {
	const stat = marker(path);
	if (!stat?.isFile() || stat.nlink !== 1 || stat.size < 1 || stat.size > maximumBytes) throw new Error("Unavailable or unsafe execution budget sidecar.");
	const bytes = readFileSync(path);
	if (bytes.length !== stat.size) throw new Error("Execution budget sidecar changed during read.");
	return bytes.toString("utf8");
}
export function hasBudgetMarkers(session: string) {
	return [BUDGET_SUFFIX, USAGE_SUFFIX, CHECKPOINT_SUFFIX].some(suffix => !!marker(session + suffix));
}
function parentDeadline(startedAt: number, elapsedMs: number) {
	const deadline = startedAt + elapsedMs;
	if (!Number.isSafeInteger(startedAt) || startedAt <= 0 || !Number.isFinite(elapsedMs) || !Number.isFinite(deadline) || deadline <= startedAt)
		throw new Error("Invalid trusted execution clock.");
	return deadline;
}
export function bindExecutionBudget(session: string, budget: SwarmQueue["budget"], capabilityHash: string, startedAt?: number) {
	if (startedAt !== undefined) parentDeadline(startedAt, budget.elapsedMs.hard);
	const raw = JSON.stringify(startedAt === undefined ? { version: 1, session, capabilityHash, budget }
		: { version: 2, session, capabilityHash, budget, startedAt });
	writeFileSync(session + BUDGET_SUFFIX, raw, { flag: "wx", mode: 0o600 });
	return budgetHash(raw);
}
export function readBoundBudget(session: string, expected: string | undefined, capabilityHash: string | undefined) {
	if (!expected || !exactHash.test(expected)) throw new Error("Missing or changed execution budget binding.");
	const raw = readSidecar(session + BUDGET_SUFFIX, 8192);
	if (budgetHash(raw) !== expected) throw new Error("Missing or changed execution budget binding.");
	const contract = JSON.parse(raw) as { version: number; session: string; capabilityHash: string; budget: SwarmQueue["budget"]; startedAt?: number };
	if ((contract.version !== 1 && contract.version !== 2) || !sameBudgetSession(contract.session, session) || contract.capabilityHash !== (capabilityHash ?? ""))
		throw new Error("Execution budget identity mismatch.");
	if (contract.version === 1 && contract.startedAt !== undefined) throw new Error("Invalid legacy execution clock.");
	const deadline = contract.version === 2 ? parentDeadline(contract.startedAt!, contract.budget.elapsedMs.hard) : undefined;
	const profile = { rationale: contract.budget.rationale, mode: (contract.budget as { mode?: "time-first" }).mode, limits: {}, advisory: {}, warning: {} } as BudgetProfile;
	for (const key of budgetMetrics) {
		const limit = contract.budget[key];
		if (!(limit.recommended <= limit.warning && limit.warning <= limit.hard)) throw new Error("Invalid execution budget threshold order.");
		profile.limits[key] = limit.hard;
		profile.advisory![key] = limit.recommended;
		profile.warning![key] = limit.warning;
	}
	return { budget: contract.budget, profile, startedAt: contract.startedAt, deadline };
}
export interface BudgetLedger {
	version: 1; binding: string; snapshot: BudgetSnapshot; inflight: string[]; usageIds: string[];
	observations: string[]; completed: string[]; facts: string[]; changes: string[]; checks: string[];
	remaining: string[]; artifacts: string[]; errors: string[];
	usagePending?: string[];
	/** Sticky uncertainty when bounded telemetry history drops unresolved provider records. */
	usageUnknown?: boolean;
	/** Written by the mandatory hook before model work. Absent on legacy ledgers means unknown. */
	deadlineWarningSent?: boolean;
	providerStarted?: boolean;
	usageTotals?: { input: number; output: number; cacheRead: number; cacheWrite: number };
}
export function readBudgetLedger(session: string, binding: string, required: boolean): BudgetLedger | undefined {
	const path = session + USAGE_SUFFIX;
	if (!required && !marker(path) && !marker(session + CHECKPOINT_SUFFIX)) return;
	const ledger = JSON.parse(readSidecar(path, 256 * 1024)) as BudgetLedger;
	if (ledger.version !== 1 || ledger.binding !== binding || ledger.snapshot?.id !== binding) throw new Error("Execution ledger binding mismatch.");
	for (const key of ["inflight", "usageIds", "observations", "completed", "facts", "changes", "checks", "remaining", "artifacts", "errors"] as const)
		if (!Array.isArray(ledger[key]) || ledger[key].some(item => typeof item !== "string")) throw new Error("Malformed execution ledger.");
	if (ledger.usagePending !== undefined && (!Array.isArray(ledger.usagePending) || ledger.usagePending.some(id => typeof id !== "string")))
		throw new Error("Malformed pending usage ledger.");
	for (const key of ["usageUnknown", "deadlineWarningSent"] as const)
		if (ledger[key] !== undefined && typeof ledger[key] !== "boolean") throw new Error("Malformed execution telemetry flags.");
	if (ledger.providerStarted !== undefined && typeof ledger.providerStarted !== "boolean") throw new Error("Malformed provider lifecycle ledger.");
	if (ledger.usageTotals !== undefined && ["input", "output", "cacheRead", "cacheWrite"].some(key => {
		const value = ledger.usageTotals?.[key as keyof NonNullable<BudgetLedger["usageTotals"]>];
		return typeof value !== "number" || !Number.isFinite(value) || value < 0;
	})) throw new Error("Malformed usage component ledger.");
	return ledger;
}

/** Never adopt a digest from child-owned data. The checkpoint is evidence only, never a restore source. */
export function recoverExecutionBudget(session: string, contract: ParentLaunchContract | undefined) {
	const trusted = contract?.scheduledBudget;
	if (!trusted) {
		if (hasBudgetMarkers(session)) throw new Error("Missing trusted execution budget binding; legacy or incomplete scheduled session cannot be resumed.");
		return;
	}
	const { budget, profile, startedAt, deadline } = readBoundBudget(session, trusted.sha256, contract?.capabilityBinding?.sha256);
	if (startedAt === undefined || deadline === undefined) throw new Error("Missing trusted parent execution clock; legacy scheduled session cannot be resumed.");
	const ledger = readBudgetLedger(session, trusted.sha256, true)!;
	const kernel = createExecutionBudget({ id: trusted.sha256, profile, startedAt, snapshot: ledger.snapshot });
	if (ledger.inflight.length || (profile.mode !== "time-first" && ledger.usagePending?.length) || kernel.check().status === "hold") throw new Error("Execution budget is exhausted or has uncertain operations/usage; inspect the checkpoint, do not retry.");
	return { identity: trusted.identity, sha256: trusted.sha256, deadline, resultBytes: profile.mode === "time-first" ? 64 * 1024 : budget.resultBytes.hard };
}