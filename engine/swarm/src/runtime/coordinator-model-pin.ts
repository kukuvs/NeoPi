import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { isSubagentChildEnvironment } from './orchestrator-policy.ts';

export function coordinatorModelPinError(model: { provider: string; id: string } | undefined): string | undefined {
 return model ? undefined : `BLOCKED coordinator_model_pin: select an available provider and model in the profile and restart Pi.`;
}
/** Preserve the coordinator default without overriding a user's native model selection. */
export function registerCoordinatorModelPin(pi: ExtensionAPI): void {
 if (isSubagentChildEnvironment(process.env)) return;
 let reported: string | undefined;
 const check = (ctx: ExtensionContext): boolean => {
  const error = coordinatorModelPinError(ctx.model);
  if (!error) return true;
  if (error !== reported) {
   reported = error;
   pi.sendMessage({customType:'coordinator-model-blocked',content:error,display:true},{triggerTurn:false});
   ctx.ui.notify(error, 'error');
  }
  ctx.abort();
  return false;
 };
 // before_provider_request exceptions are swallowed by this Pi release. Do not
 // use a thrown extension exception as a security or model-routing boundary.
 // Session admission and input handling stop before the agent loop is entered.
 pi.on('session_start', (_event, ctx) => { if (!check(ctx)) ctx.shutdown(); });
 pi.on('input', (_event, ctx) => { if (!check(ctx)) return {action:'handled'}; });
 // Native interactive model selection is an explicit user choice and remains usable.
}
