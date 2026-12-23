import {roleRoot} from '../../../runtime/generated.mjs'
import {score, preferReady} from "./ranking.mjs";
import { lstatSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { getAgentConfigDir, getEffectiveAgentDefinitions, type ResolvedAgentDefinition } from "./definitions.ts";
import { fixedRolePin, PI_MODEL_PINS, loadCapabilityContract, type CapabilityContract } from "../capabilities/contracts.ts";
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

/** Select one minimal route from already-authorized catalog entries. This does not grant authority. */
export function recommendCapabilityRoute(
	entries: readonly CapabilityCatalogEntry[],
	request: CapabilityRouteRequest,
	access?: (role: string) => string,
): CapabilityRouteRecommendation | undefined {

	const group = request.group ? OVERLAP_GROUPS[request.group] : undefined;
	if (request.group && !group) return undefined;
	const unavailable = new Set(request.unavailableRoles ?? []);
	const fits = (entry: CapabilityCatalogEntry) => !unavailable.has(entry.name) &&
		(!Object.hasOwn(PI_MODEL_PINS, entry.name) || (() => {
			const pin = fixedRolePin(entry.name)!;
			return entry.defaultModel === pin.model && entry.defaultThinking === pin.thinking &&
				entry.allowedModels.length === 1 && entry.allowedModels[0] === pin.model;
		})()) &&
		entry.authority.environmentProfiles.includes(request.environment) &&
		(request.requiredShell === undefined || entry.authority.shell === request.requiredShell) &&
		(request.requiredWriteScope === undefined || entry.lens.writeScope === request.requiredWriteScope) &&
		request.requiredTools.every((tool) => entry.tools.includes(tool) || Object.values(entry.mcp.operations).some((tools) => tools.includes(tool)));
	const preferred = group?.prefer?.[request.workspaceMode ?? ""];
	const primaryPool = group
		? entries.filter((entry) => preferred ? entry.name === preferred : group.roles.includes(entry.name))
		: [...entries];
	const availablePrimaryPool = primaryPool.filter((entry) => !unavailable.has(entry.name));
	let routeKind: CapabilityRouteRecommendation["routeKind"] = "primary";
	let fallbackFrom: string[] = [];
	let candidates = availablePrimaryPool.filter(fits);
	if (candidates.length === 0 && group) {
		// Keep unavailable primary metadata for fallback declarations, but never consider an unavailable role as a returned candidate.
		const declaredFallbacks = [...new Set(primaryPool.flatMap((entry) => entry.fallbackRoles))];
		candidates = entries.filter((entry) => !unavailable.has(entry.name) && declaredFallbacks.includes(entry.name) && fits(entry));
		if (candidates.length) routeKind = "fallback";
	}
	const ranked = candidates.map((entry) => {
		const relevance = score(entry, request.task).value;
		const boundary = group?.prefer?.[request.workspaceMode ?? ""] === entry.name ? 10 : 0;
		return { entry, score: relevance + boundary };
	}).sort((a, b) => b.score - a.score || a.entry.name.localeCompare(b.entry.name));
	const selected = preferReady(ranked, access)?.entry;
	if (!selected || (!group && ranked[0]!.score === 0)) return undefined;
	if (routeKind === "fallback") fallbackFrom = primaryPool.filter((entry) => entry.fallbackRoles.includes(selected.name)).map((entry) => entry.name);
	const model = selected.defaultModel;
	const thinking = selected.defaultThinking;
	const rationale = [
 "Contract signals: " + (score(selected,request.task).signals.join(", ") || "lexical match") + ". Check actual write capability before scheduling.",
		`Declared environment profile matches '${request.environment}'.`,
		request.requiredTools.length ? `Contract declares every required tool: ${request.requiredTools.join(", ")}.` : "No additional tools were requested.",
		`Role shell boundary is '${selected.authority.shell}' with write scope '${selected.lens.writeScope}'; these describe capability, not task authorization.`,
		`${group ? `Candidate was limited to overlap group '${request.group}'.` : "Selected from caller-visible and spawnable installed roles."} ${routeKind === "fallback" ? `Fallback declared by ${fallbackFrom.join(", ")}; all hard filters were re-applied.` : "Primary route satisfies the selected route family's contract filters."}`,
		"One route is recommended; do not fan out to other matches without independent work.",
	];
	return {
		role: selected,
		model,
		thinking,
		modelRationale: `Use the model and thinking level in the role contract (${model}, ${thinking}).`,
		routeKind,
		...(routeKind === "fallback" ? { fallbackFrom } : {}),
		rationale,
	};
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
			if (Object.hasOwn(PI_MODEL_PINS, name)) {
				const pin = fixedRolePin(name)!;
				const model = splitModelRef(definition.model ?? "");
				if (model.model !== pin.model || (model.thinking ?? definition.thinking) !== pin.thinking ||
					definition.allowModelOverride !== false ||
					definition.allowedModels?.split(",").map(item => item.trim()).join(",") !== pin.model) continue;
			}
			entries.push({ ...contract, visibleTo, spawnable: true });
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
