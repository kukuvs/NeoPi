import { realpathSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { parseFrontmatter } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { getAgentConfigDir } from "../agents/definitions.ts";
import { getCapabilityCatalog } from "../agents/capability-catalog.ts";
import { loadCurrentCapabilityContract } from "../capabilities/contracts.ts";
import { ORCHESTRATOR_POLICY_TOOL_NAME } from "./tool-names.ts";
import { OrchestratorSkillCatalog } from "./orchestrator-skills.ts";

const MAX_POLICY_BYTES = 48 * 1024;
const MAX_OUTPUT_CHARS = 24 * 1024;
const PAGE_METADATA_RESERVE = 256;
const MAX_PAGE_BODY_CHARS = MAX_OUTPUT_CHARS - PAGE_METADATA_RESERVE;
const MAX_PAGE_LINES = 200;
const RESOURCE_IDS = [
	"global-constitution",
	"workspace-instructions",
	"routing-policy",
	"authorization-policy",
	"verification-policy",
	"installation-policy",
	"capability-architecture",
	"document-engineering-policy",
	"context-policy",
	"memory-policy",
	"tool-engineering-policy",
	"prompt-context-efficiency",
	"openssh-config",
	"graphify-skill",
	"local-memory-skill",
	"skill-catalog",
] as const;
type ResourceId = (typeof RESOURCE_IDS)[number];
const POLICY_PATHS: Partial<Record<ResourceId, string>> = {
	"global-constitution": "AGENTS.md",
	"workspace-instructions": "AGENTS.md",
	"routing-policy": "policy/routing.md",
	"authorization-policy": "policy/authorization.md",
	"verification-policy": "policy/verification.md",
	"installation-policy": "policy/installation.md",
	"capability-architecture": "policy/capability-architecture.md",
	"document-engineering-policy": "policy/document-engineering.md",
	"context-policy": "policy/context.md",
	"memory-policy": "policy/memory.md",
	"tool-engineering-policy": "policy/tool-engineering.md",
	"prompt-context-efficiency": "skills/prompt-context-efficiency/SKILL.md",
	"openssh-config": "pi-hermes-memory/skills/openssh-config/SKILL.md",
	"graphify-skill": "skills/graphify/SKILL.md",
	"local-memory-skill": "skills/local-memory/SKILL.md",
};

class PolicyReadError extends Error {
	readonly code: "file_too_large" | "line_too_long" | "output_too_large" | "unavailable";

	constructor(code: PolicyReadError["code"]) {
		super(code);
		this.code = code;
	}
}

function sanitizedError(code: PolicyReadError["code"] = "unavailable"): string {
	if (code === "file_too_large") return "file_too_large: Approved document exceeds the 48 KiB file limit and cannot be read.";
	if (code === "line_too_long") return "line_too_long: An approved document line exceeds the page-body budget reserved for continuation metadata. The document cannot be paged safely.";
	if (code === "output_too_large") return "output_too_large: The document page and required metadata exceed the safe response budget. Request fewer lines with limit.";
	return "unavailable: Resource unavailable or rejected. Check that the approved policy or role document exists and is a regular file.";
}

function canonicalFile(root: string, relativePath: string): string {
	if (isAbsolute(relativePath) || relativePath.includes(":") || relativePath.includes("\\") || relativePath.split("/").some((part) => !part || part === "." || part === "..")) {
		throw new Error("rejected");
	}
	const canonicalRoot = realpathSync(root);
	const candidate = resolve(canonicalRoot, ...relativePath.split("/"));
	const canonicalCandidate = realpathSync(candidate);
	const rel = relative(canonicalRoot, canonicalCandidate);
	const canonicalKey = (value: string) => process.platform === "win32" ? value.toLowerCase() : value;
	if (!rel || rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel) || canonicalKey(canonicalCandidate) !== canonicalKey(candidate)) {
		throw new Error("rejected");
	}
	const stat = statSync(canonicalCandidate);
	if (!stat.isFile() || stat.nlink > 1) throw new Error("rejected");
	if (stat.size > MAX_POLICY_BYTES) throw new PolicyReadError("file_too_large");
	return canonicalCandidate;
}

