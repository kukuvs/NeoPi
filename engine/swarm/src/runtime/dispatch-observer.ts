import { beginExecutionReceipt, type ReceiptBatchItem, type ReceiptSession } from "./execution-receipt.ts";
import type { ScheduledPacketIdentity } from "../task-graph/dependency-context.ts";

/** Internal native launch facts, never derived from a tool result or exposed as tool parameters. */
export interface NativeDispatch {
	kind: "launch" | "resume";
	owner?: string;
	role?: string;
	toolCall?: string;
	overlay?: true;
	swarm?: true;
	scheduledResume?: { identity: ScheduledPacketIdentity; useContext(context: string): void };
	batch?: ReceiptBatchItem;
}
export type RecordNativeDispatch = (facts: NativeDispatch) => ((receiptId: string) => void) | undefined;
export type ObserveNativeDispatch = (parent: ReceiptSession | undefined) => RecordNativeDispatch;

/** Called immediately before native admission. If accounting refuses, no child can start. */
export function beginObservedExecution(parent: ReceiptSession | undefined, facts: NativeDispatch, observe: RecordNativeDispatch | undefined, withReceipt: boolean) {
	const bind = observe?.(facts); // Journal the obligation first, including receipt-less backends.
	const receipt = withReceipt ? beginExecutionReceipt(parent, facts.kind, facts.batch) : undefined;
	if (receipt) bind?.(receipt.id);
	return receipt;
}
