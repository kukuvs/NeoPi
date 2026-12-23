// Advisory snapshot analysis only: never grants tools, leases or launch authority.
export interface PlanningUnit { id: string; dependsOn: string[] }
export interface PlanningNotes {
 workUnits?: PlanningUnit[]; ownership?: { path: string; access: "read" | "write" }[];
 contextRefs?: { ref: string; bytes?: number }[]; requiredTools?: string[];
 complexity?: "T0" | "T1" | "T2" | "T3" | "T4"; mechanical?: boolean;
 couplingReason?: string; couplingReview?: { sharedBoundary: string; splitRisk: string; jointValidation: string }; specializationReason?: string; packetBytes?: number;
}
export interface PlanningTask {
 id: string; dependencies: string[]; parent?: string; required?: boolean;
 readiness?: "READY" | "PLANNED" | "RUNNING" | "PENDING" | "OTHER";
 attempts?: { owner: string; role: string; withdrawn?: string }[]; notes?: PlanningNotes;
}
export interface PlanningRole { role: string; tools?: string[]; defaultModel?: string; thinking?: string; pinned?: boolean; defaultTier?: "powerful" | "other" }
export interface PlanningInput { revision: number | string; tasks: PlanningTask[]; roles?: PlanningRole[]; provenance?: string }
export interface PlanningWarning { code: string; severity: "info" | "warning"; evidence: string[]; reason: string; nextStep: string }
export interface PlanningReport { status: "ok" | "invalid"; revision?: number | string; provenance?: string; warnings: PlanningWarning[]; observations: { taskId: string; packetBytes?: number; contextBytes?: number }[]; unknowns: string[]; error?: string; truncated: boolean }

