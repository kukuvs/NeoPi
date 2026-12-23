import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	lstatSync,
	realpathSync,
	openSync,
	fstatSync,
	readSync,
	closeSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PiInvocation } from "./child-command.ts";

export interface WindowsJobLaunch {
	command: string;
	args: string[];
	cancelFile: string;
	proofFile: string;
	proofToken: string;
	recoveryVersion?: 2;
	jobName?: string;
}

function getAgentDir(): string {
	return process.env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent");
}

function getPowerShellPath(): string {
	const configuredRoot = process.env.SystemRoot;
	const systemRoot = configuredRoot && isAbsolute(configuredRoot) ? configuredRoot : "C:\\Windows";
	return join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

function ensureRunner(): string {
	const sourcePath = join(dirname(fileURLToPath(import.meta.url)), "windows-subagent-job.cs");
	const source = readFileSync(sourcePath);
	const hash = createHash("sha256").update(source).digest("hex");
	const cacheDir = join(getAgentDir(), "task-artifacts", "windows-child-job", "cache");
	const runnerPath = join(cacheDir, `windows-subagent-job-${hash}.exe`);
	if (existsSync(runnerPath)) return runnerPath;

	mkdirSync(cacheDir, { recursive: true });
	const temporaryPath = join(cacheDir, `.windows-child-job-${hash}.${process.pid}.${randomUUID()}.tmp.exe`);
	const compileScript = [
		"$ErrorActionPreference = 'Stop'",
		"Add-Type -Path $env:PI_WINDOWS_JOB_SOURCE -OutputAssembly $env:PI_WINDOWS_JOB_OUTPUT -OutputType ConsoleApplication -ReferencedAssemblies 'System.dll','System.Core.dll','System.Web.Extensions.dll'",
	].join("; ");
	const result = spawnSync(
		getPowerShellPath(),
		["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", compileScript],
		{
			shell: false,
			windowsHide: true,
			encoding: "utf8",
			timeout: 15000,
			maxBuffer: 16384,
			env: {
				...process.env,
				PI_WINDOWS_JOB_SOURCE: sourcePath,
				PI_WINDOWS_JOB_OUTPUT: temporaryPath,
			},
		},
	);
	if (result.error || result.status !== 0 || !existsSync(temporaryPath)) {
		rmSync(temporaryPath, { force: true });
		const detail = result.error?.message || result.stderr?.trim() || `compiler exited with code ${result.status}`;
		throw new Error(`Windows Job Object launcher compilation failed: ${detail}`);
	}
	try {
		renameSync(temporaryPath, runnerPath);
	} catch (error) {
		if (!existsSync(runnerPath)) {
			rmSync(temporaryPath, { force: true });
			throw error;
		}
		rmSync(temporaryPath, { force: true });
	}
	return runnerPath;
}

function prepareWithRunner(invocation: PiInvocation, args: string[], runnerPath: string, ownerPid?: number): WindowsJobLaunch {
	const runDir = join(getAgentDir(), "task-artifacts", "windows-child-job", "runs");
	mkdirSync(runDir, { recursive: true });
	const id = `${process.pid}-${Date.now()}-${randomUUID()}`;
	const descriptorPath = join(runDir, `${id}.json`);
	const cancelFile = join(runDir, `${id}.cancel`);
	const proofFile = join(runDir, `${id}.proof.json`);
	const proofToken = randomUUID();
	const v2 = ownerPid !== undefined;
	const jobName = `Global\\PiSubagentJob-v2-${proofToken}`;
	writeFileSync(
		descriptorPath,
		JSON.stringify({ command: invocation.command, arguments: args, proofFile, proofToken, ...(v2 ? { jobName, ownerPid } : {}) }),
		{ encoding: "utf8", flag: "wx" },
	);
	return {
		command: runnerPath,
		args: [descriptorPath, cancelFile],
		cancelFile,
		proofFile,
		proofToken,
		...(v2 ? { recoveryVersion: 2 as const, jobName } : {}),
	};
}

/** Prepare a Windows Job Object wrapper without starting the child model. */
export function prepareWindowsJobLaunch(invocation: PiInvocation, args: string[], ownerPid = 0): WindowsJobLaunch | null {
	if (process.platform !== "win32") return null;
	if (!Number.isSafeInteger(ownerPid) || ownerPid < 0) throw new Error("Invalid subagent Job owner.");
	return prepareWithRunner(invocation, args, ensureRunner(), ownerPid);
}

export type WindowsSubagentJobState = "absent" | "empty" | "active" | "unknown";

/** Read-only OS query. May rebuild the trusted helper cache, never terminates a process. */
export function probeWindowsSubagentJob(jobName: string): WindowsSubagentJobState {
	if (process.platform !== "win32" || !/^Global\\PiSubagentJob-v2-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(jobName)) return "unknown";
	try {
		const result = spawnSync(ensureRunner(), ["--probe-job", jobName], { windowsHide: true, encoding: "utf8", timeout: 5000, maxBuffer: 8192 });
		if (result.error || result.status !== 0) return "unknown";
		const value = JSON.parse(result.stdout) as { state?: unknown };
		return ["absent", "empty", "active", "unknown"].includes(String(value.state)) ? value.state as WindowsSubagentJobState : "unknown";
	} catch { return "unknown"; }
}

export interface VerifiedWindowsJobPins { helperSourceSha256: string; helperExeSha256: string }
export class WindowsJobPreparationError extends Error {
	readonly code: "PREPARATION_REQUIRED" | "INTEGRITY_MISMATCH";
	constructor(code: "PREPARATION_REQUIRED" | "INTEGRITY_MISMATCH") {
		super(code);
		this.code = code;
		this.name = "WindowsJobPreparationError";
	}
}

function assertCanonicalNoReparse(path: string): void {
	let component = path;
	for (;;) {
		if (lstatSync(component).isSymbolicLink()) throw new WindowsJobPreparationError("INTEGRITY_MISMATCH");
		const parent = dirname(component);
		if (parent === component) break;
		component = parent;
	}
	if (realpathSync(path).toLowerCase() !== path.toLowerCase()) throw new WindowsJobPreparationError("INTEGRITY_MISMATCH");
}

function checkedFileHash(path: string, limit: number): string {
	// Reject symlinks/junctions at every component; do not trust a cached alias.
	assertCanonicalNoReparse(path);
	const fd = openSync(path, "r");
	try {
		const stat = fstatSync(fd);
		if (!stat.isFile() || stat.size > limit) throw new WindowsJobPreparationError("INTEGRITY_MISMATCH");
		const hash = createHash("sha256");
		const buffer = Buffer.allocUnsafe(65536);
		let total = 0;
		for (;;) {
			const count = readSync(fd, buffer, 0, Math.min(buffer.length, limit + 1 - total), null);
			if (count === 0) break;
			total += count;
			if (total > limit) throw new WindowsJobPreparationError("INTEGRITY_MISMATCH");
			hash.update(buffer.subarray(0, count));
		}
		return hash.digest("hex");
	} finally { closeSync(fd); }
}

/** Strict cached-only variant. Never invokes the compiler or falls back. */
export function prepareVerifiedWindowsJobLaunch(invocation: PiInvocation, args: string[], pins: VerifiedWindowsJobPins): WindowsJobLaunch {
	if (process.platform !== "win32") throw new WindowsJobPreparationError("PREPARATION_REQUIRED");
	if (!pins || !/^[a-f0-9]{64}$/.test(pins.helperSourceSha256) || !/^[a-f0-9]{64}$/.test(pins.helperExeSha256)) throw new WindowsJobPreparationError("INTEGRITY_MISMATCH");
	const sourcePath = join(dirname(fileURLToPath(import.meta.url)), "windows-child-job.cs");
	const runnerPath = join(getAgentDir(), "task-artifacts", "windows-child-job", "cache", `windows-child-job-${pins.helperSourceSha256}.exe`);
	try {
		if (checkedFileHash(sourcePath, 1048576) !== pins.helperSourceSha256) throw new WindowsJobPreparationError("INTEGRITY_MISMATCH");
		if (checkedFileHash(runnerPath, 16777216) !== pins.helperExeSha256) throw new WindowsJobPreparationError("INTEGRITY_MISMATCH");
		const runDir = join(getAgentDir(), "task-artifacts", "windows-child-job", "runs");
		mkdirSync(runDir, { recursive: true });
		assertCanonicalNoReparse(runDir);
		if (!lstatSync(runDir).isDirectory()) throw new WindowsJobPreparationError("INTEGRITY_MISMATCH");
	} catch (error) {
		if (error instanceof WindowsJobPreparationError) throw error;
		if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new WindowsJobPreparationError("PREPARATION_REQUIRED");
		throw new WindowsJobPreparationError("INTEGRITY_MISMATCH");
	}
	return prepareWithRunner(invocation, args, runnerPath);
}
