import { AGENT_CATALOG_TOOL_NAME, TASK_GRAPH_TOOL_NAME, ORCHESTRATOR_ALLOWED_TOOL_NAMES, ORCHESTRATOR_MEMORY_TOOL_NAMES } from "../tools/tool-names.ts";

function isNonEmpty(value: string | undefined): value is string {
	return typeof value === "string" && value.trim().length > 0;
}

/** Identify child launches from the environment values injected at launch time. */
export function isSubagentChildEnvironment(
	env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
	return [
		"PI_SUBAGENT_AGENT",
		"PI_SUBAGENT_PARENT_SESSION",
		"PI_SUBAGENT_NAME",
		"PI_SUBAGENT_SESSION",
		"PI_SUBAGENT_SURFACE",
	].some((key) => isNonEmpty(env[key]));
}

/** Normalize active-tool snapshots before comparing or persisting them. */
export function normalizeOrchestratorTools(
	toolNames: readonly string[],
): string[] {
	return [
		...new Set(
			toolNames.filter((name) => typeof name === "string" && name.length > 0),
		),
	];
}

/** Compare normalized tool snapshots in their registered order. */
export function sameOrchestratorTools(
	left: readonly string[],
	right: readonly string[],
): boolean {
	return (
		left.length === right.length &&
		left.every((name, index) => name === right[index])
	);
}

/** Restrict a saved baseline to tools available in the new runtime. */
function intersectOrchestratorTools(
	preferred: readonly string[],
	available: readonly string[],
): string[] {
	const availableTools = new Set(available);
	return preferred.filter((name) => availableTools.has(name));
}

// Only the NeoPi bridge registers these names and independently authorizes
// the exact role-bound operation before dispatch, including revocation.
const isProfileTool = (name: string) =>
	["neopi_policy","neopi_todo","neopi_doc_text_inspect","neopi_capability_lens","neopi_capability_preflight","neopi_exec"].includes(name) || name === "neopi_packages" || name === "pi_admin" || name === "neopi_studio" || /^neopi_connector_[a-f0-9]{16}$/.test(name);
const allowed = (name: string) => ORCHESTRATOR_ALLOWED_TOOL_NAMES.has(name) || isProfileTool(name);

/** Keep only tools allowed for orchestration. */
export function filterOrchestratorTools(
	toolNames: readonly string[],
): string[] {
	return normalizeOrchestratorTools(toolNames).filter((name) =>
		allowed(name),
	);
}

/** Identify a live tool set restricted by the prior orchestrator mode. */
export function currentToolsAreControllerRestricted(
	previousMode: boolean,
	currentTools: readonly string[],
): boolean {
	return (
		previousMode &&
		currentTools.every(allowed)
	);
}

/** Restore branch tool policy without granting unavailable startup tools. */
export function chooseOrchestratorBaseline(
	persistedTools: readonly string[] | undefined,
	previousMode: boolean,
	currentTools: readonly string[],
	previousNormalTools: readonly string[],
	isFreshRuntime: boolean,
): string[] {
	if (persistedTools && sameOrchestratorTools(currentTools, persistedTools))
		return [...persistedTools];
	// A fresh controller has no live reconfiguration history. Keep the
	// persisted baseline, but never restore tools absent from this startup.
	if (isFreshRuntime && persistedTools) {
		// Older sessions predate explicit continuity and bounded catalog grants.
		// Restore only registered approved tools, never unrelated new task tools.
		return normalizeOrchestratorTools([
			...intersectOrchestratorTools(persistedTools, currentTools),
			...currentTools.filter(name => name === AGENT_CATALOG_TOOL_NAME || name === TASK_GRAPH_TOOL_NAME),
			...currentTools.filter((name) => ORCHESTRATOR_MEMORY_TOOL_NAMES.has(name)),
			...currentTools.filter(isProfileTool),
		]);
	}
	if (currentToolsAreControllerRestricted(previousMode, currentTools)) {
		return [...(persistedTools ?? previousNormalTools ?? currentTools)];
	}
	return [...currentTools];
}

/** Restore normal tools while respecting visible live tool changes. */
export function deriveNormalToolsOnDisable(
	currentTools: readonly string[],
	normalActiveTools: readonly string[],
	modeActiveTools: readonly string[],
): string[] {
	const liveTools = normalizeOrchestratorTools(currentTools);
	if (liveTools.some((name) => !allowed(name)))
		return liveTools;

	const expected =
		modeActiveTools.length > 0
			? modeActiveTools
			: filterOrchestratorTools(normalActiveTools);
	const missingAllowed = new Set(
		expected.filter((name) => !liveTools.includes(name)),
	);
	const next = normalActiveTools.filter((name) => !missingAllowed.has(name));
	for (const name of liveTools) {
		if (!next.includes(name)) next.push(name);
	}
	return next;
}
