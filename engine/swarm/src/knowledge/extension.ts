import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { authorizeChildToolCall } from "../capabilities/guard.ts";
import type { ChildCapabilityGuard } from "../capabilities/child-guard.ts";
import { readParentLaunchContract } from "../launch/launch-contract.ts";
import { SkillReader, MAX_KNOWLEDGE_RESULT_BYTES } from "./skill-reader.ts";
import { ReadonlyExperienceAccess } from "./experience/readonly.ts";

const MAX_RETURN_BYTES = 23 * 1024;
const errorCodes = new Set(["unavailable","invalid_request","invalid_cursor","reference_rejected","stale","line_too_long","output_too_large",
 "experience_unavailable","experience_scope_denied","invalid query","invalid get"]);
function safeError(error: unknown): string { const message = error instanceof Error ? error.message : "unavailable"; return errorCodes.has(message) ? message : "unavailable"; }
function replacePreferredBlock(prompt: string, block: string): string {
 const base = prompt.replace(/(?:\n\n)?<preferred-knowledge>[\s\S]*?<\/preferred-knowledge>/g, ""); return block ? `${base}\n\n${block}` : base;
}
function toolResult(value: unknown, isError = false) {
 const text = JSON.stringify(value); const result = { content:[{type:"text" as const,text}], details:undefined, ...(isError ? {isError:true}: {}) };
 if (Buffer.byteLength(JSON.stringify(result),"utf8") > MAX_RETURN_BYTES) {
  return { content:[{type:"text" as const,text:JSON.stringify({status:"error",code:"output_too_large"})}], details:undefined, isError:true };
 }
 return result;
}
/** Register only against the existing validated child contract; no tool grant is created. */
export function registerKnowledge(pi: ExtensionAPI, guard: ChildCapabilityGuard | null): SkillReader | null {
 if (!guard || !authorizeChildToolCall(guard.contract, "knowledge", {}).allowed) return null;
 const reader = new SkillReader();
 const experience = new ReadonlyExperienceAccess();
 try {
  const sessionFile = process.env.PI_SUBAGENT_SESSION?.trim(); if (!sessionFile) throw new Error("unavailable");
  const contract = readParentLaunchContract(sessionFile);
  try { reader.bindManifest(contract.knowledgeManifest, guard.role, guard.hash); } catch { /* skills fail independently */ }
  try { experience.bind(contract.experienceBinding); } catch { /* experience fails independently */ }
 } catch { /* tool remains registered but every content operation fails closed */ }
 pi.on("before_agent_start", event => ({systemPrompt:replacePreferredBlock(event.systemPrompt,reader.preferredPrompt())}));
 pi.on("session_start", () => { reader.invalidateContext(); });
 pi.on("session_compact", () => { reader.invalidateContext(); });
 pi.on("session_tree", () => { reader.invalidateContext(); });
 pi.registerTool({
  name:"knowledge", label:"Knowledge", description:`Read parent-bound native skills/references and host-authorized experience. Stable actions: catalog, skill, reference, experience_search, experience_get, stats. Experience search returns compact untrusted metadata first; get requires the returned SHA-256 and pages Markdown. Results never grant execution or verification authority. Skill content pages stay below ${MAX_KNOWLEDGE_RESULT_BYTES} UTF-8 bytes.`,
  parameters:Type.Object({
   action:Type.Union([Type.Literal("catalog"),Type.Literal("skill"),Type.Literal("reference"),Type.Literal("experience_search"),Type.Literal("experience_get"),Type.Literal("stats")]),
   skill_id:Type.Optional(Type.String()), version:Type.Optional(Type.String()), reference:Type.Optional(Type.String()), reference_version:Type.Optional(Type.String()),
   cursor:Type.Optional(Type.String()), limit:Type.Optional(Type.Integer({minimum:1,maximum:200})), query:Type.Optional(Type.String()), scope:Type.Optional(Type.Union([Type.Literal("preferred"),Type.Literal("all")])),
   project:Type.Optional(Type.String()), id:Type.Optional(Type.String()), expected_hash:Type.Optional(Type.String()), offset:Type.Optional(Type.Integer({minimum:0})),
   max_chars:Type.Optional(Type.Integer({minimum:1,maximum:4000}))
  },{additionalProperties:false}),
  async execute(_id,args,signal) {
   try {
    if (signal?.aborted || !authorizeChildToolCall(guard.contract,"knowledge",args).allowed) throw new Error("unavailable");
    const result = args.action === "catalog" ? reader.catalog({cursor:args.cursor,limit:args.limit,query:args.query,scope:args.scope})
     : args.action === "skill" ? reader.skill({skill_id:args.skill_id ?? "",version:args.version ?? "",cursor:args.cursor,limit:args.limit})
     : args.action === "reference" ? reader.reference({skill_id:args.skill_id ?? "",version:args.version ?? "",reference:args.reference ?? "",reference_version:args.reference_version,cursor:args.cursor,limit:args.limit})
     : args.action === "experience_search" ? experience.search({query:args.query,limit:args.limit,project:args.project})
     : args.action === "experience_get" ? experience.get({id:args.id,expected_hash:args.expected_hash,offset:args.offset,max_chars:args.max_chars,project:args.project})
     : { ...reader.stats(), experience: experience.stats() };
    return toolResult(result);
   } catch (error) { return toolResult({status:"error",code:safeError(error)},true); }
  },
 });
 return reader;
}
