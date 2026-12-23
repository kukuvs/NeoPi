import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { SubagentParamsInput } from "../types.ts";
import { getLaunchError, buildSubagentLaunchContext, launchSubagentByMode, type SubagentToolRuntime } from "../tools/subagent-tools.ts";
import { parseSpawnEnv } from "../spawn/policy.ts";
import { enforceAgentFrontmatter, resolveSubagentNoSession, shouldUseBackgroundLaunch } from "../launch/policy.ts";
import type { SubagentLaunchContext } from "../launch/prep.ts";
import { getSpawnWidthLimit, getLiveSlotCount, tryAcquireSlots, releaseSlots } from "./spawn-width.ts";
import { trackScheduledCompletion } from "./swarm-results.ts";
import { assertLaunchPreflight } from "../launch/launch-preflight.ts";
import { LaunchFailure, isConfirmedNotStarted } from "./launch-failure.ts";
import { AdmissionRefusedError } from "./admission-refusal.ts";

/** Scheduled work uses exactly the named-launch checks and native lifecycle, never executeTool bypasses. */
export async function launchScheduledSubagent(
	params: SubagentParamsInput, ctx: ExtensionContext, pi: ExtensionAPI, runtime: SubagentToolRuntime,
	budget: Omit<NonNullable<SubagentLaunchContext["executionBudget"]>, "startedAt">,
) {
	let effective: SubagentParamsInput;
	try {
		const defs = runtime.loadAgentDefaults(params.agent, ctx.cwd);
		const error = getLaunchError(params, defs, parseSpawnEnv(process.env).callerAgent ?? undefined);
		if (error) throw new Error(error);
		if (defs?.llmAsVerifier) throw new Error("Schedule an ordinary bounded expert task; verified fan-out remains a separate native operation.");
		if (resolveSubagentNoSession(defs ?? null)) throw new Error("Scheduled execution budgets require a durable child session.");
		assertLaunchPreflight(params, defs, ctx.cwd);
		effective = enforceAgentFrontmatter(params, defs);
		if (!shouldUseBackgroundLaunch(effective, defs, ctx.hasUI)) throw new Error("Swarm currently requires a native background role with durable execution receipts.");
	} catch (error) {
		throw new LaunchFailure(error instanceof Error ? error.message : String(error), { phase: "preflight", process: "not_started", admission: "released", sessionClaim: "released", cause: error });
	}
	const limit = getSpawnWidthLimit();
	if (!tryAcquireSlots(1, limit)) throw new LaunchFailure(`Spawn capacity unavailable (${getLiveSlotCount()}/${limit}).`, { phase: "admission", process: "not_started", admission: "released", sessionClaim: "released" });
	let claimed = false;
	try {
		const startedAt = Date.now();
		const launchCtx = { ...buildSubagentLaunchContext("swarm", ctx, pi, true), launchToolCallId: undefined,
			swarm: true as const, executionBudget: { ...budget, startedAt } };
		let running;
		try { running = await launchSubagentByMode(effective, launchCtx, runtime, ctx, true); }
		catch (error) {
			if (!(error instanceof AdmissionRefusedError) && !isConfirmedNotStarted(error)) claimed = true;
			throw error;
		}
		claimed = true;
		const trackedCompletion = trackScheduledCompletion(running, running.completionPromise!,
			startedAt + budget.profile.elapsedMs.hard, (budget.profile as { mode?: string }).mode === "time-first" ? 64 * 1024 : budget.profile.resultBytes.hard, runtime.stopRunningSubagent);
		running.completionPromise = trackedCompletion;
		try { runtime.wireSubagentSteerBack(pi, running, trackedCompletion); } catch { /* caller still owns completion */ }
		try { runtime.startWidgetRefresh(); } catch { /* presentation is best-effort */ }
		// Usage is reconciled from durable receipt publication, never a race-prone completion closure.
		return { completion: trackedCompletion };
	} finally { if (!claimed) releaseSlots(1); }
}
