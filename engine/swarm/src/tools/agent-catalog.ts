import { consentPreflight } from "../../../team-tools.mjs";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getAgentConfigDir } from "../agents/definitions.ts";
import { getCapabilityCatalog, recommendCapabilityRoute, searchCapabilityCatalog, type CapabilityCatalogOptions } from "../agents/capability-catalog.ts";
import { loadCapabilityContract } from "../capabilities/contracts.ts";
import { readCapabilityRoleDocument } from "./orchestrator-policy-reader.ts";
import { AGENT_CATALOG_TOOL_NAME } from "./tool-names.ts";

const DEFAULT_PAGE_SIZE = 8;
const MAX_PAGE_SIZE = 12;

export interface AgentCatalogToolOptions {
	resolveContext?: (context: unknown) => CapabilityCatalogOptions;
}

/** Registers bounded search/list/detail discovery. Role instructions are loaded only on detail requests. */
export function registerAgentCatalogTool(pi: ExtensionAPI, options: AgentCatalogToolOptions = {}): void {
	pi.registerTool({
		name: AGENT_CATALOG_TOOL_NAME,
		label: "Search Agent Catalog",
		description: "Search or recommend one minimal installed route. For recommend provide task, environment (local for offline files) and complexity. Only pass known exact mandatory IDs in requiredTools, otherwise describe the capability in task. Recommendations return one role regardless of limit, and filter against visible/spawnable role contracts. Check outbound and tool scope independently. For no_consent team_execute can ask the owner before launch. Never infer shell access from a role name. No task-file access or execution.",
		parameters: Type.Object({
			action: Type.Union([Type.Literal("search"), Type.Literal("detail"), Type.Literal("recommend")]),
			query: Type.Optional(Type.String({ maxLength: 240 })),
			offset: Type.Optional(Type.Integer({ minimum: 0 })),
			limit: Type.Optional(Type.Integer({ minimum: 1, maximum: MAX_PAGE_SIZE })),
			role: Type.Optional(Type.String({ pattern: "^[A-Za-z][A-Za-z0-9_-]{0,47}$" })),
			task: Type.Optional(Type.String({ minLength: 1, maxLength: 500 })),
			environment: Type.Optional(Type.String({ pattern: "^[A-Za-z][A-Za-z0-9_-]{0,47}$" })),
			requiredTools: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 100 }), { maxItems: 16 })),
			requiredShell: Type.Optional(Type.Union([Type.Literal("none"), Type.Literal("contractual")])),
			requiredWriteScope: Type.Optional(Type.Union([Type.Literal("none"), Type.Literal("task-lease")])),
			complexity: Type.Optional(Type.Union([Type.Literal("T0"), Type.Literal("T1"), Type.Literal("T2"), Type.Literal("T3"), Type.Literal("T4")])),
			workspaceMode: Type.Optional(Type.Union([Type.Literal("worktree"), Type.Literal("direct")])),
			group: Type.Optional(Type.String({ maxLength: 48 })),
			unavailableRoles: Type.Optional(Type.Array(Type.String({ pattern: "^[A-Za-z][A-Za-z0-9_-]{0,47}$" }), { maxItems: 64 })),
		}, { additionalProperties: false }),
		async execute(_id, params, _signal, _update, ctx) {
            const access = (name: string) => {
                if (!process.env.NEOPI_PROFILE_DIR) return "unchecked";
                const issue = consentPreflight([name],ctx)[0];
                return issue?.reason ?? "consent_bound";
            };
			try {
				if (params.action === "detail") {
					if (!params.role || params.query !== undefined || params.offset !== undefined || params.limit !== undefined || params.task !== undefined || params.environment !== undefined || params.requiredTools !== undefined || params.requiredShell !== undefined || params.requiredWriteScope !== undefined || params.complexity !== undefined || params.workspaceMode !== undefined || params.group !== undefined || params.unavailableRoles !== undefined) throw new Error("invalid request");
					const context = options.resolveContext ? options.resolveContext(ctx) : { cwd: ctx.cwd, callerAgent: null, callerSpawnable: true as const };
					const entry = getCapabilityCatalog(context).find((candidate) => candidate.name === params.role);
					if (!entry) throw new Error("unavailable");
					const { contract } = loadCapabilityContract(getAgentConfigDir(), entry.name);
					const body = contract.purpose;
					const detail = JSON.stringify({ contract, outbound: access(entry.name), roleInstructions: body }, null, 2);
					if (detail.length > 96 * 1024) throw new Error("detail too large");
					return { content: [{ type: "text", text: detail }], details: { status: "read", role: entry.name } };
				}
				if (params.role !== undefined) throw new Error("invalid request");
				const context = options.resolveContext ? options.resolveContext(ctx) : { cwd: ctx.cwd, callerAgent: null, callerSpawnable: true as const };
				if (params.action === "recommend") {
					if (!params.task?.trim() || !params.environment || !params.complexity || params.query !== undefined || params.offset !== undefined || (params.limit!==undefined && (!Number.isSafeInteger(params.limit)||params.limit<1||params.limit>MAX_PAGE_SIZE))) return {content:[{type:"text",text:"recommend needs task, environment and complexity. No query or offset. Returns one route."}],details:{status:"invalid"},isError:true};
 if(params.environment==="offline") return {content:[{type:"text",text:"Offline is a network constraint. Specify the actual environment (local for local files) and preserve the network ban."}],details:{status:"invalid"},isError:true};
					const requiredTools = params.requiredTools ?? [];
					if (new Set(requiredTools).size !== requiredTools.length) throw new Error("invalid request");
					const result = recommendCapabilityRoute(getCapabilityCatalog(context), {
						task: params.task,
						environment: params.environment,
						requiredTools,
						...(params.requiredShell ? { requiredShell: params.requiredShell } : {}),
						...(params.requiredWriteScope ? { requiredWriteScope: params.requiredWriteScope } : {}),
						complexity: params.complexity,
						...(params.workspaceMode ? { workspaceMode: params.workspaceMode } : {}),
						...(params.group ? { group: params.group } : {}),
						...(params.unavailableRoles ? { unavailableRoles: params.unavailableRoles } : {}),
					}, access);
					if (!result) return { content: [{ type: "text", text: JSON.stringify({ recommendation: null, reason: "No visible/spawnable relevant primary or declared fallback role satisfies every requested tool, environment, shell and write-scope constraint." }) }], details: { status: "no-route" } };
					const { role, ...recommendation } = result;
					return { content: [{ type: "text", text: JSON.stringify({ recommendation: { role: role.name, outbound: access(role.name), model: recommendation.model, thinking: recommendation.thinking, modelRationale: recommendation.modelRationale, routeKind: recommendation.routeKind, ...(recommendation.fallbackFrom ? { fallbackFrom: recommendation.fallbackFrom } : {}), rationale: recommendation.rationale, tools: role.tools, lens: role.lens, mcp: role.mcp, authority: role.authority, allowedModels: role.allowedModels, defaultModel: role.defaultModel, fallbackRoles: role.fallbackRoles } }, null, 2) }], details: { status: "recommended", role: role.name } };
				}
				if (params.task !== undefined || params.environment !== undefined || params.requiredTools !== undefined || params.requiredShell !== undefined || params.requiredWriteScope !== undefined || params.complexity !== undefined || params.workspaceMode !== undefined || params.group !== undefined || params.unavailableRoles !== undefined) throw new Error("invalid request");
				const entries = searchCapabilityCatalog(getCapabilityCatalog(context), params.query ?? "");
				const offset = params.offset ?? 0;
				const limit = Math.min(params.limit ?? DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE);
				if (!Number.isSafeInteger(offset) || offset < 0 || offset > entries.length) throw new Error("invalid request");
				const page = entries.slice(offset, offset + limit).map(({ name, purpose, competencies, taskTypes, tools, mcp, authority, lens, fallbackRoles, restrictions }) => ({
					name, outbound: access(name), purpose: purpose.slice(0, 240), competencies: competencies.slice(0, 6).map((value) => value.slice(0, 120)), taskTypes: taskTypes.slice(0, 6).map((value) => value.slice(0, 120)),
					tools: tools.slice(0, 8).map((value) => value.slice(0, 100)), mcpServers: mcp.servers.slice(0, 6), shell: authority.shell,
					readOnly: lens.readOnly && authority.shell === "none" && mcp.servers.length === 0, lensReadOnly: lens.readOnly, writeScope: lens.writeScope, fallbackRoles: fallbackRoles.slice(0, 4),
					readiness: restrictions.some(value => value.startsWith("CONDITIONAL:")) ? "conditional" : "task-authorization-required",
					conditions: restrictions.filter(value => value.startsWith("CONDITIONAL:")).slice(0, 3).map(value => value.slice(13).trim().slice(0, 180)),
				}));
				return {
					content: [{ type: "text", text: JSON.stringify({ total: entries.length, offset, limit, nextOffset: offset + page.length < entries.length ? offset + page.length : undefined, roles: page }, null, 2) }],
					details: { status: "read", total: entries.length, offset, count: page.length },
				};
			} catch {
				return { content: [{ type: "text", text: "Catalog request unavailable or rejected. Check the role name and caller's discovery permissions." }], details: { status: "unavailable" }, isError: true };
			}
		},
	});
}
