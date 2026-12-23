import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";

/** Parent-recorded identity of one Windows Job Object generation, not child output. */
export interface AdmissionWindowsJobProof {
	proofFile: string;
	proofToken: string;
	helperPid: number;
	recoveryVersion?: 2;
	jobName?: string;
}

export function admissionWindowsJobIdentity(value: unknown, registry: string): AdmissionWindowsJobProof | undefined {
	if (!value || typeof value !== "object") return undefined;
	const proof = value as AdmissionWindowsJobProof;
	if (typeof proof.proofFile !== "string" || typeof proof.proofToken !== "string" ||
		!Number.isSafeInteger(proof.helperPid) || proof.helperPid <= 0 ||
		!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(proof.proofToken)) return undefined;
	const runs = resolve(registry, "../../task-artifacts/windows-child-job/runs");
	const file = resolve(proof.proofFile);
	if (dirname(file) !== runs || !/^\d+-\d+-[a-f0-9-]{36}\.proof\.json$/.test(basename(file))) return undefined;
	try {
		const canonical = realpathSync.native(runs);
		if (process.platform === "win32" ? canonical.toLowerCase() !== runs.toLowerCase() : canonical !== runs) return undefined;
	} catch { return undefined; }
	return proof;
}

export function hasAdmissionWindowsJobDrainProof(value: unknown, registry: string): boolean {
	const proof = admissionWindowsJobIdentity(value, registry);
	if (!proof) return false;
	const file = resolve(proof.proofFile);
	const runs = dirname(file);
	try {
		const stat = lstatSync(file);
		if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 4096) return false;
		if (realpathSync.native(file) !== resolve(realpathSync.native(runs), basename(file))) return false;
		const ack = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
		return ack.version === 1 && ack.token === proof.proofToken && ack.helperPid === proof.helperPid;
	} catch {
		return false;
	}
}
