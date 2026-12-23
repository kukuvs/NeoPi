import type { BudgetMetric, BudgetProfile, BudgetSnapshot } from "./execution-budget.ts";
import type { BudgetLedger } from "./execution-budget-binding.ts";

export const usageComponents = ["input", "output", "cacheRead", "cacheWrite"] as const;
export type UsageComponents = NonNullable<BudgetLedger["usageTotals"]>;

/** SDK-normalized input excludes cache reads/writes. Reasoning is already part of output. */
export function normalizedUsage(value: unknown): UsageComponents | undefined {
	if (!value || typeof value !== "object") return;
	const raw = value as Record<string, unknown>;
	if (usageComponents.some(key => typeof raw[key] !== "number" || !Number.isFinite(raw[key]) || (raw[key] as number) < 0)) return;
	const result = Object.fromEntries(usageComponents.map(key => [key, raw[key]])) as UsageComponents;
	const sum = usageComponents.reduce((total, key) => total + result[key], 0);
	// The SDK initializes an all-zero usage placeholder before provider metadata arrives.
	if (!Number.isFinite(sum) || sum <= 0 || raw.totalTokens !== undefined && raw.totalTokens !== sum) return;
	return result;
}

export function budgetNumbers(profile: BudgetProfile, snapshot: BudgetSnapshot, selected?: BudgetMetric[]): string {
	const values: Record<BudgetMetric, number> = { toolCalls: snapshot.toolCalls, tokens: snapshot.tokens,
		elapsedMs: Math.max(0, Date.now() - snapshot.startedAt), contextPercent: snapshot.lastContextPercent,
		resultBytes: snapshot.resultBytes, retries: snapshot.retries, stagnationCalls: snapshot.stagnationCalls };
	return (selected ?? Object.keys(values) as BudgetMetric[]).map(metric => {
		const hard = profile.limits[metric];
		return `${metric}: used=${values[metric]}, recommended=${profile.advisory?.[metric] ?? "unset"}, warning=${profile.warning?.[metric] ?? "unset"}, hard=${hard ?? "unset"}, remaining=${hard === undefined ? "unset" : Math.max(0, hard - values[metric])}`;
	}).join("; ");
}

export function budgetReview(profile: BudgetProfile, ledger: BudgetLedger, reasons: BudgetMetric[]): string {
	const components = ledger.usageTotals ? JSON.stringify(ledger.usageTotals) : "unavailable for legacy ledger";
	return `Budget review required: ${reasons.join(", ")}. ${budgetNumbers(profile, ledger.snapshot, reasons)}. ` +
		`Known cumulative tokens=${ledger.snapshot.tokens}; normalized components=${components}; context occupancy=${ledger.snapshot.lastContextTokens} tokens (${ledger.snapshot.lastContextPercent}%), not cumulative spend. ` +
		reasons.map(metric => `Emit <budget-review metric="${metric}" reason="specific useful progress and remaining bounded work"/>`).join("; ") +
		" before continuing, or <budget-handoff/> to checkpoint for the coordinator. No metadata tool is needed. Acknowledgment does not increase any hard limit. Coordinator must verify checkpoint facts and authorize a fresh bounded attempt if hard-exhausted, never reset this ledger.";
}

export function unknownUsage(ledger: BudgetLedger): string {
	return `Provider usage is unavailable or invalid for ${ledger.usagePending?.length ?? 0} completed message(s). Known cumulative tokens are at least ${ledger.snapshot.tokens}, not zero; total spend is unknown. Tools remain blocked until trusted SDK metadata for the same message arrives. Do not query metadata using blocked tools or acknowledge away unknown spend. Emit <budget-handoff/> for coordinator inspection if metadata cannot arrive. No automatic retry or ledger reset.`;
}
