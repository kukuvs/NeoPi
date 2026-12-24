import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { existsSync } from "node:fs";
import { readOperationalAccessPolicy, type OperationalAccessPolicyProvider } from "../delivery-operations/operational-access.ts";
import { readLocalGitAccessPolicy } from "../delivery-operations/local-git-access.ts";
import { createLaunchAuthority, encodeReceipt } from "../delivery-operations/contracts.ts";
import { getMuxBackend, resolveHerdrPlacementPolicy, resolveZellijPlacementPolicy } from "../mux.ts";
import { ChildSessionStorage } from "../session/child-session-storage.ts";
import { getEntryCount } from "../session/session.ts";
import {
	type PersistedSubagentLaunchMetadata,
	type ResumeMode,
	resolveEffectiveSessionMode,
	type SubagentSessionMode,
} from "../session/session-files.ts";
import type { SubagentParamsInput } from "../types.ts";
import { buildAppendSystemInheritancePlan } from "./append-system.ts";
import { CHILD_CONTEXT_BOUNDARY_SYSTEM_PROMPT } from "./context-boundary.ts";
import { parseEnvString } from "./env.ts";
import { createRoleDefinitionSnapshot, writeParentLaunchContract } from "./launch-contract.ts";
import { resolveLaunchCapabilityBinding } from "./capability-binding.ts";
import { buildLaunchKnowledgeManifest } from "../knowledge/launch-binding.ts";
import type { KnowledgeManifest } from "../knowledge/manifest.ts";
import { buildTrustedChildContext } from "../knowledge/trusted-context-binding.ts";
import { buildExperienceLaunchBinding } from "../knowledge/experience/config.ts";
import { freezeLaunchBlueprint, type LaunchRuntimeOverrides, resolveForcedChildCwd } from "./launch-overrides.ts";
import { resolveSubagentNoSession } from "./policy.ts";
import {
	buildPersistedSubagentLaunchMetadata,
	getBaseSubagentEnvVars,
	type PreparedSubagentLaunch,
	prepareSubagentLaunch,
	type SubagentLaunchContext,
} from "./prep.ts";
import { getNoSessionSeedMode, seedPreparedSubagentSession } from "./seed-child-session.ts";
import {
	createRetainedWorktree,
	resolveSubagentIsolation,
	resolveWriterProfileKind,
	type RetainedWorktreeIdentity,
} from "./worktree-isolation.ts";
import { canonicalizeWriteRoot } from "../runtime/local-admission.ts";
import { claimSubagentSession } from "../runtime/session-claim.ts";
import { bindExecutionBudget, BUDGET_CONTINUATION_ENV, BUDGET_HASH_ENV } from "../runtime/execution-budget-binding.ts";

interface CoordinatedSystemPrompt {
	flag: "--system-prompt" | "--append-system-prompt";
	text: string;
}

export interface CoordinatedSubagentLaunch {
	prepared: PreparedSubagentLaunch;
	/** Internal runtime-only overrides (forcedCwd/launchEnv) carried by this launch. */
	runtimeOverrides: LaunchRuntimeOverrides;
	/** Resolved forced child cwd; undefined when the child runs in the blueprint cwd. */
	forcedCwd: string | undefined;
	worktree?: RetainedWorktreeIdentity;
	directWriteRoot?: string;
	sessionMode: SubagentSessionMode;
	noSession: boolean;
	directTask: boolean;
	seedMode: Exclude<SubagentSessionMode, "standalone"> | null;
	boundarySystemPrompt: boolean;
	systemPrompt?: CoordinatedSystemPrompt;
	launchMetadata: PersistedSubagentLaunchMetadata;
	envVars: Record<string, string>;
	launchEntryCount: number;
}

