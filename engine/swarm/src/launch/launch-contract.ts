import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { AgentDefaults } from "../agents/definitions.ts";
import { getArtifactStorageRoot } from "../artifact-storage.ts";
import type { PersistedSubagentLaunchMetadata } from "../session/session-files.ts";
import type { RetainedWorktreeIdentity } from "./worktree-isolation.ts";
import type { LaunchCapabilityBinding } from "./capability-binding.ts";
import { validateKnowledgeManifest, type KnowledgeManifest } from "../knowledge/manifest.ts";
import { validateTrustedChildContext, type TrustedChildContext } from "../knowledge/trusted-context-binding.ts";
import { validateExperienceLaunchBinding, type ExperienceLaunchBinding } from "../knowledge/experience/config.ts";
import type { ScheduledPacketIdentity } from "../task-graph/dependency-context.ts";

export interface ParentLaunchContract {
	version: 2;
	sessionFile: string;
	launchMetadata: PersistedSubagentLaunchMetadata;
	/** Canonical parent-side snapshot; child JSONL never supplies this value. */
	roleDefinition?: string;
	/** Parent-owned role capability identity, independent of child JSONL. */
	capabilityBinding?: LaunchCapabilityBinding;
	/** Canonical real path serialized by the shared direct-writer admission gate. */
	directWriteRoot?: string;
	worktree?: RetainedWorktreeIdentity;
	/** Exact parent-owned logical workspace and role/capability identity. Never a tool grant. */
	trustedContext?: TrustedChildContext;
	/** Optional host-authorized read/capture scope. Missing means experience is disabled. */
	experienceBinding?: ExperienceLaunchBinding;
	/** Parent-bound native loader resources. This is data authority, never a tool grant. */
	knowledgeManifest?: KnowledgeManifest;
	/** Trusted digest and graph binding for the original scheduled execution, not a budget for a new attempt. */
	scheduledBudget?: { sha256: string; identity: ScheduledPacketIdentity };
}

type CanonicalValue = string | number | boolean | null | CanonicalValue[] | { [key: string]: CanonicalValue };

function canonicalize(value: unknown): CanonicalValue {
	if (Array.isArray(value)) return value.map(canonicalize);
	if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
		return value;
	}
	if (typeof value !== "object") return String(value);
	return Object.fromEntries(
		Object.entries(value as Record<string, unknown>)
			.filter(([, child]) => child !== undefined)
			.sort(([left], [right]) => left.localeCompare(right))
			.map(([key, child]) => [key, canonicalize(child)]),
	);
}

/** One serializer owns both launch-time persistence and resume-time comparison. */
export function createRoleDefinitionSnapshot(definition: AgentDefaults): string {
	const snapshot = { ...(definition as AgentDefaults & Record<string, unknown>) };
	delete snapshot.path;
	delete snapshot.cwdBase;
	return JSON.stringify(canonicalize(snapshot));
}

function contractPath(sessionFile: string): string {
	const key = createHash("sha256").update(resolve(sessionFile)).digest("hex");
	return join(getArtifactStorageRoot(), "pi-subagents", "launch-contracts", `${key}.json`);
}

export function writeParentLaunchContract(contract: ParentLaunchContract): void {
	const path = contractPath(contract.sessionFile);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify(contract, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
}

export function readParentLaunchContract(sessionFile: string): ParentLaunchContract {
	const path = contractPath(sessionFile);
	if (!existsSync(path)) {
		throw new Error(`Cannot resume session ${sessionFile}: no trusted parent launch contract exists.`);
	}
	const contract = JSON.parse(readFileSync(path, "utf8")) as ParentLaunchContract;
	if (
		contract.version !== 2 ||
		resolve(contract.sessionFile) !== resolve(sessionFile) ||
		contract.launchMetadata?.version !== 1 ||
		(contract.roleDefinition !== undefined && typeof contract.roleDefinition !== "string") ||
		(contract.capabilityBinding !== undefined && (
			contract.capabilityBinding === null ||
			typeof contract.capabilityBinding !== "object" ||
			typeof contract.capabilityBinding.role !== "string" ||
			!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(contract.capabilityBinding.role) ||
			contract.capabilityBinding.role !== contract.launchMetadata.agent ||
			typeof contract.capabilityBinding.sha256 !== "string" ||
			!/^[a-f0-9]{64}$/.test(contract.capabilityBinding.sha256) ||
			typeof contract.capabilityBinding.agentConfigDir !== "string" ||
			!contract.capabilityBinding.agentConfigDir
		)) ||
		(contract.directWriteRoot !== undefined && typeof contract.directWriteRoot !== "string")
	) {
		throw new Error(`Invalid or legacy parent launch contract for session ${sessionFile}.`);
	}
	if (contract.scheduledBudget !== undefined) {
		const binding = contract.scheduledBudget, identity = binding?.identity;
		const id = (value: unknown) => typeof value === "string" && /^[a-z][a-z0-9-]{0,31}(?![\s\S])/.test(value);
		const digest = (value: unknown) => typeof value === "string" && /^[a-f0-9]{64}(?![\s\S])/.test(value);
		if (contract.launchMetadata.mode !== "background" || !identity || !digest(binding.sha256) ||
			!digest(identity.evidenceHash) || !id(identity.objective) || !id(identity.id) || !id(identity.attempt) ||
			!Number.isSafeInteger(identity.taskRevision) || identity.taskRevision < 1 ||
			typeof identity.origin?.session !== "string" || !identity.origin.session || identity.origin.session.length > 160 ||
			typeof identity.origin.opening !== "string" || !/^[a-f0-9-]{36}(?![\s\S])/.test(identity.origin.opening))
			throw new Error(`Invalid scheduled budget binding for session ${sessionFile}.`);
	}
	if (contract.trustedContext !== undefined) {
		if (!contract.capabilityBinding || !contract.roleDefinition) throw new Error(`Invalid trusted context for session ${sessionFile}.`);
		const context = validateTrustedChildContext(contract.trustedContext);
		if (context.role !== contract.capabilityBinding.role || context.capabilityHash !== contract.capabilityBinding.sha256 ||
			context.roleDefinitionHash !== createHash("sha256").update(contract.roleDefinition).digest("hex") ||
			resolve(context.sessionFile) !== resolve(sessionFile)) throw new Error(`Invalid trusted context for session ${sessionFile}.`);
	}
	if (contract.experienceBinding !== undefined) validateExperienceLaunchBinding(contract.experienceBinding);
	if (contract.knowledgeManifest !== undefined) {
		if (!contract.capabilityBinding || !contract.roleDefinition || createHash("sha256").update(contract.roleDefinition).digest("hex") !== contract.knowledgeManifest.roleDefinitionHash) throw new Error(`Invalid knowledge manifest for session ${sessionFile}.`);
		validateKnowledgeManifest(contract.knowledgeManifest, contract.capabilityBinding.role, contract.capabilityBinding.sha256);
		if (!contract.trustedContext || contract.knowledgeManifest.logicalProjectRoot !== contract.trustedContext.logicalProjectRoot) throw new Error(`Knowledge manifest context mismatch for session ${sessionFile}.`);
	}
	return contract;
}
