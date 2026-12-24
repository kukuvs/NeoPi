import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { dispatchSettled, failedExecution, need, requireCompletedExecution, taskById } from "./graph.ts";
import { prepare, type Branch, type Journal } from "./journal.ts";
import { inspectDispatch, type ReceiptReader } from "./executions.ts";
import type { Event, Request } from "./schema.ts";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

type Grouped = Extract<Request, {action: "open" | "review"}>;

/** Recognize an identical observation without appending another journal event. */
export function observationReplay(s: Journal, r: Request) {
	if ((r.action !== "evidence" && r.action !== "accept") || !s.graph || s.graph.objective !== r.objective ||
		s.graph.paused || s.graph.cancelled || s.graph.finish) return false;
	const t = s.graph.tasks.find(t => t.id === r.id);
	if (!t || t.revision !== r.taskRevision || t.artifact !== r.artifact) return false;
	if (r.action === "accept") return !!t.acceptance && isDeepStrictEqual([...t.acceptance.evidence].sort(), [...r.evidence].sort());
	const p = t.evidence.findLast(p => p.taskRevision === t.revision && p.artifact === t.artifact && p.kind === r.kind && p.target === r.target);
	return !!p && p.evidence === r.evidence && p.taskRevision === r.taskRevision && p.artifact === r.artifact && p.kind === r.kind && p.target === r.target &&
		p.status === r.status && p.ref === r.ref && p.supersedes === r.supersedes && p.reason === r.reason;
}

// Validate the entire sequence without publishing a prefix on invalid model input.
// Each durable event still goes through the normal guarded journal append.
export function packetEvents(s: Journal, r: Grouped, b: Branch, session: string): Event[] {
	const {objective, expectedRevision} = r;
	const events: Event[] = [];
	let preview = s;
	function add(event: Event) {
		preview = prepare(preview, event, b).next;
		events.push(event);
	}
	if (r.action === "open") {
		add({action:"open", objective, expectedRevision, packet:r.packet, nativeCoverage:true,
			origin:{session, opening:randomUUID()}, user:b.findLast(e=>e.type === "message" && e.message.role === "user")?.id});
		for (const packet of r.children ?? []) add({action:"create", objective, expectedRevision:preview.revision, packet});
	} else {
		need(s.graph && !s.graph.paused && !s.graph.cancelled && !s.graph.finish, "No open graph to review.");
		const task = taskById(s.graph,r.id);
		// Binding an artifact advances the task revision once. An exact accepted
		// replay may carry the pre-binding revision, but can never write events.
		const acceptedReplay = !!task.acceptance && task.revision === r.taskRevision + 1;
		need((task.revision === r.taskRevision || acceptedReplay) && !task.state, "Task revision changed or task is blocked.");
		requireCompletedExecution(s.graph, task);
		need(!task.artifact || task.artifact === r.artifact, "Review artifact differs from the current bound artifact.");
		need(new Set(r.proofs.map(p => `${p.kind}:${p.target}`)).size === r.proofs.length, "Duplicate review target.");
		const identity = {objective, id:r.id, artifact:r.artifact};
		if (!task.artifact) add({...identity, action:"update", expectedRevision:preview.revision, reason:r.reason});
		const taskRevision = taskById(preview.graph!, r.id).revision;
		const evidence: string[] = [];
		for (const proof of r.proofs) {
			const current = taskById(preview.graph!, r.id);
			const prior = current.evidence.findLast(p => p.taskRevision === taskRevision && p.artifact === r.artifact && p.kind === proof.kind && p.target === proof.target);
			if (prior?.status === "pass") {
				need(prior.ref === proof.ref, "A passing observation already exists for this target.");
				evidence.push(prior.evidence);
				continue;
			}
			need(!task.acceptance, "Accepted task has no matching passing observation.");
			let id = proof.evidence;
			if (current.evidence.some(p => p.evidence === id)) {
				// A single observation may support different targets. Allocate a stable
				// target-specific ID without changing or replacing any prior record.
				id = "e-" + createHash("sha256").update(JSON.stringify([r.id, taskRevision, r.artifact, proof.kind, proof.target, proof.ref])).digest("hex").slice(0, 24);
				need(!current.evidence.some(p => p.evidence === id), "Review evidence ID collision.");
			}
			add({...proof, evidence:id, ...identity, action:"evidence", taskRevision, expectedRevision:preview.revision,
				...(prior ? {supersedes:prior.evidence, reason:r.reason} : {})});
			evidence.push(id);
		}
		if (task.acceptance) {
			need(isDeepStrictEqual([...task.acceptance.evidence].sort(), [...evidence].sort()), "Review does not match accepted evidence.");
		} else add({...identity, action:"accept", taskRevision, expectedRevision:preview.revision, evidence});
	}
	return events;
}

