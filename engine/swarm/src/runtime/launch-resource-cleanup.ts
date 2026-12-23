import type { ExecutionReceipt } from "./execution-receipt.ts";
import { settleLaunchResources } from "./launch-failure.ts";

/** Retry only exact release callbacks from a proven no-spawn branch, never the launch operation. */
export function settleConfirmedNoStart(
 admission: () => void,
 claim: (() => void) | undefined,
 receipt?: ExecutionReceipt,
 retryDelaysMs: readonly number[] = [250, 500, 1000, 2000, 4000, 8000],
) {
 let admissionDone = false, claimDone = !claim;
 const releaseAdmission = () => { if (!admissionDone) { admission(); admissionDone = true; } };
 const releaseClaim = claim ? () => { if (!claimDone) { claim(); claimDone = true; } } : undefined;
 const attempt = () => settleLaunchResources(releaseAdmission, releaseClaim, resource => receipt?.released(resource));
 const first = attempt();
 if (!claim) receipt?.released("sessionClaim");
 let index = 0;
 function schedule() {
  if (admissionDone && claimDone || index >= retryDelaysMs.length) return;
  const timer = setTimeout(() => { attempt(); schedule(); }, retryDelaysMs[index++]);
  timer.unref?.();
 }
 schedule();
 return first;
}
