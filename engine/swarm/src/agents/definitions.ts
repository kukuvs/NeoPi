import {roleRoot} from '../../../runtime/generated.mjs'
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { normalizeVerifierModelRef } from "../vf/model-ref.ts";

export interface AgentDefaults {
	enabled?: boolean;
	model?: string;
	allowedModels?: string;
	allowModelOverride?: boolean;
	tools?: string;
	skills?: string;
	injectSkills?: string;
	extensions?: string;
	thinking?: string;
	denyTools?: string;
	spawning?: true | string[] | false;
	spawnDepth?: number;
	spawnWidth?: number;
	visibleTo?: string[];
	autoExit?: boolean;
	systemPromptMode?: "append" | "replace";
	cwd?: string;
	cwdBase?: string;
	path?: string;
	body?: string;
	mode?: "interactive" | "background";
	sessionMode?: "standalone" | "lineage-only" | "fork";
	async?: boolean;
	noContextFiles?: boolean;
	inheritAppendSystem?: boolean;
	noSession?: boolean;
	trustProject?: boolean;
	taskExpansion?: "shell";
	/** Wall-clock seconds a child may run before the parent kills it. */
	timeout?: number;
	/** Seconds a child may go without session growth before the parent kills it. */
	idleTimeout?: number;
	/** Raw `timeout-warn-threshold` value; launch policy validates it. */
	timeoutWarnThreshold?: string;
	/** What the parent allows after a timeout kill. Defaults to `report`. */
	onTimeout?: "report" | "block-resume";
	/**
	 * `llm-as-a-verifier` frontmatter flag. Marks every launch of this
	 * definition as a verified fan-out (ticket 01 owns the boolean only; the
	 * count/model/criteria siblings are parsed below (ticket 10).
	 */
	llmAsVerifier?: boolean;
	/**
	 * `llm-as-a-verifier-candidates`: candidate count for the fan-out
	 * (integer >= 2; default resolved at pre-flight, env/3).
	 */
	llmAsVerifierCandidates?: number;
	/**
	 * `llm-as-a-verifier-model`: verifier override as a canonical
	 * `provider/model[:thinking]` ref; null means the default verifier profile.
	 */
	llmAsVerifierModel?: string | null;
	/**
	 * `llm-as-a-verifier-criteria`: built-in rubric name or path, stored
	 * verbatim; resolved to an absolute file at pre-flight.
	 */
	llmAsVerifierCriteria?: string;
	contextWarnThreshold?: string;
	contextWarnStep?: string;
	reportContextUsage?: boolean;
	isolation?: "worktree";

	flags?: string;
	env?: string;
	/** Comma- or newline-separated env names (with `*` globs) excluded from the inherited parent env. */
	denyEnv?: string;
	parentClosePolicy?: "terminate" | "continue";
}

export interface ResolvedAgentDefinition extends AgentDefaults {
	name: string;
	description?: string;
	source: "project" | "global";
	path: string;
}

export function getAgentConfigDir(): string {
	return process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
}

