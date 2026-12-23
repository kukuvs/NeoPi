import { isDeepStrictEqual } from "node:util";
import { readParentLaunchContract } from "../launch/launch-contract.ts";
import type { ScheduledPacketIdentity } from "../task-graph/dependency-context.ts";
import { lookupSettledBudgetBinding, type ReceiptSession } from "./execution-receipt.ts";
import { readBoundBudget, readBudgetLedger } from "./execution-budget-binding.ts";
import { settledBudgetMeasurement } from "./settled-budget-usage.ts";

/** Resolve only parent-authored receipt paths after native settlement. Unavailable evidence can be retried, never guessed. */
export async function readSettledExecutionBudget(parent: ReceiptSession, receipt: string,
  expected: Omit<ScheduledPacketIdentity, "evidenceHash">, home?: string) {
  const saved = await lookupSettledBudgetBinding(parent, receipt, home);
  if (!saved) return undefined;
  try {
    const { evidenceHash: _hash, ...identity } = saved.identity;
    if (!isDeepStrictEqual(identity, expected)) return undefined;
    const contract = readParentLaunchContract(saved.sessionFile);
    if (contract.scheduledBudget?.sha256 !== saved.sha256 || !isDeepStrictEqual(contract.scheduledBudget.identity, saved.identity)) return undefined;
    const bound = readBoundBudget(saved.sessionFile, saved.sha256, contract.capabilityBinding?.sha256);
    if (bound.startedAt === undefined) return undefined;
    const ledger = readBudgetLedger(saved.sessionFile, saved.sha256, true);
    if (!ledger || ledger.inflight.length) return undefined; // An unresolved external operation is not merely missing token telemetry.
    return settledBudgetMeasurement(ledger, saved.sha256, bound.profile, bound.startedAt, saved.stoppedAt!);
  } catch { return undefined; }
}
