import type { AgentToolResult, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { readParentLaunchContract } from "../launch/launch-contract.ts";
import { endedUnderContextPressure } from "../session/completion-reason.ts";
import { readSubagentTimeoutSidecar } from "../session/timeout-sidecar.ts";
import { ResumeReceiptError } from "../runtime/resume-background.ts";
import { type ResumeServiceRuntime, resumeSubagentSession } from "../runtime/resume-service.ts";
import { executionDetails, executionReference } from "../runtime/execution-receipt.ts";
import { shouldAwaitSubagentLaunch } from "../runtime/running-registry.ts";
import { getSubagentBatchStopMetadata, markSubagentBatchBlocking, requestSubagentBatchStop } from "../runtime/state.ts";
import type { RunningSubagent, SubagentResult } from "../types.ts";
import { formatTaskPreview, renderSubagentCompletionText } from "./message-renderers.ts";
import { shouldForceSynchronousLaunch } from "./subagent-tools.ts";
import { SUBAGENT_RESUME_TOOL_NAME } from "./tool-names.ts";

export interface ResumeToolRuntime extends ResumeServiceRuntime {
	wireSubagentSteerBack(pi: ExtensionAPI, running: RunningSubagent, promise: Promise<SubagentResult>): void;
	getLaunchedSubagentResult(running: RunningSubagent, signal?: AbortSignal): Promise<AgentToolResult<unknown>>;
}

function assertResumeAllowed(sessionFile: string): void {
	// The child ended on instruction from its context-warning policy, so its
	// window is spent. Resuming buys no room and only repeats the wrap-up.
	// Operators can still resume it deliberately from the /subagents overlay.
	if (endedUnderContextPressure(sessionFile)) {
		throw new Error(
			"This sub-agent stopped early as instructed by its context-warning policy, and its context window is spent. " +
				"Resuming gives it no room to work. Launch a fresh sub-agent with the remaining work instead.",
		);
	}

	// A budget kill is recoverable by default — a resume re-arms the same
	// budget, so it cannot run away again. Only an agent that opted into
	// `on-timeout: block-resume` refuses, because a second partial run of a
	// non-idempotent child is not safe to attempt.
	const timedOut = readSubagentTimeoutSidecar(sessionFile);
	if (!timedOut?.blocksResume) return;
	const limitDescription = timedOut.kind === "idle-timeout" ? "limit for time without output" : "time limit";
	throw new Error(
		`The system stopped this sub-agent because it went past its ${limitDescription}. ` +
			"Its agent file does not allow a resume after that. Start a new sub-agent with a smaller task instead.",
	);
}

function forceSynchronousResumeIfNeeded(running: RunningSubagent, hasUI: boolean): void {
	// Same rule as a fresh launch: a print/prompt-style parent has no durable
	// turn for a later steer, so a detached resume would end the turn and
	// leave the resumed child reporting to a parent that has already exited.
	if (!shouldForceSynchronousLaunch(hasUI)) return;
	running.async = false;
	running.blocking = true;
	markSubagentBatchBlocking();
}

export function registerSubagentResumeTool(
	pi: ExtensionAPI,
	shouldRegister: (name: string) => boolean,
	runtime: ResumeToolRuntime,
): void {
	if (!shouldRegister(SUBAGENT_RESUME_TOOL_NAME)) return;
	pi.registerTool({
		name: SUBAGENT_RESUME_TOOL_NAME,
		label: "Resume Subagent",
		description: "Recover the same unfinished Task Packet from a settled subagent session after interruption or PARTIAL/BLOCKED. Never reuse a completed agent for a new task.",
		promptSnippet:
			"Completion cleanup does not determine agent allocation. Preserve existing complexity, decomposition and isolation rules. Use subagent_resume only for recovery of the same unfinished Task Packet after interruption or PARTIAL/BLOCKED, with a causal plan, no live conflicting owner and unchanged trusted contract. Never use resume as join or reuse a completed helper for new work.\n" +
			"\n" +
			"Provide sessionFile from the earlier subagent output. If you include task, it must continue that same unfinished assignment. After completion preserve results, then confirm automatic exit or close a genuinely still-running owned child through subagent_kill. Further work is assigned to fresh workers as needed under the existing routing policy, not by resuming a completed execution.\n" +
			"\n" +
			"The resumed helper may run in a visible terminal or hidden process depending on saved metadata or the mode argument. The tool usually returns after starting it; the helper's final report appears later in this chat when it finishes. Do not invent or assume resumed-session results before that later message appears. " +
			"Leave model/thinking unset to preserve the prior selection. Only explicit user selection or justified installed task-complexity policy may change an opted-in role. " +
			"The result arrives automatically as a steer message. Do not poll for it.",
		parameters: Type.Object({
			sessionFile: Type.String({
				description: "Path to the session .jsonl file to resume",
			}),
			name: Type.Optional(
				Type.String({
					description: "Display name for the terminal tab. Default: 'Resume'",
				}),
			),
			task: Type.Optional(
				Type.String({
					description: "Optional recovery instruction for the same unfinished Task Packet, never a new task for a completed agent",
				}),
			),
			agent: Type.Optional(
				Type.String({
					description: "Agent name for display. Use the original agent name from the session being resumed.",
				}),
			),
			model: Type.Optional(
				Type.String({
					description:
						"Model routing/cost control only. Omit to keep the original launch model. " +
						"Set only for a user-requested or installed-policy-justified approved model on an opted-in role. " +
						"Format: provider/model[:thinking]. Ignored when allow-model-override: false.",
				}),
			),
			thinking: Type.Optional(
				Type.String({
					description:
						"Child runtime thinking level only. Omit to keep the original thinking level. " +
						"Set only to a supported level justified by the user request or installed task-complexity policy. " +
						"Ignored when allow-model-override: false.",
				}),
			),
			mode: Type.Optional(
				Type.Union([Type.Literal("background"), Type.Literal("interactive")], {
					description:
						"Fallback resume mode used only when launch metadata cannot be inferred. Persisted metadata always wins when present; an explicit mode here cannot override it.",
				}),
			),
		}),
		renderCall(args, theme, context) {
			let name = args.name && args.name !== "Resume" ? args.name : "subagent";
			let agent = args.agent;
			const agentBadge = agent ? theme.fg("dim", ` (${agent})`) : "";
			const text = context.lastComponent instanceof Text ? context.lastComponent : new Text("", 0, 0);
			text.setText(
				"▸ " +
					theme.fg("toolTitle", theme.bold("Resume")) +
					" " +
					theme.fg("accent", theme.bold(name)) +
					agentBadge +
					formatTaskPreview(args.task ?? "", context, theme),
			);
			return text;
		},
		renderResult(result, opts, theme, context) {
			const details = result.details as { status?: string } | undefined;
			if (details?.status === "started") return new Text("", 0, 0);
			if (details?.status === "completed" || details?.status === "failed" || details?.status === "cancelled") {
				return renderSubagentCompletionText(
					result,
					opts,
					theme,
					context.lastComponent instanceof Text ? context.lastComponent : undefined,
					true,
				);
			}
			const firstContent = result.content?.[0];
			const text = firstContent?.type === "text" ? firstContent.text : "";
			const component = context.lastComponent instanceof Text ? context.lastComponent : new Text("", 0, 0);
			component.setText(theme.fg("dim", text));
			return component;
		},
		async execute(toolCall, params, signal, _onUpdate, ctx) {
			const sessionFile = params.sessionFile;
			if (!sessionFile) throw new Error("Session file is required.");
			readParentLaunchContract(sessionFile);
			assertResumeAllowed(sessionFile);

			const forceSynchronous = shouldForceSynchronousLaunch(ctx.hasUI);
			let running: RunningSubagent;
			try {
				running = await resumeSubagentSession(
					{
						sessionFile,
						task: params.task,
						name: params.name,
						agent: params.agent,
						mode: params.mode as "interactive" | "background" | undefined,
						model: params.model,
						thinking: params.thinking,
						forceSynchronous,
						parentSession: ctx.sessionManager,
						toolCall,
					},
					runtime,
				);
			} catch (error) {
				if (!(error instanceof ResumeReceiptError)) throw error;
				return {
					isError: true,
					content: [{ type: "text" as const, text: error.report }],
					details: { status: error.status, executionId: error.executionId },
				};
			}

			runtime.wireSubagentSteerBack(pi, running, running.completionPromise!);

			forceSynchronousResumeIfNeeded(running, ctx.hasUI);

			const shouldAwait = shouldAwaitSubagentLaunch(running);
			if (shouldAwait) {
				return runtime.getLaunchedSubagentResult(running, signal);
			}

			requestSubagentBatchStop();
			return {
				content: [
					{
						type: "text" as const,
						text: `Session "${running.name}" resumed.` + executionReference(running),
					},
				],
				details: {
					id: running.id,
					...executionDetails(running),
					name: running.name,
					sessionFile: running.sessionFile,
					status: "started" as const,
					deliveryState: "detached" as const,
					async: running.async,
				},
				...getSubagentBatchStopMetadata(),
			};
		},
	});
}
