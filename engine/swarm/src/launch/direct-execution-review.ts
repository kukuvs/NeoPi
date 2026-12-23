import type { PlanningAnnotation } from "../task-graph/schema.ts";
import { couplingIssue } from "../task-graph/dispatch-gate.ts";

export interface ExecutionReview {
 complexity: "T0" | "T1" | "T2" | "T3" | "T4";
 workUnits: { id: string; dependsOn: string[] }[];
 couplingReview?: { sharedBoundary: string; splitRisk: string; jointValidation: string };
}

/** Graphless direct launches are reserved for a declared, indivisible T0/T1 unit. */
export function directExecutionReviewIssue(value: unknown): string | undefined {
 if (!value || typeof value !== "object" || Array.isArray(value))
  return "Direct subagent launch requires executionReview with complexity and bounded workUnits. Multi-step or T2+ work must use task_graph enqueue and schedule.";
 const review = value as ExecutionReview;
 if (!/^(T0|T1|T2|T3|T4)$/.test(review.complexity) || !Array.isArray(review.workUnits) || review.workUnits.length !== 1 ||
  !review.workUnits[0] || typeof review.workUnits[0].id !== "string" || !Array.isArray(review.workUnits[0].dependsOn) || review.workUnits[0].dependsOn.length)
  return "Direct subagent launch is limited to one declared indivisible work unit. Declare multi-step work in task_graph and dispatch through schedule.";
 const requiredReview = review.couplingReview;
 if ((review.complexity === "T3" || review.complexity === "T4") && !requiredReview)
  return "T3/T4 concentrated work requires structured couplingReview with sharedBoundary, splitRisk, and jointValidation, even when assigned to one worker.";
 if (requiredReview && Object.values(requiredReview).some(value => typeof value !== "string" || value.trim().length < 24))
  return "Dispatch review: each couplingReview field must contain a substantive, task-specific technical explanation (at least 24 characters).";
 const notes = { workUnits: review.workUnits, couplingReview: review.couplingReview } as PlanningAnnotation;
 const issue = couplingIssue(notes);
 if (issue) return issue;
 if (review.complexity !== "T0" && review.complexity !== "T1")
  return "Direct subagent launch is limited to T0/T1 work. T2/T3/T4 work must be planned as task_graph packets and dispatched through schedule.";
 return undefined;
}
