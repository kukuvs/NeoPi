import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import type { AgentDefaults } from "../agents/definitions.ts";
import { stripInternalLaunchOverrides } from "../launch/launch-overrides.ts";
import type { ReceiptBatchItem } from "../runtime/execution-receipt.ts";
import { inspectExecutionReceipt, ReceiptIdParam } from "./execution-receipt-lookup.ts";
import { assertManualDispatch, assertTopLevelDispatch } from "../runtime/local-policy.ts";
import { assertLaunchPreflight } from "../launch/launch-preflight.ts";
import { executePreparedBatch, type PreparedBatchChild } from "./batch-dispatch.ts";
import {
	enforceAgentFrontmatter,
	getSubagentAgentRequirementError,
	resolveSubagentBlocking,
	shouldUseBackgroundLaunch,
} from "../launch/policy.ts";
import type { SubagentLaunchContext } from "../launch/prep.ts";
import { parseSpawnEnv, resolveSpawnPolicy } from "../spawn/policy.ts";
import { findRunningSubagent } from "../runtime/running-registry.ts";
import {
	asSubagentToolResult,
	getCoordinatorOnlyTurnPrompt,
} from "../runtime/state.ts";
import {
	claimSpawnWidthSlot,
	getLiveSlotCount,
	getSpawnWidthLimit,
	releaseSpawnWidthSlotOnCompletion,
} from "../runtime/spawn-width.ts";
import { launchVerifiedFanOut } from "../vf/run/launch.ts";
import type { RunningSubagent, SubagentParamsInput, SubagentResult } from "../types.ts";
import { formatSubagentBatchLines, formatTaskPreview, renderSubagentCompletionText } from "./message-renderers.ts";
import { applySynchronousLaunchPolicy, getBackgroundAutoExitWarning, getSubagentToolsWarning } from "./policy.ts";
import { registerSetTabTitleTool } from "./set-tab-title.ts";
import { directExecutionReviewIssue, type ExecutionReview } from "../launch/direct-execution-review.ts";
import { SET_TAB_TITLE_TOOL_NAME, SUBAGENT_KILL_TOOL_NAME, SUBAGENT_TOOL_NAME } from "./tool-names.ts";

let initialPromptLaunchActive = isInitialPromptInvocation();

const SUBAGENT_NAME_DESCRIPTION =
	"Required machine handle for this launch. Use lower-kebab <scope>-<role>, 2-4 words, max 32 chars, matching ^[a-z][a-z0-9]*(?:-[a-z0-9]+){1,3}$; examples: auth-scout, diff-reviewer, session-tester. Do not use Title Case, spaces, underscores, generic names, or prose.";

const SUBAGENT_TITLE_DESCRIPTION =
	"Required human title for this child session/widget. Use sentence case, 3-8 words, outcome/objective focused, and not a prompt or instruction; examples: Auth implementation map, Local diff bug review.";

const SUBAGENT_MODEL_DESCRIPTION =
	"Model routing control. Omit to use the role default. Select only when requested by the user or justified by the installed task-complexity/escalation policy for an opted-in role. " +
	"Use only the role's approved registered models and state the reason for escalation. " +
	"Never invent models or bypass role pins. Format: provider/model; put thinking in `thinking`.";

const SUBAGENT_THINKING_DESCRIPTION =
	"Child runtime thinking level. Omit for the role default, or select a supported level justified by task complexity under installed policy. " +
	"Do not escalate routinely or change pinned roles. " +
	"Use a thinking level supported by the selected model and the installed Pi version.";

