import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";

export interface OperationalAccessPolicy { version: 1; mode: "standing-owner" | "receipt-required" }
export type OperationalAccessPolicyProvider = () => OperationalAccessPolicy;
export const OPERATIONAL_ACCESS_PATH = resolve(process.env.PI_CODING_AGENT_DIR!, "policy", "operational-access.json");
export const receiptRequiredAccess: OperationalAccessPolicyProvider = () => ({ version: 1, mode: "receipt-required" });
const MAX_POLICY_BYTES = 1024;

/** Fixed owner-controlled policy, never selected from a tool argument or child environment. */
export function readOperationalAccessPolicy(path = OPERATIONAL_ACCESS_PATH): OperationalAccessPolicy {
	try {
		const lexical = resolve(path);
		const before = lstatSync(lexical);
		if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > MAX_POLICY_BYTES) throw new Error("invalid operational access policy file");
		if (realpathSync(lexical) !== lexical || realpathSync(dirname(lexical)) !== dirname(lexical)) throw new Error("operational access policy path is not canonical");
		const fd = openSync(lexical, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
		try {
			const opened = fstatSync(fd);
			if (!opened.isFile() || opened.nlink !== 1 || opened.dev !== before.dev || opened.ino !== before.ino || opened.size > MAX_POLICY_BYTES) throw new Error("operational access policy changed while opening");
			const text = readFileSync(fd, "utf8");
			if (Buffer.byteLength(text, "utf8") > MAX_POLICY_BYTES) throw new Error("operational access policy is too large");
			const value: unknown = JSON.parse(text);
			if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid operational access policy");
			const record = value as Record<string, unknown>;
			if (Object.keys(record).length !== 2 || record.version !== 1 || (record.mode !== "standing-owner" && record.mode !== "receipt-required")) throw new Error("invalid operational access policy");
			return { version: 1, mode: record.mode };
		} finally { closeSync(fd); }
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return receiptRequiredAccess();
		throw new Error("Operational access policy is unavailable or invalid; refusing access.", { cause: error });
	}
}
