import { PI_MODEL_PINS } from "../capabilities/contracts.ts";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, readdirSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { getAgentDir, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { canReclaimDeadOwner, processIsAlive } from "./admission-processes.ts";
import { hasAdmissionWindowsJobDrainProof, type AdmissionWindowsJobProof } from "./admission-proof.ts";
import { classifyAdmissionInspectionError, inspectAdmissionRecord, type AdmissionInspectionFailure } from "./admission-diagnostics.ts";
import { AdmissionRefusedError, type AdmissionCapacity } from "./admission-refusal.ts";
import { observeWindowsBootCandidate } from "./windows-boot-observation.ts";
import { requireLocalWindowsRegistry } from "./windows-local-volume.ts";
import { hasStoppedNamedWindowsJob } from "./windows-job-recovery.ts";

export const LOCAL_EXECUTION_LIMITS = Object.freeze({ total: 20, async: 20, sync: 2 });

export const LOCAL_MODEL_LIMITS: Readonly<Record<string, number>> = Object.freeze(
 Object.fromEntries(Object.values(PI_MODEL_PINS).map(({model}) => [model,LOCAL_EXECUTION_LIMITS.total])),
);

function normalizeModel(model: string): string {
	return model.replace(/:(off|minimal|low|medium|high|xhigh|max)$/, "");
}

export interface AdmissionRecovery {
	/** Must prove both owner death and absence of surviving detached workers. */
	canReclaimDeadOwner(ownerPid: number): boolean;
	ownerIsAlive?(ownerPid: number): boolean | undefined;
	isNamedJobStopped?(proof: unknown, registry: string, originHost: string | undefined): boolean;
}

export class AdmissionRecoveryError extends Error {
	readonly code?: AdmissionInspectionFailure["code"];
	readonly registryPath?: string;
	readonly osCode?: string;
	constructor(message: string, diagnostic?: AdmissionInspectionFailure) {
		super(message);
		this.name = "AdmissionRecoveryError";
		this.code = diagnostic?.code;
		this.registryPath = diagnostic?.registryPath;
		this.osCode = diagnostic?.osCode;
	}
}

export type AdmissionRelease = (() => void) & {
	readonly reservationId?: string;
	setWindowsJobProof?(proof: AdmissionWindowsJobProof | undefined): void;
};

/** Per-parent reservations are synchronous, before any asynchronous launch work. */
export class LocalAdmission {
	private counts = { total: 0, async: 0, sync: 0 };
	private models = new Map<string, number>();
	private readonly scope: AdmissionCapacity["scope"];
	constructor(scope: AdmissionCapacity["scope"] = "parent") { this.scope = scope; }

	private refuseCapacity(resource: AdmissionCapacity["resource"], active: number, limit: number, model?: string): never {
		const capacity: AdmissionCapacity = { scope: this.scope, resource, active, limit, ...(model ? { model } : {}) };
		throw new AdmissionRefusedError(
			`${this.scope === "shared" ? "Shared" : "Local"} ${resource} capacity reached${model ? ` for ${model}` : ""} (${active}/${limit} active reservations). ` +
			(this.scope === "shared" ? "This quota is shared across Pi parent sessions using the same agent directory. " : "") +
			"No child was started for this request. Wait for capacity before retrying only unlaunched work. " +
			"Already launched siblings remain valid. Do not stop them merely to free a slot, delete leases, or switch models to bypass the quota.",
			"capacity", undefined, capacity,
		);
	}

	acquire(modelRef: string | undefined, async: boolean): () => void {
		const model = modelRef === undefined ? undefined : normalizeModel(modelRef);
		const cap = model && Object.hasOwn(LOCAL_MODEL_LIMITS, model) ? LOCAL_MODEL_LIMITS[model] : undefined;
		if (!model || cap === undefined) throw new AdmissionRefusedError("Local policy requires an approved pinned model.", "model_policy");
		const mode = async ? "async" : "sync";
		const modelCount = this.models.get(model) ?? 0;
		if (this.counts.total >= LOCAL_EXECUTION_LIMITS.total) this.refuseCapacity("total", this.counts.total, LOCAL_EXECUTION_LIMITS.total);
		if (this.counts[mode] >= LOCAL_EXECUTION_LIMITS[mode]) this.refuseCapacity(mode, this.counts[mode], LOCAL_EXECUTION_LIMITS[mode]);
		if (modelCount >= cap) this.refuseCapacity("model", modelCount, cap, model);
		this.counts.total++;
		this.counts[mode]++;
		this.models.set(model, modelCount + 1);
		let released = false;
		return () => {
			if (released) return;
			released = true;
			this.counts.total--;
			this.counts[mode]--;
			const remaining = (this.models.get(model) ?? 1) - 1;
			if (remaining === 0) this.models.delete(model);
			else this.models.set(model, remaining);
		};
	}

	snapshot() {
		return { ...this.counts, models: Object.fromEntries(this.models) };
	}
}

interface AdmissionLease {
	version?: 1;
	id: string;
	model: string;
	async: boolean;
	ownerPid: number;
	createdAt: string;
	writeRoot?: string;
	windowsJobProof?: AdmissionWindowsJobProof;
	originHost?: string;
}

export interface SharedAdmissionSnapshot {
	total: number;
	async: number;
	sync: number;
	models: Record<string, number>;
	observedAt: string;
	consistency: "best-effort";
	leases: Array<{
		model: string;
		mode: "async" | "sync";
		owner: "current parent" | "another parent";
		createdAt: string;
		directWriter: boolean;
	}>;
}

function readAdmissionLease(root: string, name: string): AdmissionLease {
	if (!/^[a-f0-9-]{36}\.json$/.test(name)) throw new Error(`Invalid admission registry entry: ${name}.`);
	const value = JSON.parse(readFileSync(join(root, name), "utf8")) as AdmissionLease;
	if (
		(Object.hasOwn(value ?? {}, "version") && value.version !== 1) ||
		value?.id !== name.slice(0, -5) ||
		typeof value.model !== "string" ||
		typeof value.async !== "boolean" ||
		!Number.isSafeInteger(value.ownerPid) ||
		value.ownerPid <= 0 ||
		typeof value.createdAt !== "string" ||
		(value.writeRoot !== undefined && typeof value.writeRoot !== "string") ||
		(value.originHost !== undefined && (typeof value.originHost !== "string" || !/^[a-f0-9]{64}$/.test(value.originHost)))
	) {
		throw new Error(`Invalid admission lease: ${name}.`);
	}
	return value;
}

function readAdmissionNames(root: string): string[] {
	try {
		return readdirSync(root).sort();
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}
}

function validateAdmissionLeaseForSnapshot(lease: AdmissionLease): void {
	const timestamp = new Date(lease.createdAt);
	if (!Object.hasOwn(LOCAL_MODEL_LIMITS, normalizeModel(lease.model)) || Number.isNaN(timestamp.valueOf()) || timestamp.toISOString() !== lease.createdAt) {
		throw new Error("Shared admission snapshot unavailable: registry content is invalid.");
	}
}

export function canonicalizeWriteRoot(path: string): string {
	const canonical = realpathSync.native(resolve(path));
	if (!statSync(canonical).isDirectory()) throw new Error(`Direct writer root is not a directory: ${path}`);
	return process.platform === "win32" ? canonical.toLowerCase() : canonical;
}

function isOutsideRoot(path: string): boolean {
	return path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path);
}