const executionReviewSchema = Type.Object({
	complexity: Type.Union([Type.Literal("T0"), Type.Literal("T1"), Type.Literal("T2"), Type.Literal("T3"), Type.Literal("T4")]),
	workUnits: Type.Array(Type.Object({ id: Type.String({ minLength: 1, maxLength: 32 }), dependsOn: Type.Array(Type.String({ maxLength: 32 })) }), { maxItems: 8 }),
	couplingReview: Type.Optional(Type.Object({ sharedBoundary: Type.String({ minLength: 24 }), splitRisk: Type.String({ minLength: 24 }), jointValidation: Type.String({ minLength: 24 }) })),
}, { additionalProperties: false });
export const SubagentChildParams = Type.Object({
	executionReview: executionReviewSchema,
	name: Type.String({ description: SUBAGENT_NAME_DESCRIPTION }),
	task: Type.String({
		description:
			"Task/prompt for the sub-agent. For non-trivial work, write readable Markdown: short paragraphs, bullets, or headings as appropriate. Use a one-line task only for trivial work.",
	}),
	title: Type.String({ description: SUBAGENT_TITLE_DESCRIPTION }),
	agent: Type.String({
		description:
			"Required agent definition name. Reads .pi/agents/<name>.md or ~/.pi/agent/agents/<name>.md and refuses ad-hoc unnamed subagents.",
	}),
	model: Type.Optional(Type.String({ description: SUBAGENT_MODEL_DESCRIPTION })),
	thinking: Type.Optional(Type.String({ description: SUBAGENT_THINKING_DESCRIPTION })),
	cwd: Type.Optional(Type.String({ description: "Existing working directory for this child. Direct writer roles serialize this exact directory across parents." })),
	isolation: Type.Optional(Type.Literal("worktree", { description: "Run the child in a retained Git worktree." })),
});

export const SubagentParams = Type.Object({
	executionReview: Type.Optional(executionReviewSchema),
	receiptId: ReceiptIdParam,
	name: Type.Optional(Type.String({ description: SUBAGENT_NAME_DESCRIPTION })),
	task: Type.Optional(
		Type.String({
			description:
				"Task/prompt for a single sub-agent. For non-trivial work, write readable Markdown: short paragraphs, bullets, or headings as appropriate. Use a one-line task only for trivial work.",
		}),
	),
	title: Type.Optional(Type.String({ description: SUBAGENT_TITLE_DESCRIPTION })),
	agent: Type.Optional(
		Type.String({
			description: "Required agent definition name for a single subagent launch.",
		}),
	),
	model: Type.Optional(Type.String({ description: SUBAGENT_MODEL_DESCRIPTION })),
	thinking: Type.Optional(Type.String({ description: SUBAGENT_THINKING_DESCRIPTION })),
	cwd: Type.Optional(Type.String({ description: "Existing working directory for this child. Direct writer roles serialize this exact directory across parents." })),
	isolation: Type.Optional(Type.Literal("worktree", { description: "Run the child in a retained Git worktree." })),
	children: Type.Optional(
		Type.Array(SubagentChildParams, {
			description:
				"Spawn multiple children in one deterministic launch. Use this instead of multiple separate subagent tool calls when a user asks for more than one agent.",
		}),
	),
});
const SubagentKillParams = Type.Object({
	id: Type.String({
		description: "Running subagent id or display name to stop",
	}),
});

type ToolResult = ReturnType<typeof asSubagentToolResult>;

export interface SubagentToolRuntime {
	loadAgentDefaults(agentName: string | undefined, cwd: string): AgentDefaults | null;
	resolveEffectiveSessionMode(params: Partial<SubagentParamsInput>, defs: AgentDefaults | null): string;
	resolveTaskSessionMode(defs: AgentDefaults): string;
	launchBackgroundSubagent(params: SubagentParamsInput, ctx: SubagentLaunchContext): Promise<RunningSubagent>;
	launchSubagent(params: SubagentParamsInput, ctx: SubagentLaunchContext): Promise<RunningSubagent>;
	watchBackgroundSubagent(running: RunningSubagent, signal: AbortSignal): Promise<SubagentResult>;
	watchSubagent(running: RunningSubagent, signal: AbortSignal): Promise<SubagentResult>;
	getWatcherSignal(running: RunningSubagent, controller: AbortController): AbortSignal;
	wireSubagentSteerBack(pi: ExtensionAPI, running: RunningSubagent, promise: Promise<SubagentResult>): void;
	startWidgetRefresh(): void;
	getLaunchedSubagentResult(running: RunningSubagent, signal?: AbortSignal): Promise<ToolResult>;
	stopRunningSubagent(running: RunningSubagent): Promise<void>;
	muxUnavailableResult(action: string): unknown;
}