export function parseAgentDefinition(
	path: string,
	source: "project" | "global",
	cwdBase: string,
	includeDisabled = false,
): ResolvedAgentDefinition | null {
	const content = readFileSync(path, "utf8");
	const match = content.match(/^---\n([\s\S]*?)\n---/);
	if (!match) return null;
	const frontmatter = match[1];
	const get = (key: string) => {
		const m = frontmatter.match(new RegExp(`^${key}:[ \\t]*(.+)$`, "m"));
		return m ? m[1].trim() : undefined;
	};
	const hasKey = (key: string) => new RegExp(`^${key}:`, "m").test(frontmatter);
	const getBlock = (key: string) => {
		const inline = get(key);
		if (inline !== "|") return inline;
		const lines = frontmatter.split(/\r?\n/);
		const start = lines.findIndex((line) => line.match(new RegExp(`^${key}:\\s*\\|\\s*$`)));
		if (start === -1) return inline;
		const block: string[] = [];
		for (let i = start + 1; i < lines.length; i++) {
			const line = lines[i];
			if (line.trim() && !line.match(/^[ \t]/)) break;
			block.push(line.replace(/^[ \t]{1,2}/, ""));
		}
		return block.join("\n").trim();
	};
	const enabledRaw = get("enabled");
	if (enabledRaw === "false" && !includeDisabled) return null;
	const spawningRaw = get("spawning");
	const autoExitRaw = get("auto-exit");
	const allowModelOverrideRaw = get("allow-model-override");
	const modeRaw = get("mode");
	const sessionModeRaw = get("session-mode");
	const asyncRaw = get("async");
	const noContextFilesRaw = get("no-context-files");
	const inheritAppendSystemRaw = get("inherit-append-system");
	const noSessionRaw = get("no-session");
	const trustProjectRaw = get("trust-project");
	const taskExpansionRaw = get("task-expansion");
	const timeoutRaw = get("timeout");
	const idleTimeoutRaw = get("idle-timeout");
	const timeoutWarnThresholdRaw = get("timeout-warn-threshold");
	const onTimeoutRaw = get("on-timeout");
	const contextWarnThresholdRaw = get("context-warn-threshold");
	const contextWarnStepRaw = get("context-warn-step");
	const reportContextUsageRaw = get("report-context-usage");
	const isolationRaw = get("isolation");
	for (const legacyKey of ["isolated", "permissionMode", "permission-mode", "constraints"]) {
		if (hasKey(legacyKey)) {
			throw new Error(`Unsupported legacy agent field "${legacyKey}" in ${path}; use isolation: worktree when isolation is required.`);
		}
	}
	if (hasKey("isolation") && isolationRaw !== "worktree") {
		throw new Error(`isolation must be "worktree" (got ${JSON.stringify(isolationRaw ?? "")}) in ${path}.`);
	}
	const llmAsVerifier = parseLlmAsVerifier(get("llm-as-a-verifier"), hasKey("llm-as-a-verifier"), path);
	const llmAsVerifierCandidates = parseLlmAsVerifierCandidates(
		get("llm-as-a-verifier-candidates"),
		hasKey("llm-as-a-verifier-candidates"),
		path,
	);
	const llmAsVerifierModel = parseLlmAsVerifierModel(
		get("llm-as-a-verifier-model"),
		hasKey("llm-as-a-verifier-model"),
		path,
	);
	const llmAsVerifierCriteria = parseLlmAsVerifierCriteria(
		get("llm-as-a-verifier-criteria"),
		hasKey("llm-as-a-verifier-criteria"),
		path,
	);
	const spawnDepthRaw = get("spawn-depth");
	const spawnWidthRaw = get("spawn-width");

	const systemPromptRaw = get("system-prompt");
	const extensionsRaw = get("extensions");
	const injectSkillsRaw = get("inject-skills");
	const flagsRaw = get("flags");
	const parentClosePolicyRaw = get("parent-close-policy");
	const body = content.replace(/^---\n[\s\S]*?\n---\n*/, "").trim();
	const spawning = parseSpawning(spawningRaw);
	const spawnDepth = parsePositiveInteger("spawn-depth", spawnDepthRaw, hasKey("spawn-depth"));
	const spawnWidth = parsePositiveInteger("spawn-width", spawnWidthRaw, hasKey("spawn-width"));
	// A malformed budget must never resolve to "unbounded": that turns a typo
	// into the exact runaway the field exists to prevent.
	const timeout = parsePositiveInteger("timeout", timeoutRaw, hasKey("timeout"));
	const idleTimeout = parsePositiveInteger("idle-timeout", idleTimeoutRaw, hasKey("idle-timeout"));
	const onTimeout = parseOnTimeout(onTimeoutRaw, hasKey("on-timeout"), path);
	const visibleTo = parseVisibleTo(get("visible-to"));
	return {
		name: get("name") ?? basename(path, ".md"),
		description: get("description"),
		source,
		path,
		// Only the literal "false" disables; unrecognized values stay enabled.
		enabled: enabledRaw === undefined ? undefined : enabledRaw !== "false",
		model: get("model"),
		allowedModels: get("allowed-models"),
		allowModelOverride: allowModelOverrideRaw != null ? allowModelOverrideRaw === "true" : undefined,
		tools: get("tools"),
		skills: get("skills"),
		injectSkills: injectSkillsRaw,
		extensions: extensionsRaw,
		thinking: get("thinking"),
		denyTools: get("deny-tools"),
		spawning,
		...(spawnDepth !== undefined ? { spawnDepth } : {}),
		...(spawnWidth !== undefined ? { spawnWidth } : {}),
		visibleTo,
		autoExit: autoExitRaw != null ? autoExitRaw === "true" : undefined,
		systemPromptMode: systemPromptRaw === "append" || systemPromptRaw === "replace" ? systemPromptRaw : undefined,
		cwd: get("cwd"),
		cwdBase,
		body: body || undefined,
		sessionMode:
			sessionModeRaw === "standalone" || sessionModeRaw === "lineage-only" || sessionModeRaw === "fork"
				? sessionModeRaw
				: undefined,
		async: asyncRaw != null ? asyncRaw === "true" : undefined,
		noContextFiles: noContextFilesRaw != null ? noContextFilesRaw === "true" : undefined,
		inheritAppendSystem: inheritAppendSystemRaw === "true",
		noSession: noSessionRaw != null ? noSessionRaw === "true" : undefined,
		trustProject: trustProjectRaw != null ? trustProjectRaw === "true" : undefined,
		mode: modeRaw === "background" || modeRaw === "interactive" ? modeRaw : undefined,
		taskExpansion: taskExpansionRaw === "shell" ? "shell" : undefined,
		...(timeout !== undefined ? { timeout } : {}),
		...(idleTimeout !== undefined ? { idleTimeout } : {}),
		timeoutWarnThreshold: timeoutWarnThresholdRaw,
		onTimeout,
		llmAsVerifier,
		...(llmAsVerifierCandidates !== undefined ? { llmAsVerifierCandidates } : {}),
		...(llmAsVerifierModel !== undefined ? { llmAsVerifierModel } : {}),
		...(llmAsVerifierCriteria !== undefined ? { llmAsVerifierCriteria } : {}),
		contextWarnThreshold: contextWarnThresholdRaw,
		contextWarnStep: contextWarnStepRaw,
		reportContextUsage: reportContextUsageRaw != null ? reportContextUsageRaw === "true" : undefined,
		isolation: isolationRaw === "worktree" ? "worktree" : undefined,

		flags: flagsRaw,
		env: getBlock("env"),
		denyEnv: getBlock("deny-env"),
		parentClosePolicy:
			parentClosePolicyRaw === "terminate" || parentClosePolicyRaw === "continue" ? parentClosePolicyRaw : undefined,
	};
}

