import {roleRoot} from '../../../runtime/generated.mjs'
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { getAgentConfigDir, parseAgentDefinition } from "../agents/definitions.ts";
import { loadCapabilityContract } from "../capabilities/contracts.ts";
import { assertCapabilityDefinition } from "./capability-binding.ts";

export type SubagentIsolation = "worktree";

export interface RetainedWorktreeIdentity {
	version: 1;
	sessionFile: string;
	agent?: string;
	repoRoot: string;
	baseRevision: string;
	worktreePath: string;
	commonGitDir: string;
}

const DEFAULT_WORKTREE_AGENTS = new Set(["coder", "coder-deep", "test-writer", "gitlab-delivery"]);
const DIRECT_WRITER_AGENTS = new Set(["coder-direct", "coder-direct-deep", "executor", "integrator"]);

export type WriterProfileKind = "worktree" | "direct";

// NeoPi lists only the roles materialized by its launcher. Resolve these
// against the same pinned, global definition used for the launch binding.
function managedContract(agent: string | undefined) {
	if (!agent || !process.env.NEOPI_STUDIO_ROLES) return undefined;
	let roles: unknown;
	try { roles = JSON.parse(process.env.NEOPI_STUDIO_ROLES); } catch { throw new Error("Invalid NeoPi role registry"); }
	if (!Array.isArray(roles) || roles.some(role => typeof role !== "string")) throw new Error("Invalid NeoPi role registry");
	if (!roles.includes(agent)) return undefined;
	if (!process.env.PI_CODING_AGENT_DIR) throw new Error("Missing NeoPi agent configuration");
	const root = roleRoot(getAgentConfigDir());
	const { contract } = loadCapabilityContract(root, agent);
	const file = join(root, "agents", `${agent}.md`);
	const stat = lstatSync(file);
	if (!stat.isFile() || stat.nlink !== 1 || realpathSync.native(file) !== file) throw new Error("Unsafe NeoPi role definition");
	const definition = parseAgentDefinition(file, "global", root);
	if (!definition || definition.name !== agent) throw new Error("Invalid NeoPi role definition");
	assertCapabilityDefinition(contract, definition);
	return { contract, definition };
}

export function resolveWriterProfileKind(agent: string | undefined): WriterProfileKind | undefined {
	const managed = managedContract(agent);
	if (managed && managed.contract.authority.shell === "none" &&
		!managed.contract.tools.some(tool => ["bash", "powershell", "shell", "cmd"].includes(tool))) {
		const { readOnly, writeScope } = managed.contract.lens;
		const writeTools = managed.contract.tools.some(tool => ["write", "edit", "neopi_write", "neopi_edit"].includes(tool));
		if ((readOnly && writeScope !== "none") || (writeTools && (readOnly || writeScope !== "task-lease")) ||
			(!readOnly && writeScope !== "task-lease")) throw new Error("Inconsistent NeoPi write scope");
		if (readOnly) return undefined;
		return managed.definition.isolation === "worktree" ? "worktree" : "direct";
	}
	// Keep the upstream defaults for roles outside the managed registry.
	if (DEFAULT_WORKTREE_AGENTS.has(agent ?? "")) return "worktree";
	if (DIRECT_WRITER_AGENTS.has(agent ?? "")) return "direct";
	if (!agent) return undefined;
	const agentDir = roleRoot(getAgentConfigDir());
	if (!existsSync(join(agentDir, "policy", "capabilities", "roles"))) return undefined;
	const { contract } = loadCapabilityContract(agentDir, agent);
	const writesLocal = contract.tools.some(tool => ["write", "edit", "bash", "powershell"].includes(tool)) ||
		(!contract.lens.readOnly && contract.lens.writeScope === "task-lease");
	if (!writesLocal) return undefined;
	const definition = parseAgentDefinition(join(agentDir, "agents", `${agent}.md`), "global", agentDir);
	return definition?.isolation === "worktree" ? "worktree" : "direct";
}

