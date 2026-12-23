import { resolve } from "node:path";
import { getAgentConfigDir, type AgentDefaults } from "../agents/definitions.ts";
import { assertLaunchCapabilityBinding } from "../launch/capability-binding.ts";
import { createRoleDefinitionSnapshot, type ParentLaunchContract } from "../launch/launch-contract.ts";
import { verifyRetainedWorktree, type RetainedWorktreeIdentity } from "../launch/worktree-isolation.ts";
import { isSubagentChildEnvironment } from "./orchestrator-policy.ts";

export function assertResumeEnvironmentSafe(): void {
	if (isSubagentChildEnvironment()) {
		throw new Error("Nested subagent resumes are disabled in child environments.");
	}
}

export function resolveResumeWorktree(contract: ParentLaunchContract): RetainedWorktreeIdentity | null {
	if (!contract.worktree) return null;
	if (resolve(contract.worktree.sessionFile) !== resolve(contract.sessionFile)) {
		throw new Error(`Retained worktree session binding does not match ${contract.sessionFile}.`);
	}
	if (contract.worktree.agent !== contract.launchMetadata.agent) {
		throw new Error(`Retained worktree agent binding does not match ${contract.launchMetadata.agent ?? "unnamed"}.`);
	}
	return verifyRetainedWorktree(contract.worktree);
}

export function assertResumeDefinitionSafe(
	contract: ParentLaunchContract,
	defs: AgentDefaults | null,
): void {
	const agent = contract.launchMetadata.agent;
	assertLaunchCapabilityBinding(
		contract.capabilityBinding,
		contract.launchMetadata.agentConfigDir ?? getAgentConfigDir(),
		agent,
	);
	if (!agent) return;
	if (!defs) throw new Error(`Cannot resume named agent '${agent}': its current role definition is missing.`);
	if (defs.llmAsVerifier) {
		throw new Error(`Agent '${agent}' uses llm-as-a-verifier and cannot be resumed through the ordinary safety path.`);
	}
	const original = contract.roleDefinition;
	if (!original) throw new Error(`Cannot resume named agent '${agent}': its trusted role snapshot is missing.`);
	if (createRoleDefinitionSnapshot(defs) !== original) {
		throw new Error(`Cannot resume named agent '${agent}': its security-relevant role definition differs from its launch contract.`);
	}
}