type SubagentToolParams = Partial<SubagentParamsInput> & {
	children?: SubagentParamsInput[];
};

function getRequestedChildren(params: SubagentToolParams): SubagentParamsInput[] {
	if (Array.isArray(params.children) && params.children.length > 0) {
		return params.children.map(({ executionReview: _review, ...child }) => stripInternalLaunchOverrides(child));
	}
	const { executionReview: _review, ...child } = params;
	return [stripInternalLaunchOverrides(child as SubagentParamsInput)];
}

function getSpawnWidthError(text: string): ToolResult {
	return asSubagentToolResult({
		content: [{ type: "text" as const, text }],
		details: { error: "spawn_width" },
	});
}

function getBatchWidthValidationError(count: number, limit: number): ToolResult {
	return getSpawnWidthError(
		`Error: batch of ${count} subagents exceeds the spawn width limit of ${limit}. Launch fewer children in this batch.`,
	);
}

function getSpawnWidthLimitError(limit: number): ToolResult {
	return getSpawnWidthError(
		`Spawn width limit reached (${getLiveSlotCount()}/${limit} slots busy). Wait for a running subagent to finish, or use subagent_kill to free a slot. Interactive children with auto-exit: false keep their slot until the pane closes.`,
	);
}

export function getSubagentNameError(name: string | undefined): string | null {
	const trimmed = name?.trim();
	if (!trimmed) {
		return "Error: name is required for subagent launches. Provide a lower-kebab <scope>-<role> handle like auth-scout, diff-reviewer, or session-tester.";
	}
	if (trimmed !== name) {
		return `Error: subagent name ${JSON.stringify(name)} has surrounding whitespace. Use lower-kebab <scope>-<role>, e.g. auth-scout.`;
	}
	if (trimmed.length > 32) {
		return `Error: subagent name ${JSON.stringify(name)} is too long. Use 2-4 lower-kebab words and keep it at 32 characters or fewer.`;
	}
	if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+){1,3}$/.test(trimmed)) {
		return `Error: subagent name ${JSON.stringify(name)} must be lower-kebab <scope>-<role> with 2-4 words, e.g. auth-scout, diff-reviewer, or session-tester. Do not use spaces, underscores, Title Case, or prose.`;
	}
	return null;
}

export function withToolWarning(result: ToolResult, warningPrefix: string): ToolResult {
	if (!warningPrefix) return result;
	const existingText = result.content
		.filter((block): block is { type: "text"; text: string } => block.type === "text")
		.map((block) => block.text)
		.join("\n\n");
	// Spread the original result so batch/turn-control fields like `terminate`
	// survive; only the text content is prepended with the warning.
	return asSubagentToolResult({
		...result,
		content: [{ type: "text", text: `${warningPrefix}\n\n${existingText}` }],
	});
}