const MAX = 128;
// Reject non-JSON data and bound traversal before doing any analysis.
function safeData(value: unknown): boolean {
 const seen = new Set<object>(); let count = 0;
 function visit(v: unknown, depth: number): boolean {
  if (++count > 12000 || depth > 12) return false;
  if (v === null || typeof v === "boolean") return true;
  if (typeof v === "number") return Number.isSafeInteger(v) && v >= 0;
  if (typeof v === "string") return v.length <= 2048 && !/[\x00-\x1f\x7f]/.test(v);
  if (typeof v !== "object" || seen.has(v)) return false;
  const proto = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== null && proto !== Array.prototype) return false;
  if (Array.isArray(v)) {
   if (v.length > MAX) return false;
   for (let i = 0; i < v.length; i++) if (!Object.hasOwn(v, i)) return false;
  }
  seen.add(v);
  const entries = Object.entries(v);
  if (entries.length > MAX || entries.some(([k]) => k === "__proto__" || k === "constructor" || k === "prototype")) return false;
  const ok = entries.every(([, x]) => visit(x, depth + 1)); seen.delete(v); return ok;
 }
 try { return visit(value, 0); } catch { return false; }
}
const text = (x: unknown): x is string => typeof x === "string" && x.trim().length > 0 && x.length <= 160;
const list = (x: unknown): x is unknown[] => Array.isArray(x) && x.length <= MAX;
const strings = (x: unknown): x is string[] => list(x) && x.every(text) && new Set(x).size === x.length;
const record = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const optionalText = (x: unknown) => x === undefined || text(x);
const byteCount = (x: unknown) => x === undefined || (typeof x === "number" && Number.isSafeInteger(x) && x >= 0);
function pathKey(path: string): string | undefined {
 // Relative paths, UNC, drive-relative paths, globs, device/ADS names and traversal above root are ambiguous.
 if (!/^[a-zA-Z]:[\\/]/.test(path) || /[?*<>|":]/.test(path.slice(2))) return;
 const parts: string[] = [];
 for (const part of path.slice(3).split(/[\\/]+/)) {
  if (!part || part === ".") continue;
  if (part === "..") { if (!parts.length) return; parts.pop(); continue; }
  if (/[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(part)) return;
  parts.push(part.toLowerCase());
 }
 return path.slice(0, 2).toLowerCase() + "/" + parts.join("/");
}
function valid(input: unknown): input is PlanningInput {
 if (!safeData(input) || !record(input) || !(text(input.revision) || (typeof input.revision === "number" && Number.isSafeInteger(input.revision) && input.revision >= 0)) || !optionalText(input.provenance) || !list(input.tasks)) return false;
 const ids = new Set<string>();
 for (const t of input.tasks) {
  if (!record(t) || !text(t.id) || ids.has(t.id) || !strings(t.dependencies) || !optionalText(t.parent) || (t.required !== undefined && typeof t.required !== "boolean") || (t.readiness !== undefined && !["READY","PLANNED","RUNNING","PENDING","OTHER"].includes(String(t.readiness)))) return false;
  ids.add(t.id);
  if (t.attempts !== undefined && (!list(t.attempts) || !t.attempts.every(a => record(a) && text(a.owner) && text(a.role) && optionalText(a.withdrawn)))) return false;
  if (t.notes !== undefined) {
   const n = t.notes; if (!record(n)) return false;
   if (n.workUnits !== undefined && (!list(n.workUnits) || !n.workUnits.every(u => record(u) && text(u.id) && strings(u.dependsOn)))) return false;
   if (n.ownership !== undefined && (!list(n.ownership) || !n.ownership.every(o => record(o) && text(o.path) && (o.access === "read" || o.access === "write")))) return false;
   if (n.contextRefs !== undefined && (!list(n.contextRefs) || !n.contextRefs.every(c => record(c) && text(c.ref) && byteCount(c.bytes)))) return false;
   if (n.requiredTools !== undefined && !strings(n.requiredTools)) return false;
   if (n.complexity !== undefined && !["T0","T1","T2","T3","T4"].includes(String(n.complexity))) return false;
   if ((n.mechanical !== undefined && typeof n.mechanical !== "boolean") || !optionalText(n.couplingReason) || (n.couplingReview !== undefined && (!record(n.couplingReview) || !text(n.couplingReview.sharedBoundary) || !text(n.couplingReview.splitRisk) || !text(n.couplingReview.jointValidation))) || !optionalText(n.specializationReason) || !byteCount(n.packetBytes)) return false;
   if (n.workUnits) { const units = n.workUnits as PlanningUnit[]; if (new Set(units.map(u => u.id)).size !== units.length || !acyclic(units.map(u => ({ id: u.id, dependencies: u.dependsOn })))) return false; }
  }
 }
 const tasks = input.tasks as PlanningTask[];
 // Match graph semantics: a parent depends on its children as well as explicit dependencies.
 if (!acyclic(combinedDependencies(tasks)) || tasks.some(t => t.parent !== undefined && !ids.has(t.parent))) return false;
 if (input.roles !== undefined && (!list(input.roles) || !input.roles.every(r => record(r) && text(r.role) && (r.tools === undefined || strings(r.tools)) && optionalText(r.defaultModel) && optionalText(r.thinking) && (r.pinned === undefined || typeof r.pinned === "boolean") && (r.defaultTier === undefined || r.defaultTier === "powerful" || r.defaultTier === "other")) || new Set(input.roles.map((r: any) => r.role)).size !== input.roles.length)) return false;
 return true;
}
function combinedDependencies(tasks: PlanningTask[]): { id: string; dependencies: string[] }[] {
 return tasks.map(t => ({ id: t.id, dependencies: [...t.dependencies, ...tasks.filter(c => c.parent === t.id).map(c => c.id)] }));
}
function acyclic(items: { id: string; dependencies: string[] }[]): boolean {
 const map = new Map(items.map(x => [x.id, x.dependencies])); const done = new Set<string>(), active = new Set<string>();
 function visit(id: string): boolean { if (active.has(id)) return false; if (done.has(id)) return true; const deps = map.get(id); if (!deps) return false; active.add(id); if (!deps.every(visit)) return false; active.delete(id); done.add(id); return true; }
 return items.every(x => visit(x.id));
}
function depends(a: { id: string; dependencies: string[] }, b: string, map: Map<string, { id: string; dependencies: string[] }>): boolean {
 const seen = new Set<string>(), todo = [...a.dependencies]; while (todo.length) { const id = todo.pop()!; if (id === b) return true; if (!seen.has(id)) { seen.add(id); todo.push(...(map.get(id)?.dependencies ?? [])); } } return false;
}
export function evaluatePlanning(input: PlanningInput): PlanningReport {
 const report: PlanningReport = { status: "invalid", warnings: [], observations: [], unknowns: [], truncated: false };
 if (!valid(input)) { report.error = "INVALID_SNAPSHOT"; return report; }
 report.status = "ok"; report.revision = input.revision; report.provenance = input.provenance;
 const warn = (code: string, evidence: string[], reason: string, nextStep: string, severity: "info" | "warning" = "warning") => { if (report.warnings.length < 8) report.warnings.push({ code, evidence: evidence.slice(0, 8), reason, nextStep, severity }); else report.truncated = true; };
 const unknown = (id: string) => { if (report.unknowns.length < 128 && !report.unknowns.includes(id)) report.unknowns.push(id); else if (!report.unknowns.includes(id)) report.truncated = true; };
 const tasks = input.tasks, map = new Map(combinedDependencies(tasks).map(t => [t.id, t])), roles = new Map((input.roles ?? []).map(r => [r.role, r]));
 const independent = (a: PlanningTask, b: PlanningTask) => a.id !== b.id && !depends(map.get(a.id)!, b.id, map) && !depends(map.get(b.id)!, a.id, map);
 const units = new Map<string, string>(), refs = new Map<string, string>();
 for (const t of tasks) {
  const n = t.notes; const cs = n?.contextRefs; const contextBytes = cs?.every(c => c.bytes !== undefined) ? cs.reduce((sum,c) => sum + c.bytes!, 0) : undefined;
  report.observations.push({ taskId: t.id, ...(n?.packetBytes !== undefined ? { packetBytes: n.packetBytes } : {}), ...(contextBytes !== undefined && Number.isSafeInteger(contextBytes) ? { contextBytes } : {}) });
  if (cs && contextBytes !== undefined && !Number.isSafeInteger(contextBytes)) unknown(`contextBytes:${t.id}`);
  if (!n) { unknown(`notes:${t.id}`); continue; }
  const us = n.workUnits ?? []; const um = new Map(us.map(u => [u.id, { id: u.id, dependencies: u.dependsOn }]));
  if (!n.couplingReason && us.some((u,i) => us.slice(i+1).some(v => !depends(um.get(u.id)!, v.id, um) && !depends(um.get(v.id)!, u.id, um)))) warn("INDEPENDENT_UNITS", [t.id, ...us.map(u => u.id)], "Explicit independent units share a packet.", "Consider separate ownership if coordination overhead permits.");
  for (const u of us) { const previous = units.get(u.id); if (previous && previous !== t.id) warn("DUPLICATE_UNIT", [previous,t.id,u.id], "The same work unit ID occurs in multiple tasks.", "Confirm ownership or distinguish the work."); else units.set(u.id,t.id); }
  for (const c of cs ?? []) { const previous = refs.get(c.ref); if (previous && previous !== t.id) warn("REPEATED_CONTEXT", [previous,t.id,c.ref], "The same stable fact is referenced by multiple tasks.", "Consider a reusable fact handoff.", "info"); else refs.set(c.ref,t.id); }
  for (const o of n.ownership ?? []) if (!pathKey(o.path)) unknown(`path:${t.id}:${o.path}`);
  for (const a of t.attempts ?? []) { if (a.withdrawn) continue; const r = roles.get(a.role); if (!r) { unknown(`role:${a.role}`); continue; }
   if (n.requiredTools && r.tools) { const excess = n.requiredTools.filter(x => !r.tools!.includes(x)); if (excess.length) warn("MISSING_ROLE_TOOLS", [t.id,a.role,...excess], "Required tools exceed the declared role tools.", "Choose an authorized suitable role or revise the task; do not override the role."); } else if (n.requiredTools && !r.tools) unknown(`tools:${a.role}`);
   if ((n.mechanical === true || n.complexity === "T0" || n.complexity === "T1") && !n.specializationReason && r.defaultTier === "powerful") warn("POWERFUL_DEFAULT", [t.id,a.role,...(r.defaultModel ? [r.defaultModel] : [])], "Explicitly mechanical or low-complexity work has a powerful role default.", "Consider a suitable tool or specialist; retain the role pin.", "info");
   else if (r.defaultTier === undefined) unknown(`tier:${a.role}`);
  }
 }
 for (let i=0;i<tasks.length;i++) for (const b of tasks.slice(i+1)) { const a=tasks[i]!; if (!independent(a,b)) continue;
  if ((a.readiness === "READY" || a.readiness === "PLANNED") && (b.readiness === "READY" || b.readiness === "PLANNED") && (a.readiness === "READY" || b.readiness === "READY")) warn("READY_OPPORTUNITY", [a.id,b.id], "Independent runnable tasks include unplanned work.", "Consider whether parallel planning is worthwhile; overhead may justify serial work.", "info");
  for (const x of a.notes?.ownership ?? []) for (const y of b.notes?.ownership ?? []) { const p=pathKey(x.path), q=pathKey(y.path); if (p && q && (x.access === "write" || y.access === "write") && (p === q || p.startsWith(q.endsWith("/") ? q : q+"/") || q.startsWith(p.endsWith("/") ? p : p+"/"))) warn("OWNERSHIP_OVERLAP", [a.id,b.id,x.path,y.path], "Independent declared ownership overlaps with a write; these are hints, not leases.", "Resolve ownership or serialize the affected work."); }
 }
 return report;
}
