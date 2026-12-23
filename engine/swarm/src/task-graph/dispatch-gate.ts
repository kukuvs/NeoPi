import type { Graph } from "./graph.ts";
import type { PlanningAnnotation } from "./schema.ts";

function dependsOn(units: NonNullable<PlanningAnnotation["workUnits"]>, from: string, target: string): boolean {
 const byId = new Map(units.map(unit => [unit.id, unit.dependsOn]));
 const visited = new Set<string>(); const pending = [...(byId.get(from) ?? [])];
 while (pending.length) {
  const id = pending.pop()!;
  if (id === target) return true;
  if (visited.has(id)) continue;
  visited.add(id); pending.push(...(byId.get(id) ?? []));
 }
 return false;
}

/** A reason is an exception only when it describes the technical boundary and split risk. */
export function couplingIssue(annotation: PlanningAnnotation): string | undefined {
 const units = annotation.workUnits ?? [];
 if ((annotation.complexity === "T3" || annotation.complexity === "T4") && !annotation.couplingReview)
  return "T3/T4 concentrated work requires structured couplingReview with sharedBoundary, splitRisk, and jointValidation, even when assigned to one worker.";
 const independent = units.some((unit, i) => units.slice(i + 1).some(other =>
  !dependsOn(units, unit.id, other.id) && !dependsOn(units, other.id, unit.id)));
 if (independent && !annotation.couplingReview)
  return "Dispatch review: work units can progress independently. Split them into separately owned packets, or provide structured technical review (sharedBoundary, splitRisk, jointValidation).";
 if (annotation.couplingReview && Object.values(annotation.couplingReview).some(value => value.trim().length < 24))
  return "Dispatch review: each couplingReview field must contain a substantive, task-specific technical explanation (at least 24 characters).";
 return undefined;
}

/** Complex objectives use their journaled scheduler path, not untracked direct launches. */
export function needsSwarmRoute(graph: Graph): boolean {
 const required = new Set(graph.tasks.filter(task => task.required).map(task => task.id));
 let changed = true;
 while (changed) {
  changed = false;
  for (const task of graph.tasks) if (required.has(task.id)) {
   for (const id of [...task.dependencies, ...(task.parent ? [task.parent] : [])])
    if (!required.has(id)) { required.add(id); changed = true; }
  }
 }
 const pending = [...required].filter(id => !graph.tasks.find(task => task.id === id)?.acceptance);
 return pending.length > 1 || graph.tasks.some(task => task.required && task.dependencies.length > 0);
}