function rootsOverlap(left: string, right: string): boolean {
	const fromLeft = relative(left, right);
	const fromRight = relative(right, left);
	return fromLeft === "" || !isOutsideRoot(fromLeft) || !isOutsideRoot(fromRight);
}

type BootTarget = { id: string; fingerprint: string };
type BootRecoveryIntent = { version: number; intentId: string; host: string; profile: string; beforeUptimeMs: number; targets: BootTarget[]; originWitness?: { version: number; host: string; profile: string; targets: BootTarget[] } };
const exactUuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const digest = /^[a-f0-9]{64}$/;
function validBootObservation(value: ReturnType<typeof observeWindowsBootCandidate>): ReturnType<typeof observeWindowsBootCandidate> {
	if (!value || !digest.test(value.hostDigest) || !Number.isSafeInteger(value.uptimeMs) || value.uptimeMs < 0) throw new AdmissionRecoveryError("Native uptime observation unavailable.");
	return value;
}
function canonicalBootProfile(path: string): string {
	return createHash("sha256").update(path).digest("hex");
}
function bootRecoveryDir(root: string): string {
	const dir = join(dirname(root), "boot-recovery-v1");
	mkdirSync(dir, { recursive: true });
	const stat = lstatSync(dir);
	if (!stat.isDirectory() || stat.isSymbolicLink()) throw new AdmissionRecoveryError("Boot recovery storage is unavailable.");
	return dir;
}
function readBoundedRegular(path: string): Buffer {
	const stat = lstatSync(path);
	if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 65536) throw new AdmissionRecoveryError("Boot recovery file is not a bounded regular file.");
	return readFileSync(path);
}
function atomicCreate(path: string, data: Buffer): void {
	const temp = `${path}.${randomUUID()}.tmp`;
	const fd = openSync(temp, "wx", 0o600);
	try { writeFileSync(fd, data); fsyncSync(fd); } finally { closeSync(fd); }
	try { linkSync(temp, path); } finally { unlinkSync(temp); }
}
function validateBootIntent(value: BootRecoveryIntent, id: string): void {
	if (!value || ![1, 2].includes(value.version) || value.intentId !== id || !digest.test(value.host) || !digest.test(value.profile) || !Number.isSafeInteger(value.beforeUptimeMs) || value.beforeUptimeMs < 0 || !Array.isArray(value.targets) || value.targets.length < 1 || value.targets.length > 16 || value.targets.some(x => !x || !exactUuid.test(x.id) || !digest.test(x.fingerprint)) || new Set(value.targets.map(x => x.id)).size !== value.targets.length) throw new AdmissionRecoveryError("Invalid boot recovery intent.");
	const w = value.originWitness;
	if (value.version === 1 ? w !== undefined : !w || Object.keys(w).sort().join(",") !== "host,profile,targets,version" || w.version !== 1 || w.host !== value.host || w.profile !== value.profile || !Array.isArray(w.targets) || w.targets.length < 1 || w.targets.length > value.targets.length || w.targets.some(x => !x || Object.keys(x).sort().join(",") !== "fingerprint,id" || !exactUuid.test(x.id) || !digest.test(x.fingerprint) || !value.targets.some(t => t.id === x.id && t.fingerprint === x.fingerprint)) || new Set(w.targets.map(x => x.id)).size !== w.targets.length) throw new AdmissionRecoveryError("Invalid origin witness.");
}

