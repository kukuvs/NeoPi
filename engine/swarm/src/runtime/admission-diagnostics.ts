import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, type Stats } from "node:fs";
import { join } from "node:path";
import type { AdmissionWindowsJobProof } from "./admission-proof.ts";

export type AdmissionInspectionFailureCode =
	| "missing_record" | "missing_registry" | "malformed_json" | "id_mismatch"
	| "unsupported_explicit_version" | "invalid_fields" | "unsafe_file"
	| "changed" | "access_denied" | "invalid_registry" | "registry_resolution" | "io_error";

export interface AdmissionInspectionFailure {
	code: AdmissionInspectionFailureCode;
	osCode?: string;
	message: string;
	registryPath: string;
}

interface Lease {
	id: string;
	model: string;
	async: boolean;
	ownerPid: number;
	createdAt: string;
	writeRoot?: string;
	windowsJobProof?: AdmissionWindowsJobProof;
	originHost?: string;
}

export interface AdmissionRecoveryProbe {
	ownerIsAlive?(ownerPid: number): boolean | undefined;
	isNamedJobStopped?(proof: unknown, registry: string, originHost: string | undefined): boolean;
}

const coded: Record<AdmissionInspectionFailureCode, string> = {
	missing_record: "Reservation record is missing; absence does not prove release.",
	missing_registry: "Admission registry is missing; no release was inferred.",
	malformed_json: "Reservation JSON is malformed",
	id_mismatch: "Reservation identity does not match the requested UUID.",
	unsupported_explicit_version: "Reservation uses an unsupported explicit format version.",
	invalid_fields: "Reservation fields are invalid.",
	unsafe_file: "Reservation is not a bounded regular file (single-link regular-file policy).",
	changed: "Reservation changed during inspection; retry.",
	access_denied: "Admission inspection access was denied",
	invalid_registry: "Admission registry path is not a directory",
	registry_resolution: "Admission registry path could not be resolved",
	io_error: "Admission inspection I/O failed",
};

export function classifyAdmissionInspectionError(error: unknown): AdmissionInspectionFailure {
	return classifyFsError(error, "");
}

function failure(code: AdmissionInspectionFailureCode, registryPath: string): AdmissionInspectionFailure {
	return { code, message: `${coded[code]}.`, registryPath };
}

function safeOsCode(value: unknown): string | undefined {
	return typeof value === "string" && /^E[A-Z0-9]{1,15}$/.test(value) ? value : undefined;
}

function classifyFsError(error: unknown, registryPath: string): AdmissionInspectionFailure {
	const osCode = safeOsCode((error as NodeJS.ErrnoException)?.code);
	const code: AdmissionInspectionFailureCode = osCode === "EACCES" || osCode === "EPERM" ? "access_denied" : osCode === "ENOTDIR" ? "invalid_registry" : "io_error";
	return { code, osCode, message: `${coded[code]}${osCode ? ` (${osCode})` : ""}.`, registryPath };
}

function readBoundedRegular(path: string, initial: Stats): Buffer {
	const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
	const fd = openSync(path, flags);
	try {
		const opened = fstatSync(fd);
		if (!opened.isFile() || opened.nlink !== 1 || opened.size > 65536 || opened.dev !== initial.dev || opened.ino !== initial.ino) throw Object.assign(new Error(), { code: "JCODE_CHANGED" });
		const chunks: Buffer[] = [];
		const buffer = Buffer.alloc(8192);
		let total = 0;
		for (;;) {
			const count = readSync(fd, buffer, 0, Math.min(buffer.length, 65537 - total), null);
			if (!count) break;
			total += count;
			if (total > 65536) throw Object.assign(new Error(), { code: "JCODE_UNSAFE" });
			chunks.push(Buffer.from(buffer.subarray(0, count)));
		}
		const final = fstatSync(fd);
		if (final.dev !== opened.dev || final.ino !== opened.ino || final.size !== total || final.nlink !== 1 || final.mtimeMs !== opened.mtimeMs || final.ctimeMs !== opened.ctimeMs) throw Object.assign(new Error(), { code: "JCODE_CHANGED" });
		return Buffer.concat(chunks, total);
	} finally { closeSync(fd); }
}

