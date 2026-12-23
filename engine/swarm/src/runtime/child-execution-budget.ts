import { existsSync, writeFileSync, renameSync } from "node:fs";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { createExecutionBudget, type BudgetMetric, type BudgetProfile, type ExecutionBudget } from "./execution-budget.ts";
import { writeSubagentExitSidecar } from "../session/exit-sidecar.ts";
import { BUDGET_CONTINUATION_ENV, BUDGET_HASH_ENV, USAGE_SUFFIX, CHECKPOINT_SUFFIX, budgetHash as hash,
	budgetMetrics as metrics, hasBudgetMarkers, readBoundBudget, readBudgetLedger, type BudgetLedger } from "./execution-budget-binding.ts";

import { organizationHistory, organizationReview, type OrganizationHistory } from "./execution-organization-review.ts";
import { budgetNumbers, budgetReview, normalizedUsage, unknownUsage, usageComponents } from "./execution-budget-review.ts";
export { bindExecutionBudget, BUDGET_SUFFIX } from "./execution-budget-binding.ts";
const save = (path: string, value: unknown) => {
	const tmp = path + ".tmp";
	writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
	renameSync(tmp, path);
};

/** Mandatory child hook. No new tools or capability exceptions are introduced. */
export function installExecutionBudget(pi: ExtensionAPI, env: NodeJS.ProcessEnv = process.env) {
	const session = env.PI_SUBAGENT_SESSION;
	if (!session) return;
	let profile: BudgetProfile | undefined;
	let kernel: ExecutionBudget | undefined, ledger: (BudgetLedger & { organization?: OrganizationHistory }) | undefined, active: ExtensionContext | undefined;
	let restored = false, stopped = false, fault: string | undefined, timer: ReturnType<typeof setInterval> | undefined;
	const binding = env[BUDGET_HASH_ENV] ?? "", continuation = env[BUDGET_CONTINUATION_ENV] === "1";
	const ledgerPath = session + USAGE_SUFFIX, checkpointPath = session + CHECKPOINT_SUFFIX;
	try {
		if (!binding && !continuation && !hasBudgetMarkers(session)) return;
		const bound = readBoundBudget(session, binding, env.PI_SUBAGENT_CAPABILITY_HASH);
		profile = bound.profile;
		const { startedAt } = bound;
		if (continuation && startedAt === undefined) throw new Error("Missing trusted parent execution clock on continuation.");
		ledger = readBudgetLedger(session, binding, continuation);
		restored = !!ledger;
		kernel = createExecutionBudget({ id: binding, profile, startedAt, now: Date.now, snapshot: ledger?.snapshot });
		ledger ??= { version: 1, binding, snapshot: kernel.getSnapshot(), inflight: [], usageIds: [], observations: [],
			completed: [], facts: [], changes: [], checks: [], remaining: [], artifacts: [], errors: [], usagePending: [], providerStarted: false,
			usageTotals: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
		ledger.organization = organizationHistory(ledger.organization);
		if (restored) ledger.organization.recoveries++;
		if (restored && profile.mode !== "time-first" && ledger.usagePending?.length) throw new Error("Unresolved provider usage on continuation. Inspect the checkpoint, never assume zero spend.");
		if (ledger.inflight.length) kernel.recordEvent({ type: "handoff_uncertain" });
	} catch (error) { fault = error instanceof Error ? error.message : "Invalid execution budget."; }
	function persist() {
		if (!kernel || !ledger) throw new Error("Budget unavailable.");
		ledger.snapshot = kernel.getSnapshot(); save(ledgerPath, ledger);
	}
	function checkpoint(ctx: ExtensionContext, reason: string) {
		if (stopped) return;
		stopped = true;
		if (timer) clearInterval(timer);
		try {
			if (kernel && ledger) persist();
			// An invalid continuation must not replace the earlier checkpoint with a blank snapshot.
			if (kernel && ledger || !existsSync(checkpointPath)) save(checkpointPath, { version: 1, reason, session, binding, at: Date.now(),
				completed: ledger?.completed ?? [], facts: ledger?.facts ?? [], changes: ledger?.changes ?? [], checks: ledger?.checks ?? [],
				remaining: ledger?.remaining ?? ["Coordinator must inspect the bounded task packet and remaining criteria."],
				artifacts: [...(ledger?.artifacts ?? []), session, ledgerPath], uncertainOperations: ledger?.inflight ?? [],
				resumePolicy: "Do not repeat uncertain operations. Verify their outcomes before a fresh authorized handoff.", organization: ledger?.organization, snapshot: ledger?.snapshot });
			writeSubagentExitSidecar(session!, { type: "error", errorMessage: `SWARM_CHECKPOINT: ${reason}. Handoff: ${checkpointPath}` });
		} finally { ctx.abort(); ctx.shutdown(); }
	}
	function observeContext(ctx: ExtensionContext) {
		const usage = ctx.getContextUsage();
		if (kernel && usage?.tokens != null && usage.contextWindow > 0) {
			kernel.recordEvent({ type: "usage", lastContextTokens: usage.tokens,
				contextPercent: usage.tokens * 100 / usage.contextWindow });
			if (ledger?.organization) ledger.organization.peakContextPercent = Math.max(ledger.organization.peakContextPercent, kernel.getSnapshot().lastContextPercent);
		}
	}
	function check(ctx: ExtensionContext) {
		if (stopped) return;
		if (fault || !kernel || !ledger) { checkpoint(ctx, fault ?? "Budget unavailable"); return; }
		try {
			observeContext(ctx); const decision = kernel.check(); persist();
			if (profile?.mode === "time-first" && !ledger.deadlineWarningSent && decision.status !== "hold") {
				const remaining = decision.snapshot.startedAt + profile.limits.elapsedMs - Date.now();
				const warningLead = Math.min(30_000, profile.limits.elapsedMs / 10);
				if (remaining > 0 && remaining <= warningLead && typeof pi.sendMessage === "function") {
					ledger.deadlineWarningSent = true; persist();
					pi.sendMessage({ customType: "swarm-time-warning", display: false,
						content: `Deadline in ${Math.ceil(remaining / 1000)} seconds. Finish now or preserve a compact checkpoint: completed work, results, changes, remaining work, checks and artifact references. Do not start an uncertain external operation.` }, { deliverAs: "steer" });
				}
			}
			const reassessment = profile?.mode !== "time-first" && profile && ledger.organization && organizationReview(profile, decision.snapshot, ledger.organization);
			if (reassessment && !ledger.inflight.length) { checkpoint(ctx, reassessment); return; }
			if ((decision.status === "hold" || decision.status === "checkpoint") &&
				(!ledger.inflight.length || decision.reasons.includes("elapsedMs") || decision.snapshot.handoffUncertainSince !== undefined))
				checkpoint(ctx, `Budget ${decision.status}: ${decision.reasons.join(", ")}`);
		} catch { checkpoint(ctx, "Budget persistence or accounting failed closed."); }
	}
	function chargeUsage(key: string, raw: unknown, legacyKey?: string) {
		if (!kernel || !ledger || ledger.usageIds.includes(key) || legacyKey && ledger.usageIds.includes(legacyKey)) return;
		const usage = normalizedUsage(raw);
		ledger.usagePending ??= [];
		if (!usage) {
			if (!ledger.usagePending.includes(key)) ledger.usagePending.push(key);
			if (ledger.usagePending.length > 128) {
				if (profile?.mode !== "time-first") throw new Error("Too many unresolved provider usage records.");
				ledger.usageUnknown = true; ledger.usagePending = ledger.usagePending.slice(-128);
			}
			return;
		}
		kernel.recordEvent({ type: "usage", totalTokens: kernel.getSnapshot().lastCumulativeTokens + usageComponents.reduce((sum, component) => sum + usage[component], 0) });
		if (ledger.usageTotals) for (const component of usageComponents) ledger.usageTotals[component] += usage[component];
		ledger.usagePending = ledger.usagePending.filter(id => id !== key);
		ledger.usageIds = [...ledger.usageIds, key].slice(-128);
	}
	pi.on("session_start", (event, ctx) => {
		if ((event.reason === "reload" || event.reason === "resume") && !restored && !fault) {
			fault = "Missing cumulative execution ledger on reload or resume."; kernel = ledger = undefined;
		}
		active = ctx; check(ctx);
		if (!stopped) { timer = setInterval(() => active && check(active), 250); timer.unref(); }
	});
	pi.on("session_compact", (event, ctx) => {
		active = ctx;
		try {
			const entry = event?.compactionEntry;
			if (!fault && kernel && ledger && entry) {
				chargeUsage(`compaction:${entry.id}`, entry.usage);
				if (ledger.organization && !ledger.organization.compactions.includes(entry.id)) {
					if (ledger.organization.compactions.length >= 128) {
						if (profile?.mode !== "time-first") throw new Error("Organization compaction history exhausted.");
						ledger.organization.compactions = ledger.organization.compactions.slice(-127);
					}
					ledger.organization.compactions.push(entry.id);
				}
				persist();
			}
			check(ctx);
		} catch { checkpoint(ctx, "Compaction usage accounting failed closed."); }
	});
	pi.on("session_shutdown", () => { if (timer) clearInterval(timer); active = undefined; });
	pi.on("tool_call", (event, ctx) => {
		active = ctx;
		if (fault || stopped || !kernel || !ledger) return { block: true, reason: "Execution budget is held. Inspect the checkpoint, never retry uncertain operations." };
		try {
			observeContext(ctx);
			const decision = kernel.beforeToolCall();
			const reassessment = profile?.mode !== "time-first" && profile && ledger.organization && organizationReview(profile, decision.snapshot, ledger.organization);
			if (reassessment) { persist(); checkpoint(ctx, reassessment); return { block: true, reason: reassessment }; }
			if (decision.status !== "allow") {
				persist();
				if (decision.status !== "acknowledge") {
					checkpoint(ctx, `Budget exhausted: ${decision.reasons.join(", ")}`);
					return { block: true, reason: `Execution budget held: ${budgetNumbers(profile!, ledger.snapshot, decision.reasons)}. Inspect ${checkpointPath}; hard limits cannot be acknowledged away.` };
				}
				return { block: true, reason: ledger.usagePending?.length ? unknownUsage(ledger) : budgetReview(profile!, ledger, decision.reasons) };
			}
			if (profile?.mode !== "time-first" && ledger.usagePending?.length) { persist(); return { block: true, reason: unknownUsage(ledger) }; }
			if (!ledger.inflight.includes(event.toolCallId)) {
				kernel.recordEvent({ type: "tool_attempt" }); ledger.inflight.push(event.toolCallId); persist();
			}
		} catch { checkpoint(ctx, "Cannot durably charge tool attempt."); return { block: true, reason: "Budget journal failed closed." }; }
	});
	pi.on("tool_result", (event, ctx) => {
		// A checkpoint blocks new work, not the accounting of an already-issued call.
		if (!kernel || !ledger || fault) return;
		try {
			const index = ledger.inflight.indexOf(event.toolCallId);
			if (index < 0) return; // Budget/capability-blocked attempts have no work to settle.
			ledger.inflight.splice(index, 1);
			const raw = JSON.stringify(event.content), fingerprint = hash(event.toolName + JSON.stringify(event.input) + raw);
			kernel.recordEvent({ type: "result", bytes: Buffer.byteLength(raw) });
			if (event.isError) {
				kernel.recordEvent({ type: "retry" });
				ledger.errors = [...ledger.errors, fingerprint].slice(-24);
			} else if (!ledger.observations.includes(fingerprint)) {
				ledger.observations = [...ledger.observations, fingerprint].slice(-128);
				// Novel successful observations, not elapsed time/context size, establish progress.
				kernel.recordEvent({ type: "progress" });
				const ref = `${event.toolName}:${event.toolCallId}:${fingerprint.slice(0, 16)}`;
				ledger.completed = [...ledger.completed, ref].slice(-24);
				if (/write|edit|apply_patch/.test(event.toolName)) ledger.changes = [...ledger.changes, ref].slice(-16);
				else if (/test|check|bash|powershell/.test(event.toolName)) ledger.checks = [...ledger.checks, ref].slice(-16);
			}
			persist(); check(ctx);
		} catch { checkpoint(ctx, "Cannot persist tool outcome. Verify operation before handoff."); }
	});
	pi.on("message_end", (event, ctx) => {
		if (!kernel || !ledger || fault || event.message.role !== "assistant") return;
		try {
			const message = event.message;
			const { usage, ...identity } = message;
			chargeUsage(hash(JSON.stringify(identity)), usage, hash(JSON.stringify(message)));
			if (stopped) { persist(); return; }
			const text = message.content.filter(c => c.type === "text").map(c => c.text).join("\n");
			for (const match of text.matchAll(/<budget-review metric="([a-zA-Z]+)" reason="([^"\n]{16,480})"\s*\/>/g)) {
				if (metrics.includes(match[1] as BudgetMetric)) kernel.acknowledge(match[1] as BudgetMetric);
			}
			for (const match of text.matchAll(/<handoff-(fact|remaining|artifact)>([^<]{1,480})<\/handoff-\1>/g)) {
				const field = match[1] === "fact" ? "facts" : match[1] === "remaining" ? "remaining" : "artifacts";
				ledger[field] = [...ledger[field], match[2]].slice(-16);
			}
			persist();
			if (text.includes("<budget-handoff/>")) checkpoint(ctx, "Worker requested bounded handoff.");
			else check(ctx);
		} catch { checkpoint(ctx, "Assistant usage accounting failed closed."); }
	});
	pi.on("agent_end", (_event, ctx) => {
		if (profile?.mode !== "time-first" && !stopped && ledger?.usagePending?.length) checkpoint(ctx, unknownUsage(ledger));
	});
	pi.on("before_agent_start", (_event, ctx) => {
		// Persist conservatively before any provider request can be issued. Legacy ledgers never gain zero-cost proof.
		if (kernel && ledger && !fault && !stopped) {
			try { ledger.providerStarted = true; persist(); }
			catch { checkpoint(ctx, "Cannot persist provider request lifecycle."); }
		}
		if (profile?.mode === "time-first" && kernel) return { message: { customType: "swarm-budget", display: false,
			content: `Time-first execution: deadline ${new Date(kernel.getSnapshot().startedAt + profile.limits.elapsedMs).toISOString()}. Finish before deadline or emit <budget-handoff/> with concise completed/results/changes/remaining/checks/artifact references. Token/cache/tool/context/output metrics are telemetry, UNKNOWN usage is not zero. Do not repeat uncertain external operations. Compaction and resume never renew time. Explicit owner hard profiles remain enforced.` } };
		return { message: { customType: "swarm-budget", display: false,
		content: "This execution has durable task-specific budgets. Recommended levels are advisory; warning requires review; hard exhaustion stops execution. " +
			(profile && kernel ? budgetNumbers(profile, kernel.getSnapshot()) + ". " : "Budget unavailable. ") +
			"Cumulative spend sums normalized input, output, cache read and cache write exactly once per message, including compaction. Context occupancy is not spend. Missing metadata is unknown, never zero. Review replies already contain the numbers: no metadata tool is needed. Emit <budget-review metric=\"tokens\" reason=\"specific useful progress and remaining bounded work\"/> for each requested metric, or <budget-handoff/> for coordinator inspection. Hard limits cannot be acknowledged away. Preserve facts/artifacts/remaining work using <handoff-fact>...</handoff-fact>, <handoff-artifact>...</handoff-artifact>, <handoff-remaining>...</handoff-remaining>. Never restart uncertain operations. Compaction never resets spend." } };
	});
}
