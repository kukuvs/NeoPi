import { resolve } from "node:path";
import { persistentAccess } from "../../../runtime/persistent.mjs";
import { executionPresets } from "../../../runtime/execution.mjs";

const names: Record<string, string> = {
  read: "neopi_read", grep: "neopi_grep", find: "neopi_find", ls: "neopi_ls",
  write: "neopi_write", edit: "neopi_edit",
};

// A workspace grant is bound to the explicit launch directory. Never carry it
// into an alternate cwd or an isolated worktree.
export function persistentWorkerTools(role: string | undefined, cwd: string, cached?: { tools: string[] } | null): string[] {
  const { NEOPI_PROFILE_DIR: profile, NEOPI_LAUNCH_CWD: workspace, NEOPI_WORK: work } = process.env;
  if (process.env.NEOPI_ONCE_TOKEN || process.env.NEOPI_READER_FILE || !role || !profile || !workspace || resolve(cwd) !== resolve(workspace) ||
      resolve(work) !== resolve(workspace)) return [];
  const access = cached === undefined ? persistentAccess(profile, workspace, role) : cached;
  const tools = (access?.tools ?? []).flatMap((tool: string) => {
    const name = names[tool];
    return name && !(role === "reader" && (tool === "write" || tool === "edit")) ? [name] : [];
  });
  if (access && executionPresets(profile, workspace, role).length) tools.push("neopi_exec");
  return tools;
}
