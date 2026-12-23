import { probeWindowsSubagentJob, type WindowsSubagentJobState } from "../launch/windows-child-job.ts";
import { admissionWindowsJobIdentity } from "./admission-proof.ts";
import { processIsAlive } from "./admission-processes.ts";
import { observeWindowsBootCandidate } from "./windows-boot-observation.ts";

export interface NamedJobRecoveryRuntime {
	helperIsAlive(pid: number): boolean | undefined;
	hostDigest(): string | undefined;
	probe(name: string): WindowsSubagentJobState;
}

let localHost: string | undefined;
function currentHostDigest(): string | undefined {
	try { return localHost ??= observeWindowsBootCandidate().hostDigest; }
	catch { return undefined; }
}
const nativeRuntime: NamedJobRecoveryRuntime = {
	helperIsAlive: processIsAlive, hostDigest: currentHostDigest, probe: probeWindowsSubagentJob,
};

/** A v2 parent-bound identity, not an inferred upgrade of a legacy lease. */
export function hasStoppedNamedWindowsJob(value: unknown, registry: string, originHost: string | undefined, runtime: NamedJobRecoveryRuntime = nativeRuntime): boolean {
	try {
		const proof = admissionWindowsJobIdentity(value, registry);
		if (!proof || proof.recoveryVersion !== 2 || proof.jobName !== `Global\\PiSubagentJob-v2-${proof.proofToken}`) return false;
		if (!originHost || !/^[a-f0-9]{64}$/.test(originHost)) return false;
		if (runtime.helperIsAlive(proof.helperPid) !== false || runtime.hostDigest() !== originHost) return false;
		const state = runtime.probe(proof.jobName);
		return state === "absent" || state === "empty";
	} catch { return false; }
}

/** Only concrete watcher-terminal generations owned by this live parent use this local witness. */
export function hasOwnedStoppedNamedWindowsJob(value: unknown, registry: string): boolean {
	const proof = admissionWindowsJobIdentity(value, registry);
	if (proof?.recoveryVersion !== 2) return false;
	return hasStoppedNamedWindowsJob(proof, registry, currentHostDigest());
}