function validFields(value: unknown): value is Lease {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const lease = value as Record<string, unknown>;
	return typeof lease.id === "string" && typeof lease.model === "string" &&
		typeof lease.async === "boolean" && Number.isSafeInteger(lease.ownerPid) &&
		(lease.ownerPid as number) > 0 && typeof lease.createdAt === "string" &&
		(lease.writeRoot === undefined || typeof lease.writeRoot === "string") &&
		(lease.originHost === undefined || (typeof lease.originHost === "string" && /^[a-f0-9]{64}$/.test(lease.originHost))) &&
		(lease.windowsJobProof === undefined || (typeof lease.windowsJobProof === "object" && lease.windowsJobProof !== null));
}

/** Read-only exact-record inspection. Unknown extension fields remain compatible. */
export function inspectAdmissionRecord(
	registry: string | (() => string),
	id: string,
	recovery: AdmissionRecoveryProbe,
	hasDrainProof: (proof: unknown, registry: string) => boolean,
	hasStoppedJob: (proof: unknown, registry: string, originHost: string | undefined) => boolean,
): { status?: { id: string; fingerprint: string; owner: "alive" | "dead" | "unknown"; proof: "valid" | "missing" | "invalid"; recoverable: boolean }; failure?: AdmissionInspectionFailure } {
	let registryPath: string;
	try { registryPath = typeof registry === "function" ? registry() : registry; }
	catch (error) {
		const classified = classifyFsError(error, "<configured admission registry>");
		return { failure: { ...classified, code: "registry_resolution", message: `${coded.registry_resolution}${classified.osCode ? ` (${classified.osCode})` : ""}.` } };
	}
	try {
		const rootStat = lstatSync(registryPath);
		if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) return { failure: failure("invalid_registry", registryPath) };
	} catch (error) {
		const osCode = safeOsCode((error as NodeJS.ErrnoException).code);
		const code: AdmissionInspectionFailureCode = osCode === "ENOENT" ? "missing_registry" : osCode === "EACCES" || osCode === "EPERM" ? "access_denied" : osCode === "ENOTDIR" ? "invalid_registry" : "io_error";
		return { failure: { code, osCode, message: `${coded[code]}${osCode ? ` (${osCode})` : ""}.`, registryPath } };
	}
	const path = join(registryPath, `${id}.json`);
	let stat;
	try { stat = lstatSync(path); }
	catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			try {
				const rootStat = lstatSync(registryPath);
				if (rootStat.isDirectory() && !rootStat.isSymbolicLink()) return { failure: failure("missing_record", registryPath) };
				return { failure: failure("invalid_registry", registryPath) };
			} catch (rootError) {
				return { failure: classifyFsError(rootError, registryPath) };
			}
		}
		return { failure: classifyFsError(error, registryPath) };
	}
	if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 65536) return { failure: failure("unsafe_file", registryPath) };
	let bytes: Buffer;
	try { bytes = readBoundedRegular(path, stat); }
	catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		return { failure: code === "JCODE_CHANGED" || (error as NodeJS.ErrnoException).code === "ENOENT" ? failure("changed", registryPath) : code === "JCODE_UNSAFE" ? failure("unsafe_file", registryPath) : classifyFsError(error, registryPath) };
	}
	let parsed: unknown;
	try { parsed = JSON.parse(bytes.toString("utf8")); }
	catch { return { failure: failure("malformed_json", registryPath) }; }
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { failure: failure("invalid_fields", registryPath) };
	const candidate = parsed as Record<string, unknown>;
	if (Object.hasOwn(candidate, "version") && candidate.version !== 1) return { failure: failure("unsupported_explicit_version", registryPath) };
	if (candidate.id !== id) return { failure: failure("id_mismatch", registryPath) };
	if (!validFields(parsed)) return { failure: failure("invalid_fields", registryPath) };
	let after;
	try { after = lstatSync(path); }
	catch { return { failure: failure("changed", registryPath) }; }
	if (!after.isFile() || after.isSymbolicLink() || after.nlink !== 1 || after.dev !== stat.dev || after.ino !== stat.ino || after.size !== bytes.length || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs) return { failure: failure("changed", registryPath) };
	const live = recovery.ownerIsAlive?.(parsed.ownerPid);
	const owner = live === false ? "dead" : live === true ? "alive" : "unknown";
	let valid = false;
	try { valid = hasDrainProof(parsed.windowsJobProof, registryPath) || (owner === "dead" && (recovery.isNamedJobStopped ?? hasStoppedJob)(parsed.windowsJobProof, registryPath, parsed.originHost)); }
	catch { valid = false; }
	const proof = !parsed.windowsJobProof ? "missing" : valid ? "valid" : "invalid";
	return { status: { id, fingerprint: createHash("sha256").update(bytes).digest("hex"), owner, proof, recoverable: owner === "dead" && proof === "valid" } };
}
