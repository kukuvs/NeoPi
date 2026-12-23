import { createExecutionBudget, type BudgetMetric, type BudgetProfile } from "./execution-budget.ts";
import type { BudgetLedger } from "./execution-budget-binding.ts";
import { organizationHistory, type OrganizationHistory } from "./execution-organization-review.ts";

/** Called only after parent launch-contract, packet identity and sidecar hash validation. */
export function settledBudgetUsage(ledger: BudgetLedger | undefined, binding: string, profile: BudgetProfile, startedAt?: number, now = Date.now()) {
  // No exact usage evidence is not a zero-cost execution, even if a ledger was initialized.
  if (!ledger || ledger.usageUnknown || !ledger.usageIds.length || !ledger.usageTotals || ledger.usagePending?.length || ledger.inflight.length) return undefined;
  const snapshot = createExecutionBudget({ id: binding, profile, startedAt, snapshot: ledger.snapshot }).getSnapshot();
  if (snapshot.tokens <= 0) return undefined;
  const history = organizationHistory((ledger as BudgetLedger & { organization?: OrganizationHistory }).organization);
  return { toolCalls: snapshot.toolCalls, elapsedMs: Math.max(0, now - snapshot.startedAt), tokens: snapshot.tokens,
    contextPercent: Math.max(snapshot.lastContextPercent, history.peakContextPercent), resultBytes: snapshot.resultBytes,
    retries: snapshot.retries, stagnationCalls: snapshot.stagnationCalls };
}

export type SettledBudgetMeasurement = { known: boolean; spend: Record<BudgetMetric, number> };

/** A settled native receipt supplies stoppedAt. Unknown provider usage retains its measured lower bound. */
export function settledBudgetMeasurement(ledger: BudgetLedger, binding: string, profile: BudgetProfile, startedAt: number, stoppedAt: number): SettledBudgetMeasurement {
  if (!Number.isSafeInteger(stoppedAt) || stoppedAt < startedAt) throw new Error("Invalid settled execution clock.");
  const snapshot = createExecutionBudget({ id: binding, profile, startedAt, snapshot: ledger.snapshot }).getSnapshot();
  const history = organizationHistory((ledger as BudgetLedger & { organization?: OrganizationHistory }).organization);
  const spend = { toolCalls: snapshot.toolCalls, elapsedMs: stoppedAt - startedAt, tokens: snapshot.tokens,
    contextPercent: Math.max(snapshot.lastContextPercent, history.peakContextPercent), resultBytes: snapshot.resultBytes,
    retries: snapshot.retries, stagnationCalls: snapshot.stagnationCalls };
  const provenNoProvider = !ledger.usageUnknown && ledger.providerStarted === false && !ledger.usageIds.length && !ledger.usagePending?.length &&
    !ledger.inflight.length && snapshot.toolCalls === 0 && snapshot.tokens === 0 && snapshot.resultBytes === 0 && snapshot.retries === 0;
  return { known: provenNoProvider || !!settledBudgetUsage(ledger, binding, profile, startedAt, stoppedAt), spend };
}