export function getLaunchError(
	params: SubagentParamsInput,
	agentDefs: AgentDefaults | null,
	currentAgent: string | undefined,
): string | null {
	assertTopLevelDispatch();
	assertManualDispatch(agentDefs?.llmAsVerifier);
	const nameError = getSubagentNameError(params.name);
	if (nameError) return nameError;
	if (!params.title?.trim())
		return "Error: title is required for subagent launches. Provide a short sentence-case title for the child session/widget.";
	const agentError = getSubagentAgentRequirementError(params, agentDefs);
	if (agentError) return agentError.content[0]?.text ?? "Agent requirement error";
	if (params.agent && currentAgent && params.agent === currentAgent) {
		return `You are the ${currentAgent} agent — do not start another ${currentAgent}. You were spawned to do this work yourself. Complete the task directly.`;
	}
	const callerEnv = parseSpawnEnv(process.env);
	const spawnPolicy = resolveSpawnPolicy({
		callerAgent: callerEnv.callerAgent,
		targetAgent: params.agent ?? "",
		callerBudget: callerEnv.callerBudget,
		callerSpawnable: callerEnv.callerSpawnable,
		targetSpawning: agentDefs?.spawning ?? false,
		targetSpawnDepth: agentDefs?.spawnDepth,
		targetSpawnWidth: agentDefs?.spawnWidth,
		targetVisibleTo: agentDefs?.visibleTo ?? ["all"],
		envDepthCeiling: callerEnv.envDepthCeiling,
		envWidthCeiling: callerEnv.envWidthCeiling,
	});
	if (!spawnPolicy.allowed) return `Error: ${spawnPolicy.reason ?? "Spawn policy denied this target."}`;
	return null;
}

export async function launchSubagentByMode(
	params: SubagentParamsInput,
	launchCtx: SubagentLaunchContext,
	runtime: SubagentToolRuntime,
	ctx: ExtensionContext,
	usesBackgroundLaunch: boolean,
): Promise<RunningSubagent> {
	const running = usesBackgroundLaunch
		? await runtime.launchBackgroundSubagent(params, launchCtx)
		: await runtime.launchSubagent(params, launchCtx);
	claimSpawnWidthSlot(running);
	const watcherAbort = new AbortController();
	running.abortController = watcherAbort;
	const watch = usesBackgroundLaunch ? runtime.watchBackgroundSubagent : runtime.watchSubagent;
	running.completionPromise = releaseSpawnWidthSlotOnCompletion(
		running,
		watch(running, runtime.getWatcherSignal(running, watcherAbort)),
	);
	return running;
}

export function buildSubagentLaunchContext(
	toolCallId: string,
	ctx: ExtensionContext,
	pi: ExtensionAPI,
	autoExit: true | undefined,
): SubagentLaunchContext {
	const parentModelRef = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined;
	return {
		sessionManager: ctx.sessionManager,
		cwd: ctx.cwd,
		launchToolCallId: toolCallId,
		autoExit,
		modelRegistry: ctx.modelRegistry,
		parentModelRef,
		parentThinking: pi.getThinkingLevel() as string,
	};
}

async function launchOneSubagent(
	toolCallId: string,
	params: SubagentParamsInput,
	agentDefs: AgentDefaults | null,
	ctx: ExtensionContext,
	runtime: SubagentToolRuntime,
	pi: ExtensionAPI,
	receiptContext: { executionBatchItem: ReceiptBatchItem; onExecutionId(id: string): void },
): Promise<RunningSubagent> {
	const effectiveParams = enforceAgentFrontmatter(params, agentDefs);
	// In print/prompt-style runs there is no durable parent turn for async steer
	// delivery. Force blocking and record the batch as blocking too, so a stop
	// requested from frontmatter cannot attach `terminate` to the completed
	// result before the model reads the report it just waited for.
	const usesBackgroundLaunch = shouldUseBackgroundLaunch(effectiveParams, agentDefs, ctx.hasUI);
	const forceSynchronousLaunch = shouldForceSynchronousLaunch(ctx.hasUI);
	const headlessAutoExit = applySynchronousLaunchPolicy(
		effectiveParams,
		agentDefs,
		usesBackgroundLaunch,
		forceSynchronousLaunch,
	);

	const launchCtx = buildSubagentLaunchContext(toolCallId, ctx, pi, headlessAutoExit);
	if (agentDefs?.llmAsVerifier === true) {
		// One logical child fronts the whole fan-out: N candidates are planned
		// here and owned by a detached supervisor; no per-candidate routes are
		// ever registered in this parent.
		const { running } = await launchVerifiedFanOut(effectiveParams, agentDefs, launchCtx, {
			slotsPreReserved: true,
		});
		return running;
	}
	return launchSubagentByMode(effectiveParams, { ...launchCtx, ...receiptContext }, runtime, ctx, usesBackgroundLaunch);
}

