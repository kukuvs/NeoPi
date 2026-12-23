import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, statSync, type Stats } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import type { Skill } from "@earendil-works/pi-coding-agent";

export const KNOWLEDGE_MANIFEST_VERSION = 1 as const;
export const MAX_KNOWLEDGE_FILE_BYTES = 256 * 1024;
const NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const SAFE_REFERENCE = /^(?:references|assets)\/[a-zA-Z0-9][a-zA-Z0-9._/-]{0,239}$/;
const SAFE_EXTENSIONS = new Set([".md", ".txt", ".json", ".yaml", ".yml", ".csv", ".toml"]);
const PRIVATE_NAMES = /^(?:\.env(?:\..*)?|credentials?(?:\..*)?|secrets?(?:\..*)?|id_[a-z0-9_-]+)$/i;

export interface FileIdentity { dev: number; ino: number; size: number; mtimeMs: number; ctimeMs: number; nlink: number }
export interface KnowledgeReferenceManifest { path: string; canonical: string; identity: FileIdentity; version: string }
export interface KnowledgeSkillManifest {
 skillId: string; trigger: string; sourcePath: string; canonicalFile: string; canonicalRoot: string;
 identity: FileIdentity; version: string; references: KnowledgeReferenceManifest[];
}
export interface KnowledgeManifest {
 version: typeof KNOWLEDGE_MANIFEST_VERSION; role: string; capabilityHash: string; roleDefinitionHash: string;
 logicalProjectRoot: string; createdAt: string; preferred: string[]; skills: KnowledgeSkillManifest[];
}
export interface KnowledgeProfileSelection { preferred: string[] }

export const sha256 = (data: Uint8Array | string): string => createHash("sha256").update(data).digest("hex");
export const pathKey = (path: string): string => process.platform === "win32" ? path.toLowerCase() : path;
export function fileIdentity(stats: Stats): FileIdentity {
 return { dev: stats.dev, ino: stats.ino, size: stats.size, mtimeMs: stats.mtimeMs, ctimeMs: stats.ctimeMs, nlink: stats.nlink };
}
export function sameIdentity(expected: FileIdentity, actual: Stats): boolean {
 return actual.isFile() && actual.nlink === 1 && expected.dev === actual.dev && expected.ino === actual.ino && expected.size === actual.size && expected.mtimeMs === actual.mtimeMs && expected.ctimeMs === actual.ctimeMs;
}
function contained(root: string, target: string): boolean {
 const rel = relative(root, target); return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}
