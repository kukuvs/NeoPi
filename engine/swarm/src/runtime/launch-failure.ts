import type { AdmissionRelease } from "./local-admission.ts";

export type LaunchProcessCertainty = "not_started" | "uncertain";
export type LaunchResourceCleanup = "released" | "retained" | "unknown";
export type LaunchFailurePhase = "preflight" | "admission" | "pre_spawn" | "spawn" | "post_spawn";

/** Process certainty and local resource cleanup are independent facts. */
export class LaunchFailure extends Error {
	readonly process: LaunchProcessCertainty;
	readonly admission: LaunchResourceCleanup;
	readonly sessionClaim: LaunchResourceCleanup;
	readonly phase: LaunchFailurePhase;
	constructor(message: string, facts: {
		process: LaunchProcessCertainty;
		admission: LaunchResourceCleanup;
		sessionClaim: LaunchResourceCleanup;
		phase?: LaunchFailurePhase;
		cause?: unknown;
	}) {
		super(message, facts.cause === undefined ? undefined : { cause: facts.cause });
		this.name = "LaunchFailure";
		this.process = facts.process;
		this.admission = facts.admission;
		this.sessionClaim = facts.sessionClaim;
		this.phase = facts.phase ?? (facts.process === "not_started" ? "pre_spawn" : "spawn");
	}
}

export function isConfirmedNotStarted(error: unknown): boolean {
	return error instanceof LaunchFailure && error.process === "not_started";
}

export function launchFailureDetails(error: unknown): {
	phase: LaunchFailurePhase;
	process: LaunchProcessCertainty;
	admission: LaunchResourceCleanup;
	sessionClaim: LaunchResourceCleanup;
} | undefined {
	if (!(error instanceof LaunchFailure)) return undefined;
	return { phase: error.phase, process: error.process, admission: error.admission, sessionClaim: error.sessionClaim };
}

/** Release each acquired resource independently, retaining failed callbacks for safe retry. */
export function settleLaunchResources(
	admission: AdmissionRelease,
	claim: (() => void) | undefined,
	onReleased?: (resource: "admission" | "sessionClaim") => void,
): { admission: LaunchResourceCleanup; sessionClaim: LaunchResourceCleanup } {
	let admissionState: LaunchResourceCleanup = "unknown";
	let sessionClaimState: LaunchResourceCleanup = claim ? "unknown" : "released";
	try {
		admission();
		admissionState = "released";
		try { onReleased?.("admission"); } catch { /* telemetry is not cleanup */ }
	} catch {
		admissionState = "retained";
	}
	if (claim) {
		try {
			claim();
			sessionClaimState = "released";
			try { onReleased?.("sessionClaim"); } catch { /* telemetry is not cleanup */ }
		} catch {
			sessionClaimState = "retained";
		}
	}
	return { admission: admissionState, sessionClaim: sessionClaimState };
}