function scrubSecrets(text: string): string {
	return text
		.replace(/(\b(?:api[_-]?key|token|password|secret)\b\s*[:=]\s*)[^\s,;]+/gi, "$1[redacted]")
		.replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{12,})\b/g, "[redacted]");
}

function readPolicyResource(id: ResourceId, cwd: string): string {
	const path = POLICY_PATHS[id];
	if (!path) throw new Error("rejected");
	const root = id === "workspace-instructions" ? cwd : getAgentConfigDir() || join(homedir(), ".pi", "agent");
	const content = readFileSync(canonicalFile(root, path), "utf8");
	if (!content.trim()) throw new Error("rejected");
	return scrubSecrets(content);
}

const ROLE_METADATA_FIELDS = [
	"name", "description", "model", "thinking", "tools", "extensions", "skills", "spawning", "mode", "async", "auto-exit",
	"allow-model-override", "system-prompt", "session-mode", "parent-close-policy", "no-session", "isolation",
	"spawn-depth", "spawn-width", "timeout", "idle-timeout", "context-warn-threshold", "context-warn-step",
] as const;

export function readCapabilityRoleDocument(agentName: string): string {
	if (!/^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(agentName)) throw new Error("rejected");
	loadCurrentCapabilityContract(agentName);
	const root = getAgentConfigDir() || join(homedir(), ".pi", "agent");
	const path = canonicalFile(root, `agents/${agentName}.md`);
	const content = readFileSync(path, "utf8");
	const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
	if (!match) throw new Error("rejected");
	if (/(?:^|[\s:[,{])[&*!]/.test(match[1])) throw new Error("rejected");
	let metadata: unknown;
	try {
		metadata = parseFrontmatter(content).frontmatter;
	} catch {
		throw new Error("rejected");
	}
	if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) throw new Error("rejected");
	const safeMetadata: Record<string, string | number | boolean> = {};
	for (const field of ROLE_METADATA_FIELDS) {
		const value = (metadata as Record<string, unknown>)[field];
		if (value === undefined) continue;
		if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") throw new Error("rejected");
		safeMetadata[field] = value;
	}
	const frontmatter = Object.entries(safeMetadata).map(([key, value]) => `${key}: ${JSON.stringify(value)}`).join("\n");
	const result = scrubSecrets(`---\n${frontmatter}\n---${content.slice(match[0].length)}`);
	if (result.length > MAX_OUTPUT_CHARS) throw new Error("rejected");
	return result;
}

interface PageCoordinates {
	offset: number;
	totalLines: number;
	nextOffset?: number;
}

function modelVisiblePage(content: { type: "text"; text: string }[], coordinates: PageCoordinates) {
	const metadata = JSON.stringify({ policyPage: {
		...coordinates,
		complete: coordinates.nextOffset === undefined,
	} });
	const result = [...content, { type: "text" as const, text: metadata }];
	if (result.map((item) => item.text).join("\n").length > MAX_OUTPUT_CHARS) throw new PolicyReadError("output_too_large");
	return result;
}

export function registerOrchestratorPolicyTool(pi: ExtensionAPI, skills = new OrchestratorSkillCatalog()): void {
	pi.registerTool({
		name: ORCHESTRATOR_POLICY_TOOL_NAME,
		label: "Read Coordination Policy",
		description: "Read a fixed coordination policy, approved bounded role document, the effective skill-catalog, or a current enabled SKILL.md by exact skill name. Policy reads return the exact document when it fits one page; otherwise they return a bounded first page. Always continue reading any resource with nextOffset using offset=nextOffset and limit up to 200, until nextOffset is absent. Load relevant skills proactively for planning and delegation. No arbitrary paths, task files, scripts or commands.",
		parameters: Type.Object({
			skill: Type.Optional(Type.String({ description: "Exact enabled name from the automatic coordinator skill catalog. Reads instructions only, never grants execution authority." })),
			offset: Type.Optional(Type.Integer({ minimum: 1, description: "1-based document line offset. Follow nextOffset to read subsequent pages." })),
			limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200, description: "Document lines per page, default and maximum 200 when pagination is requested." })),
			resource: Type.Optional(Type.String({ description: `Fixed resource id: ${RESOURCE_IDS.join(", ")}.` })),
			role: Type.Optional(Type.String({ description: "Exact installed role name with a valid capability contract. Returns a bounded sanitized role document; use agent_catalog to discover eligible roles." })),
		}, { additionalProperties: false }),
		async execute(_id, params, _signal, _update, ctx) {
			try {
				if (Object.keys(params).some((key) => !["resource", "role", "skill", "offset", "limit"].includes(key))) throw new Error("rejected");
				if ([params.resource, params.role, params.skill].filter((value) => value !== undefined).length !== 1) throw new Error("rejected");
				if (params.skill !== undefined) {
					const result = skills.read(params.skill, params.offset, params.limit);
					if (result.details.status !== "read") return result;
					const { offset, totalLines, nextOffset } = result.details;
					if (offset === undefined || totalLines === undefined) throw new Error("rejected");
					const coordinates = { offset, totalLines, ...(nextOffset === undefined ? {} : { nextOffset }) };
					return { ...result, content: modelVisiblePage(result.content, coordinates),
						details: { ...result.details, complete: nextOffset === undefined } };
				}
				const paginated = params.offset !== undefined || params.limit !== undefined;
				const offset = params.offset === undefined ? 1 : params.offset;
				const limit = params.limit === undefined ? 200 : params.limit;
				if (!Number.isSafeInteger(offset) || offset < 1 || !Number.isSafeInteger(limit) || limit < 1 || limit > 200) throw new Error("rejected");
				if (params.resource === "skill-catalog") {
					if (paginated) throw new Error("rejected");
					return { content: [{ type: "text", text: skills.prompt() }], details: { status: "read" } };
				}
				const text = params.role
					? (() => {
						if (!getCapabilityCatalog({ cwd: ctx.cwd, callerAgent: null, callerSpawnable: true }).some((entry) => entry.name === params.role)) throw new Error("rejected");
						return readCapabilityRoleDocument(params.role);
					})()
					: readPolicyResource(params.resource as ResourceId, ctx.cwd);
				if (!paginated && text.length <= MAX_OUTPUT_CHARS && text.split(/\r?\n/).length <= MAX_PAGE_LINES) {
					return { content: [{ type: "text", text }], details: { status: "read" } };
				}
				const lines = text.split(/\r?\n/);
				const effectiveOffset = paginated ? offset : 1;
				const effectiveLimit = paginated ? limit : MAX_PAGE_LINES;
				if (effectiveOffset > lines.length) throw new Error("rejected");
				// Bound each response, not the full policy. Large documents remain
				// readable through nextOffset without relaxing the file-size gate.
				const page: string[] = [];
				let pageChars = 0;
				for (const line of lines.slice(effectiveOffset - 1, effectiveOffset - 1 + effectiveLimit)) {
					const addedChars = line.length + (page.length ? 1 : 0);
					if (line.length > MAX_PAGE_BODY_CHARS) throw new PolicyReadError("line_too_long");
					if (pageChars + addedChars > MAX_PAGE_BODY_CHARS) break;
					page.push(line);
					pageChars += addedChars;
				}
				if (!page.length) throw new Error("rejected");
				const nextOffset = effectiveOffset + page.length;
				const hasMore = nextOffset <= lines.length;
				const coordinates = {
					offset: effectiveOffset,
					totalLines: lines.length,
					...(hasMore ? { nextOffset } : {}),
				};
				return {
					content: modelVisiblePage([{ type: "text", text: page.join("\n") }], coordinates),
					details: { status: "read", offset: effectiveOffset, totalLines: lines.length,
						...(hasMore ? { nextOffset } : {}), complete: !hasMore },
				};
			} catch (error) {
				const code = error instanceof PolicyReadError ? error.code : "unavailable";
				return { content: [{ type: "text", text: sanitizedError(code) }], details: { status: "unavailable", code }, isError: true };
			}
		},
	});
}
