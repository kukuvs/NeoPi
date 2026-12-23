import {roleRoot} from '../../../runtime/generated.mjs'
import {isAgentEnabled} from '../agents/definitions.ts'
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadCapabilityContract, type CapabilityContract } from "../capabilities/contracts.ts";
import type { AgentDefaults } from "../agents/definitions.ts";

const entries = (value: string | undefined): string[] => (value ?? "").split(",").map(item => item.trim()).filter(Boolean).sort();
const sameSet = (left: string[], right: string[]): boolean => JSON.stringify([...new Set(left)].sort()) === JSON.stringify([...new Set(right)].sort());

export function assertCapabilityDefinition(contract: CapabilityContract, definition: AgentDefaults): void {
	const declared = definition as AgentDefaults & { source?: string };
	if (declared.source && declared.source !== "global") throw new Error("Project roles cannot acquire an installed global capability contract");
	if (definition.model !== contract.defaultModel || (definition.thinking ?? "off") !== contract.defaultThinking) {
		throw new Error(`Capability contract default model/thinking differs from role '${contract.name}'`);
	}
	if (!sameSet(entries(definition.tools), contract.tools) || !sameSet(entries(definition.extensions), contract.extensions)) {
		throw new Error(`Capability contract tools/extensions differ from role '${contract.name}'`);
	}
	const models = definition.allowedModels ? entries(definition.allowedModels) : [contract.defaultModel];
	if (!sameSet(models, contract.allowedModels)) throw new Error(`Capability contract allowed models differ from role '${contract.name}'`);
}

export interface LaunchCapabilityBinding {
	role: string;
	sha256: string;
	agentConfigDir: string;
}

/** Legacy isolated fixtures without a registry remain usable, never grant MCP. */
export function resolveLaunchCapabilityBinding(
	agentConfigDir: string,
	role: string | undefined,
	definition?: AgentDefaults | null,
): LaunchCapabilityBinding | undefined {
	if (!role) return undefined;
	if (!isAgentEnabled(role, agentConfigDir)) return undefined;
	const root = roleRoot(resolve(agentConfigDir));
	if (!existsSync(join(root, "policy", "capabilities", "roles"))) return undefined;
	const loaded = loadCapabilityContract(root, role);
	if (definition) assertCapabilityDefinition(loaded.contract, definition);
	return { role, sha256: loaded.sha256, agentConfigDir: resolve(agentConfigDir) };
}

/** Resume never silently migrates a pre-capability session into a broader role. */
export function assertLaunchCapabilityBinding(
	binding: LaunchCapabilityBinding | undefined,
	agentConfigDir: string,
	role: string | undefined,
): void {
	const current = resolveLaunchCapabilityBinding(agentConfigDir, role);
	if (!binding && !current) return;
	if (!binding || !current || binding.role !== current.role ||
		binding.sha256 !== current.sha256 || resolve(binding.agentConfigDir) !== current.agentConfigDir) {
		throw new Error(`Cannot resume role '${role ?? "unnamed"}': capability contract changed or lacks a trusted launch binding. Start a newly authorized session.`);
	}
}