export function isOneShotPromptInvocation(argv = process.argv): boolean {
	for (let i = 2; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--print" || arg === "-p") return true;
		if (arg === "--mode" && (argv[i + 1] === "json" || argv[i + 1] === "rpc")) {
			return true;
		}
	}
	return false;
}

function hasInitialPromptArgument(argv = process.argv): boolean {
	const optionsWithValue = new Set([
		"--provider",
		"--model",
		"--api-key",
		"--system-prompt",
		"--append-system-prompt",
		"--mode",
		"--name",
		"-n",
		"--session",
		"--session-id",
		"--fork",
		"--session-dir",
		"--models",
		"--tools",
		"-t",
		"--exclude-tools",
		"-xt",
		"--extension",
		"-e",
		"--skill",
		"--prompt-template",
		"--theme",
		"--thinking",
		"--tui-mode",
		"--export",
		"--list-models",
	]);
	for (let i = 2; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--") return i + 1 < argv.length;
		if (optionsWithValue.has(arg)) {
			i++;
			continue;
		}
		if (arg.startsWith("-")) continue;
		if (arg.startsWith("@")) continue;
		return true;
	}
	return false;
}

export function isInitialPromptInvocation(argv = process.argv): boolean {
	return !isOneShotPromptInvocation(argv) && hasInitialPromptArgument(argv);
}

export function markInitialPromptLaunchComplete(): void {
	initialPromptLaunchActive = false;
}

/**
 * A session with no durable turn for later steer delivery: no UI, or a
 * one-shot `pi -p` / `--mode json|rpc` run. Every launch in it is awaited, so
 * no helper ever reports later.
 */
export function isHeadlessLaunchSession(hasUI: boolean, argv = process.argv): boolean {
	return !hasUI || isOneShotPromptInvocation(argv);
}

export function shouldForceSynchronousLaunch(hasUI: boolean, argv = process.argv): boolean {
	const startupPromptActive = argv === process.argv ? initialPromptLaunchActive : isInitialPromptInvocation(argv);
	return isHeadlessLaunchSession(hasUI, argv) || startupPromptActive;
}

function getAfterLaunchPrompt(): string {
	// The tool is registered before any extension context exists, so only the
	// argv-based one-shot check is available here. Background children are
	// `pi -p` processes, which is the case that matters.
	if (isOneShotPromptInvocation()) {
		return (
			"After launch:\n" +
			"- In this session every launch waits for the helper and returns its report as the tool result. Read the report and continue; do not redo delegated work.\n" +
			"- Ask the user only when there is a plausible next step but ownership is ambiguous.\n"
		);
	}
	return (
		"After launch:\n" +
		"- If a helper returns later, continue only with clearly independent work. Do not redo delegated work and do not claim the helper's findings before its later message appears.\n" +
		"- If no safe independent work is clear, stop your response and wait for the later helper message.\n" +
		"- Ask the user only when there is a plausible next step but ownership is ambiguous.\n" +
		"Results arrive automatically as a steer message that starts a new turn. " +
		"Do not poll, sleep-read, or check session files — the harness handles delivery.\n" +
		getCoordinatorOnlyTurnPrompt()
	);
}


