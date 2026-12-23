import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import type { TrustedChildContext } from "../trusted-context-binding.ts";

const CONFIG_KEY = Symbol.for("pi-subagents.experience-host.v1");
const SAFE = /^[A-Za-z0-9_-]{1,128}$/;

export interface ExperienceProjectAuthorization {
	project: string;
	allowLegacy: boolean;
}

export interface ExperienceHostConfiguration {
	version: 1;
	root: string;
	rootId: string;
	resolveProject(logicalProjectRoot: string): ExperienceProjectAuthorization | null;
	authorizeJournal?(scope: Readonly<{ project: string; session: string; objective: string; opening: string }>): boolean;
}

export interface ExperienceLaunchBinding extends ExperienceProjectAuthorization {
	version: 1;
	root: string;
	rootId: string;
	folder: string;
}

type GlobalWithConfig = typeof globalThis & { [CONFIG_KEY]?: ExperienceHostConfiguration };

/** Host-only process configuration. It is intentionally not exposed as a tool or environment flag. */
export function configureExperienceHost(config: ExperienceHostConfiguration | null): void {
	const host = globalThis as GlobalWithConfig;
	if (config === null) { delete host[CONFIG_KEY]; return; }
	if (config.version !== 1 || !SAFE.test(config.rootId) || typeof config.resolveProject !== "function") throw new Error("invalid experience host config");
	const root = realpathSync.native(resolve(config.root));
	const frozen = Object.freeze({ ...config, root });
	Object.defineProperty(host, CONFIG_KEY, { value: frozen, enumerable: false, configurable: true, writable: false });
}

export function getExperienceHostConfiguration(): ExperienceHostConfiguration | null {
	return (globalThis as GlobalWithConfig)[CONFIG_KEY] ?? null;
}

export function buildExperienceLaunchBinding(context: TrustedChildContext, parentSessionId: string): ExperienceLaunchBinding | undefined {
	const config = getExperienceHostConfiguration();
	if (!config) return undefined;
	const authorization = config.resolveProject(context.logicalProjectRoot);
	const folder = `pi-${parentSessionId}`;
	if (!authorization || !SAFE.test(authorization.project) || !SAFE.test(folder)) return undefined;
	return Object.freeze({ version: 1, root: config.root, rootId: config.rootId, folder, ...authorization });
}

export function validateExperienceLaunchBinding(value: unknown): ExperienceLaunchBinding {
	if (!value || typeof value !== "object") throw new Error("experience_unavailable");
	const binding = value as ExperienceLaunchBinding;
	if (binding.version !== 1 || !SAFE.test(binding.rootId) || !SAFE.test(binding.folder) || !SAFE.test(binding.project) ||
		typeof binding.allowLegacy !== "boolean" || !binding.root) throw new Error("experience_unavailable");
	return Object.freeze({ ...binding, root: realpathSync.native(resolve(binding.root)) });
}