const RESERVED_SPAWNING_NAMES = new Set(["root", "all", "true", "false"]);

function parseCommaSeparated(value: string): string[] {
	return value
		.split(",")
		.map((token) => token.trim())
		.filter(Boolean);
}

function parseSpawning(raw: string | undefined): true | string[] | false {
	if (raw === undefined || raw === "false") return false;
	if (raw === "true") return true;
	const names = parseCommaSeparated(raw);
	for (const name of names) {
		if (RESERVED_SPAWNING_NAMES.has(name)) {
			throw new Error(`Invalid spawning value: reserved agent name "${name}" cannot appear in a spawn list.`);
		}
	}
	return names;
}

function parsePositiveInteger(key: string, raw: string | undefined, present: boolean): number | undefined {
	if (!present) return undefined;
	if (raw === undefined || !/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)) || Number(raw) <= 0) {
		throw new Error(`${key} must be a positive safe integer greater than 0.`);
	}
	return Number(raw);
}

/**
 * Resolve the `on-timeout` policy, rejecting anything unrecognised.
 *
 * This one fails closed on purpose. Silently taking the permissive default
 * would mean a typo like `block-resuem` re-enables resume for exactly the
 * agent that asked to be protected from a second partial run.
 */
function parseOnTimeout(
	raw: string | undefined,
	present: boolean,
	path: string,
): "report" | "block-resume" | undefined {
	if (!present) return undefined;
	if (raw === "report" || raw === "block-resume") return raw;
	throw new Error(`on-timeout must be "report" or "block-resume" (got ${JSON.stringify(raw ?? "")}) in ${path}.`);
}

/**
 * Resolve the `llm-as-a-verifier` flag, rejecting anything but `true`/`false`.
 *
 * The candidate count moved to `llm-as-a-verifier-candidates` (ticket 10), so
 * an integer here is a stale or mistyped definition. Accepting it would either
 * guess a count the author meant to put on the sibling field or silently run
 * the default — both wrong, so it fails agent loading instead.
 */