function git(args: string[], cwd: string): string {
	const result = spawnSync("git", args, { cwd, encoding: "utf8", timeout: 60_000 });
	if (result.error) throw new Error(`git could not start: ${result.error.message}`);
	if (result.status !== 0) {
		const detail = (result.stderr || result.stdout || "").trim();
		throw new Error(`git ${args.join(" ")} failed in ${cwd}${detail ? `: ${detail}` : ""}`);
	}
	return result.stdout.trim();
}

export function resolveSubagentIsolation(
	agent: string | undefined,
	requested: SubagentIsolation | undefined,
	frontmatter: SubagentIsolation | undefined,
): SubagentIsolation | undefined {
	return resolveWriterProfileKind(agent) === "worktree" ? "worktree" : (requested ?? frontmatter);
}

/** Read-only source checks shared by early preflight and final allocation. */
export function assertWorktreeSourceReady(sourceCwd: string): { repoRoot: string; baseRevision: string } {
	const source = resolve(sourceCwd);
	if (git(["rev-parse", "--is-inside-work-tree"], source) !== "true") {
		throw new Error(`Worktree isolation requires a Git repository, but ${source} is not inside one.`);
	}
	const repoRoot = resolve(git(["rev-parse", "--show-toplevel"], source));
	let baseRevision: string;
	try {
		baseRevision = git(["rev-parse", "--verify", "HEAD"], repoRoot);
	} catch {
		throw new Error(`Worktree isolation requires a committed HEAD, but ${repoRoot} has no commit.`);
	}
	if (git(["--no-optional-locks", "status", "--porcelain", "--untracked-files=all"], repoRoot)) {
		throw new Error(`Worktree isolation requires a clean source tree: ${repoRoot}.`);
	}
	return { repoRoot, baseRevision };
}

export function isDefaultWorktreeAgent(agent: string | undefined): boolean {
	return resolveWriterProfileKind(agent) === "worktree";
}

export function createRetainedWorktree(options: {
	sourceCwd: string;
	sessionFile: string;
	agent?: string;
}): RetainedWorktreeIdentity {
	const sourceCwd = resolve(options.sourceCwd);
	const { repoRoot, baseRevision } = assertWorktreeSourceReady(sourceCwd);

	const safeAgent = (options.agent ?? "agent").replace(/[^A-Za-z0-9._-]+/g, "-");
	const worktreePath = join(dirname(repoRoot), `${basename(repoRoot)}-pi-${safeAgent}-${randomUUID().slice(0, 8)}`);
	const emptyHooksDir = mkdtempSync(join(tmpdir(), "pi-subagents-hooks-"));
	git(["-c", `core.hooksPath=${emptyHooksDir}`, "worktree", "add", "--detach", worktreePath, baseRevision], repoRoot);
	const commonGitDir = resolve(worktreePath, git(["rev-parse", "--git-common-dir"], worktreePath));
	const identity: RetainedWorktreeIdentity = {
		version: 1,
		sessionFile: resolve(options.sessionFile),
		...(options.agent ? { agent: options.agent } : {}),
		repoRoot,
		baseRevision,
		worktreePath: resolve(worktreePath),
		commonGitDir,
	};
	return identity;
}

export function verifyRetainedWorktree(identity: RetainedWorktreeIdentity): RetainedWorktreeIdentity {
	if (!existsSync(identity.worktreePath)) {
		throw new Error(`Retained worktree no longer exists: ${identity.worktreePath}.`);
	}
	const actualRoot = resolve(git(["rev-parse", "--show-toplevel"], identity.worktreePath));
	const actualCommonGitDir = resolve(identity.worktreePath, git(["rev-parse", "--git-common-dir"], identity.worktreePath));
	if (actualRoot !== resolve(identity.worktreePath) || actualCommonGitDir !== resolve(identity.commonGitDir)) {
		throw new Error(`Retained worktree identity does not match ${identity.worktreePath}.`);
	}
	git(["cat-file", "-e", `${identity.baseRevision}^{commit}`], identity.worktreePath);
	const head = git(["rev-parse", "HEAD"], identity.worktreePath);
	if (head !== identity.baseRevision) {
		throw new Error(`Retained worktree HEAD changed from registered base ${identity.baseRevision}: ${head}.`);
	}
	return identity;
}
