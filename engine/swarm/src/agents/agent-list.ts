import type { ResolvedAgentDefinition } from "./definitions.ts";
import { getEffectiveAgentDefinitions } from "./definitions.ts";

type SubagentSessionMode = "standalone" | "lineage-only" | "fork";

export interface AgentListEntry {
	name: string;
	source: "project" | "global";
	mode?: "interactive" | "background";
	sessionMode: SubagentSessionMode;
	async?: boolean;
	autoExit?: boolean;
	description?: string;
	model?: string;
	thinking?: string;
	allowedModels?: string;
	allowModelOverride?: boolean;
	spawning: true | string[] | false;
	spawnDepth?: number;
	spawnWidth?: number;
	timeout?: number;
	idleTimeout?: number;
	/** `llm-as-a-verifier` marker: launches fan out to ranked candidates. */
	llmAsVerifier?: boolean;
	/** Explicit `llm-as-a-verifier-candidates` count, when set. */
	llmAsVerifierCandidates?: number;
	contextWarnThreshold?: string;
	contextWarnStep?: string;
	reportContextUsage?: boolean;
	visibleTo: string[];
}

export interface AgentListOptions {
	callerAgent: string | null;
	callerSpawnable: string[] | true;
}

export type ResolveSubagentSessionMode = (agent: ResolvedAgentDefinition) => SubagentSessionMode;

export function getAgentListEntries(
	baseCwd: string,
	resolveSessionMode: ResolveSubagentSessionMode,
	options: AgentListOptions = { callerAgent: null, callerSpawnable: true },
): AgentListEntry[] {
	return getEffectiveAgentDefinitions(baseCwd)
		.filter((agent) => agent.description?.trim())
		.filter(
			(agent) =>
				(options.callerAgent === null ||
					options.callerSpawnable === true ||
					options.callerSpawnable.includes(agent.name)) &&
				(agent.visibleTo?.includes("all") ||
					(options.callerAgent === null
						? agent.visibleTo?.includes("root")
						: options.callerAgent !== "root" && agent.visibleTo?.includes(options.callerAgent))),
		)
		.map((agent) => ({
			name: agent.name,
			source: agent.source,
			mode: agent.mode,
			sessionMode: resolveSessionMode(agent),
			async: agent.async,
			autoExit: agent.autoExit,
			description: agent.description,
			model: agent.model,
			thinking: agent.thinking,
			allowedModels: agent.allowedModels,
			allowModelOverride: agent.allowModelOverride,
			spawning: agent.spawning ?? false,
			...(agent.spawnDepth !== undefined ? { spawnDepth: agent.spawnDepth } : {}),
			...(agent.spawnWidth !== undefined ? { spawnWidth: agent.spawnWidth } : {}),
			...(agent.timeout !== undefined ? { timeout: agent.timeout } : {}),
			...(agent.idleTimeout !== undefined ? { idleTimeout: agent.idleTimeout } : {}),
			...(agent.llmAsVerifier !== undefined ? { llmAsVerifier: agent.llmAsVerifier } : {}),
			...(agent.llmAsVerifierCandidates !== undefined
				? { llmAsVerifierCandidates: agent.llmAsVerifierCandidates }
				: {}),
			...(agent.contextWarnThreshold !== undefined ? { contextWarnThreshold: agent.contextWarnThreshold } : {}),
			...(agent.contextWarnStep !== undefined ? { contextWarnStep: agent.contextWarnStep } : {}),
			...(agent.reportContextUsage !== undefined ? { reportContextUsage: agent.reportContextUsage } : {}),
			visibleTo: agent.visibleTo ?? ["all"],
		}));
}

/** Controls how launch timing is described in the agent roster. */
export interface AgentListRenderOptions {
	/**
	 * The session awaits every launch (headless parent), so no helper reports
	 * later regardless of its own `async` setting.
	 */
	awaitAllLaunches?: boolean;
}

function renderToolReturnRules(awaitAllLaunches: boolean): string[] {
	const waitRule = "- tool_return=wait_here means the subagent tool call waits until the helper finishes.";
	if (awaitAllLaunches) {
		return [
			`${waitRule} In this session every launch waits, so read the report in the tool result and continue.`,
		];
	}
	return [
		waitRule,
		"- tool_return=later_message means the tool call starts the helper and returns before the work is done; do not invent its findings.",
	];
}

export function renderAgentListReminder(_entries: AgentListEntry[], options: AgentListRenderOptions = {}): string {
	const awaitAllLaunches = options.awaitAllLaunches === true;
	const body = [
		"Delegation-only coordinator: do not enumerate installed roles, even when the catalog is large.",
		"Use agent_catalog recommend for one goal or recommend_batch with tasks [{id, task, environment, complexity, requiredTools, requiredAnyTools}] for independent goals. Limit controls routes per goal, up to four. Use exact role tool names such as neopi_read. For unknown file locations require neopi_read and an any-of group of neopi_ls/neopi_find. Inspect returned tools, scope and outbound status. Pass qualified alternatives to team_execute for recovery. Load detail only when needed. Reuse unchanged compatible choices.",
		"Prefer an equally eligible domain specialist, not a habitual generic role. Compare competencies, tools/MCP operations, authority, restrictions and acceptance. Respect canonical/security boundaries and allowed-model pins. One specialist may suffice; no role rotation or needless fan-out.",
		"Use exact returned names for subagent.agent. Supply a self-contained objective, paths, scope and checks. Never invent roles or capabilities.",
		...renderToolReturnRules(awaitAllLaunches),
	].join("\n");
	return `<system-reminder>\n${body}\n</system-reminder>`;
}

export function getAgentListSignature(entries: AgentListEntry[]): string {
	return JSON.stringify(
		entries.map((entry) => ({
			name: entry.name,
			source: entry.source,
			mode: entry.mode,
			sessionMode: entry.sessionMode,
			async: entry.async,
			autoExit: entry.autoExit,
			description: entry.description,
			model: entry.model,
			thinking: entry.thinking,
			allowedModels: entry.allowedModels,
			allowModelOverride: entry.allowModelOverride,
			spawning: entry.spawning,
			spawnDepth: entry.spawnDepth,
			spawnWidth: entry.spawnWidth,
			timeout: entry.timeout,
			idleTimeout: entry.idleTimeout,
			llmAsVerifier: entry.llmAsVerifier,
			llmAsVerifierCandidates: entry.llmAsVerifierCandidates,
			contextWarnThreshold: entry.contextWarnThreshold,
			contextWarnStep: entry.contextWarnStep,
			reportContextUsage: entry.reportContextUsage,
			visibleTo: entry.visibleTo,
		})),
	);
}