function parseLlmAsVerifier(
	raw: string | undefined,
	present: boolean,
	path: string,
): boolean | undefined {
	if (!present) return undefined;
	if (raw === "true" || raw === "false") return raw === "true";
	throw new Error(`llm-as-a-verifier must be "true" or "false" (got ${JSON.stringify(raw ?? "")}) in ${path}.`);
}

/**
 * Resolve `llm-as-a-verifier-candidates`. Invalid values fail agent loading
 * rather than falling back to the default: a typo must never silently turn a
 * 5-candidate fan-out into 3.
 */
function parseLlmAsVerifierCandidates(
	raw: string | undefined,
	present: boolean,
	path: string,
): number | undefined {
	if (!present) return undefined;
	const message = `llm-as-a-verifier-candidates must be an integer >= 2 (got ${JSON.stringify(raw ?? "")}) in ${path}.`;
	if (raw === undefined || !/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)) || Number(raw) < 2) {
		throw new Error(message);
	}
	return Number(raw);
}

/**
 * Resolve `llm-as-a-verifier-model`, storing the canonical ref. The value is
 * validated here so an unparseable ref fails agent loading — before any
 * candidate spend — instead of exploding inside the bridge later.
 */
function parseLlmAsVerifierModel(
	raw: string | undefined,
	present: boolean,
	path: string,
): string | null | undefined {
	if (!present) return undefined;
	if (raw === undefined || !raw.trim()) {
		throw new Error(`llm-as-a-verifier-model must be a verifier profile name or provider/model[:thinking] (got ${JSON.stringify(raw ?? "")}) in ${path}.`);
	}
	try {
		return normalizeVerifierModelRef(raw).normalizedRef;
	} catch (error) {
		throw new Error(`llm-as-a-verifier-model: ${(error as Error).message} in ${path}.`);
	}
}

/**
 * Resolve `llm-as-a-verifier-criteria`. The value is stored verbatim — a
 * built-in name or a path — and resolved to an absolute file at pre-flight
 * (ticket 10), where an unresolvable file aborts the launch before any spend.
 */
function parseLlmAsVerifierCriteria(
	raw: string | undefined,
	present: boolean,
	path: string,
): string | undefined {
	if (!present) return undefined;
	if (raw === undefined || !raw.trim()) {
		throw new Error(
			`llm-as-a-verifier-criteria must be a built-in name (generic, code-change, research) or a path (got ${JSON.stringify(raw ?? "")}) in ${path}.`,
		);
	}
	return raw.trim();
}

function parseVisibleTo(raw: string | undefined): string[] {
	if (raw === undefined) return ["all"];
	const names = parseCommaSeparated(raw);
	if (names.includes("all") && names.length > 1) {
		throw new Error('visible-to cannot mix "all" with other agent names.');
	}
	return names;
}

export type ResolveAgentCwd = (cwdHint: string | null, baseCwd: string) => string;

type RoleOverrides = { schemaVersion: 1; enabled: Record<string, boolean> };
function roleOverridesPath(agentDir = getAgentConfigDir()): string | null {
	const agent = resolve(agentDir), profile = dirname(agent);
	if (basename(agent) !== "agent" || basename(profile) !== "profile") return null;
	for (const dir of [profile, agent]) {
		const info = lstatSync(dir);
		if (!info.isDirectory() || info.isSymbolicLink() || realpathSync.native(dir) !== dir) {
			throw new Error("Unsafe NeoPi role override directory.");
		}
	}
	return join(profile, "role-overrides.json");
}
function readRoleOverrides(agentDir = getAgentConfigDir()): RoleOverrides {
	const file = roleOverridesPath(agentDir);
	if (!file || !existsSync(file)) return { schemaVersion: 1, enabled: {} };
	const info = lstatSync(file);
	if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > 64 * 1024 || realpathSync.native(file) !== file) {
		throw new Error("Unsafe NeoPi role override file.");
	}
	const value = JSON.parse(readFileSync(file, "utf8")) as Partial<RoleOverrides>;
	if (value.schemaVersion !== 1 || !value.enabled || typeof value.enabled !== "object" || Array.isArray(value.enabled) ||
		Object.entries(value.enabled).some(([name, enabled]) => !/^[a-z][a-z0-9-]{0,47}$/.test(name) || typeof enabled !== "boolean")) {
		throw new Error("Invalid NeoPi role override file.");
	}
	return value as RoleOverrides;
}
function writeRoleOverrides(agentDir: string, value: RoleOverrides): void {
	const file = roleOverridesPath(agentDir);
	if (!file) throw new Error("Role enable overrides require the selected NeoPi profile/agent directory.");
	const temp = join(dirname(file), `.role-overrides-${randomUUID()}`);
	writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx", mode: 0o600 });
	renameSync(temp, file);
}

