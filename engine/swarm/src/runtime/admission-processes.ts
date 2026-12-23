import { execFileSync } from "node:child_process";
import { platform } from "node:os";

const CENSUS_TIMEOUT_MS = 2_000;
const MAX_CENSUS_BYTES = 4 * 1024 * 1024;
const PROCESS_PATTERN = /(?:^|[\\/\s"'])((?:node|bun|deno|pi)(?:\.exe)?)(?=$|[\\/\s"'])/i;

export interface ProcessCensusEntry {
	pid: number;
	command: string;
}

export interface ProcessCensus {
	complete: boolean;
	entries: ProcessCensusEntry[];
}

export function canReclaimDeadOwnerFromCensus(
	ownerPid: number,
	currentPid: number,
	ownerIsAlive: boolean,
	census: ProcessCensus,
): boolean {
	if (!Number.isSafeInteger(ownerPid) || ownerPid <= 0 || ownerIsAlive || !census.complete) return false;
	if (!Array.isArray(census.entries)) return false;
	let sawCurrent = false;
	for (const entry of census.entries) {
		if (!Number.isSafeInteger(entry.pid) || entry.pid <= 0 || typeof entry.command !== "string" || !entry.command.trim()) return false;
		if (entry.pid === ownerPid) return false;
		if (entry.pid === currentPid) {
			sawCurrent = true;
			continue;
		}
		if (PROCESS_PATTERN.test(entry.command)) return false;
	}
	return sawCurrent;
}

export function processIsAlive(pid: number): boolean | undefined {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
		return undefined;
	}
}

function parsePosixCensus(output: string): ProcessCensus {
	const entries: ProcessCensusEntry[] = [];
	for (const line of output.split(/\r?\n/)) {
		if (!line.trim()) continue;
		const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s*(.*)$/.exec(line);
		if (!match) return { complete: false, entries: [] };
		const pid = Number(match[1]);
		if (!Number.isSafeInteger(pid) || pid <= 0) return { complete: false, entries: [] };
		entries.push({ pid, command: `${match[3]} ${match[4]}` });
	}
	return { complete: entries.length > 0, entries };
}

export function parseWindowsProcessCensus(output: string): ProcessCensus {
	try {
		const parsed: unknown = JSON.parse(output);
		const rows = Array.isArray(parsed) ? parsed : [parsed];
		if (rows.length === 0) return { complete: false, entries: [] };
		const entries: ProcessCensusEntry[] = [];
		for (const row of rows) {
			if (!row || typeof row !== "object") return { complete: false, entries: [] };
			const item = row as Record<string, unknown>;
			if (typeof item.ProcessId !== "number") return { complete: false, entries: [] };
			const pid = item.ProcessId;
			if (!Number.isSafeInteger(pid) || pid < 0 || typeof item.Name !== "string") {
				return { complete: false, entries: [] };
			}
			if (pid === 0) continue;
			entries.push({ pid, command: `${item.Name} ${typeof item.CommandLine === "string" ? item.CommandLine : ""}` });
		}
		return entries.length > 0 ? { complete: true, entries } : { complete: false, entries: [] };
	} catch {
		return { complete: false, entries: [] };
	}
}

function readProcessCensus(): ProcessCensus {
	try {
		if (platform() === "win32") {
			const script = "Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -gt 0 } | Select-Object ProcessId,Name,CommandLine | ConvertTo-Json -Compress";
			const output = execFileSync("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], {
				encoding: "utf8", timeout: CENSUS_TIMEOUT_MS, maxBuffer: MAX_CENSUS_BYTES, windowsHide: true,
			});
			return parseWindowsProcessCensus(output);
		}
		const output = execFileSync("ps", ["-eo", "pid=,ppid=,comm=,args="], {
			encoding: "utf8", timeout: CENSUS_TIMEOUT_MS, maxBuffer: MAX_CENSUS_BYTES,
		});
		return parsePosixCensus(output);
	} catch {
		return { complete: false, entries: [] };
	}
}

export function canReclaimDeadOwner(ownerPid: number): boolean {
	const live = processIsAlive(ownerPid);
	if (live !== false) return false;
	return canReclaimDeadOwnerFromCensus(ownerPid, process.pid, false, readProcessCensus());
}
