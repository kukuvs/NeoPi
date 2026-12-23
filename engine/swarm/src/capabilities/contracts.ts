import {roleRoot} from '../../../runtime/generated.mjs'
import { createHash } from "node:crypto";
import { closeSync, fstatSync, lstatSync, openSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, parse, resolve } from "node:path";

export type CapabilityContract = {
	schemaVersion: 1;
	name: string;
	purpose: string;
	competencies: string[];
	taskTypes: string[];
	defaultModel: string;
	defaultThinking: string;
	allowedModels: string[];
	tools: string[];
	extensions: string[];
	mcp: { servers: string[]; operations: Record<string, string[]> };
	authority: {
		environmentProfiles: string[];
		/** Contractual role policy only. This does not sandbox or technically restrict shell access. */
		shell: "none" | "contractual";
	};
	restrictions: string[];
	completionCriteria: string[];
	fallbackRoles: string[];
	lens: { readOnly: boolean; writeScope: "none" | "task-lease" };
};

const MAX_CONTRACT_BYTES = 64 * 1024;
const NAME = /^[A-Za-z][A-Za-z0-9_-]{0,47}$/;
// The trusted launcher builds this map from validated owner settings. No worker
// can select a different model through its task, frontmatter or tool arguments.
type Pin = {model:string; thinking:string};
export const PI_MODEL_PINS: Readonly<Record<string, Pin>> = Object.freeze(
 JSON.parse(process.env.NEOPI_STUDIO_PINS ?? "{}"),
);
export function fixedRolePin(name: string): Pin | undefined {
 return Object.hasOwn(PI_MODEL_PINS,name) ? PI_MODEL_PINS[name] : undefined;
}
const MODEL = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const THINKING = /^[a-z][a-z0-9_-]{0,31}$/;
const KEYS = ["schemaVersion", "name", "purpose", "competencies", "taskTypes", "defaultModel", "defaultThinking", "allowedModels", "tools", "extensions", "mcp", "authority", "restrictions", "completionCriteria", "fallbackRoles", "lens"];

function record(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown, field: string, max = 2000): asserts value is string {
	if (typeof value !== "string" || value.trim().length === 0 || value.length > max) throw new Error(`Invalid capability contract field: ${field}`);
}

function stringList(value: unknown, field: string, pattern?: RegExp): asserts value is string[] {
	if (!Array.isArray(value) || value.length > 256 || value.some(item => typeof item !== "string" || !item.trim() || item.length > 256 || (pattern && !pattern.test(item)))) {
		throw new Error(`Invalid capability contract list: ${field}`);
	}
	if (new Set(value).size !== value.length) throw new Error(`Duplicate capability contract entry: ${field}`);
}

export function validateCapabilityContract(value: unknown, expectedName?: string): CapabilityContract {
	if (!record(value) || Object.keys(value).length !== KEYS.length || KEYS.some(key => !(key in value))) throw new Error("Capability contract has missing or unknown fields");
	if (value.schemaVersion !== 1) throw new Error("Unsupported capability contract schemaVersion");
	if (typeof value.name !== "string" || !NAME.test(value.name) || (expectedName !== undefined && value.name !== expectedName)) throw new Error("Capability contract name mismatch");
	text(value.purpose, "purpose");
	for (const field of ["competencies", "taskTypes", "tools", "extensions", "restrictions", "completionCriteria", "fallbackRoles"] as const) stringList(value[field], field);
	text(value.defaultModel, "defaultModel", 160);
	const documentPin = fixedRolePin(value.name);
	const approvedModel = documentPin?.model === value.defaultModel;
	if (!MODEL.test(value.defaultModel) || !approvedModel) throw new Error("Invalid or unapproved default model reference");
	text(value.defaultThinking, "defaultThinking", 32);
	if (!THINKING.test(value.defaultThinking)) throw new Error("Invalid default thinking reference");
	stringList(value.allowedModels, "allowedModels", MODEL);
	if (value.allowedModels.some(model => !(documentPin && model === documentPin.model))) throw new Error("Invalid or unapproved allowed model reference");
	if (!value.allowedModels.includes(value.defaultModel)) throw new Error("defaultModel must be in allowedModels");
	if (documentPin && (value.defaultModel !== documentPin.model || value.defaultThinking !== documentPin.thinking || value.allowedModels.length !== 1 || value.allowedModels[0] !== documentPin.model)) throw new Error("Document role must use its exact pinned model, thinking, and singleton allowlist");
	if (!record(value.mcp) || Object.keys(value.mcp).length !== 2 || !("servers" in value.mcp) || !("operations" in value.mcp)) throw new Error("Invalid MCP capability contract");
	stringList(value.mcp.servers, "mcp.servers", NAME);
	const mcpServers = value.mcp.servers;
	if (!record(value.mcp.operations) || Object.keys(value.mcp.operations).some(server => !mcpServers.includes(server))) throw new Error("MCP operations reference an unlisted server");
	for (const [server, operations] of Object.entries(value.mcp.operations)) {
		if (!NAME.test(server)) throw new Error("Invalid MCP server name");
		stringList(operations, `mcp.operations.${server}`);
	}
	if (!record(value.authority) || Object.keys(value.authority).length !== 2 || !("environmentProfiles" in value.authority) || !("shell" in value.authority)) throw new Error("Invalid authority capability contract");
	stringList(value.authority.environmentProfiles, "authority.environmentProfiles", NAME);
	if (value.authority.shell !== "none" && value.authority.shell !== "contractual") throw new Error("Invalid shell authority");
	if (!record(value.lens) || Object.keys(value.lens).length !== 2 || typeof value.lens.readOnly !== "boolean" || (value.lens.writeScope !== "none" && value.lens.writeScope !== "task-lease")) throw new Error("Invalid lens capability contract");
	return value as unknown as CapabilityContract;
}

