import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, mkdir, open, rename, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { RunningSubagent, SubagentResult } from "../types.ts";
import { parseResultContract } from "../result-contract.ts";
import { validateExperienceCandidate, type Candidate } from "../knowledge/experience/experience.ts";
import { readParentLaunchContract } from "../launch/launch-contract.ts";
import type { ScheduledPacketIdentity } from "../task-graph/dependency-context.ts";
import { sameBudgetSession } from "./execution-budget-binding.ts";
import { publishReceiptSnapshot } from "./receipt-publication.ts";

export const EXECUTION_UUID_PATTERN = "^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$";
const uuid = new RegExp(EXECUTION_UUID_PATTERN);
const exactUuid = (value: unknown): value is string => typeof value === "string" && value.length === 36 && uuid.test(value);
const hex = /^[a-f0-9]{64}$/;
const shortId = /^[a-f0-9]{1,8}(?![\s\S])/;
const MAX_BYTES = 64 * 1024;
export interface ReceiptBudgetBinding {
	sessionFile: string;
	sha256: string;
	identity: ScheduledPacketIdentity;
	stoppedAt?: number;
}
export interface ReceiptSession {
	getSessionFile(): string | null | undefined;
	getSessionId(): string;
}
export interface ReceiptBatchItem { batchId: string; index: number }
type Evidence = "unknown" | "observed";
type Outcome = "unknown" | "not_started" | "launch_uncertain" | "watcher_failed" | "completed" | "failed" | "cancelled" | "pinged";
type Delivery = "unknown" | "awaited" | "steer" | "next_turn";
export type ReceiptResource = "admission" | "sessionClaim";
type RecordV1 = {
	version: 1;
	executionId: string;
	parent: string;
	kind: "launch" | "resume";
	batchId: string | null;
	batchIndex: number | null;
	reservationId: string | null;
	childId: string | null;
	generation: string | null;
	generationNumber: 0 | 1 | 2;
	outcome: Outcome;
	delivery: Delivery;
	processStop: Evidence;
	admission: Evidence;
	sessionClaim: Evidence;
	resultSourceVersion?: string | null;
	candidateCount?: number | null;
	candidateDigest?: string | null;
	resultContractStatus?: "PASS" | "PARTIAL" | "FAIL" | "BLOCKED" | null;
	experienceCandidates?: Candidate[];
	budgetBinding?: ReceiptBudgetBinding;
};

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const ephemeralRuntime = randomUUID();
function parentScope(session: ReceiptSession): string {
	const id = session.getSessionId();
	if (typeof id !== "string" || !id || id.length > 1024) throw new Error("Unavailable parent identity");
	const file = session.getSessionFile();
	const path = file ? resolve(file) : null;
	return digest(JSON.stringify(["pi-swarm-v1", id, process.platform === "win32" ? path?.toLowerCase() : path, path ? null : ephemeralRuntime]));
}

const code = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code;
async function directory(home: string, parent: string, create: boolean): Promise<string> {
	let dir = resolve(home);
	// The configured agent home is the trusted anchor. Refuse links below it.
	for (const part of ["pi-subagents", "execution-receipts-v1", parent]) {
		dir = join(dir, part);
		if (create) {
			try { await mkdir(dir, { mode: 0o700 }); } catch (error) { if (code(error) !== "EEXIST") throw error; }
		}
		if (!(await lstat(dir)).isDirectory()) throw new Error("Unavailable receipt directory");
	}
	return dir;
}

function projection(record: RecordV1) {
	const { version, executionId, kind, batchId, batchIndex, reservationId, childId, generationNumber,
		outcome, delivery, processStop, admission, sessionClaim, resultSourceVersion, candidateCount, candidateDigest, resultContractStatus } = record;
	return { version, executionId, kind, batchId, batchIndex, reservationId, childId, generationNumber,
		outcome, delivery, processStop, admission, sessionClaim,
		...(resultSourceVersion ? { resultSourceVersion } : {}), ...(candidateCount !== null && candidateCount !== undefined ? { candidateCount } : {}),
		...(candidateDigest ? { candidateDigest } : {}), ...(resultContractStatus ? { resultContractStatus } : {}) };
}

