import type { Skill } from "@earendil-works/pi-coding-agent";
import { buildKnowledgeManifest, sha256, type KnowledgeManifest } from "./manifest.ts";
import { loadKnowledgeProfile } from "./profile.ts";

/** Build launch-contract data only after the caller has validated the role/capability binding. */
export function buildLaunchKnowledgeManifest(input:{
 skills:readonly Skill[]; role:string; capabilityHash:string; roleDefinitionSnapshot:string; logicalProjectRoot:string; agentConfigDir:string;
}):KnowledgeManifest {
 const roleDefinitionHash=sha256(input.roleDefinitionSnapshot);
 const base=buildKnowledgeManifest({skills:input.skills,role:input.role,capabilityHash:input.capabilityHash,roleDefinitionHash,logicalProjectRoot:input.logicalProjectRoot});
 const eligible=new Set(base.skills.map(skill=>skill.skillId));
 const profile=loadKnowledgeProfile(input.agentConfigDir,input.role,roleDefinitionHash,eligible);
 return {...base,preferred:profile?[...profile.core,...profile.optional.filter(name=>eligible.has(name))]:[]};
}