function validateReferencePath(value: string): string | null {
 const normalized = value.replaceAll("\\", "/").replace(/[),.;:'"`]+$/g, "");
 if (!SAFE_REFERENCE.test(normalized) || normalized.includes("//") || normalized.split("/").includes("..") || normalized.includes(":")) return null;
 const base = basename(normalized); if (PRIVATE_NAMES.test(base)) return null;
 const dot = base.lastIndexOf("."); if (dot < 0 || !SAFE_EXTENSIONS.has(base.slice(dot).toLowerCase())) return null;
 return normalized;
}
function declaredReferences(text: string): string[] {
 const found = new Set<string>();
 for (const match of text.matchAll(/(?:references|assets)[\\/][a-zA-Z0-9][a-zA-Z0-9._/\\-]{0,239}/g)) {
  const valid = validateReferencePath(match[0]); if (valid) found.add(valid);
 }
 return [...found].sort();
}
export function readVerifiedFile(path: string, canonical: string, identity: FileIdentity): Buffer {
 if (pathKey(realpathSync.native(path)) !== pathKey(canonical)) throw new Error("stale");
 const fd = openSync(canonical, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
 try {
  if (!sameIdentity(identity, fstatSync(fd))) throw new Error("stale");
  const buffer = Buffer.alloc(MAX_KNOWLEDGE_FILE_BYTES + 1); let length = 0;
  while (length < buffer.length) { const count = readSync(fd, buffer, length, buffer.length - length, null); if (!count) break; length += count; }
  if (length > MAX_KNOWLEDGE_FILE_BYTES || !sameIdentity(identity, fstatSync(fd)) || !sameIdentity(identity, statSync(canonical)) || pathKey(realpathSync.native(path)) !== pathKey(canonical)) throw new Error("stale");
  return buffer.subarray(0, length);
 } finally { closeSync(fd); }
}
function captureReference(root: string, relativePath: string): KnowledgeReferenceManifest | null {
 try {
  const candidate = resolve(root, ...relativePath.split("/"));
  if (!contained(root, candidate)) return null;
  let current = root;
  for (const segment of relativePath.split("/")) {
   current = resolve(current, segment); const link = lstatSync(current); if (link.isSymbolicLink()) return null;
  }
  const canonical = realpathSync.native(candidate); if (!contained(root, canonical)) return null;
  const stats = statSync(canonical); if (!stats.isFile() || stats.nlink !== 1 || stats.size > MAX_KNOWLEDGE_FILE_BYTES) return null;
  const identity = fileIdentity(stats); const bytes = readVerifiedFile(candidate, canonical, identity);
  return { path: relativePath, canonical, identity, version: sha256(bytes) };
 } catch { return null; }
}
function shortTrigger(description: string): string {
 return description.replace(/(\b(?:api[_-]?key|token|password|secret)\b\s*[:=]\s*)[^\s,;]+/gi,"$1[redacted]").replace(/\s+/g," ").trim().slice(0,160);
}
export function buildKnowledgeManifest(input: {
 skills: readonly Skill[]; role: string; capabilityHash: string; roleDefinitionHash: string; logicalProjectRoot: string;
 profile?: KnowledgeProfileSelection;
}): KnowledgeManifest {
 const skills: KnowledgeSkillManifest[] = []; const seen = new Set<string>();
 for (const skill of input.skills) {
  if (!skill || !NAME.test(skill.name) || seen.has(skill.name) || skill.disableModelInvocation || !isAbsolute(skill.filePath)) continue;
  seen.add(skill.name);
  try {
   const sourcePath = resolve(skill.filePath); const canonicalFile = realpathSync.native(sourcePath); const canonicalRoot = realpathSync.native(dirname(canonicalFile));
   const stats = statSync(canonicalFile); if (!stats.isFile() || stats.nlink !== 1 || stats.size > MAX_KNOWLEDGE_FILE_BYTES) continue;
   const identity = fileIdentity(stats); const bytes = readVerifiedFile(sourcePath, canonicalFile, identity); if (bytes.includes(0)) continue;
   const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
   const references = declaredReferences(text).map(path => captureReference(canonicalRoot, path)).filter((value): value is KnowledgeReferenceManifest => !!value);
   skills.push({ skillId: skill.name, trigger: shortTrigger(skill.description), sourcePath, canonicalFile, canonicalRoot, identity, version: sha256(bytes), references });
  } catch { /* one rejected loader resource cannot expand or hide other entries */ }
 }
 skills.sort((a,b) => a.skillId.localeCompare(b.skillId));
 const available = new Set(skills.map(skill => skill.skillId));
 const preferred = [...new Set(input.profile?.preferred ?? [])].filter(name => available.has(name));
 return { version: KNOWLEDGE_MANIFEST_VERSION, role: input.role, capabilityHash: input.capabilityHash, roleDefinitionHash: input.roleDefinitionHash,
  logicalProjectRoot: realpathSync.native(input.logicalProjectRoot), createdAt: new Date().toISOString(), preferred, skills };
}
function validIdentity(value: unknown): value is FileIdentity {
 if (!value || typeof value !== "object") return false; const identity=value as Partial<FileIdentity>;
 return [identity.dev,identity.ino,identity.size,identity.mtimeMs,identity.ctimeMs,identity.nlink].every(Number.isFinite) && identity.size! >= 0 && identity.nlink === 1;
}
export function validateKnowledgeManifest(value: unknown, role: string, capabilityHash: string): KnowledgeManifest {
 if (!value || typeof value !== "object") throw new Error("manifest unavailable");
 const manifest = value as KnowledgeManifest;
 if (manifest.version !== KNOWLEDGE_MANIFEST_VERSION || manifest.role !== role || manifest.capabilityHash !== capabilityHash || !/^[a-f0-9]{64}$/.test(manifest.roleDefinitionHash) || !isAbsolute(manifest.logicalProjectRoot) || typeof manifest.createdAt!=="string" || !Number.isFinite(Date.parse(manifest.createdAt)) || !Array.isArray(manifest.preferred) || !Array.isArray(manifest.skills)) throw new Error("manifest unavailable");
 const names = new Set<string>();
 for (const skill of manifest.skills) {
  if (!skill || !NAME.test(skill.skillId) || names.has(skill.skillId) || !/^[a-f0-9]{64}$/.test(skill.version) || !isAbsolute(skill.sourcePath) || !isAbsolute(skill.canonicalFile) || !isAbsolute(skill.canonicalRoot) || !validIdentity(skill.identity) || !Array.isArray(skill.references)) throw new Error("manifest unavailable");
  names.add(skill.skillId);
  for (const ref of skill.references) if (!validateReferencePath(ref.path) || !/^[a-f0-9]{64}$/.test(ref.version) || !isAbsolute(ref.canonical) || !validIdentity(ref.identity) || !contained(skill.canonicalRoot,ref.canonical)) throw new Error("manifest unavailable");
 }
 if (manifest.preferred.some(name => !names.has(name))) throw new Error("manifest unavailable");
 return manifest;
}