function validRecord(value: unknown, parent: string, id: string): value is RecordV1 {
	if (!value || typeof value !== "object") return false;
	const keys = Object.keys(value);
	if (![15, 19, 20, 21].includes(keys.length)) return false;
	const r = value as RecordV1;
	const allowed = new Set(["version", "executionId", "parent", "kind", "batchId", "batchIndex", "reservationId", "childId", "generation", "generationNumber", "outcome", "delivery", "processStop", "admission", "sessionClaim", "resultSourceVersion", "candidateCount", "candidateDigest", "resultContractStatus", "budgetBinding", "experienceCandidates"]);
	if (Object.keys(value).some(key => !allowed.has(key)) || ["version", "executionId", "parent", "kind", "batchId", "batchIndex", "reservationId", "childId", "generation", "generationNumber", "outcome", "delivery", "processStop", "admission", "sessionClaim"].some(key => !(key in r))) return false;
	const evidence = (v: unknown) => v === "unknown" || v === "observed";
	return r.version === 1 && r.executionId === id && r.parent === parent && (r.kind === "launch" || r.kind === "resume") &&
		((r.batchId === null && r.batchIndex === null) || (r.kind === "launch" && exactUuid(r.batchId) &&
			typeof r.batchIndex === "number" && Number.isSafeInteger(r.batchIndex) && r.batchIndex >= 0)) &&
		(r.reservationId === null || exactUuid(r.reservationId)) &&
		(r.childId === null || (typeof r.childId === "string" && r.childId.length <= 8 && shortId.test(r.childId))) &&
		(r.generationNumber === 0 || r.generationNumber === 1 || r.generationNumber === 2) &&
		(r.generation === null || (r.reservationId !== null && r.childId !== null && r.generationNumber !== 0 &&
			typeof r.generation === "string" && r.generation.length === 64 && hex.test(r.generation))) &&
		["unknown", "not_started", "launch_uncertain", "watcher_failed", "completed", "failed", "cancelled", "pinged"].includes(r.outcome) &&
		["unknown", "awaited", "steer", "next_turn"].includes(r.delivery) &&
		evidence(r.processStop) && evidence(r.admission) && evidence(r.sessionClaim) &&
		(r.resultSourceVersion === undefined || r.resultSourceVersion === null || (typeof r.resultSourceVersion === "string" && hex.test(r.resultSourceVersion))) &&
		(r.candidateCount === undefined || r.candidateCount === null || (Number.isSafeInteger(r.candidateCount) && r.candidateCount! >= 0 && r.candidateCount! <= 4)) &&
		(r.candidateDigest === undefined || r.candidateDigest === null || (typeof r.candidateDigest === "string" && hex.test(r.candidateDigest))) &&
		(r.resultContractStatus === undefined || r.resultContractStatus === null || ["PASS", "PARTIAL", "FAIL", "BLOCKED"].includes(r.resultContractStatus)) &&
		(r.experienceCandidates === undefined || Array.isArray(r.experienceCandidates) && r.experienceCandidates.length <= 4 &&
			r.experienceCandidates.every(candidate => validateExperienceCandidate(candidate).ok) && digest(JSON.stringify(r.experienceCandidates)) === r.candidateDigest && r.experienceCandidates.length === r.candidateCount) &&
		(r.budgetBinding === undefined || validBudgetBinding(r.budgetBinding)) &&
		(r.delivery === "unknown" || ["watcher_failed", "completed", "failed", "cancelled", "pinged"].includes(r.outcome)) &&
		(r.processStop === "unknown" || r.generation !== null) &&
		(r.admission === "unknown" || (r.reservationId !== null && (r.processStop === "observed" || r.outcome === "not_started"))) &&
		(r.sessionClaim === "unknown" || r.admission === "observed" || r.outcome === "not_started");
}