export function getEffectiveAgentDefinitions(
	baseCwd = process.cwd(),
	options: { includeDisabled?: boolean } = {},
): ResolvedAgentDefinition[] {
	const configDir = roleRoot(getAgentConfigDir());
	const overrides = readRoleOverrides();
	const agents = new Map<string, ResolvedAgentDefinition>();
	const dirs = [
		{
			path: join(configDir, "agents"),
			source: "global" as const,
			cwdBase: configDir,
		},
		{
			path: join(baseCwd, ".pi", "agents"),
			source: "project" as const,
			cwdBase: baseCwd,
		},
	];
	for (const { path: dir, source, cwdBase } of dirs) {
		if (source === "project" || !existsSync(dir)) continue;
		for (const file of readdirSync(dir)
			.filter((entry) => entry.endsWith(".md"))
			.sort((a, b) => a.localeCompare(b))) {
			const definition = parseAgentDefinition(join(dir, file), source, cwdBase, true);
			if (!definition) continue;
			if (source === "global" && Object.hasOwn(overrides.enabled, definition.name)) {
				definition.enabled = overrides.enabled[definition.name];
			}
			if (!options.includeDisabled && definition.enabled === false) continue;
			if (source === "project" && agents.has(definition.name)) {
				if (definition.enabled === false) continue;
				throw new Error(
					`Project agent '${definition.name}' cannot shadow the installed global role with the same name (${definition.path}).`,
				);
			}
			agents.set(definition.name, definition);
		}
	}
	return [...agents.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Fail-closed point lookup for capability binding and resume admission. */
export function isAgentEnabled(name: string, agentDir = getAgentConfigDir()): boolean {
	if (!/^[a-z][a-z0-9-]{0,47}$/.test(name)) return false;
	const root = roleRoot(agentDir), file = join(root, "agents", `${name}.md`);
	if (!existsSync(file)) return false;
	const definition = parseAgentDefinition(file, "global", root, true);
	if (!definition || definition.name !== name) return false;
	const overrides = readRoleOverrides(agentDir);
	return Object.hasOwn(overrides.enabled, name) ? overrides.enabled[name] : definition.enabled !== false;
}

/** Persist role enablement in the selected NeoPi profile, never in generated role files. */
export function setAgentEnabled(agentPath: string, enabled: boolean): void {
	if (typeof enabled !== "boolean") throw new Error("Role enabled must be boolean.");
	const agentDir = resolve(getAgentConfigDir()), root = roleRoot(agentDir), rolesDir = join(root, "agents");
	if (!roleOverridesPath(agentDir)) throw new Error("Role enable overrides require the selected NeoPi profile/agent directory.");
	const file = resolve(agentPath), name = basename(file, ".md");
	if (!/^[a-z][a-z0-9-]{0,47}$/.test(name) || dirname(file) !== rolesDir) {
		throw new Error("Role enablement is limited to the selected installed role.");
	}
	const info = lstatSync(file);
	if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || realpathSync.native(file) !== file) {
		throw new Error("Unsafe installed role definition.");
	}
	const content = readFileSync(file, "utf8");
	if (!/^---\n[\s\S]*?\n---/m.test(content)) throw new Error(`No frontmatter block in ${agentPath}.`);
	const current = readRoleOverrides(agentDir);
	current.enabled[name] = enabled;
	current.enabled = Object.fromEntries(Object.entries(current.enabled).sort(([a], [b]) => a.localeCompare(b)));
	writeRoleOverrides(agentDir, current);
}

export function loadAgentDefaults(
	agentName: string,
	cwdHint: string | null | undefined,
	baseCwd: string,
	resolveAgentCwd: ResolveAgentCwd,
): AgentDefaults | null {
	const resolvedBaseCwd = resolveAgentCwd(cwdHint ?? null, baseCwd);
	return getEffectiveAgentDefinitions(resolvedBaseCwd).find((agent) => agent.name === agentName) ?? null;
}
