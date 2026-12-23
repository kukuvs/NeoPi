import { Type } from "typebox";
import { EXECUTION_UUID_PATTERN, lookupExecutionReceipt, type ReceiptSession } from "../runtime/execution-receipt.ts";
import { assertTopLevelDispatch } from "../runtime/local-policy.ts";
import { asSubagentToolResult } from "../runtime/state.ts";

export const ReceiptIdParam = Type.Optional(Type.String({ minLength: 36, maxLength: 36, pattern: EXECUTION_UUID_PATTERN,
	description: "Read one observed execution receipt in the current parent session by exact execution UUID. Use alone; never use to poll, wait, launch, or recover resources." }));

/** Called only by the already-gated subagent tool, before any launch or slot handling. */
export async function inspectExecutionReceipt(params: { receiptId?: string }, session: ReceiptSession) {
	assertTopLevelDispatch();
	const details = Object.keys(params).length === 1
		? await lookupExecutionReceipt(session, params.receiptId)
		: { status: "receipt_id_must_be_used_alone" };
	return asSubagentToolResult({ content: [{ type: "text", text: JSON.stringify(details) }], details });
}