// Read only: compare durable settlements to fresh native receipts. Never mark a worker settled here.
export async function inspectReceipts(s: Journal, ctx: ExtensionContext, lookup: ReceiptReader, guard: () => void) {
	const g = s.graph;
	need(g?.nativeCoverage && g.dispatches.length > 0, "No native dispatches to verify.");
	const verified: number[] = [], unresolved: number[] = [], stale: number[] = [];
	for (const [i,d] of g.dispatches.entries()) {
		if (!dispatchSettled(d)) { unresolved.push(i+1); continue; }
		const observed = await inspectDispatch(d, ctx.sessionManager, lookup);
		guard();
		// A read-only receipt view cannot rewrite a durable settlement. Report stale
		// observations so the coordinator can preserve the gap without retry loops.
		if (!observed || !isDeepStrictEqual(observed, d.settlement ?? d.result?.map(() => null))) {
			stale.push(i + 1); continue;
		}
		verified.push(i+1);
	}
	guard();
	return {objective:g.objective, revision:s.revision, verified, unresolved, stale,
		tasks:g.tasks.map(t=>({id:t.id, taskRevision:t.revision, accepted:!!t.acceptance, failedDispatch:failedExecution(g,t),
			criteria:t.criteria.map(x=>x.id), outputs:t.outputs.map(x=>x.id)}))};
}


export function historyPage(s: Journal, r: Extract<Request,{action:"history"}>) {
	const offset = r.offset ?? 0, entries = Object.values(s.objectives ?? {});
	return { revision: s.revision, current: s.graph?.objective, objectives: entries.slice(offset, offset + 8).map(x => ({
		objective: x.graph!.objective, paused: x.graph!.paused, cancelled: x.graph!.cancelled, finish: x.graph!.finish,
		consumed: x.automatic?.assistants.length, openedAt: x.openedAt,
	})), nextOffset: entries.length > offset + 8 ? offset + 8 : undefined };
}

export const packetGuidance = {
	description: "Coordinator-only branch journal. For a known plan use ONE open with children (array of full child packets including parent, dependencies, required, reason) in dependency order. Do not recreate those children. After automatic reports arrive use ONE read-only receipts(objective) for all dispatches and current revisions. Verified dispatches need NO individual reconcile or status. Use reconcile only for unresolved dispatches after settlement. Prefer review for complete verified packets: ONE review per task replaces update(artifact) + all evidence + accept; supply CURRENT taskRevision (initially 1), artifact, reason and a separate observed pass proof for every criterion and output. Use the returned graph revision. Use manual events for incomplete/failed checks. Each enqueue annotation MUST include complexity, ownership and workUnits. Open a fresh objective for each independent user request, retaining earlier objectives. Resume previous work only through confirmed owner controls; do not reopen it under a new ID. Create bounded Task Packets, plan attempts matching native launch name+role, record exact-revision result/check evidence, reconcile native executions, accept and finish. Use enqueue to prepare bounded packets with ownership, decomposition review and either a default five-minute time-first allocation or an explicit hard budget profile; allocations above five minutes require a specific review reason. Then schedule(enabled:true,width) to dispatch ready packets automatically through existing native controls. Dependencies require acceptance, not worker completion. schedule(enabled:false) stops future launches without terminating active work. Status/list are compact; get one packet. Use read-only assess on the selected objective/revision for substantive multi-work plans, with optional task-keyed planning annotations. All mutations require a sole tool call and current objective/revision.",
promptSnippet: "Track objectives, bounded swarm queues and coordinator acceptance using a branch-local Task Graph; scheduling never grants scope or bypasses native controls.",
promptGuidelines: [
	"For independent streams use open.children, assess, enqueue each and schedule. After automatic reports, call receipts once, then review each verified task independently and finish (summary max 2400 characters). Do not poll or call status/get for facts already returned by receipts. Use task_graph for scoped executable work that needs tracked acceptance, not discussion. Capture the user's actual goal, required work, scope, and criteria before dispatch. Plan attempts before native launches; run workers only through existing controls.",
	"For independent components prefer separate enqueue packets with unique owners and nonconflicting ownership. A packet containing independent work units requires a causal coupling reason. Review planning warnings explicitly. Keep pinned role models unchanged. Scheduling and input interruption preserve user control; an explicit schedule true rearms the queue. Budget holds require inspection of the saved checkpoint and settled outcomes before an explicit fresh-attempt handoff, never automatic retry. Time-first retries preserve cumulative elapsed spend; unknown token/call metrics remain telemetry, not a time-budget reset.",
	"After native reconciliation, prefer task_graph review for each fully verified task, children before parent. Never lower criteria or merge outputs to save calls. With task_graph, use an exact artifact revision and observed criterion/result references, not worker PASS alone. After native completion use receipts to verify all settlements together. Only a recorded finish is an accepted outcome; do not make unsupported completion claims. Put the complete user-facing report in the sole finish call's summary; the runtime presents accepted reports in interactive chat without requesting another model turn. If waiting for the user, record a typed blocker before asking; no task control can widen authority.",
],
};