/** Shared by parent Pi processes using the same agent configuration directory. */
export class SharedAdmission {
	private readonly directory: () => string;
	private readonly recovery: AdmissionRecovery;
	private readonly bootObservation: typeof observeWindowsBootCandidate;
	private readonly localRegistry: (path: string) => string;
	private readonly canObserveOrigin: boolean;
	private cachedOriginHost?: string;

	constructor(directory: () => string, recovery: AdmissionRecovery = { canReclaimDeadOwner, ownerIsAlive: processIsAlive }, bootObservation: typeof observeWindowsBootCandidate = observeWindowsBootCandidate, localRegistry: (path: string) => string = requireLocalWindowsRegistry) {
		this.directory = directory;
		this.recovery = recovery;
		this.bootObservation = bootObservation;
		this.localRegistry = localRegistry;
		this.canObserveOrigin = process.platform === "win32" || bootObservation !== observeWindowsBootCandidate;
	}

	private locked<T>(root: string, action: () => T): T {
		mkdirSync(root, { recursive: true });
		const lock = join(root, ".lock");
		try {
			mkdirSync(lock);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "EEXIST") {
				throw new Error(`Admission registry is busy or has an unrecovered lock: ${lock}. Retry only after the owner exits.`);
			}
			throw error;
		}
		const owner = join(lock, "owner.json");
		try {
			writeFileSync(owner, JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }), { flag: "wx" });
			return action();
		} finally {
			try { unlinkSync(owner); } finally { rmdirSync(lock); }
		}
	}

	/** Native TUI only: ask about historical origin, never process termination. */
	async prepareBootRecoveryWithLocalWitness(targets: BootTarget[], ctx: ExtensionCommandContext): Promise<{ intentId: string; fingerprint: string }> {
		if (ctx.mode !== "tui" || !ctx.hasUI) throw new AdmissionRecoveryError("Historical origin confirmation requires the owner's actual Pi TUI; RPC and headless clients are unsupported.");
		const root = resolve(this.directory());
		const local = this.localRegistry(root);
		const profile = canonicalBootProfile(local);
		const boot = validBootObservation(this.bootObservation());
		const unbound = this.locked(root, () => {
			if (this.localRegistry(root) !== local || validBootObservation(this.bootObservation()).hostDigest !== boot.hostDigest) throw new AdmissionRecoveryError("Host or profile changed.");
			if (!Array.isArray(targets) || targets.length < 1 || targets.length > 16 || new Set(targets.map(x => x.id)).size !== targets.length) throw new AdmissionRecoveryError("Expected one to sixteen distinct targets.");
			return targets.filter(target => {
				if (this.inspectRecovery(target.id).fingerprint !== target.fingerprint) throw new AdmissionRecoveryError("Reservation changed since inspection; inspect again.");
				const lease = readAdmissionLease(root, `${target.id}.json`);
				if (lease.originHost && lease.originHost !== boot.hostDigest) throw new AdmissionRecoveryError("Reservation origin belongs to another host; boot recovery refused.");
				return !lease.originHost;
			});
		});
		if (!unbound.length) throw new AdmissionRecoveryError("No unbound targets; use normal prepare-boot.");
		for (const target of unbound) {
			let localConfirmation: object | undefined;
			const confirmed = await ctx.ui.custom<boolean>((tui, _theme, keys, done) => {
				let typed = "";
				return {
					render(width: number) {
						return ["Historical origin witness (not proof that processes stopped)", `Reservation: ${target.id}`, `Fingerprint: ${target.fingerprint}`, "Do you KNOW this original launch occurred on THIS computer, not another host sharing the profile?", "File location or lack of transfer is NOT proof. If unknown, cancel.", "Type LOCAL then Enter only if you know; Escape cancels.", `> ${typed}`].flatMap(line => wrapTextWithAnsi(line, width));
					},
					handleInput(data: string) {
						if (keys.matches(data, "tui.select.cancel")) { done(false); return; }
						if (keys.matches(data, "tui.select.confirm")) {
							if (typed === "LOCAL") { localConfirmation = {}; done(true); } else done(false);
							return;
						}
						if (/^[A-Z]+$/.test(data) && typed.length + data.length <= 5) typed += data;
						tui.requestRender();
					}, invalidate() {},
				};
			}, { blocked: { kind: "question", message: "Confirm historical local origin" } });
			if (confirmed !== true || !localConfirmation) throw new AdmissionRecoveryError("Historical origin not confirmed; no intent created.");
		}
		return this.prepareBootRecoveryInternal(targets, { host: boot.hostDigest, profile, targets: unbound });
	}

	/** Store an exact pre-reset witness. This does not release a reservation. */
	prepareBootRecovery(targets: BootTarget[]): { intentId: string; fingerprint: string } {
		return this.prepareBootRecoveryInternal(targets);
	}

	private prepareBootRecoveryInternal(targets: BootTarget[], witness?: { host: string; profile: string; targets: BootTarget[] }): { intentId: string; fingerprint: string } {
		if (!Array.isArray(targets) || targets.length < 1 || targets.length > 16 || new Set(targets.map(x => x.id)).size !== targets.length || targets.some(x => !x || !/^[a-f0-9]{64}$/.test(x.fingerprint))) throw new AdmissionRecoveryError("Expected one to sixteen distinct exact reservation fingerprints.");
		try {
			const root = resolve(this.directory());
			const local = this.localRegistry(root);
			return this.locked(root, () => {
				if (this.localRegistry(root) !== local) throw new AdmissionRecoveryError("Registry location changed; recovery refused.");
				const profile = canonicalBootProfile(local);
				const boot = validBootObservation(this.bootObservation());
				if (witness && (witness.host !== boot.hostDigest || witness.profile !== profile)) throw new AdmissionRecoveryError("Host or profile changed after confirmation.");
				const unbound: BootTarget[] = [];
				for (const target of targets) {
					if (this.inspectRecovery(target.id).fingerprint !== target.fingerprint) throw new AdmissionRecoveryError("Reservation changed since inspection; inspect again.");
					const lease = readAdmissionLease(root, `${target.id}.json`);
					if (lease.originHost && lease.originHost !== boot.hostDigest) throw new AdmissionRecoveryError("Reservation origin is unbound or belongs to another host; boot recovery refused.");
					if (!lease.originHost) unbound.push(target);
				}
				if (JSON.stringify(unbound) !== JSON.stringify(witness?.targets ?? [])) throw new AdmissionRecoveryError("Reservation origin is unbound or belongs to another host; boot recovery refused.");
				const intentId = randomUUID();
				const intent = { version: witness ? 2 : 1, intentId, host: boot.hostDigest, profile, beforeUptimeMs: boot.uptimeMs, targets, ...(witness ? { originWitness: { version: 1, ...witness } } : {}) };
				const data = Buffer.from(JSON.stringify(intent));
				const dir = bootRecoveryDir(root);
				atomicCreate(join(dir, `${intentId}.json`), data);
				return { intentId, fingerprint: createHash("sha256").update(data).digest("hex") };
			});
		} catch (error) {
			if (error instanceof AdmissionRecoveryError) throw error;
			throw new AdmissionRecoveryError("Boot recovery preparation unavailable; no reservation was removed.");
		}
	}

	/** Strictly lower documented uptime is the only transition signal; no PID or GUID inference. */
	recoverAfterBoot(intentId: string, fingerprint: string): void {
		if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(intentId) || !/^[a-f0-9]{64}$/.test(fingerprint)) throw new AdmissionRecoveryError("Expected exact intent UUID and fingerprint.");
		try {
			const root = resolve(this.directory());
			const local = this.localRegistry(root);
			this.locked(root, () => {
				if (this.localRegistry(root) !== local) throw new AdmissionRecoveryError("Registry location changed; recovery refused.");
				const dir = bootRecoveryDir(root);
				const bytes = readBoundedRegular(join(dir, `${intentId}.json`));
				if (createHash("sha256").update(bytes).digest("hex") !== fingerprint) throw new AdmissionRecoveryError("Intent fingerprint changed.");
				const intent = JSON.parse(bytes.toString("utf8")) as BootRecoveryIntent;
				validateBootIntent(intent, intentId);
				const boot = validBootObservation(this.bootObservation());
				if (intent.host !== boot.hostDigest || intent.profile !== canonicalBootProfile(local)) throw new AdmissionRecoveryError("Intent host or profile does not match.");
				if (boot.uptimeMs >= intent.beforeUptimeMs) throw new AdmissionRecoveryError("No provable uptime reset; recovery refused.");
				const records: Array<{ id: string; bytes: string }> = [];
				const unbound: BootTarget[] = [];
				for (const target of intent.targets) {
					if (this.inspectRecovery(target.id).fingerprint !== target.fingerprint) throw new AdmissionRecoveryError("Reservation changed since preparation; recovery refused.");
					const lease = readAdmissionLease(root, `${target.id}.json`);
					if (lease.originHost && lease.originHost !== boot.hostDigest) throw new AdmissionRecoveryError("Reservation origin is unbound or belongs to another host; boot recovery refused.");
					if (!lease.originHost) unbound.push(target);
					records.push({ id: target.id, bytes: readBoundedRegular(join(root, `${target.id}.json`)).toString("base64") });
				}
				if (JSON.stringify(unbound) !== JSON.stringify(intent.originWitness?.targets ?? [])) throw new AdmissionRecoveryError("Origin witness does not cover exact unbound records.");
				// The exclusive, flushed audit exists before any selected record is removed.
				atomicCreate(join(dir, `${intentId}.audit.json`), Buffer.from(JSON.stringify({ version: 1, producer: "uptime-reset-v1", intentFingerprint: fingerprint, beforeUptimeMs: intent.beforeUptimeMs, afterUptimeMs: boot.uptimeMs, records })));
				for (const target of intent.targets) unlinkSync(join(root, `${target.id}.json`));
			});
		} catch (error) {
			if (error instanceof AdmissionRecoveryError) throw error;
			throw new AdmissionRecoveryError("Boot recovery unavailable or already attempted; records may require inspection.");
		}
	}

	/** Exact-record inspection never takes the registry lock or writes anything. */
	inspectRecovery(id: string): { id: string; fingerprint: string; owner: "alive" | "dead" | "unknown"; proof: "valid" | "missing" | "invalid"; recoverable: boolean } {
		if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id)) throw new AdmissionRecoveryError("Expected an exact lowercase reservation UUID.");
		try {
			const inspection = inspectAdmissionRecord(() => resolve(this.directory()), id, this.recovery, hasAdmissionWindowsJobDrainProof, hasStoppedNamedWindowsJob);
			if (inspection.status) return inspection.status;
			const diagnostic = inspection.failure;
			throw new AdmissionRecoveryError(diagnostic?.message ?? "Reservation inspection unavailable.", diagnostic);
		} catch (error) {
			if (error instanceof AdmissionRecoveryError) throw error;
			const classified = classifyAdmissionInspectionError(error);
			throw new AdmissionRecoveryError(classified.message, classified);
		}
	}

	/** Recheck exact generation and proof under the same lock used by acquisition. */
	recoverExact(id: string, fingerprint: string): void {
		if (!/^[a-f0-9]{64}$/.test(fingerprint)) throw new AdmissionRecoveryError("Expected the exact inspection fingerprint.");
		if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id)) throw new AdmissionRecoveryError("Expected an exact lowercase reservation UUID.");
		try {
			const root = resolve(this.directory());
			this.locked(root, () => {
				const status = this.inspectRecovery(id);
				if (status.fingerprint !== fingerprint) throw new AdmissionRecoveryError("Reservation generation changed since inspection; inspect again.");
				if (!status.recoverable) throw new AdmissionRecoveryError(`Recovery refused: owner ${status.owner}; proof ${status.proof}.`);
				unlinkSync(join(root, `${id}.json`));
			});
		} catch (error) {
			if (error instanceof AdmissionRecoveryError) throw error;
			throw new AdmissionRecoveryError("Recovery unavailable; registry may be busy or inaccessible.");
		}
	}

	snapshot(): SharedAdmissionSnapshot {
		const root = resolve(this.directory());
		const before = readAdmissionNames(root);
		if (before.includes(".lock")) {
			throw new Error("Shared admission snapshot unavailable: registry activity is in progress.");
		}

		let leases: AdmissionLease[];
		try {
			leases = before.map((name) => readAdmissionLease(root, name));
			for (const lease of leases) validateAdmissionLeaseForSnapshot(lease);
		} catch {
			throw new Error("Shared admission snapshot unavailable: registry content is invalid or changed during observation.");
		}
		const after = readAdmissionNames(root);
		if (after.includes(".lock") || before.length !== after.length || before.some((name, index) => name !== after[index])) {
			throw new Error("Shared admission snapshot unavailable: registry changed during observation.");
		}
		leases.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
		const models: Record<string, number> = {};
		let async = 0;
		for (const lease of leases) {
			const model = normalizeModel(lease.model);
			models[model] = (models[model] ?? 0) + 1;
			if (lease.async) async++;
		}
		return {
			total: leases.length,
			async,
			sync: leases.length - async,
			models,
			observedAt: new Date().toISOString(),
			consistency: "best-effort",
			leases: leases.map((lease) => ({
				model: normalizeModel(lease.model),
				mode: lease.async ? "async" : "sync",
				owner: lease.ownerPid === process.pid ? "current parent" : "another parent",
				createdAt: lease.createdAt,
				directWriter: lease.writeRoot !== undefined,
			})),
		};
	}

	acquire(model: string | undefined, async: boolean, directWriteRoot?: string): AdmissionRelease {
		const root = resolve(this.directory());
		const writeRoot = directWriteRoot === undefined ? undefined : canonicalizeWriteRoot(directWriteRoot);
		const id = randomUUID();
		let originHost = this.cachedOriginHost;
		if (!originHost && this.canObserveOrigin) {
			try { originHost = validBootObservation(this.bootObservation()).hostDigest; this.cachedOriginHost = originHost; } catch { /* unbound leases never qualify for boot recovery */ }
		}
		const path = resolve(root, `${id}.json`);
		this.locked(root, () => {
			const admission = new LocalAdmission("shared");
			const reclaimableOwners = new Map<number, boolean>();
			for (const name of readdirSync(root)) {
				if (name === ".lock") continue;
				const value = readAdmissionLease(root, name);
				// A generation-bound Job ACK proves non-Pi descendants stopped too.
				// Require owner death: a live parent may still be entering timeout restart.
				if (value.windowsJobProof && this.recovery.ownerIsAlive?.(value.ownerPid) === false &&
					(hasAdmissionWindowsJobDrainProof(value.windowsJobProof, root) ||
					(this.recovery.isNamedJobStopped ?? hasStoppedNamedWindowsJob)(value.windowsJobProof, root, value.originHost))) {
					unlinkSync(join(root, name));
					continue;
				}
				if (value.writeRoot !== undefined) {
					// A global census can never authorize freeing a direct writer.
					// Avoid querying every process for a record we must retain anyway.
					if (writeRoot && rootsOverlap(writeRoot, value.writeRoot)) {
						const alive = this.recovery.ownerIsAlive?.(value.ownerPid);
						const ownerState = alive === false ? "dead" : alive === true ? "alive" : "unknown";
						const proofStatus = value.windowsJobProof ? "unverified" : "missing";
						throw new AdmissionRefusedError(
							`Direct writer root ${writeRoot} overlaps retained writer reservation root ${value.writeRoot}. ` +
							`Conflicting reservation ${value.id}; owner PID ${value.ownerPid} is ${ownerState}; worker process state unverified; shutdown proof ${proofStatus}. ` +
							"This invocation was refused before spawn. Inspect the retained reservation and obtain verified process-tree shutdown proof before recovery. " +
							`Use /admission-recovery inspect ${value.id}. This reservation UUID is not a child id; subagent_kill cannot release it. ` +
							"Do not retry the launch or increase capacity to clear this conflict. If the owner is dead and the exact drain ACK is unavailable, use prepared boot recovery after an owner-controlled Windows restart, not lease deletion.",
							"writer_conflict", { leaseId: value.id, ownerPid: value.ownerPid, ownerState, createdAt: value.createdAt, proofStatus },
						);
					}
					admission.acquire(value.model, value.async);
					continue;
				}
				let reclaimable = reclaimableOwners.get(value.ownerPid);
				if (reclaimable === undefined) {
					// Parent death alone is not proof: detached children can outlive it.
					reclaimable = this.recovery.canReclaimDeadOwner(value.ownerPid);
					reclaimableOwners.set(value.ownerPid, reclaimable);
				}
				if (reclaimable) {
					// A non-Pi tool may survive its runtime and still write directly.
					// Direct writers require explicit owned-process-tree stop proof.
					unlinkSync(join(root, name));
					continue;
				}
				// Uncertain ownership remains charged against all capacity limits.
				admission.acquire(value.model, value.async);
			}
			admission.acquire(model, async);
			const lease: AdmissionLease = {
				id,
				model: normalizeModel(model!),
				async,
				ownerPid: process.pid,
				createdAt: new Date().toISOString(),
				...(originHost ? { originHost } : {}),
				...(writeRoot ? { writeRoot } : {}),
			};
			writeFileSync(path, `${JSON.stringify(lease)}\n`, { flag: "wx", mode: 0o600 });
		});
		let released = false;
		const release: AdmissionRelease = Object.assign(() => {
			if (released) return;
			this.locked(root, () => {
				const lease = readAdmissionLease(root, `${id}.json`);
				if (lease.id !== id || lease.ownerPid !== process.pid) throw new Error("Admission lease ownership changed.");
				unlinkSync(path);
			});
			released = true;
		}, { reservationId: id });
		release.setWindowsJobProof = (proof) => {
			if (released) throw new Error("Cannot bind a released admission lease.");
			this.locked(root, () => {
				const lease = readAdmissionLease(root, `${id}.json`);
				if (lease.ownerPid !== process.pid) throw new Error("Admission lease ownership changed.");
				if (proof) lease.windowsJobProof = proof;
				else delete lease.windowsJobProof;
				writeFileSync(path, `${JSON.stringify(lease)}\n`, { mode: 0o600 });
			});
		};
		return release;
	}
}

