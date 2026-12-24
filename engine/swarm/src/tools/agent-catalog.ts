import { consentPreflight } from "../../../team-tools.mjs";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getCapabilityCatalog, rankCapabilityRoutes, searchCapabilityCatalog, type CapabilityCatalogOptions, type CapabilityRouteRecommendation } from "../agents/capability-catalog.ts";
import { readCapabilityRoleDocument } from "./orchestrator-policy-reader.ts";
import { AGENT_CATALOG_TOOL_NAME } from "./tool-names.ts";

const DEFAULT_PAGE_SIZE = 8;
const MAX_PAGE_SIZE = 12;

const batchRequest = Type.Object({
    id: Type.String({ pattern: "^[A-Za-z][A-Za-z0-9_-]{0,47}$" }),
    task: Type.String({ minLength: 1, maxLength: 500 }),
    environment: Type.String({ pattern: "^[A-Za-z][A-Za-z0-9_-]{0,47}$" }),
    complexity: Type.Union([Type.Literal("T0"), Type.Literal("T1"), Type.Literal("T2"), Type.Literal("T3"), Type.Literal("T4")]),
    requiredTools: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 100 }), { maxItems: 16 })),
    requiredAnyTools: Type.Optional(Type.Array(Type.Array(Type.String({ minLength: 1, maxLength: 100 }), { minItems: 1, maxItems: 8 }), { maxItems: 8 })),
    requiredShell: Type.Optional(Type.Union([Type.Literal("none"), Type.Literal("contractual")])),
    requiredWriteScope: Type.Optional(Type.Union([Type.Literal("none"), Type.Literal("task-lease")])),
    workspaceMode: Type.Optional(Type.Union([Type.Literal("worktree"), Type.Literal("direct")])),
    group: Type.Optional(Type.String({ maxLength: 48 })),
    unavailableRoles: Type.Optional(Type.Array(Type.String({ pattern: "^[A-Za-z][A-Za-z0-9_-]{0,47}$" }), { maxItems: 64 })),
}, { additionalProperties: false });

function compactRoute(r: CapabilityRouteRecommendation, outbound: string) {
    return {
        role: r.role.name, purpose: r.role.purpose.slice(0, 160), outbound, model: r.model, thinking: r.thinking, costHint: r.costHint, routeKind: r.routeKind,
        ...(r.fallbackFrom ? { fallbackFrom: r.fallbackFrom } : {}),
        rationale: r.rationale[0], tools: r.role.tools,
        ...(r.role.mcp.servers.length ? { mcp: r.role.mcp } : {}),
        shell: r.role.authority.shell, writeScope: r.role.lens.writeScope,
    };
}

export interface AgentCatalogToolOptions {
	resolveContext?: (context: unknown) => CapabilityCatalogOptions;
}