export function registerSubagentCoreTools(
	pi: ExtensionAPI,
	shouldRegister: (name: string) => boolean,
	runtime: SubagentToolRuntime,
): void {
	if (shouldRegister(SUBAGENT_TOOL_NAME)) pi.on("tool_call", event => {
		if (event.toolName !== SUBAGENT_TOOL_NAME || Object.hasOwn(event.input, "receiptId")) return;
		const input = event.input as { children?: { executionReview?: unknown }[]; executionReview?: unknown };
		const reviews = input.children?.length ? input.children.map(child => child.executionReview) : [input.executionReview];
		for (const review of reviews) { const issue = directExecutionReviewIssue(review); if (issue) return { block: true, reason: issue }; }
	});
	if (shouldRegister(SUBAGENT_TOOL_NAME))
		pi.registerTool({
			name: SUBAGENT_TOOL_NAME,
			label: "Subagent",
			description:
				"Launch one or more named helper agents from the subagent roster. " +
				"Direct calls require executionReview. Only one indivisible T0/T1 unit may launch directly; route multi-step and T2+ work through task_graph enqueue and schedule. " +
				"Agent definitions own model, tools, context, UI mode, wait behavior, and completion lifecycle; " +
				"this call chooses the agent name(s), task(s), and titles. " +
				"Model/thinking are bounded routing controls: defaults first, approved task-complexity escalation only for opted-in roles. " +
				"Use receiptId alone to inspect one native background execution in this parent; it is not a wait or recovery operation.",
			promptSnippet:
				"Subagents are separate helper processes you can launch to do work outside this chat turn.\n" +
				"\n" +
				"Use this tool for one declared indivisible T0/T1 unit. Plan multi-step, parallel, and T2+ work in task_graph and dispatch through schedule. " +
				"\n" +
				"Use exact agent names and behavior fields from the subagent roster when present; field meanings are defined in <subagent-rules>.\n" +
				"\n" +
				"How to call:\n" +
				"- Use exact roster names in agent fields.\n" +
				"- Always provide name and title. name is a machine handle: lower-kebab <scope>-<role>, 2-4 words, max 32 chars, e.g. auth-scout, diff-reviewer, session-tester. title is human prose: sentence case, 3-8 words, e.g. Auth implementation map.\n" +
				"- If launching one helper, pass agent/name/title/task normally.\n" +
				"- If launching multiple helpers for one user request, make one subagent call with children:[...] so all helpers start before any waiting happens.\n" +
				"- If the user names multiple agents, include each named agent exactly once. Do not substitute one agent for another.\n" +
				"- Default model/thinking unless the user requests values or installed policy justifies task-complexity escalation for an opted-in role. Never invent a model or broaden authority.\n" +
				"\n" +
				"Writing tasks:\n" +
				"- Translate the user's request into each helper's task; do not change the work just because of the agent name.\n" +
				"- For non-trivial work, write readable Markdown with objective, scope, relevant files/facts, constraints, and requested output.\n" +
				"- For parallel helpers, make each task non-overlapping.\n" +
				"\n" +
				getAfterLaunchPrompt(),
			parameters: SubagentParams,
			execute: async (toolCallId, params, signal, _onUpdate, ctx) => {
				if (Object.hasOwn(params, "receiptId")) return inspectExecutionReceipt(params, ctx.sessionManager);
				const children = getRequestedChildren(params as SubagentToolParams);
				const widthLimit = getSpawnWidthLimit();
				if (children.length > widthLimit) return getBatchWidthValidationError(children.length, widthLimit);
				const currentAgent = parseSpawnEnv(process.env).callerAgent ?? undefined;
				const prepared: PreparedBatchChild[] = children.map((child) => {
					try {
						const agentDefs = runtime.loadAgentDefaults(child.agent, ctx.cwd);
						const error = getLaunchError(child, agentDefs, currentAgent);
						if (error) throw new Error(error);
						assertLaunchPreflight(child, agentDefs, ctx.cwd);
						return { child, agentDefs, blocking: resolveSubagentBlocking(child, agentDefs),
							warning: getSubagentToolsWarning(agentDefs?.tools) ?? getBackgroundAutoExitWarning(agentDefs, shouldUseBackgroundLaunch(child, agentDefs, ctx.hasUI)) };
					} catch (error) {
						return { child, agentDefs: null, blocking: false, preflightFailure: error ?? new Error("Preflight rejected without an error value.") };
					}
				});
				return executePreparedBatch({ prepared, signal, runtime,
					launch: (entry, receipt) => launchOneSubagent(toolCallId, entry.child, entry.agentDefs, ctx, runtime, pi, receipt),
					observe: running => runtime.wireSubagentSteerBack(pi, running, running.completionPromise!),
					capacityRefusal: () => getSpawnWidthLimitError(widthLimit) });
			},
			renderCall(args, theme, context) {
				const text = context.lastComponent instanceof Text ? context.lastComponent : new Text("", 0, 0);
				if (args.receiptId !== undefined) { text.setText("▸ Inspect execution receipt"); return text; }
				const children = Array.isArray(args.children) ? args.children : undefined;
				if (children?.length) {
					const lines = [
						`▸ ${theme.fg("toolTitle", theme.bold("Spawn"))} ${theme.fg("toolTitle", theme.bold(`${children.length} agents`))}`,
						"",
					];
					children.forEach((child, index) => {
						if (index > 0) lines.push("");
						const agent = child.agent ? theme.fg("dim", ` (${child.agent})`) : "";
						lines.push(`${theme.fg("accent", theme.bold(child.name ?? "subagent"))}${agent}`);
						const taskPreview = formatTaskPreview(child.task, context, theme).replace(/^\n/, "");
						if (taskPreview) lines.push(taskPreview);
					});
					text.setText(lines.join("\n"));
					return text;
				}
				const agent = args.agent ? theme.fg("dim", ` (${args.agent})`) : "";
				text.setText(
					"▸ " +
						theme.fg("toolTitle", theme.bold("Spawn")) +
						" " +
						theme.fg("accent", theme.bold(args.name ?? "subagent")) +
						agent +
						formatTaskPreview(args.task, context, theme),
				);
				return text;
			},
			renderResult(result, options, theme, context) {
				const details = result.details as { status?: string; children?: unknown[] } | undefined;
				if (context.args?.receiptId !== undefined) return new Text(result.content[0]?.type === "text" ? result.content[0].text : "", 0, 0);
				if (details?.children) {
					const component = context.lastComponent instanceof Text ? context.lastComponent : new Text("", 0, 0);
					if (details.status === "partial") {
						component.setText(`\n${result.content.filter((block) => block.type === "text").map((block) => block.text).join("\n\n")}`);
						return component;
					}
					if (details.status !== "batch") return new Text("", 0, 0);
					component.setText(`\n${formatSubagentBatchLines(result, context.args, options, theme).join("\n")}`);
					return component;
				}
				if (details?.status !== "completed" && details?.status !== "failed" && details?.status !== "cancelled") {
					return new Text("", 0, 0);
				}
				return renderSubagentCompletionText(
					result,
					options,
					theme,
					context.lastComponent instanceof Text ? context.lastComponent : undefined,
					true,
				);
			},
		});

	pi.registerTool({
		name: SUBAGENT_KILL_TOOL_NAME,
		label: "Kill Subagent",
		description: "Stop a running subagent by id or display name. Works for both background and interactive subagents.",
		promptSnippet:
			"Stop a running subagent by id or display name. Works for both background and interactive subagents.",
		parameters: SubagentKillParams,
		execute: async (_toolCallId, params) => {
			const match = findRunningSubagent(params.id);
			if (!match.running)
				return asSubagentToolResult({
					content: [
						{
							type: "text" as const,
							text: match.error ?? "Subagent not found.",
						},
					],
					details: { error: match.error ?? "not found" },
				});
			await runtime.stopRunningSubagent(match.running);
			return asSubagentToolResult({
				content: [
					{
						type: "text" as const,
						text: `Stopping subagent "${match.running.name}" (${match.running.id}).`,
					},
				],
				details: {
					id: match.running.id,
					name: match.running.name,
					status: "stopping",
				},
			});
		},
	});

	if (shouldRegister(SET_TAB_TITLE_TOOL_NAME)) registerSetTabTitleTool(pi);
}