function agentConfigDir(): string {
	return resolve(process.env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent"));
}

export function loadCapabilityContract(agentDir: string, roleName: string): { contract: CapabilityContract; sha256: string } {
	if (!NAME.test(roleName)) throw new Error("Invalid capability role name");
	const root = roleRoot(resolve(agentDir));
	const directory = join(root, "policy", "capabilities", "roles");
	const path = join(directory, `${roleName}.json`);
	const ancestors: string[] = [];
	for (let current = root; ; current = dirname(current)) {
		ancestors.push(current);
		if (current === parse(current).root) break;
	}
	for (const component of [...ancestors, join(root, "policy"), join(root, "policy", "capabilities"), directory]) {
		const dirInfo = lstatSync(component);
		if (!dirInfo.isDirectory() || dirInfo.isSymbolicLink()) throw new Error("Capability contract path must contain only real directories");
	}
	const info = lstatSync(path);
	if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > MAX_CONTRACT_BYTES) throw new Error("Capability contract file rejected by filesystem policy");
	const fd = openSync(path, "r");
	try {
		const opened = fstatSync(fd);
		if (!opened.isFile() || opened.nlink !== 1 || opened.ino !== info.ino || opened.dev !== info.dev || opened.size !== info.size || opened.size > MAX_CONTRACT_BYTES) throw new Error("Capability contract changed while opening");
		const bytes = readFileSync(fd);
		if (bytes.byteLength !== opened.size) throw new Error("Capability contract changed while reading");
		const parsed: unknown = JSON.parse(bytes.toString("utf8"));
		const contract = validateCapabilityContract(parsed, roleName);
		return { contract: deepFreeze(contract), sha256: createHash("sha256").update(bytes).digest("hex") };
	} finally {
		closeSync(fd);
	}
}

export function loadCurrentCapabilityContract(roleName: string) {
	return loadCapabilityContract(agentConfigDir(), roleName);
}

export function listCapabilityRoles(agentDir: string): string[] {
	const root = roleRoot(resolve(agentDir));
	const directory = join(root, "policy", "capabilities", "roles");
	const ancestors: string[] = [];
	for (let current = root; ; current = dirname(current)) {
		ancestors.push(current);
		if (current === parse(current).root) break;
	}
	for (const component of [...ancestors, join(root, "policy"), join(root, "policy", "capabilities"), directory]) {
		const info = lstatSync(component);
		if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Capability role directory must contain only real directories");
	}
	const entries = readdirSync(directory, { withFileTypes: true });
	if (entries.some(entry => !entry.isFile() || entry.isSymbolicLink())) {
		throw new Error("Capability role catalog contains an unexpected filesystem entry");
	}
	const names = entries.map(entry => {
		if (!entry.name.endsWith(".json")) throw new Error("Capability role catalog contains an unexpected file");
		const name = entry.name.slice(0, -5);
		if (!NAME.test(name)) throw new Error("Capability role catalog contains an invalid role name");
		return name;
	}).sort();
	for (const name of names) loadCapabilityContract(root, name);
	return names;
}

function deepFreeze<T>(value: T): T {
	if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
		Object.freeze(value);
		for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
	}
	return value;
}

export function capabilityContractHash(contract: CapabilityContract): string {
	return createHash("sha256").update(JSON.stringify(contract)).digest("hex");
}
