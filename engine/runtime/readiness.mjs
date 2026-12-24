import fs from 'node:fs';
import { join } from 'node:path';
import { instructionHash, isOutboundAllowed, resolveOutboundInstructions } from '../outbound.mjs';
import {readTrust,trustStatus} from './trust-profile.mjs';

const read = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return undefined; } };

function authState(profile, provider) {
  const file = join(profile, 'agent', 'auth.json');
  let doc;
  try { doc = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) { return { state: error.code === 'ENOENT' ? 'missing' : 'unknown', guidance: 'Use the provider login command in Pi; do not copy credentials into NeoPi files.' }; }
  const credential = doc?.[provider];
  if (!credential) return { state: 'missing', guidance: 'Sign in to the selected provider using Pi /login.' };
  const expiry = credential.expiresAt ?? credential.expires_at ?? credential.expires;
  if (Number.isFinite(expiry)) {
    const time = expiry < 100000000000 ? expiry * 1000 : expiry;
    if (time <= Date.now()) return { state: 'expired', guidance: 'Refresh or sign in again using Pi /login.' };
    return { state: 'present', guidance: 'Authentication is present; Pi will validate it when used.' };
  }
  return { state: 'unknown', guidance: 'Credential presence is known, but expiry cannot be inferred safely; let Pi validate it.' };
}

/** Local, synchronous diagnostic summary. Never returns credential contents or local paths. */
export function readiness(profile, { model, pins, role = 'coordinator', workerStatus = { state: 'not_checked' } } = {}) {
  const assignments = read(join(profile, 'assignments.json')) ?? {};
  const settings=read(join(profile,'agent','settings.json'))
  const configured=settings?.defaultProvider&&settings.defaultModel?settings.defaultProvider+'/'+settings.defaultModel:null
  const chosen=model??(role==='coordinator'?configured:null)??pins?.[role]?.model??assignments.roles?.[role]?.model??'openai/gpt-6.1-sol'
  const policyFile=join(profile,'outbound-policy.json')
  const policy=read(policyFile)
  if (pins) {
    const workers=Object.entries(pins).map(([name,pin])=>{
      const [provider,model]=pin.model.split('/')
      let reason='instructions_unavailable'
      try{
        const instructions=resolveOutboundInstructions(profile,name)
        const result=isOutboundAllowed({},{profile,role:name,instructions,provider,model})
        const entry=policy?.roles?.[name]
        reason=result.ok?'bound':!entry?.allow?'missing':entry.provider!==provider?'provider':
          entry.model!==model?'model':entry.instructionHash!==instructionHash(instructions)?'instructions':'unavailable'
      }catch{/* Missing instructions are not consent. */}
      return {role:name,provider,model,consent:reason}
    })
    const authorized=workers.filter(x=>x.consent==='bound').length
    workerStatus={state:!authorized?'local_only':authorized===workers.length?'consent_bound':'partial',total:workers.length,authorized,roles:workers}
  }
  const [provider, ...rest] = String(chosen).split('/');
  const modelId = rest.join('/');
  const auth = authState(profile, provider);
  let consent = { allowed: false, reason: 'instructions_unavailable' };
  try {
    const result = isOutboundAllowed({}, { profile, role, instructions: resolveOutboundInstructions(profile, role), provider, model: modelId });
    consent = result.ok ? { allowed: true, reason: 'bound' } : { allowed: false, reason: result.reason };
  } catch { /* Missing or invalid role text is reported as a consent setup issue. */ }
  if(consent.reason==='no_consent'){
    const entry=policy?.roles?.[role]
    consent.reason=!fs.existsSync(policyFile)?'missing_policy':policy?.schema!==1?'invalid_policy':!entry?.allow?'role':entry.provider!==provider?'provider':entry.model!==modelId?'model':'instructions'
  }
  const pkg = read(join(import.meta.dirname, '..', 'package.json')) ?? {};
  const builtIn = (name, permissions, limitation) => ({ name, version: pkg.version ?? 'unknown', origin: 'NeoPi built-in', permissions, limitation });
  const swarmPkg = read(join(import.meta.dirname, '..', 'swarm', 'package.json')) ?? {};
  const extensions = [
    builtIn('neopi-welcome', 'local profile read; local outbound-policy.json write after explicit owner confirmation', 'Interactive TUI confirmation only; RPC and extension input cannot approve. Pi native /model owns model selection.'),
    { ...builtIn('swarm', 'role capability intersection; individually approved connector operations only', 'NeoPi built-in Swarm runtime; child roles retain separately scoped model and connector permissions.'), version: swarmPkg.version ?? 'unknown' },
    {...builtIn('context-fold','local session context only','Installed Pi dependency; availability checked at startup.'),origin:'package',version:pkg.dependencies?.['context-fold']??'unknown'},
    builtIn('memory21','separate memory-editor consent; owner confirmation','Memory cannot grant tools or change policies.'),
    builtIn('neopi-policy','local owner approval','Changes apply to subsequent turns and may require renewed consent.'),
    builtIn('ponytail','local editor','Drafts a minimal-change request only. No persistent third-party plugin.'),
    builtIn('neopi-ui', 'local session transcript and status display', 'Built-in UI analogue; original third-party UI extensions are not enabled.'),
    builtIn('neopi-admin', 'local profile metadata; changes require a separate owner confirmation plan', 'Admin changes are staged and verified; the model cannot approve its own plan.'),
    builtIn('neopi-documents', 'read-only regular files under the selected workspace', 'Document parsing is bounded and limited to supported local formats.'),
    builtIn('neopi-extras', 'session-local todo memory', 'Todo data is process-local and is lost when the process exits.'),
    builtIn('neopi-orca', 'local status display only', 'Built-in status analogue; no draft submission or payload inspection.'),
    builtIn('neopi-utilities', 'runtime tool metadata; caller-supplied capability intersection', 'Preflight cannot verify target reachability or external access.'),
    builtIn('selective-context', 'explicitly bound workspace.read and Context Mode search', 'Loaded only when a role contract includes the extension; original extension packages remain inactive.'),
  ];
  let trust={mode:'safe',configured:false}
  try{
    const policy=readTrust(profile)
    const valid=policy.roles.filter(r=>{const [provider,...rest]=r.model.split('/');return trustStatus(profile,r.id,provider,rest.join('/')).allowed}).length
    trust={mode:policy.mode,configured:policy.configured,approved:policy.roles.length,valid}
  }catch{trust={mode:'unknown',configured:false,state:'invalid'}}
  return {
    state: auth.state==='missing'||auth.state==='expired'||!consent.allowed?'attention':'local_checks_passed',
    liveModel:'unverified', modelSource:model?'session':configured?'settings':'fallback',
    auth: { ...auth, provider },
    legacyDefinitions:fs.existsSync(join(profile,'agent','agents')) ? fs.readdirSync(join(profile,'agent','agents')).filter(n=>n.endsWith('.md')).length:0,
    migrationHint:'Existing 2.3 definitions are preserved separately. Inspect pi adopt <role> to import text without permissions.',
    selected: { role, provider, model: modelId },
    consent,
    trust,
    workers: workerStatus,
    extensions,
    guidance: [...(workerStatus.total && !workerStatus.authorized ? ['No worker has outbound consent. Use /permissions <role> or confirm a role when starting a team.'] : []), auth.guidance, consent.allowed ? 'Outbound consent matches the current role, provider and model.' : 'Use /permissions in Pi to review and grant exact local consent.'],
  };
}
