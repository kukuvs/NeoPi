import { closeSync, lstatSync, openSync, readFileSync, realpathSync, fstatSync, constants } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";

export type LocalGitAccessMode = "standing-local" | "receipt-required";
export interface LocalGitAccessPolicy { version: 1; mode: LocalGitAccessMode }
const MAX_POLICY_BYTES = 1024;
export const LOCAL_GIT_ACCESS_PATH = resolve(process.env.PI_CODING_AGENT_DIR!, "policy", "local-git-access.json");

/** Read the installed owner policy. The optional path is intended only for isolated tests. */
export function readLocalGitAccessPolicy(path = LOCAL_GIT_ACCESS_PATH): LocalGitAccessPolicy {
	try {
		const lexical = resolve(path);
		const before = lstatSync(lexical);
		if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > MAX_POLICY_BYTES) throw new Error("invalid local Git access policy file");
		const canonical = realpathSync(lexical);
		if (canonical !== lexical) throw new Error("local Git access policy path is not canonical");
		const parent = realpathSync(dirname(lexical));
		if (parent !== dirname(lexical)) throw new Error("local Git access policy directory is not canonical");
		const fd = openSync(lexical, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
		try {
			const opened = fstatSync(fd);
			if (!opened.isFile() || opened.nlink !== 1 || opened.dev !== before.dev || opened.ino !== before.ino || opened.size > MAX_POLICY_BYTES) throw new Error("local Git access policy changed while opening");
			const text = readFileSync(fd, "utf8");
			if (Buffer.byteLength(text, "utf8") > MAX_POLICY_BYTES) throw new Error("local Git access policy is too large");
			const value: unknown = JSON.parse(text);
			if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid local Git access policy");
			const record = value as Record<string, unknown>;
			if (Object.keys(record).length !== 2 || record.version !== 1 || (record.mode !== "standing-local" && record.mode !== "receipt-required")) throw new Error("invalid local Git access policy");
			return { version: 1, mode: record.mode };
		} finally { closeSync(fd); }
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, mode: "receipt-required" };
		throw new Error("Local Git access policy is unavailable or invalid; refusing access.", { cause: error });
	}
}
