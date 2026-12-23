import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

interface SessionClaimOwner {
	token: string;
	pid: number;
	sessionFile: string;
	createdAt: string;
}

function canonicalSessionFile(sessionFile: string): string {
	const absolute = resolve(sessionFile);
	let canonical: string;
	try {
		canonical = realpathSync.native(absolute);
	} catch {
		canonical = join(realpathSync.native(dirname(absolute)), basename(absolute));
	}
	return process.platform === "win32" ? canonical.toLowerCase() : canonical;
}

/** Atomic, cross-parent ownership for one logical child session. Claims are never reaped automatically. */
export function claimSubagentSession(sessionFile: string): () => void {
	const canonical = canonicalSessionFile(sessionFile);
	const root = join(getAgentDir(), "pi-subagents", "session-claims-v1");
	const claimDir = join(root, createHash("sha256").update(canonical).digest("hex"));
	const ownerFile = join(claimDir, "owner.json");
	const token = randomUUID();
	mkdirSync(root, { recursive: true });
	try {
		mkdirSync(claimDir);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "EEXIST") {
			throw new Error(`Session is already claimed by another parent: ${sessionFile}. Wait for confirmed process-tree settlement before resuming it.`);
		}
		throw error;
	}
	const owner: SessionClaimOwner = {
		token,
		pid: process.pid,
		sessionFile: canonical,
		createdAt: new Date().toISOString(),
	};
	try {
		writeFileSync(ownerFile, `${JSON.stringify(owner)}\n`, { flag: "wx", mode: 0o600 });
	} catch (error) {
		rmdirSync(claimDir);
		throw error;
	}
	let released = false;
	return () => {
		if (released) return;
		const current = JSON.parse(readFileSync(ownerFile, "utf8")) as SessionClaimOwner;
		if (current.token !== token || current.sessionFile !== canonical) {
			throw new Error(`Session claim ownership changed: ${sessionFile}.`);
		}
		unlinkSync(ownerFile);
		rmdirSync(claimDir);
		released = true;
	};
}
