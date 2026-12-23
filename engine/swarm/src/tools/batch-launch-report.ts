import { asSubagentToolResult, getSubagentBatchStopMetadata } from "../runtime/state.ts";
import type { RunningSubagent } from "../types.ts";
import { AdmissionRefusedError } from "../runtime/admission-refusal.ts";
import { executionDetails, executionReference } from "../runtime/execution-receipt.ts";
import { isConfirmedNotStarted, launchFailureDetails, LaunchFailure } from "../runtime/launch-failure.ts";

export type BatchChildReport = { name?: string; title?: string; agent?: string; task?: string };
export type BatchLaunchReport = { child: BatchChildReport };
export interface BatchAttemptReport {
 index: number;
 running?: RunningSubagent;
 failure?: unknown;
 notStarted?: boolean;
 executionId?: string;
 observerFailure?: string;
 result?: PromiseSettledResult<ReturnType<typeof asSubagentToolResult>>;
}

/** Per-input indexes are stable even when a failed middle launch is followed by a successful sibling. */
export function createBatchLaunchReport(input: {
 launched: RunningSubagent[]; prepared: BatchLaunchReport[];
 settled: PromiseSettledResult<ReturnType<typeof asSubagentToolResult>>[];
 launchFailure: unknown; observerFailures: string[]; failedExecutionId?: string;
 hasBlockingChild: boolean; warningPrefix: string; attempts?: BatchAttemptReport[];
}): ReturnType<typeof asSubagentToolResult> {
 const { launched, prepared, settled, launchFailure, observerFailures, failedExecutionId, hasBlockingChild, warningPrefix } = input;
 // Preserve callers of the legacy report API. New dispatch always supplies one indexed attempt per input.
 const attempts: BatchAttemptReport[] = input.attempts ?? prepared.map((_entry, index) => {
  if (index < launched.length) return { index, running: launched[index], result: settled[index], observerFailure: observerFailures[index] };
  if (index === launched.length && launchFailure !== undefined) return { index, failure: launchFailure, executionId: failedExecutionId };
  return { index, failure: new Error("An earlier batch launch failed."), notStarted: true };
 });
 const results = attempts.map(attempt => {
  const { index, running, failure, executionId } = attempt, child = prepared[index]?.child;
  const name = child?.name ?? `#${index + 1}`;
  let result: ReturnType<typeof asSubagentToolResult>;
  if (running) {
   result = attempt.result?.status === "fulfilled" ? attempt.result.value : asSubagentToolResult({
    isError: true, content: [{ type: "text", text: `Subagent ${name} (${running.id}) launched but result retrieval failed: ${errorText(attempt.result?.status === "rejected" ? attempt.result.reason : "result unavailable")}${executionReference(running)}` }],
    details: { id: running.id, name, status: "failed", error: errorText(attempt.result?.status === "rejected" ? attempt.result.reason : "result unavailable") },
   });
  } else {
   const refusal = failure instanceof AdmissionRefusedError ? failure : failure instanceof LaunchFailure && failure.cause instanceof AdmissionRefusedError ? failure.cause : undefined;
   const notStarted = attempt.notStarted || !!refusal || isConfirmedNotStarted(failure);
   const message = errorText(failure);
   result = asSubagentToolResult({ isError: true,
    content: [{ type: "text", text: (notStarted ? `Subagent ${name} was not launched: ${message}` :
     `Subagent ${name} launch outcome is uncertain: ${message}. Do not retry automatically; check whether it started.`) + (executionId ? `\nExecution ID: ${executionId}` : "") }],
    details: { status: notStarted ? "not_launched" : "launch_uncertain", error: message,
     ...(executionId ? { executionId } : {}), ...launchFailureDetails(failure),
     ...(notStarted ? { launchAttempted: false } : { retrySafe: false }),
     ...(refusal ? { refusalReason: refusal.reason, conflict: refusal.conflict } : {}),
     ...(refusal?.capacity ? { capacity: refusal.capacity, recovery: "wait_for_capacity" } : {}),
     ...(refusal?.conflict ? { recovery: "inspect_writer_reservation", recoveryCommand: `/admission-recovery inspect ${refusal.conflict.leaseId}`, retrySafe: false } : {}) },
   });
  }
  return { ...result, details: { ...result.details as Record<string, unknown>, ...child,
   ...(running ? executionDetails(running) : {}), ...(attempt.observerFailure ? { observerError: attempt.observerFailure } : {}) } };
 });
 const hasFailures = results.some(result => result.isError) || attempts.some(a => !!a.observerFailure);
 const texts = results.flatMap(result => result.content).filter(block => block.type === "text").map(block => block.text);
 for (const a of attempts) if (a.observerFailure) texts.push(`Subagent ${prepared[a.index]?.child.name} (${a.running?.id}) launched, but observer setup failed: ${a.observerFailure}`);
 const joined = texts.join("\n\n");
 return asSubagentToolResult({ isError: hasFailures, content: [{ type: "text", text: warningPrefix ? `${warningPrefix}\n\n${joined}` : joined }],
  details: { status: hasFailures ? "partial" : hasBlockingChild ? "batch" : "started", children: results.map(r => r.details) }, ...getSubagentBatchStopMetadata() });
}
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