function validBudgetBinding(value: ReceiptBudgetBinding) {
	const id = (v: unknown) => typeof v === "string" && /^[a-z][a-z0-9-]{0,31}$/.test(v);
	const i = value?.identity;
	return !!value && typeof value.sessionFile === "string" && value.sessionFile.length <= 2048 && hex.test(value.sha256) &&
		!!i && id(i.objective) && id(i.id) && id(i.attempt) && Number.isSafeInteger(i.taskRevision) && i.taskRevision > 0 &&
		typeof i.origin?.session === "string" && i.origin.session.length > 0 && i.origin.session.length <= 160 &&
		typeof i.origin.opening === "string" && /^[a-f0-9-]{36}$/.test(i.origin.opening) && hex.test(i.evidenceHash) &&
		(value.stoppedAt === undefined || Number.isSafeInteger(value.stoppedAt) && value.stoppedAt > 0);
}

/** An exact bounded read, not reconciliation. Missing and foreign are indistinguishable. */
async function readExecutionRecord(session: ReceiptSession, id: unknown, home?: string) {
	if (!exactUuid(id)) return undefined;
	try {
		const parent = parentScope(session);
		const path = join(await directory(home ?? getAgentDir(), parent, false), `${id}.json`);
		const prior = await lstat(path, { bigint: true });
		if (!prior.isFile() || prior.nlink !== 1n || prior.size < 1n || prior.size > BigInt(MAX_BYTES)) return undefined;
		const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
		try {
			const actual = await file.stat({ bigint: true });
			if (!actual.isFile() || actual.dev !== prior.dev || actual.ino !== prior.ino || actual.nlink !== 1n || actual.size !== prior.size) {
				return undefined;
			}
			const bytes = Buffer.alloc(MAX_BYTES + 1);
			const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
			if (BigInt(bytesRead) !== actual.size) return undefined;
			const record: unknown = JSON.parse(bytes.toString("utf8", 0, bytesRead));
			if (validRecord(record, parent, id)) return record;
		} finally { await file.close(); }
	} catch { /* No path, record bytes, or OS errors cross this boundary. */ }
	return undefined;
}

export async function lookupExecutionReceipt(session: ReceiptSession, id: unknown, home?: string) {
	if (!exactUuid(id)) return { status: "invalid_execution_id" } as const;
	const record = await readExecutionRecord(session, id, home);
	return record ? { status: "receipt", receipt: projection(record) } as const : { status: "unavailable" } as const;
}

export async function readExecutionExperienceCandidates(session: ReceiptSession, id: string, home?: string): Promise<Candidate[] | undefined> {
	const record = await readExecutionRecord(session, id, home);
	if (!record || record.executionId !== id || !record.experienceCandidates || !record.resultSourceVersion ||
		record.experienceCandidates.length !== record.candidateCount || digest(JSON.stringify(record.experienceCandidates)) !== record.candidateDigest ||
		!record.childId || record.processStop !== "observed" || record.admission !== "observed" || record.sessionClaim !== "observed" ||
		!(["completed", "failed", "cancelled", "pinged"] as const).includes(record.outcome as "completed" | "failed" | "cancelled" | "pinged") ||
		record.delivery === "unknown") return undefined;
	return record.experienceCandidates.map(candidate => ({ ...candidate, symptoms: [...candidate.symptoms], cause: { ...candidate.cause },
		failedApproaches: [...candidate.failedApproaches], checks: [...candidate.checks], skills: [...candidate.skills], components: [...candidate.components] }));
}

/** Private authority: never project paths/bindings from model tool input or child JSONL. */
export async function lookupSettledBudgetBinding(session: ReceiptSession, id: string, home?: string) {
	const r = await readExecutionRecord(session, id, home);
	if (!r?.budgetBinding?.stoppedAt || r.processStop !== "observed" || r.admission !== "observed" || r.sessionClaim !== "observed" ||
		!["completed", "failed", "cancelled", "pinged"].includes(r.outcome)) return undefined;
	return r.budgetBinding;
}