const retainedSessionAdmissions = new Map<string, AdmissionRelease>();

export function combineAdmissionRelease(
	admission: AdmissionRelease,
	claim: () => void,
	observe?: (resource: "admission" | "sessionClaim") => void,
): AdmissionRelease {
	const report = (resource: "admission" | "sessionClaim") => {
		try { observe?.(resource); } catch { /* telemetry cannot prevent resource cleanup */ }
	};
	let released = false;
	const release: AdmissionRelease = Object.assign(() => {
		if (released) return;
		admission();
		report("admission");
		claim();
		report("sessionClaim");
		released = true;
	}, { reservationId: admission.reservationId });
	release.setWindowsJobProof = admission.setWindowsJobProof;
	return release;
}

export function retainSessionAdmission(sessionFile: string, release: AdmissionRelease): void {
	retainedSessionAdmissions.set(resolve(sessionFile), release);
}

export function getRetainedSessionAdmission(sessionFile: string): AdmissionRelease | undefined {
	return retainedSessionAdmissions.get(resolve(sessionFile));
}

export function releaseRetainedSessionAdmission(sessionFile: string, release: () => void): void {
	const key = resolve(sessionFile);
	release();
	if (retainedSessionAdmissions.get(key) === release) retainedSessionAdmissions.delete(key);
}

/** Best-effort binding after spawn must never prevent installing the child's watcher. */
export function bindAdmissionWindowsJob(release: AdmissionRelease, running: {
	windowsJobProofFile?: string; windowsJobProofToken?: string; childProcess?: { pid?: number };
	windowsJobRecoveryVersion?: 2; windowsJobName?: string;
}): boolean {
	if (!release.setWindowsJobProof || !running.windowsJobProofFile || !running.windowsJobProofToken || !running.childProcess?.pid) return false;
	try {
		release.setWindowsJobProof({ proofFile: running.windowsJobProofFile, proofToken: running.windowsJobProofToken, helperPid: running.childProcess.pid,
			...(running.windowsJobRecoveryVersion === 2 ? { recoveryVersion: 2, jobName: running.windowsJobName } : {}) });
		return true;
	} catch {
		// No proof binding means no new recovery authority. Normal watcher release remains available.
		return false;
	}
}

export const localAdmission = new SharedAdmission(() => join(getAgentDir(), "pi-subagents", "admission-v1"));
