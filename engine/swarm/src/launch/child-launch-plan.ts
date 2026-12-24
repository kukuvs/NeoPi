import { tmpdir } from "node:os";
import { join } from "node:path";
import { persistentWorkerTools } from "./persistent-tools.ts";
import { resolveSubagentIsolation } from "./worktree-isolation.ts";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import type { AgentDefaults } from "../agents/definitions.ts";
import { APPROVED_DYNAMIC_OVERRIDE_MODELS, APPROVED_PINNED_ROLE_MODELS, assertModelAllowed, splitModelRef } from "../agents/model-refs.ts";
import { fixedRolePin, PI_MODEL_PINS } from "../capabilities/contracts.ts";
import { buildSubagentSessionTitle } from "../agents/titles.ts";
import { generateSubagentSessionFile, type ResumeMode } from "../session/session-files.ts";
import { addToolModeDeniedNames, resolveDenyTools } from "../tools/policy.ts";
import type { SubagentParamsInput } from "../types.ts";
import { resolveConfiguredExtensionSources } from "./extensions.ts";
import { resolveSubagentExtensions, resolveSubagentNoSession } from "./policy.ts";
import { type ResolvedSubagentRuntimePaths, resolveSubagentRuntimePaths } from "./runtime-paths.ts";
import { buildSkillLaunchPlan, type SkillLaunchPlan } from "./skills.ts";

export interface ModelRegistryLike {
	getAvailable(): Array<{
		provider: string;
		id: string;
		reasoning?: boolean;
		thinkingLevelMap?: unknown;
	}>;
}

interface ChildCapabilityPlan {
	tools?: string;
	skills?: string;
	injectSkills?: string;
	extensions?: string[];
	denySet: Set<string>;
	skillLaunchPlan: SkillLaunchPlan;
}

export interface ChildLaunchPlan {
	agentDefs: AgentDefaults | null;
	effectiveModel?: string;
	effectiveThinking?: string;
	effectiveModelRef?: string;
	runtimePaths: ResolvedSubagentRuntimePaths;
	subagentSessionFile: string;
	sessionTitle?: string;
	capability: ChildCapabilityPlan;
}

export interface ChildLaunchPlanOptions {
	params: SubagentParamsInput;
	agentDefs: AgentDefaults | null;
	parentCwd: string;
	parentSessionDir: string;
	modelRegistry?: ModelRegistryLike;
	parentModelRef?: string;
	parentThinking?: string;
	mode?: ResumeMode;
}

const APPROVED_OVERRIDE_MODELS = new Set<string>(APPROVED_DYNAMIC_OVERRIDE_MODELS);
const APPROVED_PINNED_MODELS = new Set<string>(APPROVED_PINNED_ROLE_MODELS);

export function splitModelRefThinking(
	model: string | undefined,
	fallbackThinking: string | undefined,
): {
	model: string | undefined;
	thinking: string | undefined;
	explicitThinking: boolean;
} {
	if (!model) return { model, thinking: fallbackThinking, explicitThinking: false };
	const split = splitModelRef(model);
	return split.thinking === undefined
		? { model, thinking: fallbackThinking, explicitThinking: false }
		: { model: split.model, thinking: split.thinking, explicitThinking: true };
}

/**
 * Normalize model and thinking into a safe model ref.
 *
 * Handles two edge cases:
 * 1. When the model string already carries a `:thinking` suffix and an
 *    explicit thinking level is also set, strip the embedded suffix.
 * 2. When no model is available at all, suppress both thinking and modelRef.
 */
export function normalizeModelRef(
	model: string | undefined,
	thinking: string | undefined,
): {
	effectiveModel: string | undefined;
	effectiveThinking: string | undefined;
	effectiveModelRef: string | undefined;
} {
	if (!model) {
		return {
			effectiveModel: undefined,
			effectiveThinking: undefined,
			effectiveModelRef: undefined,
		};
	}
	let baseModel = model;
	if (thinking) baseModel = splitModelRef(model).model;
	const ref = thinking ? `${baseModel}:${thinking}` : baseModel;
	return {
		effectiveModel: baseModel,
		effectiveThinking: thinking,
		effectiveModelRef: ref,
	};
}

