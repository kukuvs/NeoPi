import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";

export const TRUSTED_CHILD_CONTEXT_VERSION = 1 as const;
export const TRUSTED_CHILD_CONTEXT_SEAM = "__PI_SUBAGENT_TRUSTED_CONTEXT__";

export interface TrustedChildContext {
	version: typeof TRUSTED_CHILD_CONTEXT_VERSION;
	sessionFile: string;
	logicalProjectRoot: string;
	role: string;
	capabilityHash: string;
	roleDefinitionHash: string;
	contextHash: string;
}

export function trustedContextHash(value: Omit<TrustedChildContext, "contextHash">): string {
	return createHash("sha256").update(JSON.stringify([
		value.version,
		resolve(value.sessionFile),
		value.logicalProjectRoot,
		value.role,
		value.capabilityHash,
		value.roleDefinitionHash,
	])).digest("hex");
}

export function buildTrustedChildContext(input: {
	sessionFile: string;
	logicalProjectRoot: string;
	role: string;
	capabilityHash: string;
	roleDefinitionHash: string;
}): TrustedChildContext {
	const base = {
		version: TRUSTED_CHILD_CONTEXT_VERSION,
		sessionFile: resolve(input.sessionFile),
		logicalProjectRoot: realpathSync.native(input.logicalProjectRoot),
		role: input.role,
		capabilityHash: input.capabilityHash,
		roleDefinitionHash: input.roleDefinitionHash,
	};
	return Object.freeze({ ...base, contextHash: trustedContextHash(base) });
}

export function validateTrustedChildContext(value: unknown): TrustedChildContext {
	if (!value || typeof value !== "object") throw new Error("trusted_context_unavailable");
	const context = value as TrustedChildContext;
	if (
		context.version !== TRUSTED_CHILD_CONTEXT_VERSION ||
		!context.sessionFile || !context.logicalProjectRoot || !context.role ||
		!/^[a-f0-9]{64}$/.test(context.capabilityHash) ||
		!/^[a-f0-9]{64}$/.test(context.roleDefinitionHash) ||
		!/^[a-f0-9]{64}$/.test(context.contextHash)
	) throw new Error("trusted_context_unavailable");
	const base = {
		version: context.version,
		sessionFile: resolve(context.sessionFile),
		logicalProjectRoot: realpathSync.native(context.logicalProjectRoot),
		role: context.role,
		capabilityHash: context.capabilityHash,
		roleDefinitionHash: context.roleDefinitionHash,
	};
	if (context.contextHash !== trustedContextHash(base)) throw new Error("trusted_context_unavailable");
	return Object.freeze({ ...base, contextHash: context.contextHash });
}
