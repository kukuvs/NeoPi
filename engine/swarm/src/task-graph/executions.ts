import { randomUUID } from "node:crypto";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Check } from "typebox/value";
import type { NativeDispatch } from "../runtime/dispatch-observer.ts";
import { lookupExecutionReceipt } from "../runtime/execution-receipt.ts";
import { SUBAGENT_RESUME_TOOL_NAME, SUBAGENT_TOOL_NAME } from "../tools/tool-names.ts";
import type { Dispatch } from "./graph.ts";
import { Id, type Event, type Settlement } from "./schema.ts";

type Session = ExtensionContext["sessionManager"];
export type ReceiptReader = typeof lookupExecutionReceipt;
export const isLaunch = (name: string, input: object) => name === SUBAGENT_RESUME_TOOL_NAME ||
	(name === SUBAGENT_TOOL_NAME && !Object.hasOwn(input, "receiptId"));
export function dispatchEvent(session: string, facts: NativeDispatch, assistant?: string): Extract<Event, {action: "dispatch"}> {
	return { action: "dispatch", session, call: randomUUID(), kind: facts.kind,
		source: facts.swarm ? "swarm" : facts.overlay ? "overlay" : assistant ? "model" : "native",
		...(assistant ? { assistant, toolCall: facts.toolCall } : {}), ...(facts.batch ? { batch: facts.batch } : {}),
		slots: [{ ...(Check(Id, facts.owner) ? { owner: facts.owner } : {}), ...(Check(Id, facts.role) ? { role: facts.role } : {}) }],
	};
}
/** Never accepts an ID from the model. Requires the native mint binding and exact parent reader. */
export async function inspectDispatch(d: Dispatch, session: Session, lookup: ReceiptReader): Promise<(Settlement | null)[] | undefined> {
	if (!d.result) return undefined;
	if (d.result.every(s => s.notStarted)) return d.result.map(() => null);
	if (d.session !== session.getSessionId()) return undefined;
	let batch: string | null = null;
	const settled: (Settlement | null)[] = [];
	for (const [i, slot] of d.result.entries()) {
		if (slot.notStarted) { settled.push(null); continue; }
		if (!slot.receipt) return undefined;
		const found = await lookup(session, slot.receipt);
		if (found.status !== "receipt") return undefined;
		const r = found.receipt;
		if (r.executionId !== slot.receipt || r.kind !== d.kind || (slot.child && r.childId !== slot.child)) return undefined;
		if (d.source) {
			if (r.batchId !== (d.batch?.batchId ?? null) || r.batchIndex !== (d.batch?.index ?? null)) return undefined;
		} else if (d.kind === "launch") {
			if (!r.batchId || r.batchIndex !== i || (batch && batch !== r.batchId)) return undefined;
			batch = r.batchId;
		}
		switch (r.outcome) {
			case "not_started":
				if (r.childId || r.generationNumber || (r.reservationId && (r.admission !== "observed" || r.sessionClaim !== "observed")) ||
					// Resume claims before admission; bare refusal does not prove claim release.
					(d.kind === "resume" && r.sessionClaim !== "observed")) return undefined;
				break;
			case "completed": case "failed": case "cancelled": case "pinged":
				if (!r.childId || !r.generationNumber || r.processStop !== "observed" || r.admission !== "observed" || r.sessionClaim !== "observed") return undefined;
				break;
			default: return undefined;
		}
		settled.push({ receipt: r.executionId, generation: r.generationNumber, outcome: r.outcome });
	}
	return settled;
}
