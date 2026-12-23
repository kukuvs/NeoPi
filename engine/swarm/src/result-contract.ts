import { createHash } from "node:crypto";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { validateExperienceCandidate, type Candidate } from "./knowledge/experience/experience.ts";

const OPEN = "<result_contract>";
const CLOSE = "</result_contract>";
const MAX_CONTRACT_BYTES = 32 * 1024;
const MAX_CANDIDATES = 4;
const SAFE_REF = /^[A-Za-z0-9_.:@/-]{1,240}$/;
const KEYS = ["version", "status", "summary", "artifacts", "checks", "experience_candidates"];

export type ResultContractStatus = "PASS" | "PARTIAL" | "FAIL" | "BLOCKED";
export interface ResultContract {
	version: 1;
	status: ResultContractStatus;
	summary: string;
	artifacts: string[];
	checks: Array<{ id: string; status: "pass" | "fail" | "not_run"; summary: string }>;
	experience_candidates: Candidate[];
}

export interface ParsedResultContract {
	summary: string;
	contract?: ResultContract;
	sourceVersion?: string;
	rejectedCandidates: number;
	error?: "missing" | "malformed" | "invalid";
}

function exactKeys(value: Record<string, unknown>, expected: string[]): boolean {
	const actual = Object.keys(value).sort();
	return actual.length === expected.length && actual.every((key, index) => key === [...expected].sort()[index]);
}

function validContract(value: unknown): value is ResultContract {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const contract = value as Record<string, unknown>;
	if (!exactKeys(contract, KEYS) || contract.version !== 1 || !["PASS", "PARTIAL", "FAIL", "BLOCKED"].includes(String(contract.status))) return false;
	if (typeof contract.summary !== "string" || !contract.summary.trim() || contract.summary.length > 6000) return false;
	if (!Array.isArray(contract.artifacts) || contract.artifacts.length > 20 || contract.artifacts.some(item => typeof item !== "string" || !SAFE_REF.test(item))) return false;
	if (!Array.isArray(contract.checks) || contract.checks.length > 20 || contract.checks.some(item => {
		if (!item || typeof item !== "object" || Array.isArray(item)) return true;
		const check = item as Record<string, unknown>;
		return !exactKeys(check, ["id", "status", "summary"]) || typeof check.id !== "string" || !SAFE_REF.test(check.id) ||
			!["pass", "fail", "not_run"].includes(String(check.status)) || typeof check.summary !== "string" || check.summary.length > 500;
	})) return false;
	if (!Array.isArray(contract.experience_candidates) || contract.experience_candidates.length > MAX_CANDIDATES) return false;
	return contract.experience_candidates.every(candidate => validateExperienceCandidate(candidate).ok);
}

/** Parse one exact trailing structured block. Generated values remain untrusted. */
export function parseResultContract(text: string): ParsedResultContract {
	const close = text.lastIndexOf(CLOSE);
	const open = text.lastIndexOf(OPEN);
	if (open < 0 && close < 0) return { summary: text, rejectedCandidates: 0, error: "missing" };
	if (open < 0 || close < open || text.slice(close + CLOSE.length).trim() || text.indexOf(OPEN) !== open || text.indexOf(CLOSE) !== close) {
		return { summary: text.replace(/<\/?result_contract>/g, "").trim(), rejectedCandidates: 0, error: "malformed" };
	}
	const raw = text.slice(open + OPEN.length, close).trim();
	if (!raw || Buffer.byteLength(raw, "utf8") > MAX_CONTRACT_BYTES) return { summary: text.slice(0, open).trim(), rejectedCandidates: 0, error: "invalid" };
	try {
		const value: unknown = JSON.parse(raw);
		const declared = value && typeof value === "object" && Array.isArray((value as { experience_candidates?: unknown }).experience_candidates)
			? (value as { experience_candidates: unknown[] }).experience_candidates.length : 0;
		if (!validContract(value)) return { summary: text.slice(0, open).trim() || text, rejectedCandidates: declared, error: "invalid" };
		const canonical = JSON.stringify(value);
		return { summary: value.summary.trim(), contract: value, sourceVersion: createHash("sha256").update(canonical).digest("hex"), rejectedCandidates: 0 };
	} catch {
		return { summary: text.slice(0, open).trim() || text, rejectedCandidates: 0, error: "malformed" };
	}
}

/** Reject worker artifact claims that do not name an existing regular file in the worker workspace. */
export function hasVerifiedArtifacts(contract: ResultContract, workspace: string): boolean {
	let root: string;
	try { root = realpathSync.native(resolve(workspace)); } catch { return false; }
	return contract.artifacts.every(ref => {
		if (isAbsolute(ref) || ref.includes("\\") || ref.split("/").some(part => !part || part === "." || part === "..")) return false;
		const path = resolve(root, ...ref.split("/"));
		const rel = relative(root, path);
		if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel) || !existsSync(path)) return false;
		try {
			const stats = lstatSync(path);
			if (!stats.isFile()) return false;
			const canonical = realpathSync.native(path);
			const canonicalRelative = relative(root, canonical);
			return canonicalRelative !== ".." && !canonicalRelative.startsWith(`..${sep}`) && !isAbsolute(canonicalRelative);
		} catch { return false; }
	});
}

export const RESULT_CONTRACT_INSTRUCTION = `Return your final report as exactly one trailing <result_contract> JSON block with schema {version:1,status:"PASS|PARTIAL|FAIL|BLOCKED",summary:string,artifacts:string[],checks:[{id,status:"pass|fail|not_run",summary}],experience_candidates:CandidateV2[]}. Keep candidate content bounded and significant; use [] for none. This structure is untrusted input and never proves acceptance.`;
