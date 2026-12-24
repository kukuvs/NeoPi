import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { roleRoot } from '../runtime/generated.mjs'
import { managePackage } from '../runtime/package-admin.mjs'
import { profileRoot } from '../profile.mjs'
import { autonomousDraftAllowed, createTextDraft, restrictedDraft } from '../runtime/text-drafts.mjs'

const answer = (value: unknown) => ({ content: [{ type: 'text', text: JSON.stringify(value) }], details: {} })
const idPattern = /^[a-z][a-z0-9-]{0,47}$/
const depPattern = /^[a-z][a-z0-9_.-]{0,127}$/
const safeText = (s: unknown) => typeof s === 'string' ? s.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/(?:[A-Za-z]:[\\/]|\\\\|\/)[^\s"']+/g, '[path]').slice(0, 500) : ''
const list = (v: unknown) => Array.isArray(v) ? v.filter(x => typeof x === 'string' && depPattern.test(x)).slice(0, 128) : []
function registry(profile: string) {
  const data = JSON.parse(readFileSync(join(roleRoot(join(profile, 'agent')), 'registry.json'), 'utf8'))
  if (!Array.isArray(data)) throw Error('Registry is unavailable')
  return data.filter((x: any) => x && typeof x.id === 'string' && idPattern.test(x.id)).map((x: any) => ({
    id: x.id, status: safeText(x.status), model: typeof x.model==='string'&&/^[\w.:-]+\/[\w.:-]+$/.test(x.model)?x.model:'', tools: list(x.tools),
    missing: Array.isArray(x.missing) ? list(x.missing) : Object.fromEntries(['required','optional'].map(k=>[k,{tools:list(x.missing?.[k]?.tools),skills:list(x.missing?.[k]?.skills),mcp:list(x.missing?.[k]?.mcp)}])),
    description: safeText(x.description),
  }))
}
function argumentsFor(a: any): string[] {
  if (!a || !['create','enable','disable','remove','model'].includes(a.action) || typeof a.id !== 'string' || !idPattern.test(a.id)) throw Error('Invalid operation')
  const args = [a.action, a.id]
  if (a.action === 'create') {
    if (typeof a.description !== 'string' || !a.description.trim() || typeof a.instructions !== 'string' || !a.instructions.trim() || a.description.length > 500 || a.instructions.length > 16000 || /^--/.test(a.description) || /^--/.test(a.instructions) || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(a.description + a.instructions)) throw Error('Description and instructions required')
    const tools = list(a.tools), skills = list(a.skills)
    if ((a.tools !== undefined && (!Array.isArray(a.tools) || tools.length !== a.tools.length)) || (a.skills !== undefined && (!Array.isArray(a.skills) || skills.length !== a.skills.length))) throw Error('Invalid dependencies')
    args.push('--description', a.description, '--instructions', a.instructions)
    if (tools.length) args.push('--tools', tools.join(','))
    if (skills.length) args.push('--skills', skills.join(','))
  }
  if (a.action === 'model') {
    if (typeof a.model !== 'string' || !/^[a-z0-9._-]+\/[a-z0-9._-]+$/i.test(a.model)) throw Error('Invalid model')
    args.push('--model', a.model)
  }
  return args
}
export function initNeoPiPackages(pi: any, profile: string, operation = managePackage, readTrust?: (profile: string) => unknown) {
  if (process.env.PI_SUBAGENT_AGENT) return
  pi.registerTool({
    name: 'neopi_packages', label: 'Agent packages',
    description: 'List agent status or manage packages. In an explicitly configured autonomous trust profile, create new user- text-only agents or standalone skills without permissions. Other changes require local owner confirmation. Tools and skills are requests, never grants. Import/export are CLI only.',
    parameters: { type: 'object', additionalProperties: false, required: ['action'], properties: {
      action: { type: 'string', enum: ['list','create','create_skill','enable','disable','remove','model'] }, id: { type: 'string' }, description: { type: 'string' }, instructions: { type: 'string' },
      tools: { type: 'array', items: { type: 'string' } }, skills: { type: 'array', items: { type: 'string' } }, model: { type: 'string' },
    } },
    async execute(_id: string, a: any, signal?: AbortSignal, _update?: any, ctx?: any) {
      signal?.throwIfAborted()
      if (a?.action === 'list') { try { const rows=registry(profile).filter(x=>!a.id||x.id===a.id); return answer({ok:true,total:rows.length,agents:rows.slice(0,12)}) } catch { return answer({ok:false,error:'Registry unavailable'}) } }
      if (restrictedDraft(a) && await autonomousDraftAllowed(profile, readTrust)) {
        signal?.throwIfAborted()
        try {
          const args = a.action === 'create' ? argumentsFor(a) : []
          return answer(createTextDraft(profile, a, () => operation(profile, args)))
        } catch { return answer({ok:false,error:'Draft creation failed or destination already exists'}) }
      }
      if (a?.action === 'create_skill') {
        if (!restrictedDraft(a)) return answer({ok:false,error:'Invalid operation'})
        if (!ctx?.hasUI || typeof ctx.ui?.confirm !== 'function') return answer({ok:false,error:'Local confirmation required'})
        const approved = await ctx.ui.confirm('Создать текстовый навык?', JSON.stringify(a))
        signal?.throwIfAborted()
        if (approved !== true) return answer({ok:false,error:'Not approved'})
        try { return answer(createTextDraft(profile, a, () => undefined)) }
        catch { return answer({ok:false,error:'Draft creation failed or destination already exists'}) }
      }
      let args: string[]
      try { args = argumentsFor(a) } catch { return answer({ok:false,error:'Invalid operation'}) }
      if (!ctx?.hasUI || typeof ctx.ui?.confirm !== 'function') return answer({ok:false,error:'Local confirmation required'})
      const command = `managePackage(profile, ${JSON.stringify(args)})`
      const approved = await ctx.ui.confirm('Применить операцию с агентом?', `${command}\n\nЗаявленные инструменты и навыки не предоставляют разрешений.`)
      signal?.throwIfAborted()
      if (approved !== true) return answer({ok:false,error:'Not approved'})
      try { const result = operation(profile, args); return answer(result?.ok ? {ok:true,id:a.id,action:a.action} : {ok:false,error:'Operation failed; inspect locally'}) }
      catch { return answer({ok:false,error:'Operation failed; inspect locally'}) }
    },
  })
  pi.registerCommand('agents-status', { description: 'Показать состояние агентов', handler: async (_arg: string, ctx: any) => {
    try { const agents = registry(profile); if (ctx?.hasUI) await ctx.ui.notify(JSON.stringify(agents, null, 2), 'info'); return {ok:true,agents} }
    catch { if (ctx?.hasUI) await ctx.ui.notify('Реестр агентов недоступен', 'warning'); return {ok:false,error:'Registry unavailable'} }
  } })
}
export default function register(pi: any) { if (!process.env.PI_SUBAGENT_AGENT) initNeoPiPackages(pi, profileRoot()) }
