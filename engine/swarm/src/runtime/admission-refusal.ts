export interface AdmissionCapacity {
	scope: "parent" | "shared";
	resource: "total" | "async" | "sync" | "model";
	model?: string;
	active: number;
	limit: number;
}

export interface AdmissionConflict {
	leaseId: string;
	ownerPid: number;
	ownerState: "alive" | "dead" | "unknown";
	createdAt: string;
	proofStatus: "missing" | "unverified";
}

/** A refusal by admission, before this invocation can start a child process. */
export class AdmissionRefusedError extends Error {
	readonly launchAttempted = false;
	readonly reason: "writer_conflict" | "capacity" | "model_policy";
	readonly conflict?: AdmissionConflict;
	readonly capacity?: AdmissionCapacity;

	constructor(message: string, reason: AdmissionRefusedError["reason"], conflict?: AdmissionConflict, capacity?: AdmissionCapacity) {
		super(message);
		this.name = "AdmissionRefusedError";
		this.reason = reason;
		this.conflict = conflict;
		this.capacity = capacity;
	}
}
