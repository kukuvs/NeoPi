import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { need, taskById, type Graph } from "./graph.ts";
import { evaluatePlanning } from "./planning.ts";
import type { PlanningCatalog } from "./planning-adapter.ts";
import type { SwarmQueue } from "./schema.ts";
import { couplingIssue } from "./dispatch-gate.ts";


/** Preparation is mandatory for scheduled work. It does not grant launch authority. */
export async function swarmPreflight(ctx: ExtensionContext, graph: Graph, revision: number,
	queue: SwarmQueue | undefined, catalog: PlanningCatalog, guard: () => void) {
	const entries = graph.tasks.flatMap(t => t.id === queue?.id ? [queue] :
		t.swarm && !t.swarm.hold && !t.acceptance && !t.attempts?.some(a => a.id === t.swarm?.attempt) ? [t.swarm] : []);
	for (const q of entries) {
		const task = taskById(graph, q.id), notes = q.annotation;
		need(q.taskRevision === task.revision && !task.acceptance, "Queued packet changed or is already accepted.");
		need(notes.complexity && (notes.ownership?.length || notes.textOnly && !notes.ownership?.length) && notes.workUnits?.length,
			"Swarm requires explicit complexity, ownership and bounded work units.");
		const issue = couplingIssue(notes);
		need(!issue, issue ?? "Dispatch review failed.");
		for (const key of ["toolCalls", "elapsedMs", "tokens", "contextPercent", "resultBytes", "retries", "stagnationCalls"] as const) {
			const t = q.budget[key];
			need(t.recommended <= t.warning && t.warning <= t.hard && Number.isFinite(t.hard), `Invalid ${key} budget ordering.`);
		}
		need(q.budget.contextPercent.hard <= 100, "Context percentage budget cannot exceed 100.");
	}
	const names = [...new Set(entries.map(q => q.role))];
	const roles = await catalog(ctx, names);
	guard();
	need(names.every(name => roles.some(r => r.role === name)), "Queued roles must have installed, available capability contracts.");
	for (const q of entries) {
		const role = roles.find(r => r.role === q.role)!;
		need(!q.annotation.mechanical || !/sol|astra/i.test(role.defaultModel ?? "") || q.annotation.specializationReason,
			"Mechanical work on a powerful pinned role requires a task-specific specialization reason, not a model override.");
	}
	const report = evaluatePlanning(JSON.parse(JSON.stringify({ revision, provenance: "swarm-preflight", roles: roles.map(r => ({ ...r,
		defaultTier: /sol|astra/i.test(r.defaultModel ?? "") ? "powerful" : "other" })),
		tasks: graph.tasks.map(t => {
			const q = entries.find(q => q.id === t.id);
			const notes = q && (({ id: _id, ...rest }) => rest)(q.annotation);
			return { id: t.id, ...(t.parent ? { parent: t.parent } : {}), dependencies: t.dependencies, required: t.required,
				readiness: t.acceptance ? "OTHER" : q ? "PLANNED" : "READY", ...(q ? {
					attempts: [{ owner: q.owner, role: q.role }], notes,
				} : {}) };
		}) })));
	need(report.status === "ok", "Invalid swarm planning snapshot.");
	return { warnings: report.warnings.slice(0, 12), unknowns: report.unknowns.slice(0, 8),
		reviews: entries.map(q => ({ id: q.id, reason: q.review })) };
}
