import { randomUUID } from "node:crypto";
import type { AgentDefaults } from "../agents/definitions.ts";
import type { RunningSubagent, SubagentParamsInput } from "../types.ts";
import type { ReceiptBatchItem } from "../runtime/execution-receipt.ts";
import { AdmissionRefusedError } from "../runtime/admission-refusal.ts";
import { isConfirmedNotStarted } from "../runtime/launch-failure.ts";
import { getSpawnWidthLimit, releaseSlots, tryAcquireSlots } from "../runtime/spawn-width.ts";
import { markSubagentBatchBlocking } from "../runtime/state.ts";
import { resolveVerifierCandidateCount } from "../vf/criteria.ts";
import { createBatchLaunchReport, type BatchAttemptReport } from "./batch-launch-report.ts";
import type { SubagentToolRuntime } from "./subagent-tools.ts";

export interface PreparedBatchChild {
 child: SubagentParamsInput;
 agentDefs: AgentDefaults | null;
 blocking: boolean;
 warning?: { message: string } | null;
 preflightFailure?: unknown;
}

/** Each child retains its input index and native receipt identity. Never retries a failed child. */
export async function executePreparedBatch(input: {
 prepared: PreparedBatchChild[]; signal?: AbortSignal;
 launch(entry: PreparedBatchChild, receipt: { executionBatchItem: ReceiptBatchItem; onExecutionId(id: string): void }): Promise<RunningSubagent>;
 observe(running: RunningSubagent): void;
 runtime: Pick<SubagentToolRuntime, "getLaunchedSubagentResult" | "startWidgetRefresh">;
 capacityRefusal(): ReturnType<typeof createBatchLaunchReport>;
}) {
 const { prepared, runtime, signal } = input;
 const costs = prepared.map(e => e.preflightFailure !== undefined ? 0 : e.agentDefs?.llmAsVerifier === true ? resolveVerifierCandidateCount(e.agentDefs.llmAsVerifierCandidates) : 1);
 const total = costs.reduce((a, b) => a + b, 0);
 if (total && !tryAcquireSlots(total, getSpawnWidthLimit())) return input.capacityRefusal();
 let unclaimed = total;
 const batchId = randomUUID(), attempts: BatchAttemptReport[] = [];
 const hasBlockingChild = prepared.some(e => e.preflightFailure === undefined && e.blocking);
 if (prepared.length > 1 && hasBlockingChild) markSubagentBatchBlocking();
 try {
  for (const [index, entry] of prepared.entries()) {
   const attempt: BatchAttemptReport = { index }; attempts.push(attempt);
   if (entry.preflightFailure !== undefined || signal?.aborted) {
    attempt.failure = entry.preflightFailure ?? new Error("Batch cancelled before this child was dispatched.");
    attempt.notStarted = true;
    continue;
   }
   try {
    const running = await input.launch(entry, { executionBatchItem: { batchId, index }, onExecutionId: id => { attempt.executionId = id; } });
    attempt.running = running; unclaimed -= costs[index];
    try { input.observe(running); } catch (error) { attempt.observerFailure = error instanceof Error ? error.message : String(error); }
   } catch (error) {
    attempt.failure = error ?? new Error("Launch rejected without an error value.");
    if (!(error instanceof AdmissionRefusedError) && !isConfirmedNotStarted(error)) {
     // A native call may have spawned. Keep its local width reservation as well as native admission.
     unclaimed -= costs[index];
    }
   }
  }
 } finally { releaseSlots(unclaimed); }
 const warnings = prepared.map(e => e.warning?.message ?? "");
 try { runtime.startWidgetRefresh(); } catch (error) { warnings.push(`Widget refresh failed: ${error instanceof Error ? error.message : String(error)}`); }
 const active = attempts.filter((a): a is BatchAttemptReport & { running: RunningSubagent } => !!a.running);
 const settled = await Promise.allSettled(active.map(async a => runtime.getLaunchedSubagentResult(a.running, a.running.async === false ? undefined : signal)));
 active.forEach((a, i) => { a.result = settled[i]; });
 return createBatchLaunchReport({ launched: active.map(a => a.running), prepared, settled, launchFailure: undefined,
  observerFailures: [], hasBlockingChild, warningPrefix: warnings.filter(Boolean).join("\n\n"), attempts });
}
