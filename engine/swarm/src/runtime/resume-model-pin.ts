import { APPROVED_DYNAMIC_OVERRIDE_MODELS, APPROVED_PINNED_ROLE_MODELS, assertModelAllowed, buildModelRef, splitModelRef } from "../agents/model-refs.ts";
import type { PersistedSubagentLaunchMetadata } from "../session/session-files.ts";
import type { ModelRegistryLike } from "../launch/child-launch-plan.ts";
import { normalizeModelRef, resolveAvailableModelRef } from "../launch/prep.ts";
import { fixedRolePin, PI_MODEL_PINS } from "../capabilities/contracts.ts";

const APPROVED_OVERRIDE_MODELS = new Set<string>(APPROVED_DYNAMIC_OVERRIDE_MODELS);
const APPROVED_PINNED_MODELS = new Set<string>(APPROVED_PINNED_ROLE_MODELS);

function splitResumeModelRef(
	model: string,
	fallbackThinking: string | undefined,
): { model: string; thinking: string | undefined; explicitThinking: boolean } {
	const split = splitModelRef(model);
	return split.thinking === undefined
		? { model, thinking: fallbackThinking, explicitThinking: false }
		: { model: split.model, thinking: split.thinking, explicitThinking: true };
}

export function resolveResumeLaunchMetadataForInvocation(
	launchMetadata: PersistedSubagentLaunchMetadata | undefined,
	requestedModel: string | undefined,
	requestedThinking?: string,
	modelRegistry?: ModelRegistryLike,
): PersistedSubagentLaunchMetadata | undefined {
	if (!launchMetadata) return launchMetadata;
	if (launchMetadata.agent) {
		const documentPin = fixedRolePin(launchMetadata.agent);
		const piPin = Object.hasOwn(PI_MODEL_PINS, launchMetadata.agent);
		const definitionModel = launchMetadata.definitionModel ? splitModelRef(launchMetadata.definitionModel).model : undefined;
		if (definitionModel && APPROVED_PINNED_MODELS.has(definitionModel) && !documentPin) {
			throw new Error(`Model '${definitionModel}' is reserved for its exact document role pin.`);
		}
		if (documentPin && (
			definitionModel !== documentPin.model || launchMetadata.definitionThinking !== documentPin.thinking ||
			launchMetadata.allowedModels?.split(",").map(model => model.trim()).join(",") !== documentPin.model ||
			(piPin ? launchMetadata.allowModelOverride !== false : launchMetadata.allowModelOverride === true)
		)) throw new Error(`Named agent '${launchMetadata.agent}' has an invalid document pinned-only contract.`);
		if (piPin && documentPin) {
			const expected = `${documentPin.model}:${documentPin.thinking}`;
			if (launchMetadata.model !== documentPin.model || launchMetadata.thinking !== documentPin.thinking || launchMetadata.modelRef !== expected) {
				throw new Error(`Named agent '${launchMetadata.agent}' launch contract model does not match pin '${expected}'.`);
			}
			if (!modelRegistry || !modelRegistry.getAvailable().some(candidate => `${candidate.provider}/${candidate.id}` === documentPin.model)) {
				throw new Error(`Named agent '${launchMetadata.agent}' is pinned to unavailable model '${documentPin.model}'.`);
			}
			resolveAvailableModelRef(documentPin.model, documentPin.thinking, true, modelRegistry);
		}
	}
	if (launchMetadata.allowModelOverride === false && (requestedModel || requestedThinking)) {
		return {
			...launchMetadata,
			...(requestedModel ? { ignoredModelOverride: requestedModel } : {}),
			...(requestedThinking ? { ignoredThinkingOverride: requestedThinking } : {}),
		};
	}
	if (launchMetadata.agent) {
		const dynamicOverride = launchMetadata.allowModelOverride === true;
		if (dynamicOverride && (requestedModel || requestedThinking)) {
			const requested = splitResumeModelRef(
				requestedModel ?? launchMetadata.model ?? launchMetadata.modelRef ?? launchMetadata.definitionModel ?? "",
				requestedThinking ?? launchMetadata.thinking ?? launchMetadata.definitionThinking,
			);
			if (!requested.model || !APPROVED_OVERRIDE_MODELS.has(splitModelRef(requested.model).model)) {
				throw new Error(`Agent '${launchMetadata.agent}' may override only with an approved installed model: ${[...APPROVED_OVERRIDE_MODELS].join(", ")}.`);
			}
			if (!modelRegistry || !modelRegistry.getAvailable().some((candidate) => `${candidate.provider}/${candidate.id}` === splitModelRef(requested.model).model)) {
				throw new Error(`Approved override model '${splitModelRef(requested.model).model}' is unavailable in the current model registry.`);
			}
			const resolved = resolveAvailableModelRef(requested.model, requested.thinking, requested.explicitThinking || requestedThinking !== undefined, modelRegistry);
			const requestedRef = normalizeModelRef(resolved.model, resolved.thinking).effectiveModelRef;
			const base = launchMetadata.definitionModel ?? launchMetadata.modelRef ?? launchMetadata.model;
			if (!base) throw new Error(`Named agent '${launchMetadata.agent}' has no persisted model.`);
			assertModelAllowed(requestedRef, launchMetadata.allowedModels, launchMetadata.name, [buildModelRef(launchMetadata.definitionModel, launchMetadata.definitionThinking) ?? base]);
			return {
				...launchMetadata,
				timestamp: new Date().toISOString(),
				model: resolved.model,
				thinking: resolved.thinking,
				modelRef: requestedRef,
				modelSource: "resume-override",
				...(requestedModel ? { requestedModelOverride: requestedModel } : {}),
				...(requestedThinking ? { requestedThinkingOverride: requestedThinking } : {}),
			};
		}
		if (dynamicOverride && !requestedModel && !requestedThinking) return launchMetadata;
		if (!launchMetadata.definitionModel || !launchMetadata.definitionModel.includes("/")) {
			throw new Error(`Named agent '${launchMetadata.agent}' has no exact provider/model pin for a resume override.`);
		}
		if (!modelRegistry) {
			throw new Error(`Cannot verify the model pin for named agent '${launchMetadata.agent}' because the model registry is unavailable.`);
		}
		const pinned = splitResumeModelRef(launchMetadata.definitionModel, launchMetadata.definitionThinking);
		if (!pinned.thinking) {
			throw new Error(`Named agent '${launchMetadata.agent}' has no explicit thinking pin in its launch contract.`);
		}
		if (!modelRegistry.getAvailable().some((candidate) => `${candidate.provider}/${candidate.id}` === pinned.model)) {
			throw new Error(`Named agent '${launchMetadata.agent}' is pinned to unavailable model '${pinned.model}'.`);
		}
		if (APPROVED_PINNED_MODELS.has(pinned.model) && (!launchMetadata.allowedModels?.split(",").map(model => model.trim()).includes(pinned.model) || launchMetadata.allowModelOverride === true)) {
			throw new Error(`Named agent '${launchMetadata.agent}' has an invalid pinned-only model contract.`);
		}
		const resolvedPin = resolveAvailableModelRef(
			pinned.model,
			pinned.thinking,
			pinned.explicitThinking || launchMetadata.definitionThinking !== undefined,
			modelRegistry,
		);
		const pinnedRef = normalizeModelRef(resolvedPin.model, resolvedPin.thinking).effectiveModelRef;
		if (launchMetadata.modelRef !== pinnedRef) {
			throw new Error(`Named agent '${launchMetadata.agent}' launch contract model '${launchMetadata.modelRef}' does not match pin '${pinnedRef}'.`);
		}
		if (requestedModel || requestedThinking) {
			const requested = splitResumeModelRef(
				requestedModel ?? launchMetadata.definitionModel,
				requestedThinking ?? launchMetadata.definitionThinking,
			);
			const resolvedRequest = resolveAvailableModelRef(
				requested.model,
				requested.thinking,
				requested.explicitThinking || requestedThinking !== undefined,
				modelRegistry,
			);
			const requestedRef = normalizeModelRef(resolvedRequest.model, resolvedRequest.thinking).effectiveModelRef;
			if (requestedRef !== pinnedRef) {
				throw new Error(`Named agent '${launchMetadata.agent}' is pinned to '${pinnedRef}', not '${requestedRef}'.`);
			}
		}
	}
	if (!requestedModel && !requestedThinking) return launchMetadata;
	const baseModel = requestedModel ?? launchMetadata.modelRef ?? launchMetadata.model;
	if (!baseModel) throw new Error("Cannot apply thinking override without a persisted model.");
	const requested = splitResumeModelRef(baseModel, requestedThinking ?? launchMetadata.thinking);
	const explicitThinking = requested.explicitThinking || requestedThinking != null;
	const resolved = resolveAvailableModelRef(
		requested.model,
		requested.thinking,
		explicitThinking,
		modelRegistry,
		launchMetadata.modelRef,
	);
	const { effectiveModel, effectiveThinking, effectiveModelRef } = normalizeModelRef(resolved.model, resolved.thinking);
	const implicitDefaultRef = buildModelRef(launchMetadata.definitionModel, launchMetadata.definitionThinking);
	const implicitAllowed = implicitDefaultRef
		? [implicitDefaultRef]
		: launchMetadata.modelSource === "parent" && launchMetadata.modelRef
			? [launchMetadata.modelRef]
			: [];
	assertModelAllowed(effectiveModelRef, launchMetadata.allowedModels, launchMetadata.name, implicitAllowed);
	return {
		...launchMetadata,
		timestamp: new Date().toISOString(),
		model: effectiveModel,
		thinking: effectiveThinking,
		modelRef: effectiveModelRef,
		modelSource: "resume-override",
		...(requestedModel ? { requestedModelOverride: requestedModel } : {}),
		...(requestedThinking ? { requestedThinkingOverride: requestedThinking } : {}),
	};
}