function validateThinkingLevelMap(
	value: unknown,
	modelRef: string,
): { supportedMap?: Record<string, string>; unsupportedLevels: Set<string> } {
	if (value === undefined) return { unsupportedLevels: new Set() };
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new Error(`Model '${modelRef}' has an invalid thinking-level map.`);
	}
	const supportedEntries: Array<[string, string]> = [];
	const unsupportedLevels = new Set<string>();
	for (const [level, mapped] of Object.entries(value)) {
		if (typeof mapped === "string") supportedEntries.push([level, mapped]);
		else if (mapped === null) unsupportedLevels.add(level);
		else if (mapped !== undefined) throw new Error(`Model '${modelRef}' has an invalid thinking-level map.`);
	}
	return {
		...(supportedEntries.length > 0 ? { supportedMap: Object.fromEntries(supportedEntries) } : {}),
		unsupportedLevels,
	};
}

export function resolveAvailableModelRef(
	model: string | undefined,
	thinking: string | undefined,
	explicitThinking: boolean,
	modelRegistry: ModelRegistryLike | undefined,
	parentModelRef?: string,
): { model: string | undefined; thinking: string | undefined } {
	if (!model || !modelRegistry) return { model, thinking };
	const available = modelRegistry.getAvailable();
	if (available.length === 0) return { model, thinking };
	const [parentProvider] = parentModelRef?.split("/") ?? [];
	let resolved = model;
	let provider: string | undefined;
	let id: string;
	const slash = model.indexOf("/");
	if (slash === -1) {
		id = model;
		const matches = available.filter((candidate) => candidate.id === id);
		if (matches.length === 1) {
			provider = matches[0]?.provider;
			resolved = `${provider}/${id}`;
		} else if (matches.length > 1 && parentProvider) {
			const parentProviderMatch = matches.find((candidate) => candidate.provider === parentProvider);
			if (parentProviderMatch) {
				provider = parentProviderMatch.provider;
				resolved = `${provider}/${id}`;
			} else {
				throw new Error(`Ambiguous model override '${model}'. Use provider/model.`);
			}
		} else if (matches.length > 1) {
			throw new Error(`Ambiguous model override '${model}'. Use provider/model.`);
		} else {
			throw new Error(`Unknown model override '${model}'.`);
		}
	} else {
		provider = model.slice(0, slash);
		id = model.slice(slash + 1);
		const match = available.find((candidate) => candidate.provider === provider && candidate.id === id);
		if (!match) throw new Error(`Unknown model override '${model}'.`);
	}
	const match = available.find((candidate) => `${candidate.provider}/${candidate.id}` === resolved);
	if (thinking && match) {
		const { supportedMap, unsupportedLevels } = validateThinkingLevelMap(match.thinkingLevelMap, resolved);
		const supported = (getSupportedThinkingLevels({
			...match,
			...(supportedMap ? { thinkingLevelMap: supportedMap } : {}),
			reasoning: match.reasoning !== false,
		} as Parameters<typeof getSupportedThinkingLevels>[0]) as string[]).filter(
			(level) => !unsupportedLevels.has(level),
		);
		if (!supported.includes(thinking)) {
			if (!explicitThinking) return { model: resolved, thinking: undefined };
			throw new Error(
				`Model '${resolved}' does not support thinking level '${thinking}'. ` +
					`Supported levels: ${supported.join(", ")}.`,
			);
		}
	}
	return { model: resolved, thinking };
}

