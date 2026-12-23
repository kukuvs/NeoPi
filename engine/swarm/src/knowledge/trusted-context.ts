import { resolve } from "node:path";
import type { ChildCapabilityGuard } from "../capabilities/child-guard.ts";
import { readParentLaunchContract } from "../launch/launch-contract.ts";
import {
	TRUSTED_CHILD_CONTEXT_SEAM,
	validateTrustedChildContext,
	type TrustedChildContext,
} from "./trusted-context-binding.ts";

export * from "./trusted-context-binding.ts";

/**
 * Publish one non-enumerable, read-only in-process seam after the native child
 * capability and parent launch contract have both been validated. Environment
 * strings alone never create this seam. Trusted extensions may read it; it is
 * not a model tool and contains no signing material.
 */
export function installTrustedChildContext(guard: ChildCapabilityGuard | null): TrustedChildContext | null {
	if (!guard) return null;
	const sessionFile = process.env.PI_SUBAGENT_SESSION?.trim();
	if (!sessionFile) return null;
	const contract = readParentLaunchContract(sessionFile);
	const context = validateTrustedChildContext(contract.trustedContext);
	if (context.role !== guard.role || context.capabilityHash !== guard.hash || resolve(context.sessionFile) !== resolve(sessionFile)) {
		throw new Error("trusted_context_unavailable");
	}
	const holder = process as NodeJS.Process & { [TRUSTED_CHILD_CONTEXT_SEAM]?: { version: 1; getContext(): TrustedChildContext } };
	const existing = holder[TRUSTED_CHILD_CONTEXT_SEAM];
	if (existing) {
		const prior = validateTrustedChildContext(existing.getContext());
		if (prior.contextHash !== context.contextHash) throw new Error("trusted_context_unavailable");
		return prior;
	}
	const seam = Object.freeze({ version: 1 as const, getContext: () => context });
	Object.defineProperty(holder, TRUSTED_CHILD_CONTEXT_SEAM, { value: seam, enumerable: false, configurable: false, writable: false });
	return context;
}
