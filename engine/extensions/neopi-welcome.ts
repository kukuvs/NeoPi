import fs from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { instructionHash, isOutboundAllowed, resolveOutboundInstructions } from "../outbound.mjs";

const profile = () => process.env.NEOPI_PROFILE_DIR;

function identity(ctx: any, role: string) {
  if (role !== "coordinator" && !process.env.PI_SUBAGENT_AGENT) {
    const root = profile();
    try {
      const config = root && JSON.parse(fs.readFileSync(join(root, "assignments.json"), "utf8"));
      const assigned = role === 'memory-editor' ? config.memoryModel : JSON.parse(process.env.NEOPI_STUDIO_PINS||'{}')[role]?.model ?? config.roles?.[role]?.model;
      if (typeof assigned === "string" && /^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+(?::[a-zA-Z0-9_.-]+)?$/.test(assigned)) {
        const [provider, ...rest] = assigned.split("/");
        return { role, provider, model: rest.join("/") };
      }
    } catch { /* Report the unavailable assignment as unavailable. */ }
    return undefined;
  }
  const model = ctx?.model;
  return model?.provider && model?.id ? { role, provider: String(model.provider), model: String(model.id) } : undefined;
}
function instructions(role: string) {
  const root = profile();
  if (!root) throw new Error("NeoPi profile is unavailable");
  return resolveOutboundInstructions(root, role);
}
function allowed(ctx: any, role: string) {
  const selected = identity(ctx, role);
  if (!selected) return { ok: false, reason: "model_unavailable" };
  try { return isOutboundAllowed({}, { profile: profile(), role, instructions: instructions(role), provider: selected.provider, model: selected.model }); }
  catch { return { ok: false, reason: "instructions_unavailable" }; }
}
function writeConsent(role: string, provider: string, model: string) {
  const root = profile();
  if (!root) throw new Error("NeoPi profile is unavailable");
  const file = join(root, "outbound-policy.json");
  let doc: any = { schema: 1, roles: {} };
  try {
    const st=fs.lstatSync(file)
    if(!st.isFile()||st.nlink!==1||fs.realpathSync.native(file)!==file)throw Error('Unsafe consent file')
    doc = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e: any) { if (e.code !== "ENOENT") throw Error("The local consent policy is unreadable."); }
  if (doc.schema !== 1 || !doc.roles || typeof doc.roles !== "object" || Array.isArray(doc.roles)) throw Error("The local consent policy has an unsupported format.");
  doc.roles[role] = { ...(doc.roles[role] ?? {}), allow: true, instructionHash: instructionHash(instructions(role)), provider, model };
  const stage = join(root, `.outbound-policy-${randomUUID()}.tmp`);
  try { fs.writeFileSync(stage, JSON.stringify(doc, null, 2) + "\n", { flag: "wx", mode: 0o600 }); fs.renameSync(stage, file); }
  catch (e) { try { fs.rmSync(stage, { force: true }); } catch {} throw e; }
}

function roles(): string[] {
  const root = profile();
  if (!root) return ["coordinator"];
  try {
    const config = JSON.parse(fs.readFileSync(join(root, "assignments.json"), "utf8"));
    const pins = JSON.parse(process.env.NEOPI_STUDIO_PINS||'{}');
    const launched = JSON.parse(process.env.NEOPI_STUDIO_ROLES||'[]');
    return ["coordinator", ...new Set([...Object.keys(config.roles ?? {}), ...Object.keys(pins), ...(Array.isArray(launched)?launched:[]), ...(config.memoryModel ? ['memory-editor'] : [])].filter((r) => typeof r === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(r) && r !== "coordinator"))];
  } catch { return ["coordinator"]; }
}

export default function welcome(pi: any) {
  const role = process.env.PI_SUBAGENT_AGENT || "coordinator";
  if (role !== 'coordinator') return;
  pi.on('session_start', (_:any,ctx:any)=>{
    if(!ctx.hasUI||typeof ctx.ui?.notify!=='function')return
    const model=identity(ctx,role)
    if(!model || !ctx.modelRegistry?.getAvailable?.()?.length){
      ctx.ui.notify('Первый запуск NeoPi. Войдите через /login, выберите /model и проверьте /permissions. Выход — /quit.', 'info')
    }else if(!allowed(ctx,role).ok){
      ctx.ui.notify('Для '+model.provider+'/'+model.model+' нужно локальное согласие. Откройте /permissions или подтвердите первый запрос.', 'info')
    }
  })
  const approve = async (ctx: any, selectedRole: string) => {
    const selected = identity(ctx, selectedRole);
    if (!selected) { ctx.ui?.notify?.("Выберите доступную модель через /login и /model.", "error"); return false; }
    if (!ctx.hasUI || !ctx.ui?.confirm) return false;
    const before = instructionHash(instructions(selectedRole))
    let reason='Первое разрешение для этой роли.'
    try {
      const row=JSON.parse(fs.readFileSync(join(profile()!,'outbound-policy.json'),'utf8')).roles?.[selectedRole]
      if(row) reason=!row.allow?'Доступ был отозван.':row.provider!==selected.provider?'Изменён провайдер.':row.model!==selected.model?'Изменена модель.':row.instructionHash!==before?'Изменились инструкции, режим или политики.':'Доступ уже разрешён.'
    } catch { /* Missing policy is normal on first use. */ }
    const ok = await ctx.ui.confirm("Разрешить отправку", `Роль: ${selectedRole}\nПровайдер: ${selected.provider}\nМодель: ${selected.model}\n\n${reason}\nСостав запроса может включать историю, инструкции, память, вложения и результаты инструментов. Разрешить отправку этой роли на выбранную модель?`);
    if (!ok || before !== instructionHash(instructions(selectedRole))) return false;
    try { writeConsent(selectedRole, selected.provider, selected.model); ctx.ui.notify("Локальное согласие сохранено для выбранной роли, провайдера и модели.", "info"); return true; }
    catch { ctx.ui.notify("Не удалось сохранить локальное согласие.", "error"); return false; }
  };

  pi.on("input", async (event: any, ctx: any) => {
    const text = String(event?.text ?? "").trim();
    if (event.source === "interactive" && /^\/(?:exit|close)(?:\s|$)/i.test(text)) { ctx.shutdown(); return { action: "handled" }; }
    // Extension and RPC generated inputs never trigger an owner approval dialog.
    if (event?.source !== "interactive") return { action: "continue" };
    if (text.startsWith('/')) return {action:'continue'};
    if (allowed(ctx, role).ok) return { action: "continue" };
    const ok = await approve(ctx, role);
    return ok ? { action: "continue" } : { action: "handled" };
  });

  pi.registerCommand("permissions", { description: "Просмотр и локальное согласование ролей NeoPi", handler: async (_arg: string, ctx: any) => {
    const candidates = roles();
    const options = candidates.map((r) => {
      const selected = identity(ctx, r);
      const status = allowed(ctx, r).ok ? "согласовано" : "требуется решение";
      return `${r} · ${selected ? `${selected.provider}/${selected.model}` : "текущая модель недоступна"} · ${status}`;
    });
    const chosen = await ctx.ui.select("Локальные разрешения ролей", options);
    if (!chosen) return;
    const selectedRole = candidates[options.indexOf(chosen)];
    if (selectedRole) await approve(ctx, selectedRole);
  } });

  for (const command of ["exit", "close"]) pi.registerCommand(command, { description: "Локально завершить NeoPi", handler: (_arg: string, ctx: any) => ctx.shutdown() });
}
