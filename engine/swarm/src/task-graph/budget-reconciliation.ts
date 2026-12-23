import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ScheduledPacketIdentity } from "./dependency-context.ts";
import type { Graph } from "./graph.ts";
import type { BudgetSpend, Event } from "./schema.ts";

export type SettledBudgetReader = (identity: Omit<ScheduledPacketIdentity, "evidenceHash">, receipt: string,
	ctx: ExtensionContext) => Promise<{ known: boolean; spend: BudgetSpend } | undefined>;

/** Backfill only receipts whose exact native settlement and parent-bound measurement are available. */
export async function reconcileSettledBudgetCharges(services: {
	getGraph: () => Graph | undefined;
	append: (event: Event) => void;
	readSettledBudget?: SettledBudgetReader;
	ctx: ExtensionContext;
}) {
	const readSettledBudget = services.readSettledBudget;
	if (!readSettledBudget) return;
	const graph = services.getGraph();
	if (!graph?.nativeCoverage || !graph.origin || graph.finish || graph.cancelled) return;
	for (const task of graph.tasks) {
		const q = task.swarm;
		if (!q) continue;
		const attempt = task.attempts.find(candidate => candidate.id === q.attempt);
		if (!attempt?.binding) continue;
		const dispatch = graph.dispatches[attempt.binding.dispatch - 1];
		const receipt = dispatch?.result?.[attempt.binding.index]?.receipt;
		const settlement = dispatch?.settlement?.[attempt.binding.index];
		if (!receipt || dispatch?.source !== "swarm" || !settlement || settlement.outcome === "not_started" || q.receipts?.includes(receipt)) continue;
		const identity = { objective: q.objective, origin: graph.origin, id: q.id,
			taskRevision: attempt.taskRevision, attempt: q.attempt };
		let measurement: Awaited<ReturnType<SettledBudgetReader>>;
		try { measurement = await readSettledBudget(identity, receipt, services.ctx); }
		catch { continue; } // A transient or incompatible receipt remains uncharged and retryable.
		if (!measurement) continue;
		const latest = services.getGraph();
		const latestTask = latest?.tasks.find(candidate => candidate.id === q.id);
		const latestAttempt = latestTask?.attempts.find(candidate => candidate.id === q.attempt);
		const latestBinding = latestAttempt?.binding;
		const latestReceipt = latestBinding && latest?.dispatches[latestBinding.dispatch - 1]?.result?.[latestBinding.index]?.receipt;
		const latestSettlement = latestBinding && latest?.dispatches[latestBinding.dispatch - 1]?.settlement?.[latestBinding.index];
		if (!latest || latest.objective !== identity.objective || latest.origin?.session !== identity.origin.session ||
			latest.origin?.opening !== identity.origin.opening || latestAttempt?.taskRevision !== identity.taskRevision ||
			latestTask?.swarm?.attempt !== q.attempt || latestTask?.swarm?.receipts?.includes(receipt) || latestReceipt !== receipt ||
			latestSettlement?.receipt !== receipt || latestSettlement.outcome === "not_started") continue;
		services.append({ action: "budget_charge", id: q.id, attempt: q.attempt, receipt, known: measurement.known, spend: measurement.spend });
	}
}
