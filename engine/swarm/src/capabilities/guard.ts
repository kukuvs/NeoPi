import type { CapabilityContract } from "./contracts.ts";

export type McpOperation = "tools/call" | "resources/read" | "prompts/get" | "connect" | "configuration/mutate";

export function authorizeMcpOperation(
	contract: CapabilityContract,
	serverName: string,
	operation: McpOperation,
	name?: string,
): { allowed: true } | { allowed: false; reason: string } {
	if (!contract.mcp.servers.includes(serverName)) return { allowed: false, reason: "server is not in the role capability contract" };
	if (operation === "connect") return { allowed: true };
	if (operation === "configuration/mutate") return { allowed: false, reason: "MCP configuration mutation is not authorized for child roles" };
	if (!name) return { allowed: false, reason: "operation name is required" };
	const operations = contract.mcp.operations[serverName] ?? [];
	if (!operations.includes(`${operation}:${name}`) && !operations.includes(operation)) {
		return { allowed: false, reason: `operation ${operation}:${name} is not authorized by the role capability contract` };
	}
	return { allowed: true };
}

export function contractAllowsServer(contract: CapabilityContract, serverName: string): boolean {
	return contract.mcp.servers.includes(serverName);
}

/**
 * Classify every Pi tool call in a child process. Native tools are an exact
 * contract allowlist. Adapter direct/deferred names are admitted only when
 * their deterministic server/tool spelling uniquely identifies a granted MCP
 * operation. The generic `mcp` gateway additionally requires explicit server
 * and tool fields so the adapter can apply the same authorization pre-dispatch.
 */
export function authorizeChildToolCall(
	contract: CapabilityContract,
	toolName: string,
	input: unknown,
): { allowed: true; kind: "native" | "mcp" } | { allowed: false; reason: string } {
	if (toolName === "mcp") {
		if (input === null || typeof input !== "object" || Array.isArray(input)) {
			return { allowed: false, reason: "MCP gateway requires an explicit structured invocation" };
		}
		const call = input as Record<string, unknown>;
		if (typeof call.server !== "string" || typeof call.tool !== "string" || call.action !== undefined ||
			call.search !== undefined || call.describe !== undefined || call.instructions !== undefined ||
			call.connect !== undefined || call.url !== undefined || call.cancelTask !== undefined) {
			return { allowed: false, reason: "MCP gateway only permits explicit named tool calls" };
		}
		const decision = authorizeMcpOperation(contract, call.server, "tools/call", call.tool);
		return decision.allowed ? { allowed: true, kind: "mcp" } : decision;
	}
	if (contract.tools.includes(toolName)) return { allowed: true, kind: "native" };

	const aliases = new Set<string>();
	for (const [server, operations] of Object.entries(contract.mcp.operations)) {
		for (const operation of operations) {
			const prefix = "tools/call:";
			if (!operation.startsWith(prefix)) continue;
			const original = operation.slice(prefix.length);
			if (!original) continue;
			const sanitized = original.replace(/\./g, "_");
			const directServer = server.replace(/[^A-Za-z0-9_-]/g, char => `_${char.codePointAt(0)!.toString(16)}_`);
			const normalizedNamespace = server.replace(/-/g, "_");
			const deferredServer = /^[A-Za-z0-9_]*$/.test(normalizedNamespace) && !normalizedNamespace.startsWith("_mcpns_")
				? normalizedNamespace
				: `_mcpns_${Array.from(normalizedNamespace, character => character === "_" ? "__" : /^[A-Za-z0-9]$/.test(character) ? character : `_${character.codePointAt(0)!.toString(16)}_`).join("")}`;
			// Adapter's deferred MCP protocol names and supported scoped prefixes.
			aliases.add(`mcp__${deferredServer}__${original}`.replace(/[^A-Za-z0-9_]/g, "_"));
			aliases.add(`${directServer}_${sanitized}`);
			// Short and MCP prefix modes are existing adapter configurations.
			const shortServer = server.replace(/-?mcp$/i, "").replace(/[^A-Za-z0-9_-]/g, char => `_${char.codePointAt(0)!.toString(16)}_`) || "mcp";
			aliases.add(`${shortServer}_${sanitized}`);
			aliases.add(`mcp__${directServer}_${sanitized}`);
		}
	}
	return aliases.has(toolName)
		? { allowed: true, kind: "mcp" }
		: { allowed: false, reason: "tool is not in the role's native or MCP operation allowlist" };
}
