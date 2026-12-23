import { realpathSync } from "node:fs";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { captureJournalCandidate } from "./journal-bridge.ts";
import { getExperienceHostConfiguration } from "./config.ts";
import { readJournal, type Journal } from "../../task-graph/journal.ts";
import type { Event } from "../../task-graph/schema.ts";
import { lookupExecutionReceipt, readExecutionExperienceCandidates } from "../../runtime/execution-receipt.ts";

export type AcceptedExperienceHandler = (
	ctx: ExtensionContext,
	state: Journal,
	event: Extract<Event, { action: "accept" }>,
	stillCurrent: () => void,
) => Promise<unknown>;

/** Native Task Graph acceptance is the only automatic-write entry point. */
export const captureAcceptedExperience: AcceptedExperienceHandler = async (ctx, state, event, stillCurrent) => {
	const config = getExperienceHostConfiguration();
	if (!config?.authorizeJournal) return { status: "disabled" };
	const graph = state.graph;
	const task = graph?.tasks.find(item => item.id === event.id);
	if (!graph || !task?.acceptance || task.acceptance.revision !== task.revision) return { status: "no_current_acceptance" };
	const root = realpathSync.native(ctx.cwd);
	const project = config.resolveProject(root)?.project;
	if (!project) return { status: "scope_denied" };
	const stored: unknown[] = [];
	for (const attempt of task.attempts) {
		const binding = attempt.binding;
		if (!binding || attempt.withdrawn || attempt.taskRevision !== task.revision) continue;
		const dispatch = graph.dispatches[binding.dispatch - 1];
		const slot = dispatch?.result?.[binding.index];
		const receiptId = slot?.receipt;
		if (!receiptId || slot?.notStarted) continue;
		const found = await lookupExecutionReceipt(ctx.sessionManager, receiptId);
		stillCurrent();
		if (found.status !== "receipt" || !["completed", "failed", "cancelled", "pinged"].includes(found.receipt.outcome)) continue;
		const candidates = await readExecutionExperienceCandidates(ctx.sessionManager, receiptId);
		stillCurrent();
		if (!candidates || candidates.length !== found.receipt.candidateCount) continue;
		const candidatesJson = JSON.stringify(candidates);
		for (const [index, proposal] of candidates.entries()) {
			if (!proposal.significant || proposal.project !== project || proposal.taskId !== task.id || proposal.taskRevision !== String(task.revision) ||
				proposal.role !== attempt.role || (proposal.receipt !== "pending" && proposal.receipt !== receiptId)) continue;
			try {
				const result = await captureJournalCandidate({ objective: graph.objective, expectedRevision: state.revision,
					id: task.id, taskRevision: task.revision, attempt: attempt.id, artifact: task.artifact ?? "", candidatesJson,
					index, evidence: [...task.acceptance.evidence] }, {
					root: config.root, config: () => getExperienceHostConfiguration(), session: ctx.sessionManager.getSessionId(), cwd: ctx.cwd,
					snapshot: () => { const journal = readJournal(ctx.sessionManager.getBranch()); return { graph: journal.graph, revision: journal.revision }; },
					stillCurrent, readReceipt: async id => { const receipt = await lookupExecutionReceipt(ctx.sessionManager, id); return receipt.status === "receipt" ? receipt.receipt : undefined; },
				});
				stored.push(result);
			} catch (cause) {
				stored.push({ status: "not_recorded", code: cause instanceof Error && /^[a-z_]{1,64}$/.test(cause.message) ? cause.message : "capture_failed" });
			}
		}
	}
	return { status: stored.length ? "processed" : "no_significant_receipt_bound_candidates", records: stored };
};
