import { lstatSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { pathKey, readVerifiedFile, sameIdentity, sha256, type KnowledgeManifest, type KnowledgeReferenceManifest, type KnowledgeSkillManifest, validateKnowledgeManifest } from "./manifest.ts";

export const MAX_KNOWLEDGE_RESULT_BYTES = 10 * 1024;
const MAX_LINES = 200;
const MAX_CATALOG_ROWS = 50;
const CURSOR_BUDGET = "x".repeat(512);
function boundedJsonBytes(value: unknown): number { return Buffer.byteLength(JSON.stringify(value), "utf8"); }
function contained(root: string, target: string): boolean {
 const rel = relative(root, target); return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}
function rejectReferencePath(path: string): void {
 if (!path || path.includes("\0") || path.includes(":") || path.startsWith("\\") || path.startsWith("//") || isAbsolute(path) || path.split(/[\\/]/).some(part => part === ".." || part === "")) throw new Error("reference_rejected");
}
function verifyReferencePath(skill: KnowledgeSkillManifest, ref: KnowledgeReferenceManifest): string {
 rejectReferencePath(ref.path);
 const candidate = resolve(skill.canonicalRoot, ...ref.path.split("/")); if (!contained(skill.canonicalRoot, candidate)) throw new Error("reference_rejected");
 let current = skill.canonicalRoot;
 for (const segment of ref.path.split("/")) { current = resolve(current, segment); if (lstatSync(current).isSymbolicLink()) throw new Error("reference_rejected"); }
 if (pathKey(realpathSync.native(candidate)) !== pathKey(ref.canonical) || !contained(skill.canonicalRoot, ref.canonical) || !sameIdentity(ref.identity, statSync(ref.canonical))) throw new Error("stale");
 return candidate;
}
interface Coverage { lines: Set<number>; complete: boolean }
export class SkillReader {
 private manifest: KnowledgeManifest | null = null;
 private requests = 0; private pages = 0; private producedBytes = 0; private repeats = 0; private referencePages = 0; private fullServed = 0;
 private contextEpoch = 0; private pageKeys = new Set<string>(); private coverage = new Map<string, Coverage>(); private versions = new Set<string>(); private references = new Set<string>();
 bindManifest(value: unknown, role: string, capabilityHash: string): void { this.manifest = validateKnowledgeManifest(value, role, capabilityHash); this.invalidateContext(); this.coverage.clear(); this.pageKeys.clear(); }
 invalidateContext(): void { this.contextEpoch++; }
 preferredPrompt(maxBytes = 4096): string {
  if (!this.manifest) return "";
  const manifest = this.manifest; const byName = new Map(manifest.skills.map(skill => [skill.skillId, skill])); const rows: string[] = [];
  for (const name of manifest.preferred) { const skill = byName.get(name); if (!skill) continue; const row = `${skill.skillId}: ${skill.trigger}`; if (Buffer.byteLength(rows.concat(row).join("\n"), "utf8") > maxBytes) break; rows.push(row); }
  if (!rows.length) return "";
  return `<preferred-knowledge>\nPreferred procedures (metadata only; not permission grants):\n${rows.join("\n")}\nUse knowledge catalog/skill/reference for bounded content. Catalog scope all remains available for other eligible skills.\n</preferred-knowledge>`;
 }
 catalog(input: { cursor?: string; limit?: number; query?: string; scope?: "preferred" | "all" } = {}) {
  this.requests++; const manifest = this.requireManifest(); const cursor = this.parseCursor(input.cursor); if (input.cursor && !cursor) throw new Error("invalid_cursor"); const scope = input.scope ?? (manifest.preferred.length ? "preferred" : "all");
  const query = (input.query ?? "").trim().toLowerCase(); const limit = input.limit ?? 10;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_CATALOG_ROWS || query.length > 200) throw new Error("invalid_request");
  let offset = 0;
  if (cursor) { if (cursor.op !== "catalog" || cursor.scope !== scope || cursor.query !== query || !Number.isSafeInteger(cursor.offset) || (cursor.offset as number) < 0) throw new Error("invalid_cursor"); offset = cursor.offset as number; }
  const preferred = new Set(manifest.preferred);
  const eligible = manifest.skills.filter(skill => (scope === "all" || preferred.has(skill.skillId)) && (!query || `${skill.skillId} ${skill.trigger}`.toLowerCase().includes(query)));
  const entries: Array<{skill_id:string;version:string;trigger:string;preferred:boolean}> = [];
  for (let index = offset; index < eligible.length && entries.length < limit; index++) {
   const skill = eligible[index]; const row = { skill_id: skill.skillId, version: skill.version, trigger: skill.trigger, preferred: preferred.has(skill.skillId) };
   const probe = { status:"ok", action:"catalog", scope, entries:[...entries,row], next_cursor:CURSOR_BUDGET };
   if (boundedJsonBytes(probe) > MAX_KNOWLEDGE_RESULT_BYTES) { if (!entries.length) throw new Error("output_too_large"); break; } entries.push(row);
  }
  const nextOffset = offset + entries.length; const result = { status:"ok" as const, action:"catalog" as const, scope, entries, ...(nextOffset < eligible.length ? { next_cursor: this.makeCursor({op:"catalog",scope,query,offset:nextOffset}) } : {}) };
  this.recordPage(`catalog:${scope}:${query}:${offset}`, result, false); return result;
 }
 skill(input: { skill_id: string; version: string; cursor?: string; limit?: number }) { const skill = this.getSkill(input.skill_id, input.version); return this.readTextPage("skill", skill, undefined, input.cursor, input.limit); }
 reference(input: { skill_id: string; version: string; reference: string; reference_version?: string; cursor?: string; limit?: number }) {
  const skill = this.getSkill(input.skill_id, input.version); rejectReferencePath(input.reference);
  const ref = skill.references.find(item => item.path === input.reference); if (!ref || (input.reference_version && input.reference_version !== ref.version)) throw new Error("reference_rejected");
  return this.readTextPage("reference", skill, ref, input.cursor, input.limit);
 }
 stats() { this.requests++; return { status:"ok" as const, action:"stats" as const, requests:this.requests, pages:this.pages, utf8_bytes_produced:this.producedBytes, repeats:this.repeats, full_served:this.fullServed, versions_served:this.versions.size, references_served:this.references.size, reference_pages:this.referencePages, context_state:"unknown" as const, context_epoch:this.contextEpoch }; }
 private requireManifest(): KnowledgeManifest { if (!this.manifest) throw new Error("unavailable"); return this.manifest; }
 private getSkill(name: string, version: string): KnowledgeSkillManifest { this.requests++; const skill = this.requireManifest().skills.find(item => item.skillId === name); if (!skill || skill.version !== version) throw new Error("unavailable"); return skill; }
 private readTextPage(action: "skill"|"reference", skill: KnowledgeSkillManifest, ref: KnowledgeReferenceManifest | undefined, cursorValue: string | undefined, limitValue: number | undefined) {
  const resourceVersion = ref?.version ?? skill.version; const cursor = this.parseCursor(cursorValue); if (cursorValue && !cursor) throw new Error("invalid_cursor"); const limit = limitValue ?? MAX_LINES; let offset = 1;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LINES) throw new Error("invalid_request");
  if (cursor) { if (cursor.op !== action || cursor.skill !== skill.skillId || cursor.version !== resourceVersion || cursor.reference !== (ref?.path ?? null) || !Number.isSafeInteger(cursor.offset) || (cursor.offset as number) < 1) throw new Error("invalid_cursor"); offset = cursor.offset as number; }
  const path = ref ? verifyReferencePath(skill, ref) : skill.sourcePath; const canonical = ref?.canonical ?? skill.canonicalFile; const identity = ref?.identity ?? skill.identity;
  const bytes = readVerifiedFile(path, canonical, identity); if (sha256(bytes) !== resourceVersion || bytes.includes(0)) throw new Error("stale");
  const text = new TextDecoder("utf-8", { fatal:true }).decode(bytes); const lines = text.split(/\r?\n/); if (offset > lines.length) throw new Error("invalid_cursor");
  const page: string[] = [];
  for (let index = offset - 1; index < lines.length && page.length < limit; index++) {
   const candidate = [...page, lines[index]].join("\n"); const probe = {status:"ok",action,skill_id:skill.skillId,version:skill.version,reference:ref?.path,reference_version:ref?.version,offset,total_lines:lines.length,content:candidate,next_cursor:CURSOR_BUDGET};
   if (boundedJsonBytes(probe) > MAX_KNOWLEDGE_RESULT_BYTES) { if (!page.length) throw new Error("line_too_long"); break; } page.push(lines[index]);
  }
  const nextOffset = offset + page.length; const complete = nextOffset > lines.length; const result = { status:"ok" as const, action, skill_id:skill.skillId, version:skill.version, ...(ref ? {reference:ref.path,reference_version:ref.version}:{}), offset, total_lines:lines.length, content:page.join("\n"), complete, ...(complete ? {} : {next_cursor:this.makeCursor({op:action,skill:skill.skillId,version:resourceVersion,reference:ref?.path ?? null,offset:nextOffset})}) };
  const coverageKey = `${action}:${skill.skillId}:${resourceVersion}:${ref?.path ?? ""}`; const coverage = this.coverage.get(coverageKey) ?? {lines:new Set<number>(),complete:false}; for (let i=0;i<page.length;i++) coverage.lines.add(offset+i);
  if (!coverage.complete && coverage.lines.size === lines.length) { coverage.complete = true; this.fullServed++; } this.coverage.set(coverageKey,coverage); this.versions.add(resourceVersion);
  if (ref) this.references.add(`${skill.skillId}:${ref.path}:${ref.version}`);
  this.recordPage(`${coverageKey}:${offset}`,result,!!ref); return result;
 }
 private makeCursor(payload: Record<string, unknown>): string { const manifest=this.requireManifest(); const body=JSON.stringify(payload); const sig=sha256(`${manifest.roleDefinitionHash}:${manifest.capabilityHash}:${manifest.createdAt}:${body}`); return Buffer.from(JSON.stringify({...payload,sig}),"utf8").toString("base64url"); }
 private parseCursor(value: string | undefined): Record<string, unknown> | null {
  if (!value) return null;
  try { const decoded=JSON.parse(Buffer.from(value,"base64url").toString("utf8")); if (!decoded || typeof decoded!=="object" || Array.isArray(decoded)) return null; const record=decoded as Record<string,unknown>; const sig=record.sig; if (typeof sig!=="string") return null; const {sig:_ignored,...payload}=record; return this.makeCursor(payload)===value && /^[a-f0-9]{64}$/.test(sig) ? payload : null; } catch { return null; }
 }
 private recordPage(key: string, result: unknown, reference: boolean) { if (this.pageKeys.has(key)) this.repeats++; this.pageKeys.add(key); this.pages++; if (reference) this.referencePages++; this.producedBytes += boundedJsonBytes(result); }
}
