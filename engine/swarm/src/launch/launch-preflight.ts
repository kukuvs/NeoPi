import type { AgentDefaults } from "../agents/definitions.ts";
import type { SubagentParamsInput } from "../types.ts";
import { resolveSubagentCwd } from "./runtime-paths.ts";
import { assertWorktreeSourceReady, resolveSubagentIsolation, resolveWriterProfileKind } from "./worktree-isolation.ts";

/** Validate worktree policy before any launch artifacts or child state are allocated. */
export function assertLaunchPreflight(
	params: SubagentParamsInput,
	defs: AgentDefaults | null,
	parentCwd: string,
): void {
	const writerProfile = resolveWriterProfileKind(params.agent);
	if (writerProfile === "direct" && (params.isolation || defs?.isolation)) {
		throw new Error(`Direct writer role '${params.agent}' cannot be combined with worktree isolation.`);
	}
	const isolation = resolveSubagentIsolation(params.agent, params.isolation, defs?.isolation);
	if (isolation && params.forcedCwd) {
		throw new Error("Worktree isolation cannot be combined with an internal forced cwd.");
	}
	if (!isolation) return;
	const rawCwd = params.cwd ?? defs?.cwd ?? null;
	const cwdBase = params.cwd ? parentCwd : (defs?.cwdBase ?? parentCwd);
	assertWorktreeSourceReady(rawCwd ? resolveSubagentCwd(rawCwd, cwdBase) : parentCwd);
}
