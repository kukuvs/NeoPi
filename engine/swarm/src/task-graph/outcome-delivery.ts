import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Box, Text } from "@earendil-works/pi-tui";
import { gateFrontier, mandatory, missingProof, taskState } from "./graph.ts";
import { JOURNAL, type Branch, type Journal } from "./journal.ts";
import { clean, objectiveTitle } from "./presentation.ts";
import type { Task } from "./graph.ts";
import type { Transition } from "./schema.ts";

export const OUTCOME_ENTRY = "pi-subagents.swarm-outcome";
export const OUTCOME_REPORT = "pi-subagents.swarm-outcome-report";
interface Card { finish: string; outcome: "SUCCESS" | "PARTIAL" | "BLOCKED"; title: string; summary: string; blocker?: string; next?: string }
const body = (s: string) => s.split(/\r\n?|\n/u).map(clean).join("\n").trim();
const MAX_REPORT_BYTES = 12 * 1024;
const truncationMarker = (count: number) => `\n\nTask details omitted: ${count} entries did not fit within the 12 KiB UTF-8 report limit.`;
const taskLine = (g: NonNullable<Journal["graph"]>, required: Set<string>, t: Task) => {
	const accepted = t.acceptance && t.acceptance.revision === t.revision;
	const status = accepted ? "ACCEPTED" : taskState(g, t, required);
	const artifact = accepted ? t.acceptance?.artifact : t.artifact;
	const proofs = accepted ? t.evidence.filter(e => e.taskRevision === t.acceptance!.revision && t.acceptance!.evidence.includes(e.evidence))
		.map(e => `${e.evidence}: ${e.kind}:${e.target}=${e.status} (${e.ref})`) :
		t.evidence.filter(e => e.taskRevision === t.revision && e.artifact === t.artifact).map(e => `${e.kind}:${e.target}=${e.status} (${e.ref})`);
	const missing = accepted ? [] : missingProof(t);
	return `- ${clean(t.id)}: ${clean(t.title)} [${status}]${t.required ? " · required" : " · optional"}` +
		(artifact ? `\n  Artifact: ${clean(artifact)}` : "\n  Artifact: not recorded") +
		(proofs.length ? `\n  ${accepted ? "Accepted evidence IDs" : "Current evidence"}: ${proofs.map(clean).join("; ")}` : "\n  Evidence: none recorded") +
		(missing.length ? `\n  Missing current proof: ${missing.map(clean).join(", ")}` : "") +
		(t.blocker ? `\n  Task blocker: ${clean(t.blocker.kind)} | ${clean(t.blocker.ref)} | ${clean(t.blocker.reason)} | Next: ${clean(t.blocker.nextInput)}` : "");
};
export function buildOutcomeReport(g: NonNullable<Journal["graph"]>) {
	const required = mandatory(g), accepted = g.tasks.filter(t => t.acceptance?.revision === t.revision);
	const remaining = g.tasks.filter(t => !t.acceptance || t.acceptance.revision !== t.revision);
	const acceptedRequired = accepted.filter(t => required.has(t.id)).length;
	const frontier = gateFrontier(g);
	const critical = [`${g.finish!.outcome}: ${objectiveTitle(g)}`, "", `Outcome summary: ${body(g.finish!.summary)}`,
		"", `Accepted required tasks: ${acceptedRequired}/${required.size}; accepted total: ${accepted.length}`,
		`Unaccepted tasks: ${remaining.length} total; ${remaining.filter(t => required.has(t.id)).length} required`,
		...(g.finish!.blocker ? ["", `Objective blocker: ${clean(g.finish!.blocker.kind)} | ${clean(g.finish!.blocker.ref)} | ${clean(g.finish!.blocker.reason)}`, `Next action: ${clean(g.finish!.blocker.nextInput)}`] : []),
		...(frontier.unresolved.length ? ["", `Unresolved native dispatches: ${frontier.unresolved.map(n => `#${n}`).join(", ")}`] : []),
		...(frontier.pendingChecks ? ["", "Verification limitation: one or more current checks remain pending."] : []),
		"", g.finish!.outcome === "SUCCESS" ? "Verification: Task Graph acceptance and native execution gate passed for this objective. This report does not claim independent verification beyond recorded evidence." :
			"Verification: outcome is not complete. Only the Task Graph's current recorded evidence and execution state are represented; no unrecorded checks or artifacts are claimed."];
	let result = critical.join("\n");
	const details = [...(accepted.length ? ["", "Accepted deliverables (required and optional):", ...accepted.map(t => taskLine(g, required, t))] : []),
		...(remaining.length ? ["", "Unaccepted task details (required and optional):", ...remaining.map(t => taskLine(g, required, t))] : [])];
	let omitted = 0;
	for (let i = 0; i < details.length; i++) {
		const line = details[i];
		if (Buffer.byteLength(`${result}\n${line}${truncationMarker(24)}`, "utf8") > MAX_REPORT_BYTES) {
			omitted = details.slice(i).filter(x => x.startsWith("- ")).length;
			break;
		}
		result += `\n${line}`;
	}
	if (omitted) result += truncationMarker(omitted);
	return result;
}

/** Accepted finish and chat presentation are separate entries. The exact journal digest,
 * not the mutable objective/outcome label or tool args, qualifies a report for delivery. */
export function registerOutcomeDelivery(pi: ExtensionAPI) {
	pi.registerEntryRenderer<Card>(OUTCOME_ENTRY, (entry, _options, theme) => {
		const card = entry.data;
		if (!card || !["SUCCESS", "PARTIAL", "BLOCKED"].includes(card.outcome) ||
			typeof card.title !== "string" || typeof card.summary !== "string") return undefined;
		const box = new Box(1, 1, line => theme.bg("customMessageBg", line));
		const header = `${theme.fg("accent", theme.bold("Swarm outcome"))}  ${theme.fg(card.outcome === "SUCCESS" ? "success" : "error", card.outcome)}`;
		box.addChild(new Text([header, theme.bold(clean(card.title)), "", body(card.summary) || "No printable summary supplied.",
			...(typeof card.blocker === "string" ? [`\nBlocker: ${clean(card.blocker)}`] : []),
			...(typeof card.next === "string" ? [`Next: ${clean(card.next)}`] : [])].join("\n"), 0, 0));
		return box;
	});
	let attempts: { id: string; card: number; report: number } | undefined;
	let local: string | undefined;
	const anchorIndex = (s: Journal, b: Branch) => b.findLastIndex(e => e.type === "custom" && e.customType === JOURNAL &&
		(e.data as Transition | undefined)?.revision === s.boundaryAt && (e.data as Transition | undefined)?.event?.action === "finish");
	return {
		// Fresh accepted finishes in this runtime may be reported even in a fork.
		accepted(s: Journal) { local = s.digest; },
		publish(ctx: ExtensionContext, s: Journal, b: Branch, fork = false) {
			const g = s.graph, finish = g?.finish;
			if (s.corrupt || !g || !finish || finish.outcome === "SUCCESS" && !g.nativeCoverage) return;
			const at = anchorIndex(s, b), anchor = b[at];
			if (anchor?.type !== "custom") return;
			const id = (anchor.data as Transition).digest;
			const isReport = (e: Branch[number]) => e.type === "custom" && e.customType === OUTCOME_ENTRY && (e.data as Card | undefined)?.finish === id;
			const isSummary = (e: Branch[number]) => e.type === "custom_message" && e.customType === OUTCOME_REPORT &&
				(e.details as { finish?: string } | undefined)?.finish === id;
			const reportExists = b.slice(at + 1).some(isSummary);
			const cardExists = b.slice(at + 1).some(isReport);
			const reportElsewhere = ctx.sessionManager.getEntries().some(e => isSummary(e) && ctx.sessionManager.getBranch(e.id).some(p => p.id === anchor.id));
			const cardElsewhere = ctx.sessionManager.getEntries().some(e => isReport(e) && ctx.sessionManager.getBranch(e.id).some(p => p.id === anchor.id));
			// Never backfill an inherited or abandoned finish into the fork's current chat.
			if (id !== local && (fork || (g.origin ? g.origin.session !== ctx.sessionManager.getSessionId() : ctx.sessionManager.getHeader()?.parentSession))) return;
			// Recovery is deliberately not retrospective. Within the accepting run,
			// ordinary assistant text is independent of the authoritative card: even
			// another extension's follow-up reply does not carry this finish identity.
			if (id !== local && b.slice(at + 1).some(e => e.type === "custom_message" && !isSummary(e) || e.type === "message" && e.message.role === "user")) return;
			const counts = () => attempts?.id === id ? attempts : { id, card: 0, report: 0 };
			if (!reportExists && !reportElsewhere && counts().report < 2) {
				attempts = { ...counts(), report: counts().report + 1 };
				try { pi.sendMessage({ customType: OUTCOME_REPORT, content: buildOutcomeReport(g), display: true, details: { finish: id, outcome: finish.outcome } }, { triggerTurn: false }); }
				catch {
					ctx.ui.notify("Swarm outcome accepted, but the normal report could not be confirmed. See /tasks.", "warning");
				}
			}
			if (!cardExists && !cardElsewhere && counts().card < 2) {
				attempts = { ...counts(), card: counts().card + 1 };
				try {
					pi.appendEntry<Card>(OUTCOME_ENTRY, { finish: id, outcome: finish.outcome,
						title: objectiveTitle(g), summary: body(finish.summary), blocker: finish.blocker && clean(finish.blocker.reason),
						next: finish.blocker && clean(finish.blocker.nextInput) });
				} catch {
					ctx.ui.notify("Swarm outcome accepted, but chat card delivery could not be confirmed. See /tasks.", "warning");
				}
			}
		},
	};
}