const publicationListeners = new Set<(executionId: string) => void>();
/** Observation only: scheduler wakes after durable publication, never before proof exists. */
export function onExecutionReceiptPublished(listener: (executionId: string) => void): () => void {
	publicationListeners.add(listener);
	return () => { publicationListeners.delete(listener); };
}
const executionReceipts = new WeakMap<object, ExecutionReceipt>();
export const receiptFor = (subject: object) => executionReceipts.get(subject);
export function copyExecutionReceipt(from: object, to: object): void {
	const receipt = receiptFor(from);
	if (receipt) executionReceipts.set(to, receipt);
}
export function executionDetails(subject: object): { executionId?: string } {
	const receipt = receiptFor(subject);
	return receipt ? { executionId: receipt.id } : {};
}
export function executionReference(subject: object): string {
	const { executionId } = executionDetails(subject);
	return executionId ? `\nExecution ID: ${executionId}` : "";
}

/** Single writer per UUID, at most one asynchronous publication in flight. Never controls lifecycle. */
export class ExecutionReceipt {
	private record: RecordV1;
	private work?: Promise<void>;
	private attempted?: RecordV1;
	private published = false;
	private collision = false;
	private lastPublicationError?: unknown;
	private matchesGeneration?: (candidate: RunningSubagent) => boolean;
	readonly id: string;
	private readonly home: string;

	constructor(home: string, parent: string, kind: RecordV1["kind"], item?: ReceiptBatchItem) {
		this.home = home;
		this.id = randomUUID();
		this.record = { version: 1, executionId: this.id, parent, kind,
			batchId: item?.batchId ?? null, batchIndex: item?.index ?? null, reservationId: null,
			childId: null, generation: null, generationNumber: 0, outcome: "unknown", delivery: "unknown",
			processStop: "unknown", admission: "unknown", sessionClaim: "unknown",
			resultSourceVersion: null, candidateCount: null, candidateDigest: null, resultContractStatus: null };
		this.schedule();
	}

	private update(fields: Partial<RecordV1>): void {
		if (!(Object.keys(fields) as (keyof RecordV1)[]).some(key => this.record[key] !== fields[key])) return;
		this.record = { ...this.record, ...fields };
		this.schedule();
	}

	private schedule(): void {
		if (this.work || this.collision) return;
		this.work = this.publish().finally(() => {
			this.work = undefined;
			if (this.attempted !== this.record) this.schedule();
		});
	}

	private async publish(): Promise<void> {
		let snapshot: RecordV1;
		do {
			this.attempted = snapshot = this.record;
			try {
				if (!validRecord(snapshot, snapshot.parent, this.id)) continue;
				await publishReceiptSnapshot(async () => {
				const dir = await directory(this.home, snapshot.parent, true);
				const path = join(dir, `${this.id}.json`);
				const tmp = join(dir, `.${this.id}.${randomUUID()}.tmp`);
				const fd = await open(tmp, "wx", 0o600);
				try {
					try { await fd.writeFile(`${JSON.stringify(snapshot)}\n`); await fd.sync(); }
					finally { await fd.close(); }
					if (this.published) await rename(tmp, path);
					else {
						try { await link(tmp, path); } catch (error) { if (code(error) === "EEXIST") this.collision = true; throw error; }
						this.published = true;
					}
					for (const listener of publicationListeners) queueMicrotask(() => { if (publicationListeners.has(listener)) { try { listener(this.id); } catch { /* observers never control receipt publication */ } } });
				} finally { await unlink(tmp).catch(() => {}); }
				});
				this.lastPublicationError = undefined;
			} catch (error) { this.lastPublicationError = error; /* Durable evidence stays unavailable; never retry the execution. */ }
		} while (snapshot !== this.record && !this.collision);
	}

	/** Fixture/diagnostic barrier only; native launch and result delivery never await receipt I/O. */
	async flush(verifyPublication = false): Promise<void> {
		while (this.work) await this.work;
		if (verifyPublication && this.lastPublicationError) throw new Error("Execution receipt publication failed", { cause: this.lastPublicationError });
	}

