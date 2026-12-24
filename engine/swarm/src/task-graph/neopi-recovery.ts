import { dispatchSettled, failedExecution, gateFrontier, gateSummary, mandatory, missingProof } from "./graph.ts";
import { prepare, type Journal } from "./journal.ts";
import type { Request, Event } from "./schema.ts";

type Branch = Parameters<typeof prepare>[2];
const maxFailures = 3;

function attempts(s: Journal, request: Request, entries: Branch) {
	const id = "id" in request ? request.id : "";
	const key = [s.digest, request.action, id].join("/");
	let failures = 0;
	for (let i=entries.length-1;i>=0;i--) {
		const entry = entries[i];
		if(entry.type !== "message") continue;
		const m = entry.message;
		if (m.role === "user") break;
		if (m.role === "toolResult" && m.toolName === "task_graph" && m.isError &&
			(m.details as { recovery?: { key?: string } } | undefined)?.recovery?.key === key) failures++;
		if (failures >= maxFailures) break;
	}
	return {key,failures};
}

const limited = (r:Request)=>["evidence","update","finish","enqueue"].includes(r.action);
export function retryLimit(s: Journal, request: Request, entries: Branch) {
	if (!limited(request)) return false;
	return attempts(s,request,entries).failures >= maxFailures;
}

export function explainFailure(s: Journal, request: Request, entries: Branch, message: string, busy: boolean) {
	const {key,failures} = attempts(s,request,entries);
	const remaining = Math.max(0,maxFailures-failures-1);
	const base = {key,remaining,revision:s.revision};
	const g = s.graph;
	if(!remaining && limited(request)) return {...base,code:"RETRY_LIMIT",stop:true,
		help:"Stop this action. No automatic replay. Preserve artifacts and report unresolved work. A new observation, journal revision or owner input is required."};
	if(!g || s.corrupt || g.paused || g.cancelled || g.finish || g.overlay)
		return {...base,code:"NOT_OPEN",stop:true,help:"Do not dispatch or repeat operations. Inspect status and report the interruption."};
	const objective = g.objective, expectedRevision = s.revision;
	if("objective" in request && request.objective !== objective)
		return {...base,code:"FOREIGN_OBJECTIVE",stop:true,help:"Use status. Do not apply a different objective's mutation."};
	const task = "id" in request ? g.tasks.find(t=>t.id===request.id) : undefined;
	const summary = gateSummary(g);
	const blocked = g.dispatches.findIndex(d=>!dispatchSettled(d));
	if (busy || blocked>=0) return {...base,code:"UNSETTLED",stop:true,
		...(blocked>=0 ? {unresolved:{kind:"execution",ref:"dispatch:"+(blocked+1)}} : {}),
		help:"Await native completion; do not retry an uncertain operation. Use receipts for observed settlement, not polling."};

	const failed = g.tasks.find(t => !t.acceptance && failedExecution(g, t) && mandatory(g).has(t.id));
	if (failed && !gateFrontier(g).runnable.length && (request.action === "finish" || request.action === "update")) {
		const dispatch = failedExecution(g, failed)!;
		return {...base,code:"FAILED_EXECUTION",dispatch,ref:`dispatch:${dispatch}`,
			help:"The native execution failed or did not complete. Inspect its receipt. If it blocks delivery, finish with an execution blocker citing this dispatch and an accurate summary. A fresh attempt requires an explicit scoped handoff."};
	}

	const checks = [];
	const required = mandatory(g);
	for (const t of g.tasks) {
		if (!required.has(t.id) || t.acceptance) continue;
		for (const proof of t.evidence) {
			if(proof.status==="pass" || proof.taskRevision!==t.revision || proof.artifact!==t.artifact) continue;
			if(t.evidence.findLast(p=>p.taskRevision===t.revision && p.artifact===t.artifact &&
				p.kind===proof.kind && p.target===proof.target)!==proof) continue;
			checks.push({ref:t.id+":"+proof.evidence, status:proof.status});
		}
	}
	const check=checks[0];
	if(check && !summary.complete && (request.action==="finish" || request.action==="update")) {
		const outcome=g.tasks.some(t=>!!t.acceptance)?"PARTIAL":"BLOCKED";
		const blocker={kind:"check" as const,ref:check.ref,reason:"Current check "+check.ref+" is "+check.status+".",
			nextInput:"Resolve the outstanding check with a new verified observation before any later acceptance."};
		const next:Extract<Event,{action:"finish"}>={action:"finish",objective,expectedRevision,outcome,blocker,
			summary:"Unresolved check "+check.ref+". Mandatory acceptance is incomplete. No automatic retry."};
		// Native dry-run only. The caller must submit the request, with a faithful
		// summary of delivered and missing work, through the ordinary tool.
		prepare(s,next,entries);
		return {...base,code:"CHECK_OUTSTANDING",next,help:"If this check actually blocks delivery, finish once using this blocker and your own accurate summary (max 2400 characters). Do not retry failed operations."};
	}
	if(request.action==="evidence" && task) {
		if (task.acceptance) return {...base,code:"ALREADY_ACCEPTED",stop:true};
		const prior=task.evidence.findLast(p=>p.taskRevision===task.revision && p.artifact===task.artifact &&
			p.kind===request.kind && p.target===request.target);
		return {...base,code:!task.artifact?"ARTIFACT_REQUIRED":prior?"PRIOR_OBSERVATION":"EVIDENCE_BINDING",
			taskRevision:task.revision,artifact:task.artifact,missing:missingProof(task),
			prior:prior&&{status:prior.status,evidence:prior.evidence},
			help:!task.artifact?"Bind the observed artifact via update with reason and artifact only. Read get for the new taskRevision before evidence.":
			prior?.status==="pass"?"Do not overwrite a passing check. Inspect get before changing any artifact.":
			prior?"Only a distinct observation can replace it. Supply a new ID, a different ref, supersedes=prior.evidence and reason.":
			"Use the exact taskRevision and artifact. Omit reason and supersedes for first evidence. A failed check is not passing evidence."};
	}
	if(message.includes("durable budget") || message.includes("receipt"))
		return {...base,code:"RECEIPT_REQUIRED",stop:true,help:"Inspect receipts once. Do not retry or relaunch without verified settlement and budget charge."};
	if(request.action==="update" || request.action==="finish") return {...base,code:"OBSERVATION_REQUIRED",
		open:summary.open.slice(0,3),help:"No verified blocking check. Never invent one. For a real failed observation, bind artifact with update and reason only, get current taskRevision, record fail evidence without supersedes/reason. Use kind=check and ref=<task-id>:<evidence-id> only for current fail/pending. Avoid execution for settled dispatches. If no basis, report the gap and stop."};
	return {...base,code:"INSPECT_CURRENT",help:"Inspect current status/get; only submit a corrected request with fresh evidence. No automatic retries."};
}
