import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getCapabilityCatalog } from "../agents/capability-catalog.ts";
import { getEffectiveAgentDefinitions } from "../agents/definitions.ts";
import { assertCapabilityDefinition } from "../launch/capability-binding.ts";
import { mandatory, need, taskState, waitingAssignments, type Graph } from "./graph.ts";
import { evaluatePlanning, type PlanningNotes, type PlanningRole, type PlanningTask } from "./planning.ts";
import { MAX_TASKS, type PlanningAnnotation } from "./schema.ts";

export type PlanningCatalog = (ctx: ExtensionContext, names: readonly string[]) => readonly PlanningRole[] | Promise<readonly PlanningRole[]>;

export const readPlanningCatalog: PlanningCatalog = (ctx, names) => {
	const requested = new Set(names);
	const entries = getCapabilityCatalog({ cwd: ctx.cwd, callerAgent: null, callerSpawnable: true })
		.filter(entry => requested.has(entry.name) && entry.spawnable);
	if (!entries.length) return [];
	const definitions = new Map(getEffectiveAgentDefinitions(ctx.cwd).filter(d => requested.has(d.name)).map(d => [d.name, d]));
	const available = new Set(ctx.modelRegistry.getAvailable().map(m => `${m.provider}/${m.id}`));
	return entries.flatMap(entry => {
		const definition = definitions.get(entry.name);
		if (!definition || !available.has(entry.defaultModel)) return [];
		try { assertCapabilityDefinition({ schemaVersion: 1, ...entry }, definition); } catch { return []; }
		// Native named launches require the exact role model/thinking. No trusted tier classification here.
		return [{ role: entry.name, tools: entry.tools, defaultModel: entry.defaultModel, thinking: entry.defaultThinking, pinned: true }];
	});
};

export async function assessPlanning(ctx: ExtensionContext, graph: Graph, revision: number,
	annotations: readonly PlanningAnnotation[], catalog: PlanningCatalog, stillCurrent: () => void) {
	const notes = new Map<string, PlanningNotes>();
	const ids = new Set(graph.tasks.map(t => t.id));
	for (const { id, ...annotation } of annotations) {
		need(ids.has(id) && !notes.has(id), "Annotations must identify distinct tasks on the selected objective.");
		notes.set(id, annotation);
	}
	const required = mandatory(graph);
	const accepted = new Set(graph.tasks.filter(t => t.acceptance).map(t => t.id));
	const snapshot = graph.tasks.map(t => {
		const state = taskState(graph, t, required);
		const waiting = waitingAssignments(graph, t);
		const planned = waiting.filter(a => !a.binding && a.taskRevision === t.revision);
		const hasPrerequisites = t.dependencies.some(id => !accepted.has(id)) ||
			graph.tasks.some(child => child.parent === t.id && required.has(child.id) && !accepted.has(child.id));
		const readiness = graph.paused || graph.finish || graph.cancelled ? "OTHER"
			: state === "RUNNING" ? (waiting.some(a => a.binding) ? "RUNNING" : hasPrerequisites ? "PENDING" : planned.length ? "PLANNED" : "OTHER")
				: state === "READY" || state === "PENDING" ? state : "OTHER";
		return { task: { id: t.id, dependencies: t.dependencies, ...(t.parent ? { parent: t.parent } : {}), required: required.has(t.id), readiness,
			...(notes.has(t.id) ? { notes: notes.get(t.id)! } : {}) } satisfies PlanningTask, planned };
	});
	// Validate caller notes (including unit edges/cycles) before touching the catalog.
	const input = { revision, provenance: "task-graph", tasks: snapshot.map(x => x.task) };
	const baseReport = evaluatePlanning(input);
	need(baseReport.status === "ok", "Invalid planning annotations or snapshot.");
	const names = [...new Set(snapshot.flatMap(x => x.planned.map(a => a.role)))];
	const bounded = names.slice(0, MAX_TASKS);
	let catalogUnavailable = false;
	let roles: readonly PlanningRole[] = [];
	if (bounded.length) {
		try { roles = (await catalog(ctx, bounded)).filter(r => bounded.includes(r.role)); }
		catch { catalogUnavailable = true; }
		stillCurrent();
	}
	const visible = new Set(roles.map(r => r.role));
	const report = roles.length ? evaluatePlanning({ ...input, roles: [...roles], tasks: snapshot.map(({ task, planned }) => ({ ...task,
		attempts: planned.filter(a => visible.has(a.role)).map(a => ({ owner: a.owner, role: a.role })),
	})) }) : baseReport;
	need(report.status === "ok", "Planning metadata unavailable.");
	const unverified = snapshot.filter(x => x.planned.some(a => !visible.has(a.role))).map(x => x.task.id);
	return { report, roles: roles.map(({ role, defaultModel, thinking, pinned }) => ({ role, defaultModel, thinking, pinned, tier: "unknown" as const })),
		unverified, catalogUnavailable, catalogLimited: names.length > bounded.length };
}

export function compactPlanning(revision: number, graph: Graph, assessment: Awaited<ReturnType<typeof assessPlanning>>) {
	const ids = new Set(graph.tasks.map(t => t.id));
	const { report, catalogUnavailable, catalogLimited, unverified } = assessment;
	const warnings = report.warnings.map(w => ({ code: w.code, evidence: w.evidence.filter(e => ids.has(e)).slice(0, 3) }));
	return { revision, status: catalogUnavailable ? "advisoryUnavailable" : "advisory", warnings,
		...(unverified.length ? { unverified: unverified.slice(0, 8) } : {}),
		truncated: report.truncated || catalogLimited || unverified.length > 8 };
}
