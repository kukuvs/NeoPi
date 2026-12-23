import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { dispatchSettled } from "./graph.ts";
import type { Journal } from "./journal.ts";
import { inspectDispatch, type ReceiptReader } from "./executions.ts";
import { reconcileSettledBudgetCharges, type SettledBudgetReader } from "./budget-reconciliation.ts";
import type { Event } from "./schema.ts";

export interface OwnReconciliation { priorRevision: number; revision: number; digest: string; epoch: number; input: number; uncontended: boolean }

/** Reconcile durable native settlement/measurement without rebasing over foreign branch changes. */
export async function reconcileTaskReceipts(ctx: ExtensionContext, services: {
	epoch: number; input: number; isCurrent: () => boolean; getState: () => Journal;
	lineage: (state: Journal) => boolean; lookup: ReceiptReader;
	append: (state: Journal, event: Event) => Journal; readSettledBudget?: SettledBudgetReader; ids?: ReadonlySet<string>;
}): Promise<OwnReconciliation | undefined> {
	const before = services.getState(), objective = before.graph?.objective;
	if (!services.isCurrent() || before.corrupt || !before.graph?.nativeCoverage || before.graph.finish || before.graph.cancelled || services.lineage(before)) return;
	let own = before, contended = false;
	for (const [index, dispatch] of before.graph.dispatches.entries()) {
		if (dispatchSettled(dispatch) || services.ids && !dispatch.result?.some(slot => slot.receipt && services.ids!.has(slot.receipt))) continue;
		const slots = await inspectDispatch(dispatch, ctx.sessionManager, services.lookup);
		const now = services.getState();
		if (!services.isCurrent() || now.corrupt || !now.graph || now.graph.objective !== objective ||
			now.graph.finish || now.graph.cancelled || services.lineage(now)) return;
		if (slots && now.graph.dispatches[index]?.call === dispatch.call && !dispatchSettled(now.graph.dispatches[index])) {
			if (now.digest !== own.digest || now.revision !== own.revision) contended = true;
			own = services.append(now, { action: "settle", dispatch: index + 1, slots });
		}
	}
	await reconcileSettledBudgetCharges({
		getGraph: () => { const state = services.getState(); return services.isCurrent() && !state.corrupt && !services.lineage(state) ? state.graph : undefined; },
		append: event => {
			const state = services.getState();
			if (services.isCurrent() && !state.corrupt && !services.lineage(state)) {
				if (state.digest !== own.digest || state.revision !== own.revision) contended = true;
				own = services.append(state, event);
			}
		}, readSettledBudget: services.readSettledBudget, ctx,
	});
	const after = services.getState();
	return { priorRevision: before.revision, revision: own.revision, digest: own.digest, epoch: services.epoch, input: services.input,
		uncontended: !contended && after.revision === own.revision && after.digest === own.digest && services.isCurrent() };
}
