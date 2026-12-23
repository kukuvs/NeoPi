import { setTimeout as delay } from "node:timers/promises";

/** Retry only idempotent receipt-file publication, never an execution or external operation. */
export async function publishReceiptSnapshot(operation: () => Promise<void>, wait: (ms: number) => Promise<unknown> = delay): Promise<void> {
 const backoff = [10, 30, 90];
 for (let attempt = 0; ; attempt++) {
  try { await operation(); return; }
  catch (error) {
   const code = (error as NodeJS.ErrnoException | undefined)?.code;
   // Windows readers/antivirus may temporarily deny atomic replacement. Collisions,
   // missing authority and all other failures remain fail-closed without retry.
   if (!code || !["EPERM", "EACCES", "EBUSY"].includes(code) || attempt >= backoff.length) throw error;
   await wait(backoff[attempt]);
  }
 }
}
