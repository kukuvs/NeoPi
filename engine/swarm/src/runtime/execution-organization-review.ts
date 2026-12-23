import type { BudgetProfile, BudgetSnapshot } from "./execution-budget.ts";

/** Durable organization signals are evidence for coordinator reassessment, not efficiency scores. */
export interface OrganizationHistory {
  compactions: string[];
  recoveries: number;
  peakContextPercent: number;
}
export function organizationHistory(value?: OrganizationHistory): OrganizationHistory {
  if (!value) return { compactions: [], recoveries: 0, peakContextPercent: 0 };
  if (!Array.isArray(value.compactions) || value.compactions.length > 128 ||
    value.compactions.some(id => typeof id !== "string" || !id || id.length > 160) ||
    !Number.isSafeInteger(value.recoveries) || value.recoveries < 0 ||
    !Number.isFinite(value.peakContextPercent) || value.peakContextPercent < 0 || value.peakContextPercent > 100)
    throw new Error("Invalid durable execution organization history.");
  return structuredClone(value);
}
export function organizationReview(profile: BudgetProfile, snapshot: BudgetSnapshot, history: OrganizationHistory, now = Date.now()): string | undefined {
  const due = (metric: "toolCalls" | "tokens" | "elapsedMs" | "contextPercent" | "stagnationCalls" | "retries", value: number) =>
    profile.warning?.[metric] !== undefined && value >= profile.warning[metric]!;
  const effort = [due("toolCalls", snapshot.toolCalls) && "tool calls", due("tokens", snapshot.tokens) && "cumulative tokens",
    due("elapsedMs", Math.max(0, now - snapshot.startedAt)) && "elapsed time"].filter(Boolean);
  if (!effort.length) return;
  const signals = [due("contextPercent", Math.max(history.peakContextPercent, snapshot.lastContextPercent)) && "high context occupancy",
    history.compactions.length >= 2 && "repeated compaction", history.recoveries >= 2 && "repeated recovery",
    due("stagnationCalls", snapshot.stagnationCalls) && "operations without novel progress",
    due("retries", snapshot.retries) && "repeated failed operations"].filter(Boolean);
  if (!signals.length) return;
  return `Organization reassessment: ${effort.join(", ")} at assigned warning levels together with ${signals.join(", ")}. ` +
    "This is not a finding of inefficiency and context occupancy alone never triggers this gate. Preserve checkpoint facts, changes, checks and specific remaining work. " +
    "Coordinator must compare a fresh bounded microtask/handoff with justified continuation of an indivisible task within the remaining task envelope. " +
    "Do not repeatedly resume this execution or reset cumulative costs. A warning acknowledgment cannot waive organization reassessment.";
}