/** Registers bounded search/list/detail discovery. Role instructions are loaded only on detail requests. */
export function registerAgentCatalogTool(pi: ExtensionAPI, options: AgentCatalogToolOptions = {}): void {
	pi.registerTool({
		name: AGENT_CATALOG_TOOL_NAME,
		label: "Search Agent Catalog",
		description: "Search or recommend up to four qualified installed routes in one call. For recommend provide task, environment (local for offline files) and complexity. Use exact role tool names in requiredTools, for example neopi_read, neopi_ls, neopi_find. Use requiredAnyTools for alternatives such as a group containing neopi_ls and neopi_find when a file must first be located. Inspect role tools, not coordinator tools. The recommendation is the primary route; alternatives are ranked backups for recovery. Use limit to control total routes. All routes satisfy visible/spawnable role contracts and requested tools. Check outbound and tool scope independently. For no_consent team_execute can ask the owner before launch. Never infer shell access from a role name. For independent tasks use recommend_batch with tasks [{id, task, environment, complexity, requiredTools, requiredAnyTools}] and optional limit (routes per task). No task-file access or execution.",
		parameters: Type.Object({
			action: Type.Union([Type.Literal("search"), Type.Literal("detail"), Type.Literal("recommend"), Type.Literal("recommend_batch")]),
			tasks: Type.Optional(Type.Array(batchRequest, { minItems: 1, maxItems: 8 })),
			query: Type.Optional(Type.String({ maxLength: 240 })),
			offset: Type.Optional(Type.Integer({ minimum: 0 })),
			limit: Type.Optional(Type.Integer({ minimum: 1, maximum: MAX_PAGE_SIZE })),
			role: Type.Optional(Type.String({ pattern: "^[A-Za-z][A-Za-z0-9_-]{0,47}$" })),
			task: Type.Optional(Type.String({ minLength: 1, maxLength: 500 })),
			environment: Type.Optional(Type.String({ pattern: "^[A-Za-z][A-Za-z0-9_-]{0,47}$" })),
			requiredTools: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 100 }), { maxItems: 16 })),
			requiredAnyTools: Type.Optional(Type.Array(Type.Array(Type.String({ minLength: 1, maxLength: 100 }), { minItems: 1, maxItems: 8 }), { maxItems: 8 })),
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
					if (!params.role || params.query !== undefined || params.offset !== undefined || params.limit !== undefined || params.task !== undefined || params.environment !== undefined || params.requiredTools !== undefined || params.requiredAnyTools !== undefined || params.requiredShell !== undefined || params.requiredWriteScope !== undefined || params.complexity !== undefined || params.workspaceMode !== undefined || params.group !== undefined || params.unavailableRoles !== undefined || params.tasks !== undefined) throw new Error("invalid request");
					const context = options.resolveContext ? options.resolveContext(ctx) : { cwd: ctx.cwd, callerAgent: null, callerSpawnable: true as const };
					const entry = getCapabilityCatalog(context).find((candidate) => candidate.name === params.role);
					if (!entry) throw new Error("unavailable");
					// Detail must describe the same verified workspace tools as routing.
					const { visibleTo, spawnable, ...fields } = entry;
					const contract = { schemaVersion: 1, ...fields };
					const body = contract.purpose;
					const detail = JSON.stringify({ contract, outbound: access(entry.name), roleInstructions: body }, null, 2);
					if (detail.length > 96 * 1024) throw new Error("detail too large");
					return { content: [{ type: "text", text: detail }], details: { status: "read", role: entry.name } };
				}
                if (params.action === "recommend_batch") {
                    if (!params.tasks?.length || params.tasks.length > 8 || new Set(params.tasks.map(t => t.id)).size !== params.tasks.length ||
                        params.role !== undefined || params.query !== undefined || params.offset !== undefined || params.task !== undefined ||
                        params.environment !== undefined || params.complexity !== undefined || params.requiredTools !== undefined || params.requiredAnyTools !== undefined ||
                        params.requiredShell !== undefined || params.requiredWriteScope !== undefined || params.workspaceMode !== undefined ||
                        params.group !== undefined || params.unavailableRoles !== undefined ||
                        (params.limit !== undefined && (!Number.isSafeInteger(params.limit) || params.limit < 1 || params.limit > MAX_PAGE_SIZE))) throw new Error("invalid request");
                    const context = options.resolveContext ? options.resolveContext(ctx) : { cwd: ctx.cwd, callerAgent: null, callerSpawnable: true as const };
                    const entries = getCapabilityCatalog(context);
                    const cache = new Map<string, string>();
                    const outbound = (name: string) => {
                        if (!process.env.NEOPI_PROFILE_DIR) return "unchecked";
                        if (!cache.has(name)) cache.set(name, consentPreflight([name], ctx)[0]?.reason ?? "consent_bound");
                        return cache.get(name)!;
                    };
                    const results = params.tasks.map(({id, ...task}) => {
                        if (!task.task.trim() || task.environment === "offline" ||
                            new Set(task.requiredTools ?? []).size !== (task.requiredTools ?? []).length) throw new Error("invalid request");
                        const routes = rankCapabilityRoutes(entries, { ...task, requiredTools: task.requiredTools ?? [] }, outbound, params.limit ?? 3);
                        return { id, routes: routes.map(r => compactRoute(r, outbound(r.role.name))),
                            ...(!routes.length ? { reason: "No relevant available role satisfies all requested constraints." } : {}) };
                    });
                    return { content: [{ type: "text", text: JSON.stringify({ results }) }], details: { status: "recommended-batch", count: results.length } };
                }
                if (params.tasks !== undefined) throw new Error("invalid request");
				if (params.role !== undefined) throw new Error("invalid request");
				const context = options.resolveContext ? options.resolveContext(ctx) : { cwd: ctx.cwd, callerAgent: null, callerSpawnable: true as const };
				if (params.action === "recommend") {
					if (!params.task?.trim() || !params.environment || !params.complexity || params.query !== undefined || params.offset !== undefined || (params.limit!==undefined && (!Number.isSafeInteger(params.limit)||params.limit<1||params.limit>MAX_PAGE_SIZE))) return {content:[{type:"text",text:"recommend needs task, environment and complexity. No query or offset. Returns ranked routes."}],details:{status:"invalid"},isError:true};
 if(params.environment==="offline") return {content:[{type:"text",text:"Offline is a network constraint. Specify the actual environment (local for local files) and preserve the network ban."}],details:{status:"invalid"},isError:true};
					const requiredTools = params.requiredTools ?? [];
					if (new Set(requiredTools).size !== requiredTools.length) throw new Error("invalid request");
                    const entries = getCapabilityCatalog(context);
                    const accessCache = new Map<string, string>();
                    const routeAccess = (name: string) => {
                        if (!process.env.NEOPI_PROFILE_DIR) return "unchecked";
                        if (!accessCache.has(name)) accessCache.set(name, consentPreflight([name], ctx)[0]?.reason ?? "consent_bound");
                        return accessCache.get(name)!;
                    };
                    const results = rankCapabilityRoutes(entries, {
                        task: params.task,
                        environment: params.environment,
                        requiredTools,
                        ...(params.requiredAnyTools ? { requiredAnyTools: params.requiredAnyTools } : {}),
                        ...(params.requiredShell ? { requiredShell: params.requiredShell } : {}),
                        ...(params.requiredWriteScope ? { requiredWriteScope: params.requiredWriteScope } : {}),
                        complexity: params.complexity,
                        ...(params.workspaceMode ? { workspaceMode: params.workspaceMode } : {}),
                        ...(params.group ? { group: params.group } : {}),
                        ...(params.unavailableRoles ? { unavailableRoles: params.unavailableRoles } : {}),
                    }, routeAccess, params.limit ?? 3);
                    if (!results.length) return { content: [{ type: "text", text: JSON.stringify({ recommendation: null, alternatives: [], reason: "No relevant available role satisfies the requested contract constraints." }) }], details: { status: "no-route" } };
                    const [primary, ...rest] = results;
                    const { role, ...recommendation } = primary!;
                    return { content: [{ type: "text", text: JSON.stringify({
                        recommendation: { role: role.name, purpose: role.purpose.slice(0, 160), outbound: routeAccess(role.name), model: recommendation.model,
                            thinking: recommendation.thinking, modelRationale: recommendation.modelRationale, costHint: recommendation.costHint,
                            routeKind: recommendation.routeKind, ...(recommendation.fallbackFrom ? { fallbackFrom: recommendation.fallbackFrom } : {}),
                            rationale: recommendation.rationale, tools: role.tools, lens: role.lens, mcp: role.mcp,
                            authority: role.authority, allowedModels: role.allowedModels, defaultModel: role.defaultModel, fallbackRoles: role.fallbackRoles },
                        alternatives: rest.map(r => compactRoute(r, routeAccess(r.role.name))),
                    }) }], details: { status: "recommended", role: role.name } };
				}
				if (params.task !== undefined || params.environment !== undefined || params.requiredTools !== undefined || params.requiredAnyTools !== undefined || params.requiredShell !== undefined || params.requiredWriteScope !== undefined || params.complexity !== undefined || params.workspaceMode !== undefined || params.group !== undefined || params.unavailableRoles !== undefined) throw new Error("invalid request");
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
