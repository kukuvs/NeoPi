import { loadCurrentCapabilityContract, type CapabilityContract } from "./contracts.ts";
import { join } from 'node:path'
import { persistentWorkerTools } from '../launch/persistent-tools.ts'
import { authorizeChildToolCall, authorizeMcpOperation, type McpOperation } from "./guard.ts";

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

// Keep the hash-bound base contract intact. Only intersect a launch-time
// snapshot with current owner-approved project tools for this exact worker.
// The worker lease and file adapter independently enforce scope and targets.
const projectTools = new WeakMap<ChildCapabilityGuard, {cwd:string, profile:string, names:string[]}>();
export function authorizeBoundTool(guard:ChildCapabilityGuard, name:string, input:unknown) {
 const base = authorizeChildToolCall(guard.contract,name,input);
 if(base.allowed) return base;
 const project = projectTools.get(guard);
 if(!project || !project.names.includes(name) || process.cwd()!==project.cwd ||
    process.env.NEOPI_PROFILE_DIR!==project.profile || process.env[ROLE_ENV]!==guard.role ||
    process.env[HASH_ENV]!==guard.hash || process.env.PI_CODING_AGENT_DIR!==join(project.profile,'agent')) return base;
 if(!persistentWorkerTools(guard.role,project.cwd).includes(name)) return base;
 return authorizeChildToolCall({...guard.contract,tools:[...guard.contract.tools,name]},name,input);
}

export function loadChildCapabilityGuard(): ChildCapabilityGuard | null {
	const role = process.env[ROLE_ENV]?.trim();
	if (!role) return null;
	const expectedHash = process.env[HASH_ENV]?.trim();
	if (!expectedHash || !/^[a-f0-9]{64}$/.test(expectedHash)) throw new Error("Child capability hash binding is missing or invalid");
	const loaded = loadCurrentCapabilityContract(role);
	if (loaded.sha256 !== expectedHash) throw new Error("Child capability contract hash does not match launch binding");
	const guard: ChildCapabilityGuard = {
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
 const profile=process.env.NEOPI_PROFILE_DIR, cwd=process.cwd();
 if(profile && process.env.PI_CODING_AGENT_DIR===join(profile,'agent')){
   const names=persistentWorkerTools(role,cwd);
   if(names.length)projectTools.set(guard,{cwd,profile,names});
 }
 return guard;
}