export async function buildChildLaunchPlan(options: ChildLaunchPlanOptions): Promise<ChildLaunchPlan> {
	const { params, agentDefs, parentCwd, parentSessionDir } = options;
	const hasAllowedModels = !!agentDefs?.allowedModels?.trim();
	const isNamedRole = !!agentDefs?.path;
	const hasNamedOverride = isNamedRole && (params.model !== undefined || params.thinking !== undefined);
	const dynamicRoleOverride = isNamedRole && agentDefs?.allowModelOverride === true;
	const documentPin = fixedRolePin(params.agent);
	const piPin = Object.hasOwn(PI_MODEL_PINS, params.agent);
	const definitionModelRef = agentDefs?.model ? splitModelRef(agentDefs.model).model : undefined;
	if (definitionModelRef && APPROVED_PINNED_MODELS.has(definitionModelRef) && !documentPin) {
		throw new Error(`Model '${definitionModelRef}' is reserved for its exact document role pin.`);
	}
	if (documentPin && (!agentDefs || (piPin && !agentDefs.path) ||
		splitModelRefThinking(agentDefs.model, agentDefs.thinking).model !== documentPin.model ||
		splitModelRefThinking(agentDefs.model, agentDefs.thinking).thinking !== documentPin.thinking ||
		(piPin ? agentDefs.allowModelOverride !== false : agentDefs.allowModelOverride === true) ||
		agentDefs.allowedModels?.split(",").map(model => model.trim()).join(",") !== documentPin.model
	)) {
		throw new Error(`Document role '${params.agent}' must retain its exact pinned model, thinking, singleton allowlist, and disabled overrides.`);
	}
	if (agentDefs && params.tools !== undefined) {
		throw new Error(`Cannot override tools for named agent '${params.agent}'. Configure tools in the agent definition.`);
	}
	if (isNamedRole && !dynamicRoleOverride) {
		if (!agentDefs.model || !agentDefs.model.includes("/")) {
			throw new Error(`Named agent '${params.agent}' needs an exact provider/model pin before model or thinking can be overridden.`);
		}
		if (!options.modelRegistry) {
			throw new Error(`Cannot verify the model pin for named agent '${params.agent}' because the model registry is unavailable.`);
		}
		const definition = splitModelRefThinking(agentDefs.model, agentDefs.thinking);
		if (!definition.thinking) {
			throw new Error(`Named agent '${params.agent}' needs an explicit thinking pin in its definition.`);
			}
			const definitionSplit = splitModelRef(definition.model!);
			if (
				!options.modelRegistry
					.getAvailable()
					.some((candidate) => `${candidate.provider}/${candidate.id}` === definitionSplit.model)
			) {
				throw new Error(`Named agent '${params.agent}' is pinned to unavailable model '${definitionSplit.model}'.`);
			}
			const pinnedOnlyModel = APPROVED_PINNED_MODELS.has(definitionSplit.model);
			if (pinnedOnlyModel && (!agentDefs.allowedModels?.trim() || agentDefs.allowModelOverride === true)) {
				throw new Error(`Named agent '${params.agent}' has an invalid pinned-only model contract.`);
			}
			if (pinnedOnlyModel && !agentDefs.allowedModels!.split(",").map(model => model.trim()).includes(definitionSplit.model)) {
				throw new Error(`Named agent '${params.agent}' pinned-only model must be listed in allowed-models.`);
			}
		const pinned = resolveAvailableModelRef(
			definition.model,
			definition.thinking,
			definition.explicitThinking || agentDefs.thinking !== undefined,
			options.modelRegistry,
		);
		if (hasNamedOverride) {
			const requested = splitModelRefThinking(params.model ?? agentDefs.model, params.thinking ?? agentDefs.thinking);
			const resolvedRequested = resolveAvailableModelRef(
				requested.model,
				requested.thinking,
				requested.explicitThinking || params.thinking !== undefined,
				options.modelRegistry,
			);
			const pinnedRef = normalizeModelRef(pinned.model, pinned.thinking).effectiveModelRef;
			const requestedRef = normalizeModelRef(resolvedRequested.model, resolvedRequested.thinking).effectiveModelRef;
			if (requestedRef !== pinnedRef) {
				throw new Error(`Named agent '${params.agent}' is pinned to '${pinnedRef}', not '${requestedRef}'.`);
			}
		}
	}

	const resolveRef = (
		model: string | undefined,
		fallbackThinking: string | undefined,
		opts: { resolveAlways: boolean; explicitThinking: boolean },
	): {
		effectiveModel?: string;
		effectiveThinking?: string;
		effectiveModelRef?: string;
	} => {
		const split = splitModelRefThinking(model, fallbackThinking);
		const explicit = split.explicitThinking || opts.explicitThinking;
		// Resolve a bare id (no provider) through the registry only when this is a
		// launch override or when this agent opts into allowed-models; otherwise
		// pass it through untouched so agents without the feature keep Pi's native
		// model resolution.
		const shouldResolve = !!split.model && (opts.resolveAlways || (hasAllowedModels && !split.model.includes("/")));
		const available = shouldResolve
			? resolveAvailableModelRef(split.model, split.thinking, explicit, options.modelRegistry, options.parentModelRef)
			: split;
		return normalizeModelRef(available.model, available.thinking);
	};

	const requestedModel = params.model ?? agentDefs?.model ?? options.parentModelRef;
	if (dynamicRoleOverride && hasNamedOverride) {
		const request = splitModelRefThinking(params.model ?? agentDefs?.model, params.thinking ?? agentDefs?.thinking);
		const exactModel = request.model && splitModelRef(request.model).model;
		if (!exactModel || !APPROVED_OVERRIDE_MODELS.has(exactModel)) {
			throw new Error(`Agent '${params.agent}' may override only with an approved installed model: ${[...APPROVED_OVERRIDE_MODELS].join(", ")}.`);
		}
		if (!options.modelRegistry || !options.modelRegistry.getAvailable().some((candidate) => `${candidate.provider}/${candidate.id}` === exactModel)) {
			throw new Error(`Approved override model '${exactModel}' is unavailable in the current model registry.`);
		}
	}
	const { effectiveModel, effectiveThinking, effectiveModelRef } = resolveRef(
		requestedModel,
		params.thinking ?? agentDefs?.thinking ?? (isNamedRole ? undefined : options.parentThinking),
		{
			resolveAlways: params.model != null || (dynamicRoleOverride && hasNamedOverride),
			explicitThinking: params.thinking != null,
		},
	);
	if (hasAllowedModels) {
		const defaultModelRef = resolveRef(
			agentDefs?.model ?? options.parentModelRef,
			agentDefs?.thinking ?? options.parentThinking,
			{ resolveAlways: false, explicitThinking: false },
		).effectiveModelRef;
		assertModelAllowed(
			effectiveModelRef,
			agentDefs?.allowedModels,
			params.agent,
			defaultModelRef ? [defaultModelRef] : [],
		);
	}

	const runtimePaths = resolveSubagentRuntimePaths(params, agentDefs, parentCwd, parentSessionDir);
	const subagentSessionFile = generateSubagentSessionFile(
		resolveSubagentNoSession(agentDefs) ? join(tmpdir(), "pi-subagents", "sessions") : runtimePaths.sessionDir,
	);
	const baseTools = agentDefs?.tools ?? params.tools;
	// Keep the generated role definition intact. Only the launch allowlist gains
	// tools from a currently approved workspace grant.
	const candidateTools = persistentWorkerTools(params.agent, runtimePaths.targetCwdForSession);
	if (candidateTools.length && resolveSubagentIsolation(params.agent, params.isolation, agentDefs?.isolation)) {
		throw new Error("Persistent workspace tools require direct workspace execution.");
	}
	const extraTools = candidateTools;
	const tools = extraTools.length
		? [...new Set([...(baseTools && baseTools !== "none" ? baseTools.split(",").map(t => t.trim()).filter(Boolean) : []), ...extraTools])].join(",")
		: baseTools;
	const skills = params.skills ?? agentDefs?.skills;
	const injectSkills = agentDefs?.injectSkills;
	const extensionSources = resolveSubagentExtensions(agentDefs);
	const extensions = resolveConfiguredExtensionSources(extensionSources, {
		cwd: runtimePaths.effectiveCwd ?? parentCwd,
		agentDir: runtimePaths.effectiveAgentConfigDir,
		agentDefs,
		mode: options.mode ?? "background",
	});
	const denySet = addToolModeDeniedNames(resolveDenyTools(agentDefs), tools);
	const skillLaunchPlan = await buildSkillLaunchPlan(
		skills,
		injectSkills,
		runtimePaths.effectiveCwd ?? parentCwd,
		runtimePaths.effectiveAgentConfigDir,
		extensions,
	);

	return {
		agentDefs,
		effectiveModel,
		effectiveThinking,
		effectiveModelRef,
		runtimePaths,
		subagentSessionFile,
		sessionTitle: buildSubagentSessionTitle(params),
		capability: {
			tools,
			skills,
			injectSkills,
			extensions,
			denySet,
			skillLaunchPlan,
		},
	};
}
