/**
 * Single source of truth for tool names that pi-subagents itself registers
 * or treats specially. Importing constants from here instead of repeating
 * string literals keeps the classifier, orchestrator allowlist, deny-tool
 * defaults, and tool-registration sites in lockstep when names change.
 */

// Tools that pi-subagents registers (or owns the protocol for):
export const SUBAGENT_TOOL_NAME = "subagent";
export const SUBAGENT_RESUME_TOOL_NAME = "subagent_resume";
export const SUBAGENT_KILL_TOOL_NAME = "subagent_kill";
export const SET_TAB_TITLE_TOOL_NAME = "set_tab_title";
export const ORCHESTRATOR_POLICY_TOOL_NAME = "orchestrator_policy";
export const AGENT_CATALOG_TOOL_NAME = "agent_catalog";
export const TASK_GRAPH_TOOL_NAME = "task_graph";

// Child-side protocol tools provided by the bundled subagent extension:
export const CALLER_PING_TOOL_NAME = "caller_ping";
export const SUBAGENT_DONE_TOOL_NAME = "subagent_done";

/**
 * Tools that LAUNCH a subagent run. Used by the mixed-batch classifier to
 * tell launches apart from siblings.
 */
export const SUBAGENT_LAUNCH_TOOL_NAMES: ReadonlySet<string> = new Set([SUBAGENT_TOOL_NAME, SUBAGENT_RESUME_TOOL_NAME]);

/**
 * Tools the parent uses to manage subagents. Gated by the spawning policy in
 * agent frontmatter and the caller's inherited spawn budget.
 */
export const SPAWNING_TOOL_NAMES: ReadonlySet<string> = new Set([
	SUBAGENT_TOOL_NAME,
	SUBAGENT_RESUME_TOOL_NAME,
	SUBAGENT_KILL_TOOL_NAME,
]);

/**
 * pi-subagents-internal tools that should NOT count as a "non-subagent
 * sibling" in the mixed-batch classifier. These are control/cosmetic tools
 * that don't do side-effecting work; pairing them with an async subagent
 * launch does not create the race the barrier prevents.
 */
export const PI_SUBAGENTS_INTERNAL_TOOL_NAMES: ReadonlySet<string> = new Set([
	SUBAGENT_TOOL_NAME,
	SUBAGENT_RESUME_TOOL_NAME,
	SUBAGENT_KILL_TOOL_NAME,
	SET_TAB_TITLE_TOOL_NAME,
	AGENT_CATALOG_TOOL_NAME,
]);

/** Owner-authorized Hermes continuity tools, not general task execution. */
export const ORCHESTRATOR_MEMORY_TOOL_NAMES: ReadonlySet<string> = new Set([
	"memory_search",
	"session_search",
	"memory_add",
	"memory_replace",
	"memory_remove",
]);

/** Parent-side tools allowed in the mandatory delegation-only orchestrator. */
export const ORCHESTRATOR_ALLOWED_TOOL_NAMES: ReadonlySet<string> = new Set([
	SUBAGENT_TOOL_NAME,
	SUBAGENT_KILL_TOOL_NAME,
	SUBAGENT_RESUME_TOOL_NAME,
	SET_TAB_TITLE_TOOL_NAME,
	ORCHESTRATOR_POLICY_TOOL_NAME,
	"neopi_studio",
	"neopi_policy","neopi_todo","neopi_doc_text_inspect",
	"neopi_capability_lens",
	"neopi_capability_preflight",
	"team_create",
	"team_execute",
	"team_status",
	"team_review",
	"team_finish",
	"pi_admin",
	AGENT_CATALOG_TOOL_NAME,
	TASK_GRAPH_TOOL_NAME,
	...ORCHESTRATOR_MEMORY_TOOL_NAMES,
]);
