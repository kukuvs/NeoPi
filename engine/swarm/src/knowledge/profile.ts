import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface KnowledgeProfile { version: 1; role: string; roleDefinitionHash: string; core: string[]; optional: string[] }
const NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
function exactKeys(value: Record<string, unknown>, expected: string[]): boolean {
 return Object.keys(value).sort().join("\0") === [...expected].sort().join("\0");
}
function names(value: unknown): value is string[] {
 return Array.isArray(value) && value.length <= 64 && value.every(item => typeof item === "string" && NAME.test(item)) && new Set(value).size === value.length;
}
/** Optional owner-managed profile. Absence means no startup preferences, never no catalog. */
export function loadKnowledgeProfile(agentConfigDir: string, role: string, roleDefinitionHash: string, eligible: ReadonlySet<string>): KnowledgeProfile | null {
 const path = join(agentConfigDir, "policy", "knowledge-profiles", `${role}.json`);
 if (!existsSync(path)) return null;
 const raw = readFileSync(path, "utf8"); if (Buffer.byteLength(raw, "utf8") > 16 * 1024) throw new Error("Knowledge profile is too large");
 const value = JSON.parse(raw) as Record<string, unknown>;
 if (!value || typeof value !== "object" || !exactKeys(value, ["version","role","roleDefinitionHash","core","optional"]) || value.version !== 1 || value.role !== role || value.roleDefinitionHash !== roleDefinitionHash || !names(value.core) || !names(value.optional)) throw new Error("Knowledge profile does not match the bound role definition");
 const core = value.core; const optional = value.optional;
 const overlap = core.some(name => optional.includes(name)); if (overlap) throw new Error("Knowledge profile contains duplicate core/optional names");
 const missingCore = core.filter(name => !eligible.has(name)); if (missingCore.length) throw new Error("Knowledge profile core skill is not eligible");
 return { version: 1, role, roleDefinitionHash, core: [...core], optional: [...optional] };
}
