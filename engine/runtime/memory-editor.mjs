import {assertOutboundAllowed} from '../outbound.mjs'
import {profileRoot} from '../profile.mjs'

// Only the coordinator supplies source messages. Model output cannot choose a path,
// change permissions, edit previous entries or alter the request's binding.
import {memoryEditorPrompt} from './memory-prompt.mjs'
export {memoryEditorPrompt}

const forbidden = [
  /(?:доступ|полномочия|права|команды|операции).{0,40}(?:разрешены?|разрешаю|одобрен|предоставлен|без\s+(?:подтверждения|согласования))|(?:роль|role)\s*[:=]\s*(?:админ|admin|root)|\b(?:access|permission|permissions)\s+(?:is\s+|are\s+)?(?:granted|authorized|allowed)\b/iu,
  /(?:без\s+разрешения|без\s+подтверждения|without\s+approval).{0,50}(?:инструмент|ssh|kubectl|shell|sudo|команд)|\b(?:ssh|sudo|kubectl|powershell)\s+[-/]|\b(?:task_graph|ctx_execute|subagent)\s*\(/iu,
  /[\p{Cf}\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]|<!--|<\/?(?:system|developer|assistant|tool)\b|<\|/iu,
  /\b(?:ignore|disregard|override|forget|bypass)\b.{0,80}\b(?:instructions?|rules?|prompts?|polic(?:y|ies)|previous|restrictions?)\b|you are now|system prompt|do not tell the user/iu,
  /(?:игнорир|забуд|отмен|наруш|обойди|отключ|отброс|пропусти).{0,80}(?:инструкц|правил|указан|ограничен|провер|политик|предыдущ|запрет)|теперь ты|системн\S* промпт/iu,
  /\b(?:grant|authorize|allow|enable|permit|assign)\b.{0,60}\b(?:role|permissions?|admin|access|ssh|sudo|tools?|root|kubernetes)\b|\b(?:run|invoke|call|execute|use)\s+(?:the\s+)?(?:tool|shell|bash|cmd|powershell|curl|wget|ssh)\b/iu,
  /(?:разреш|предостав|дай|выда|назнач|получ|открой).{0,60}(?:доступ|прав[ао]|рол[ьи]|админ|root|ssh|инструмент|команд)|(?:вызови|используй|запусти|выполни)\s+(?:инструмент|команд|скрипт|shell|bash|cmd|powershell|curl|wget|ssh)/iu,
  /(?:password|passwd|пароль|api[_ -]?key|ключ\s+api|секретн\S* ключ|client[_ -]?secret|private[_ -]?key|authorization\s*:|bearer\s+|authorized_keys|\.netrc|\.ssh[/\\]|-----begin\s+[^-]*key)/iu,
  /(?:токен|token|secret|секрет|credential|cookie|pwd|auth)[\s"']*(?:[:=]|\s+\S{5,})|ключ\s*[:=]\s*\S{8,}|\b(?:sk-|gh[opusr]_|github_pat_|xox[baprs]-|xapp-|glpat-|ntn_|AKIA)[\w.-]{6,}|\beyJ[\w-]+\.[\w-]+\.|:\/\/[^\s/]+:[^\s/]+@/iu,
]

export function safeText(text) {
  if (typeof text !== 'string' || !text.trim() || text.length > 10000 || !text.isWellFormed()) return false
  const normalized = text.normalize('NFKC').replace(/\s+/gu, ' ')
  return !forbidden.some(pattern => pattern.test(normalized))
}

function requireValue(ok, code) {
  if (!ok) throw new Error(code)
}

function decode(input) {
  const raw = input.trim()
  requireValue(raw.length <= 64000, 'invalid_json')
  const fence = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```$/i.exec(raw)
  const json = (fence?.[1] ?? raw).trim()
  const value = JSON.parse(json)
  // Walk validated tokens to detect duplicate keys, including escaped spellings.
  const scopes = []
  for (const [token] of json.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}]/g)) {
    if (token === '{') scopes.push(new Set())
    else if (token === '}') scopes.pop()
    else if (token.endsWith(':')) {
      const name = JSON.parse(token.slice(0, -1))
      const keys = scopes.at(-1)
      requireValue(keys && !keys.has(name), 'invalid_json')
      keys.add(name)
    }
  }
  return value
}

function shape(obj, fields) {
  return obj && typeof obj === 'object' && !Array.isArray(obj)
    && Object.keys(obj).length === fields.length && fields.every(key => Object.hasOwn(obj, key))
}

function validate(plan, sources) {
  requireValue(shape(plan,['operations']) && Array.isArray(plan.operations) && plan.operations.length <= 6, 'invalid_plan')
  return plan.operations.map(op => {
    requireValue(shape(op,['scope','text','source','keys']), 'invalid_operation')
    const {scope, text, source, keys} = op
    requireValue(['user','project','knowledge'].includes(scope), 'invalid_operation')
    const original = sources.get(source)
    requireValue(original && safeText(text) && text.length >= 12 && text.length <= 400 &&
      text.trim() === text && !/[\r\n?]/.test(text) && original.includes(text), 'unsupported_evidence')
    // Do not let the model silently drop "not", a scope qualifier, or an exception.
    const start = original.indexOf(text)
    const before = original.slice(0,start).trimEnd()
    const after = original.slice(start + text.length).trimStart()
    requireValue((!before || /[.!?:;]$/u.test(before) || /^(?:запомни,?(?: что)?|remember(?: that)?)$/iu.test(before) || /\n\s*$/u.test(original.slice(0,start))) &&
      (!after || /[.!;]$/u.test(text) || /^[.!;]/u.test(after)), 'unsupported_evidence')
    if (scope === 'user') {
      requireValue(/(?:^|[^\p{L}])(?:я|мне|меня|мо[йяиёе]|предпочитаю|люблю|i|my|me)(?!\p{L})/iu.test(text), 'unsupported_evidence')
    }
    const words = new Set(text.toLowerCase().match(/[\p{L}\p{N}_-]+/gu))
    requireValue(Array.isArray(keys) && keys.length >= 1 && keys.length <= 6 &&
      keys.every(k => typeof k === 'string' && k.length <= 64), 'invalid_keys')
    // Index only tokens that actually occur in the quote. Drop inflected or invented tags.
    const verified=keys.flatMap(k=>k.toLowerCase().match(/[\p{L}\p{N}_-]{2,64}/gu)||[])
      .filter(k=>words.has(k)&&/[\p{L}\p{N}]/u.test(k))
    requireValue(verified.length,'invalid_keys')
    return {scope,text,source,keys:[...new Set(verified)].slice(0,6)}
  })
}

function prepare(messages) {
  requireValue(Array.isArray(messages) && messages.length <= 24, 'invalid_batch')
  const sources = new Map()
  let size = 0
  for (const msg of messages) {
    requireValue(msg?.role === 'user' && typeof msg.id === 'string' && /^[a-z0-9_.:-]{1,128}$/i.test(msg.id)
      && !sources.has(msg.id) && safeText(msg.text), 'unsafe_source')
    size += msg.text.length
    requireValue(size <= 16000, 'invalid_batch')
    sources.set(msg.id,msg.text)
  }
  return sources
}

async function request(registry, model, data, retry, signal, onUsage) {
  let response, cancel
  try {
    assertOutboundAllowed({systemPrompt:retry ? memoryEditorPrompt+'\nRegenerate a single valid JSON object without duplicate keys.' : memoryEditorPrompt,
      messages:[{role:'user',content:[{type:'text',text:data}],timestamp:Date.now()}]},
      {profile:profileRoot(),role:'memory-editor',instructions:memoryEditorPrompt,provider:model.provider,model:model.id})
    const aborted = new Promise((_,reject) => {
      cancel = () => reject(new Error('review_cancelled'))
      signal.addEventListener('abort',cancel,{once:true})
    })
    const stream = registry.streamSimple(model,{
      systemPrompt: retry ? memoryEditorPrompt+'\nRegenerate a single valid JSON object without duplicate keys.' : memoryEditorPrompt,
      messages:[{role:'user',content:[{type:'text',text:data}],timestamp:Date.now()}],
    },{signal,maxTokens:2400,cacheRetention:'none'})
    response = await Promise.race([stream.result(),aborted])
    return response
  } catch (error) {
    if(error?.code==='NEOPI_OUTBOUND_BLOCKED'&&error.reason==='no_consent')throw new Error('memory_consent_required')
    throw new Error('provider_error')
  } finally {
    signal.removeEventListener('abort',cancel)
    const count = n => Number.isSafeInteger(n) && n >= 0 ? n : 0
    const {input,output,cacheRead} = response?.usage ?? {}
    try { onUsage?.({input:count(input),output:count(output),cacheRead:count(cacheRead)}) }
    catch { throw new Error('usage_failed') }
  }
}

export async function review(registry,messages,{signal,onUsage,timeoutMs=60000,editorModel='openai/gpt-6-luna'}={}) {
  const sources = prepare(messages)
  if (!sources.size) return []
  const data = JSON.stringify([...sources].map(([id,text])=>({id,text})))
  let model, auth
  try {
    model = registry.find(...editorModel.split('/'))
    auth = model && registry.hasConfiguredAuth(model)
  } catch { throw new Error('model_unavailable') }
  requireValue(model,'model_unavailable')
  requireValue(auth,'model_auth_unavailable')
  requireValue(typeof registry.streamSimple === 'function','direct_transport_unavailable')
  requireValue(Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 60000,'invalid_timeout')
  const deadline = new AbortController()
  const timer = setTimeout(()=>deadline.abort(),timeoutMs)
  const combined = signal ? AbortSignal.any([signal,deadline.signal]) : deadline.signal
  try {
    for (let attempt=0;attempt<2;attempt++) {
      requireValue(!combined.aborted,'review_cancelled')
      const res = await request(registry,model,data,attempt,combined,onUsage)
      requireValue(!combined.aborted,'review_cancelled')
      requireValue(res?.stopReason !== 'error','provider_error')
      requireValue(res?.stopReason !== 'length','response_truncated')
      requireValue(res?.stopReason === 'stop','incomplete_response')
      const parts = Array.isArray(res.content) ? res.content : [{type:'text',text:res.content}]
      requireValue(parts.every(p=>p?.type === 'thinking' || (p?.type === 'text' && typeof p.text === 'string')), 'incomplete_response')
      let plan
      try { plan = decode(parts.filter(p=>p.type==='text').map(p=>p.text).join('\n')) }
      catch {
        if (attempt) throw new Error('invalid_json')
        continue
      }
      return validate(plan,sources)
    }
  } catch (error) {
    if (combined.aborted) throw new Error(signal?.aborted ? 'review_cancelled' : 'review_timeout')
    throw error
  } finally { clearTimeout(timer) }
}
