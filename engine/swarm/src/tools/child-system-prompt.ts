import type { BeforeAgentStartEvent, Skill } from "@earendil-works/pi-coding-agent";
import { getInstalledChildCapabilityGuard } from "../capabilities/child-guard.ts";
import { PI_SUBAGENT_APPEND_SYSTEM_PROMPT } from "../launch/append-system.ts";
import {
	applySkillVisibilityToSystemPrompt,
	type SkillFileReadTool,
	PI_SUBAGENT_SKILL_VISIBILITY,
} from "../launch/skill-visibility.ts";

function getSkillFileTool(selectedTools: readonly string[] | undefined): SkillFileReadTool | undefined {
	if (!selectedTools) return "read";
	return (["read", "bash"] as const).find((tool) => selectedTools.includes(tool));
}

function composeChildSystemPrompt(
	systemPrompt: string,
	originalSystemPrompt: string,
	appendSystemPrompt: string | undefined,
): { systemPrompt: string } | undefined {
	if (!appendSystemPrompt && systemPrompt === originalSystemPrompt) return undefined;
	if (!appendSystemPrompt) return { systemPrompt };
	return { systemPrompt: `${systemPrompt}\n\n${appendSystemPrompt}` };
}

/**
 * Child-side system-prompt composition for the mandatory child extension:
 * apply skill visibility annotations first, then any inherited append-system
 * text. Returns undefined when neither changes the prompt.
 */
export function applyChildSystemPromptOverrides(
	event: Pick<BeforeAgentStartEvent, "systemPrompt" | "systemPromptOptions">,
): { systemPrompt: string } | undefined {
	let systemPrompt = event.systemPrompt;
	const selectedTools = event.systemPromptOptions?.selectedTools;
	// Mirror pi's own gate (>= 0.85.0): the skills block renders with `read`,
	// or with `bash` when `read` is absent, and not at all without either.
	const skillFileTool = getSkillFileTool(selectedTools);
	const visibilitySpec = process.env[PI_SUBAGENT_SKILL_VISIBILITY]?.trim();
	if (visibilitySpec) {
		systemPrompt = applySkillVisibilityToSystemPrompt(
			systemPrompt,
			(event.systemPromptOptions?.skills ?? []) as Skill[],
			visibilitySpec,
			skillFileTool,
		);
	}
	const guard = getInstalledChildCapabilityGuard();
	const identity = guard ? `Named child execution boundary: you are the assigned '${guard.role}' worker, not the parent coordinator. Parent delegation-only instructions apply to the coordinator, not to your authorized worker task. Perform the assigned work directly with your own bound contract tools. Do not spawn or delegate workers. Preserve all role, task, environment, secret-protection and authorization restrictions. Tool availability and this identity statement do not grant target permissions.` : "";
	const models = guard && guard.contract.allowedModels.length > 1 ? "The installed role defaults are not a fixed model pin. This bound role contract and explicit launch/resume selection supersede older role prose saying no model override. Use observed runtime model/thinking, not a model identity inferred from the role name." : "";
	const appendSystemPrompt = [process.env[PI_SUBAGENT_APPEND_SYSTEM_PROMPT]?.trim(), identity, models].filter(Boolean).join("\n\n");
	return composeChildSystemPrompt(systemPrompt, event.systemPrompt, appendSystemPrompt);
}