	admitted(id: string | undefined): void {
		if (exactUuid(id) && this.record.reservationId === null) this.update({ reservationId: id });
	}

	bind(running: RunningSubagent, replacing = false): void {
		executionReceipts.set(running, this);
		if (running.scheduledBudgetHash && !this.record.budgetBinding) {
			try {
				const contract = readParentLaunchContract(running.sessionFile), budget = contract.scheduledBudget;
				if (budget?.sha256 === running.scheduledBudgetHash && sameBudgetSession(contract.sessionFile, running.sessionFile))
					this.update({ budgetBinding: { sessionFile: contract.sessionFile, ...budget } });
			} catch { /* Missing parent authority is unavailable, never zero. */ }
		}
		const { childProcess, windowsJobProofFile, windowsJobProofToken, windowsJobRecoveryVersion, windowsJobName } = running;
		const pid = childProcess?.pid;
		if (!childProcess || !pid || !this.record.reservationId || this.matchesGeneration) {
			if (this.record.childId === null) this.update({ childId: running.id });
			return;
		}
		this.matchesGeneration = (current) => current.childProcess === childProcess && current.childProcess?.pid === pid &&
			current.windowsJobProofFile === windowsJobProofFile && current.windowsJobProofToken === windowsJobProofToken &&
			current.windowsJobRecoveryVersion === windowsJobRecoveryVersion && current.windowsJobName === windowsJobName;
		// Random label bound to the exact in-memory child/proof tuple, not derived from PID or secret proof data.
		const generationNumber = replacing ? 2 : 1;
		this.update({ childId: running.id, generation: digest(`${this.id}:${generationNumber}`), generationNumber });
	}

	beginReplacement(): void {
		this.matchesGeneration = undefined;
		this.update({ generation: null, generationNumber: 2, processStop: "unknown", ...(this.record.budgetBinding ?
			{ budgetBinding: { sessionFile: this.record.budgetBinding.sessionFile, sha256: this.record.budgetBinding.sha256, identity: this.record.budgetBinding.identity } } : {}) });
	}

	stopped(running: RunningSubagent): void {
		if (running.ownedProcessTreeStopped === true && !running.timeoutKillFailed && this.matchesGeneration?.(running)) {
			this.update({ processStop: "observed", ...(this.record.budgetBinding && !this.record.budgetBinding.stoppedAt ?
				{ budgetBinding: { ...this.record.budgetBinding, stoppedAt: Date.now() } } : {}) });
		}
	}

	recordResult(result: SubagentResult): void {
		if (this.record.resultSourceVersion) return;
		const parsed = result.summarySource === "runtime" ? undefined : parseResultContract(result.summary);
		if (!parsed?.contract || !parsed.sourceVersion) return;
		this.update({
			resultSourceVersion: parsed.sourceVersion,
			candidateCount: parsed.contract.experience_candidates.length,
			candidateDigest: digest(JSON.stringify(parsed.contract.experience_candidates)),
			resultContractStatus: parsed.contract.status,
			experienceCandidates: parsed.contract.experience_candidates.map(candidate => ({ ...candidate,
				symptoms: [...candidate.symptoms], cause: { ...candidate.cause }, failedApproaches: [...candidate.failedApproaches],
				checks: [...candidate.checks], skills: [...candidate.skills], components: [...candidate.components] })),
		});
	}

	outcome(outcome: Outcome): void {
		if (this.record.outcome === "unknown") this.update({ outcome });
	}

	delivered(delivery: Delivery): void {
		if (this.record.delivery === "unknown") this.update({ delivery });
	}

	released(resource: ReceiptResource): void { this.update({ [resource]: "observed" }); }
}

export function beginExecutionReceipt(session: ReceiptSession | undefined, kind: RecordV1["kind"], item?: ReceiptBatchItem, home?: string) {
	try { return session && new ExecutionReceipt(home ?? getAgentDir(), parentScope(session), kind, item); }
	catch { return undefined; }
}
