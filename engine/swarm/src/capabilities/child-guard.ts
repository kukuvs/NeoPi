import { loadCurrentCapabilityContract, type CapabilityContract } from "./contracts.ts";
import { authorizeMcpOperation, type McpOperation } from "./guard.ts";

const HASH_ENV = "PI_SUBAGENT_CAPABILITY_HASH";
const ROLE_ENV = "PI_SUBAGENT_AGENT";

let installedGuard: ChildCapabilityGuard | null = null;
let loadFailure: Error | null = null;

export function installChildCapabilityGuard(): ChildCapabilityGuard | null {
	if (installedGuard) return installedGuard;
	if (loadFailure) throw loadFailure;
	try {
		installedGuard = loadChildCapabilityGuard();
		return installedGuard;
	} catch (error) {
		loadFailure = error instanceof Error ? error : new Error("Child capability contract could not be loaded");
		throw loadFailure;
	}
}

export function getInstalledChildCapabilityGuard(): ChildCapabilityGuard | null {
	return installedGuard;
}

export type ChildCapabilityGuard = {
	role: string;
	contract: CapabilityContract;
	hash: string;
	allows(server: string, operation: McpOperation, name?: string): boolean;
	filterServers<T extends Record<string, unknown>>(servers: T): Partial<T>;
};

export function loadChildCapabilityGuard(): ChildCapabilityGuard | null {
	const role = process.env[ROLE_ENV]?.trim();
	if (!role) return null;
	const expectedHash = process.env[HASH_ENV]?.trim();
	if (!expectedHash || !/^[a-f0-9]{64}$/.test(expectedHash)) throw new Error("Child capability hash binding is missing or invalid");
	const loaded = loadCurrentCapabilityContract(role);
	if (loaded.sha256 !== expectedHash) throw new Error("Child capability contract hash does not match launch binding");
	return {
		role,
		contract: loaded.contract,
		hash: loaded.sha256,
		allows(server, operation, name) {
			return authorizeMcpOperation(loaded.contract, server, operation, name).allowed;
		},
		filterServers<T extends Record<string, unknown>>(servers: T) {
			return Object.fromEntries(Object.entries(servers).filter(([name]) => loaded.contract.mcp.servers.includes(name))) as Partial<T>;
		},
	};
}
