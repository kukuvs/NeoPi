import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { PlanningRole } from "../task-graph/planning.ts";
import { persistentAccessMap } from "../../../runtime/persistent.mjs";
import { persistentWorkerTools } from "../launch/persistent-tools.ts";
import { resolveSubagentIsolation } from "../launch/worktree-isolation.ts";
import {roleRoot} from '../../../runtime/generated.mjs'
import {score, preferReady, preferCost, routingCostHint} from "./ranking.mjs";
import { lstatSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { getAgentConfigDir, getEffectiveAgentDefinitions, type ResolvedAgentDefinition } from "./definitions.ts";
import { fixedRolePin, PI_MODEL_PINS, loadCapabilityContract, type CapabilityContract } from "../capabilities/contracts.ts";
import { assertCapabilityDefinition } from "../launch/capability-binding.ts";
import { splitModelRef } from "./model-refs.ts";

export interface CapabilityCatalogEntry {
	name: string;
	purpose: string;
	competencies: string[];
	taskTypes: string[];
	defaultModel: string;
	defaultThinking: string;
	allowedModels: string[];
	tools: string[];
	extensions: string[];
	mcp: CapabilityContract["mcp"];
	authority: CapabilityContract["authority"];
	restrictions: string[];
	completionCriteria: string[];
	fallbackRoles: string[];
	lens: CapabilityContract["lens"];
	visibleTo: string[];
	spawnable: boolean;
}

export interface CapabilityCatalogOptions {
	cwd: string;
	callerAgent: string | null;
	callerSpawnable: true | string[];
}

export interface CapabilityRouteRequest {
	task: string;
	environment: string;
	requiredTools: string[];
	requiredAnyTools?: string[][];
	requiredShell?: "none" | "contractual";
	requiredWriteScope?: "none" | "task-lease";
	complexity: "T0" | "T1" | "T2" | "T3" | "T4";
	workspaceMode?: "worktree" | "direct";
	group?: string;
	unavailableRoles?: string[];
}

export interface CapabilityRouteRecommendation {
	role: CapabilityCatalogEntry;
	model: string;
	thinking: string;
	modelRationale: string;
	costHint: { band: string; target: string };
	routeKind: "primary" | "fallback";
	fallbackFrom?: string[];
	rationale: string[];
}

const OVERLAP_GROUPS: Record<string, { roles: string[]; prefer?: Record<string, string> }> = {
	"code-writers": { roles: ["coder", "coder-direct"], prefer: { worktree: "coder", direct: "coder-direct" } },
	"code-domain": { roles: ["backend-engineer", "frontend-engineer", "fullstack-engineer"] },
	"execution-environment": { roles: ["executor", "windows-powershell", "linux-bash", "windows-admin", "linux-admin"] },
	"ssh-routes": { roles: ["ssh-operator"] },
	"browser-routes": { roles: ["browser-operator", "browser-qa", "chrome"] },
	"sql-routes": { roles: ["sql-reader", "sql-operator", "data-analyst"] },
	"visual-design": { roles: ["pencil", "ui-designer", "visual-qa"] },
	"diagnosis-planning": { roles: ["debugger", "incident-diagnostician", "sre-observer", "planner", "software-architect", "project-analyst"] },
	"document-writing": { roles: ["doc-rewriter", "scientific-writer", "scientific-editor"] },
	"document-review": { roles: ["doc-proofreader", "document-auditor", "scientific-expert", "scientific-researcher"] },
	"document-formatting": { roles: ["doc-formatter", "typst-engineer"] },
	"document-extraction": { roles: ["pdf-extractor"] },
};

const ROUTE_STOP_WORDS = new Set(["a", "an", "and", "are", "as", "at", "be", "by", "can", "for", "from", "in", "inside", "into", "is", "it", "its", "of", "on", "one", "or", "our", "report", "the", "their", "this", "to", "use", "with", "without"]);

function normalizeSearchText(value: string): string {
	return value.normalize("NFKC").toLocaleLowerCase();
}

function tokenizeSearchText(value: string): string[] {
	return normalizeSearchText(value).match(/[\p{L}\p{N}]{2,}/gu) ?? [];
}

function normalizeSearchPhrase(value: string): string {
	return normalizeSearchText(value).trim().replace(/\s+/gu, " ");
}

function hasTool(entry: CapabilityCatalogEntry, tool: string): boolean {
	return entry.tools.includes(tool) || Object.entries(entry.mcp.operations)
		.some(([server, tools]) => entry.mcp.servers.includes(server) && tools.includes(tool));
}

/** Rank only caller-visible contracts satisfying every hard constraint. Consent is
 * reported independently of capability and never granted by discovery. */
export function rankCapabilityRoutes(
	entries: readonly CapabilityCatalogEntry[],
	request: CapabilityRouteRequest,
	access?: (role: string) => string,
	limit = 4,
): CapabilityRouteRecommendation[] {
	const group = request.group ? OVERLAP_GROUPS[request.group] : undefined;
	if (request.group && !group) return [];
	const unavailable = new Set(request.unavailableRoles ?? []);
	const fits = (entry: CapabilityCatalogEntry) => !unavailable.has(entry.name) &&
		entry.spawnable && (!Object.hasOwn(PI_MODEL_PINS, entry.name) || (() => {
			const pin = fixedRolePin(entry.name)!;
			return entry.defaultModel === pin.model && entry.defaultThinking === pin.thinking &&
				entry.allowedModels.length === 1 && entry.allowedModels[0] === pin.model;
		})()) &&
		entry.authority.environmentProfiles.includes(request.environment) &&
		(request.requiredShell === undefined || entry.authority.shell === request.requiredShell) &&
		(request.requiredWriteScope === undefined || entry.lens.writeScope === request.requiredWriteScope) &&
		request.requiredTools.every(tool => hasTool(entry, tool)) &&
		(request.requiredAnyTools ?? []).every(group => group.length > 0 && group.some(tool => hasTool(entry, tool)));
	const preferred = group?.prefer?.[request.workspaceMode ?? ""];
	const primaryPool = group
		? entries.filter(entry => preferred ? entry.name === preferred : group.roles.includes(entry.name))
		: [...entries];
	let routeKind: CapabilityRouteRecommendation["routeKind"] = "primary";
	let candidates = primaryPool.filter(fits);
	if (!candidates.length && group) {
		const declaredFallbacks = new Set(primaryPool.flatMap(entry => entry.fallbackRoles));
		candidates = entries.filter(entry => declaredFallbacks.has(entry.name) && fits(entry));
		if (candidates.length) routeKind = "fallback";
	}
	const ranked = candidates.map(entry => {
		const relevance = score(entry, request.task);
		if (!relevance.value && preferred !== entry.name) return { entry, score: 0, signals: relevance.signals, outbound: "irrelevant" };
		return { entry, score: relevance.value + (preferred === entry.name ? 10 : 0), signals: relevance.signals,
			outbound: access?.(entry.name) ?? "unchecked" };
	}).filter(row => row.score > 0 && ["consent_bound", "no_consent", "unchecked"].includes(row.outbound))
		.sort((a,b) => b.score - a.score || Number(b.outbound === "consent_bound") - Number(a.outbound === "consent_bound") || a.entry.name.localeCompare(b.entry.name));
	// A comparably relevant, already consented route can avoid an approval step.
	// Only promote a route with no additional tools or broader authority.
	const selected = preferReady(ranked, access && (name => ranked.find(row => row.entry.name === name)?.outbound ?? "unavailable"));
	if (selected && selected !== ranked[0]) ranked.splice(0, 0, ...ranked.splice(ranked.indexOf(selected), 1));
	return preferCost(ranked, request.task, request.complexity).slice(0, Math.max(1, Math.min(4, limit))).map(({entry, signals}) => ({
		role: entry, model: entry.defaultModel, thinking: entry.defaultThinking,
		costHint: routingCostHint(entry.defaultModel, request.task, request.complexity),
		modelRationale: `Use the role contract model and thinking level (${entry.defaultModel}, ${entry.defaultThinking}).`,
		routeKind,
		...(routeKind === "fallback" ? { fallbackFrom: primaryPool.filter(p => p.fallbackRoles.includes(entry.name)).map(p => p.name) } : {}),
		rationale: [
			"Contract signals: " + (signals.join(", ") || "lexical match") + ".",
			`Declared environment '${request.environment}', shell '${entry.authority.shell}', write scope '${entry.lens.writeScope}'.`,
			request.requiredTools.length ? `Contract declares: ${request.requiredTools.join(", ")}.` : "No additional tools requested.",
			"Alternatives are for recovery, not automatic fan-out.",
		],
	}));
}

/** Backward-compatible single-route API. */
export function recommendCapabilityRoute(
	entries: readonly CapabilityCatalogEntry[], request: CapabilityRouteRequest, access?: (role: string) => string,
): CapabilityRouteRecommendation | undefined {
	return rankCapabilityRoutes(entries, request, access, 1)[0];
}

const ROLE_FILE = /^([A-Za-z][A-Za-z0-9_-]{0,47})\.json$/;

/** Load validated installed contracts, intersected with enabled Pi agent definitions and caller policy. */
export function getCapabilityCatalog(options: CapabilityCatalogOptions): CapabilityCatalogEntry[] {
	const agentDir = roleRoot(getAgentConfigDir());
	const contractDir = join(agentDir, "policy", "capabilities", "roles");
	let files: string[];
	try {
		const directory = lstatSync(contractDir);
		if (!directory.isDirectory() || directory.isSymbolicLink()) return [];
		files = readdirSync(contractDir, { withFileTypes: true })
			.filter((entry) => entry.isFile() && ROLE_FILE.test(entry.name))
			.map((entry) => entry.name)
			.sort((a, b) => a.localeCompare(b));
	} catch {
		return [];
	}
	const definitions = getEffectiveAgentDefinitions(options.cwd);
	const byName = new Map<string, ResolvedAgentDefinition>(definitions.map((definition) => [definition.name, definition]));
	const entries: CapabilityCatalogEntry[] = [];
	const workspace = process.env.NEOPI_LAUNCH_CWD;
	const persistent = !process.env.NEOPI_ONCE_TOKEN && !process.env.NEOPI_READER_FILE && process.env.NEOPI_PROFILE_DIR && workspace &&
		workspace === process.env.NEOPI_WORK && workspace === options.cwd
		? persistentAccessMap(process.env.NEOPI_PROFILE_DIR, workspace) : new Map();
	for (const file of files) {
		const name = file.slice(0, -5);
		const definition = byName.get(name);
		if (!definition || definition.source !== "global" || basename(definition.path) !== `${name}.md`) continue;
		try {
			const roleFile = lstatSync(definition.path);
			if (!roleFile.isFile() || roleFile.isSymbolicLink() || roleFile.nlink > 1) continue;
		} catch {
			continue;
		}
		if (options.callerAgent !== null && options.callerSpawnable !== true && !options.callerSpawnable.includes(name)) continue;
		const visibleTo = definition.visibleTo ?? ["all"];
		const visible = visibleTo.includes("all") || (options.callerAgent === null
			? visibleTo.includes("root")
			: options.callerAgent !== "root" && visibleTo.includes(options.callerAgent));
		if (!visible) continue;
		try {
			const { contract } = loadCapabilityContract(agentDir, name);
			// Discovery must agree with the exact launch binding, including tools.
			assertCapabilityDefinition(contract, definition);
			const denied = new Set((definition.denyTools ?? "").split(",").map(t => t.trim()));
			if (contract.tools.some(tool => denied.has(tool))) continue;
			if (Object.hasOwn(PI_MODEL_PINS, name)) {
				const pin = fixedRolePin(name)!;
				const model = splitModelRef(definition.model ?? "");
				if (model.model !== pin.model || (model.thinking ?? definition.thinking) !== pin.thinking ||
					definition.allowModelOverride !== false ||
					definition.allowedModels?.split(",").map(item => item.trim()).join(",") !== pin.model) continue;
			}
			const candidateTools = persistentWorkerTools(name, options.cwd, persistent.get(name) ?? null).filter(tool => !denied.has(tool));
			const extra = candidateTools.length && resolveSubagentIsolation(name, undefined, definition.isolation) ? [] : candidateTools;
			const tools = [...new Set([...contract.tools, ...extra])];
			const writes = extra.some(tool => tool === "neopi_write" || tool === "neopi_edit");
			entries.push({ ...contract, tools, lens: writes
				? { ...contract.lens, readOnly: false, writeScope: "task-lease" } : contract.lens,
				visibleTo, spawnable: true });
		} catch {
			// Invalid, missing, oversized, or filesystem-rejected contracts fail closed and remain undiscoverable.
		}
	}
	return entries;
}

export function searchCapabilityCatalog(
	entries: readonly CapabilityCatalogEntry[],
	query: string,
): CapabilityCatalogEntry[] {
	const terms = normalizeSearchPhrase(query).split(" ").filter(Boolean).slice(0, 12);
	if (!terms.length) return [...entries];
	return entries.filter((entry) => {
		const searchable = normalizeSearchPhrase([entry.name, entry.purpose, ...entry.competencies, ...entry.taskTypes, ...entry.tools,
			...entry.extensions, ...entry.mcp.servers, ...Object.values(entry.mcp.operations).flat(),
			...entry.authority.environmentProfiles, entry.authority.shell,
			...entry.restrictions, ...entry.fallbackRoles].join(" "));
		return terms.every((term) => searchable.includes(term)) || score(entry,query).signals.some(v=>v!=="read-only" && v!=="named tool");
	}).sort((a,b)=> Number(b.name===query)-Number(a.name===query) || score(b,query).value-score(a,query).value);
}

export const readPlanningCatalog = (ctx: ExtensionContext, names: readonly string[]): readonly PlanningRole[] => {
	const requested = new Set(names);
	const entries = getCapabilityCatalog({ cwd: ctx.cwd, callerAgent: null, callerSpawnable: true })
		.filter(entry => requested.has(entry.name) && entry.spawnable);
	if (!entries.length) return [];
	const definitions = new Map(getEffectiveAgentDefinitions(ctx.cwd).filter(d => requested.has(d.name)).map(d => [d.name, d]));
	const available = new Set(ctx.modelRegistry.getAvailable().map(m => `${m.provider}/${m.id}`));
	return entries.flatMap(entry => {
		const definition = definitions.get(entry.name);
		if (!definition || !available.has(entry.defaultModel)) return [];
		// The catalog may include approved workspace tools overlaid at runtime.
		// Validate the installed definition against its immutable base contract.
		try {
			const { contract } = loadCapabilityContract(getAgentConfigDir(), entry.name);
			assertCapabilityDefinition(contract, definition);
		} catch { return []; }
		// Native named launches require the exact role model/thinking. No trusted tier classification here.
		return [{ role: entry.name, tools: entry.tools, defaultModel: entry.defaultModel, thinking: entry.defaultThinking, pinned: true }];
	});
};