export async function coordinateSubagentLaunch(
	params: SubagentParamsInput,
	ctx: SubagentLaunchContext,
	options: { mode: ResumeMode; systemPrompt?: string; operationalAccessPolicyProvider?: OperationalAccessPolicyProvider },
): Promise<CoordinatedSubagentLaunch> {
	const runtimeOverrides: LaunchRuntimeOverrides = {
		...(params.forcedCwd ? { forcedCwd: params.forcedCwd } : {}),
		...(params.launchEnv ? { launchEnv: params.launchEnv } : {}),
	};
	const prepared = await prepareSubagentLaunch(params, ctx, options.mode);
	// Resolve before allocating worktrees or recording a launch.
	const capabilityBinding = resolveLaunchCapabilityBinding(
		prepared.runtimePaths.effectiveAgentConfigDir,
		params.agent,
		prepared.roleDefinition,
	);
	const roleDefinitionSnapshot = prepared.roleDefinition ? createRoleDefinitionSnapshot(prepared.roleDefinition) : undefined;
	const trustedContext = capabilityBinding && roleDefinitionSnapshot ? buildTrustedChildContext({
		sessionFile: prepared.subagentSessionFile,
		logicalProjectRoot: ctx.cwd,
		role: capabilityBinding.role,
		capabilityHash: capabilityBinding.sha256,
		roleDefinitionHash: createHash("sha256").update(roleDefinitionSnapshot).digest("hex"),
	}) : undefined;
	const experienceBinding = trustedContext ? buildExperienceLaunchBinding(trustedContext, ctx.sessionManager.getSessionId()) : undefined;
	let knowledgeManifest: KnowledgeManifest | undefined;
	if (capabilityBinding && roleDefinitionSnapshot && (prepared.effectiveTools ?? "").split(",").map(tool => tool.trim()).includes("knowledge")) {
		knowledgeManifest = buildLaunchKnowledgeManifest({
			skills: ctx.knowledgeSkills ?? [], role: capabilityBinding.role, capabilityHash: capabilityBinding.sha256,
			roleDefinitionSnapshot, logicalProjectRoot: ctx.cwd, agentConfigDir: prepared.runtimePaths.effectiveAgentConfigDir,
		});
	}
	// The launch plan above was resolved against the SOURCE cwd (ctx.cwd), not
	// the forced cwd: definitions, capabilities, and skill text embed the source
	// workspace. Freeze it, then apply runtime-only overrides on top.
	freezeLaunchBlueprint(prepared);
	let forcedCwd = resolveForcedChildCwd(runtimeOverrides, ctx.cwd);
	const writerProfile = resolveWriterProfileKind(params.agent);
	if (writerProfile === "direct" && (params.isolation || prepared.agentDefs?.isolation)) {
		throw new Error(`Direct writer role '${params.agent}' cannot be combined with worktree isolation.`);
	}
	const isolation = resolveSubagentIsolation(params.agent, params.isolation, prepared.agentDefs?.isolation);
	if (isolation && forcedCwd) {
		throw new Error("Worktree isolation cannot be combined with an internal forced cwd.");
	}
	const worktree = isolation
		? createRetainedWorktree({
				sourceCwd: prepared.runtimePaths.targetCwdForSession,
				sessionFile: prepared.subagentSessionFile,
				agent: params.agent,
			})
		: undefined;
	if (worktree) forcedCwd = worktree.worktreePath;
	const directWriteRoot = writerProfile === "direct"
		? canonicalizeWriteRoot(prepared.runtimePaths.targetCwdForSession)
		: undefined;
	const sessionMode = resolveEffectiveSessionMode(params, prepared.agentDefs);
	const noSession = resolveSubagentNoSession(prepared.agentDefs);
	const noSessionSeedMode = noSession ? getNoSessionSeedMode(sessionMode) : null;
	const directTask = sessionMode === "fork" || noSessionSeedMode === "fork";
	const { seedMode, boundarySystemPrompt } = seedPreparedSubagentSession(
		prepared,
		params,
		ctx,
		sessionMode,
		noSession,
		forcedCwd,
	);
	const systemPrompt = getCoordinatedSystemPrompt(prepared);
	const agentEnv = parseEnvString(prepared.agentDefs?.env);
	const herdrPlacementPolicy =
		options.mode === "interactive" && getMuxBackend() === "herdr"
			? resolveHerdrPlacementPolicy(agentEnv.PI_SUBAGENT_HERDR_PLACEMENT ?? process.env.PI_SUBAGENT_HERDR_PLACEMENT)
			: undefined;
	const zellijPlacementPolicy =
		options.mode === "interactive" && process.env.ZELLIJ_PANE_ID
			? resolveZellijPlacementPolicy(agentEnv.PI_SUBAGENT_ZELLIJ_PLACEMENT ?? process.env.PI_SUBAGENT_ZELLIJ_PLACEMENT)
			: undefined;
	const zellijPlacement = zellijPlacementPolicy
		? {
				zellijPlacementPolicy,
				zellijPlacementGroupKey: prepared.sessionFile ?? `session:${ctx.sessionManager.getSessionId()}`,
			}
		: undefined;
	const launchMetadata = buildPersistedSubagentLaunchMetadata(
		prepared,
		params,
		options.mode,
		sessionMode,
		boundarySystemPrompt,
		systemPrompt?.text ?? (prepared.identityInSystemPrompt ? prepared.identity : options.systemPrompt),
		{
			...(herdrPlacementPolicy ? { herdrPlacementPolicy } : {}),
			...zellijPlacement,
		},
	);
	if (ctx.localLaunchAttempt) {
		ctx.localLaunchAttempt.setSessionClaimRelease(claimSubagentSession(prepared.subagentSessionFile));
	}
	const scheduledBudget = ctx.executionBudget && {
		identity: ctx.executionBudget.identity,
		sha256: bindExecutionBudget(prepared.subagentSessionFile, ctx.executionBudget.profile, capabilityBinding?.sha256 ?? "", ctx.executionBudget.startedAt),
	};
	writeParentLaunchContract({
		version: 2,
		sessionFile: prepared.subagentSessionFile,
		launchMetadata,
		...(scheduledBudget ? { scheduledBudget } : {}),
		...(capabilityBinding ? { capabilityBinding } : {}),
		...(roleDefinitionSnapshot ? { roleDefinition: roleDefinitionSnapshot } : {}),
		...(trustedContext ? { trustedContext } : {}),
		...(experienceBinding ? { experienceBinding } : {}),
		...(knowledgeManifest ? { knowledgeManifest } : {}),
		...(directWriteRoot ? { directWriteRoot } : {}),
		...(worktree ? { worktree } : {}),
	});
	const storage = new ChildSessionStorage(prepared.subagentSessionFile);
	if (existsSync(prepared.subagentSessionFile)) {
		if (seedMode === "fork") storage.writeModelState(launchMetadata);
		await storage.writeLaunchMetadataWhenReady(launchMetadata, 0);
	}
	const envVars = getBaseSubagentEnvVars(prepared, params, resolveEffectiveSessionMode);
	// Carry the selected workspace across deny-env filtering. Worktrees and
	// alternate directories never receive a persistent workspace grant.
	if (process.env.NEOPI_PROFILE_DIR) {
		const workspace = process.env.NEOPI_LAUNCH_CWD;
		const childCwd = forcedCwd ?? prepared.runtimePaths.targetCwdForSession;
		envVars.NEOPI_PROFILE_DIR = process.env.NEOPI_PROFILE_DIR;
		envVars.NEOPI_WORK = process.env.NEOPI_WORK ?? "";
		envVars.NEOPI_LAUNCH_CWD = workspace && resolve(workspace) === resolve(childCwd) &&
			resolve(workspace) === resolve(process.env.NEOPI_WORK ?? ".") ? workspace : "";
	}
	const standingOwner = (options.operationalAccessPolicyProvider ?? readOperationalAccessPolicy)().mode === "standing-owner";
	const operationalAuthority = standingOwner || (params.agent === "local-git" && readLocalGitAccessPolicy().mode === "standing-local")
		? undefined
		: createLaunchAuthority(
		ctx.sessionManager.getSessionId(),
		params.agent,
		prepared.subagentSessionFile,
	);
	if (operationalAuthority) {
		envVars.PI_DELIVERY_OPERATIONS_RECEIPT = encodeReceipt(operationalAuthority.receipt);
		envVars.PI_DELIVERY_OPERATIONS_PUBLIC_KEY = operationalAuthority.publicKey;
		envVars.PI_DELIVERY_OPERATIONS_LAUNCH_ID = operationalAuthority.launchId;
		envVars.PI_DELIVERY_OPERATIONS_PARENT_SESSION_ID = ctx.sessionManager.getSessionId();
	}
	const appendSystemPlan = buildAppendSystemInheritancePlan({
		inheritAppendSystem: launchMetadata.inheritAppendSystem === true,
		systemPromptMode: launchMetadata.systemPromptMode,
		systemPrompt: launchMetadata.systemPrompt,
		boundarySystemPrompt: launchMetadata.boundarySystemPrompt ? CHILD_CONTEXT_BOUNDARY_SYSTEM_PROMPT : undefined,
	});
	Object.assign(envVars, appendSystemPlan.env);
	envVars.PI_SUBAGENT_AUTO_EXIT = prepared.agentDefs?.autoExit ? "1" : "";
	envVars.PI_SUBAGENT_SESSION = prepared.subagentSessionFile;
	// Internal identity always overwrites configured frontmatter/launchEnv.
	envVars.PI_SUBAGENT_CAPABILITY_HASH = capabilityBinding?.sha256 ?? "";
	// An inherited/frontmatter budget hash cannot authorize a different execution.
	envVars[BUDGET_HASH_ENV] = scheduledBudget?.sha256 ?? "";
	envVars[BUDGET_CONTINUATION_ENV] = "";
	const launchEntryCount = existsSync(prepared.subagentSessionFile) ? getEntryCount(prepared.subagentSessionFile) : 0;

	return {
		prepared,
		runtimeOverrides,
		forcedCwd,
		...(worktree ? { worktree } : {}),
		...(directWriteRoot ? { directWriteRoot } : {}),
		sessionMode,
		noSession,
		directTask,
		seedMode,
		boundarySystemPrompt,
		systemPrompt,
		launchMetadata,
		envVars,
		launchEntryCount,
	};
}

function getCoordinatedSystemPrompt(prepared: PreparedSubagentLaunch): CoordinatedSystemPrompt | undefined {
	if (!prepared.identityInSystemPrompt || !prepared.identity) return undefined;
	if (prepared.agentDefs?.systemPromptMode === "append" && prepared.agentDefs.inheritAppendSystem) {
		return undefined;
	}
	return {
		flag: prepared.agentDefs?.systemPromptMode === "replace" ? "--system-prompt" : "--append-system-prompt",
		text: prepared.identity,
	};
}
