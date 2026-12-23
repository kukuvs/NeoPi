import {roleRoot} from '../runtime/generated.mjs'
import { getCapabilityCatalog, effectiveCapabilities } from '../capabilities.mjs'
import fs from 'node:fs'
import path from 'node:path'

const reply = (value: unknown) => ({ content: [{ type: 'text', text: JSON.stringify(value, null, 2) }], details: {} })
const safeName = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,100}$/.test(value) ? value : undefined

/** Local, data-minimal compatibility helpers for the document and capability utilities. */
export function measureDocumentText(text: string) {
  if (typeof text !== 'string' || text.length > 16000) throw new Error('Text must be a string of at most 16000 characters')
  const lines = text.length ? text.split(/\r?\n/) : []
  return {
    characters: Array.from(text).length,
    bytes: new TextEncoder().encode(text).length,
    lines: lines.length,
    words: (text.match(/[\p{L}\p{N}]+(?:['’_-][\p{L}\p{N}]+)*/gu) ?? []).length,
    sha256: undefined,
    headings: lines.flatMap((line, index) => {
      const match = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line)
      return match ? [{ line: index + 1, level: match[1].length, text: match[2].slice(0, 300) }] : []
    }).slice(0, 100),
    tokens: 'not_measured',
  }
}

export function buildCapabilityLens(pi: any, requestedTools: unknown[] = [], callableNames?: string[]) {
  const all = pi.getAllTools?.() ?? []
  const active = new Set(pi.getActiveTools?.() ?? [])
  const callable = callableNames === undefined ? undefined : new Set(callableNames)
  const registered = new Set(all.map((tool: any) => tool.name).filter((x: unknown) => typeof x === 'string'))
  const requested = requestedTools.slice(0, 32).map(safeName).filter(Boolean) as string[]
  return {
    schema: 'neopi-capability-lens/v1',
    observation: 'Current Pi runtime registry only; no role files, private settings, MCP cache, commands, or targets inspected.',
    runtimeTools: all.slice(0, 256).map((tool: any) => ({ name: safeName(tool.name), active: active.has(tool.name), callable: callable ? callable.has(tool.name) : 'not_observed' })).filter((x: any) => x.name),
    requestedTools: requested,
    classifications: requested.flatMap(name => !registered.has(name) ? [{ tool: name, classification: 'missing_tool' }] : !active.has(name) && !callable?.has(name) ? [{ tool: name, classification: 'unsuitable_or_inactive' }] : []),
    capabilities: getCapabilityCatalog().map(x => ({ id: x.id, status: x.status })),
    targetReachability: 'UNKNOWN', accessAssessment: 'not_assessed',
  }
}

function readProductionContracts(agentDir: string | undefined) {
  if (!agentDir || !path.isAbsolute(agentDir)) return { status: 'unavailable', contracts: [] as any[] }
  try {
    const root = roleRoot(path.resolve(agentDir))
    const contractsDir = path.join(root, 'policy', 'capabilities', 'roles')
    for (const dir of [root, path.join(root, 'policy'), path.join(root, 'policy', 'capabilities'), contractsDir]) {
      const st = fs.lstatSync(dir)
      if (!st.isDirectory() || st.isSymbolicLink() || fs.realpathSync(dir) !== dir) throw new Error('unsafe')
    }
    const names = fs.readdirSync(contractsDir).filter(name => /^[A-Za-z0-9_-]{1,80}\.json$/.test(name)).slice(0, 257)
    if (names.length > 256) return { status: 'too_many_contracts', contracts: [] as any[] }
    const contracts = [] as any[]
    for (const name of names) {
      const file = path.join(contractsDir, name)
      try {
        const before = fs.lstatSync(file)
        if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > 65536 || fs.realpathSync(file) !== file) continue
        const fd = fs.openSync(file, 'r')
        let bytes: Buffer
        try {
          const opened = fs.fstatSync(fd)
          if (!opened.isFile() || opened.nlink !== 1 || opened.dev !== before.dev || opened.ino !== before.ino || opened.size !== before.size) continue
          bytes = fs.readFileSync(fd)
          const after = fs.fstatSync(fd)
          if (bytes.length !== opened.size || after.size !== opened.size || after.nlink !== 1) continue
        } finally { fs.closeSync(fd) }
        const value = JSON.parse(bytes!.toString('utf8'))
        if (!value || Array.isArray(value) || typeof value !== 'object' || value.schemaVersion !== 1 || value.name !== name.slice(0, -5)) continue
        contracts.push(value)
      } catch { /* Invalid, linked or concurrently changed contracts are skipped. */ }
    }
    return { status: 'read', contracts }
  } catch { return { status: 'unavailable', contracts: [] as any[] } }
}

export function inspectLocalRuntime(pi: any, agentDir?: string) {
  const all = pi.getAllTools?.() ?? []
  const active = pi.getActiveTools?.() ?? []
  const source = readProductionContracts(agentDir)
  const checks = source.contracts.map((contract: any) => {
    const allowed = Array.isArray(contract.allowedModels) ? contract.allowedModels : []
    const validAllowed = allowed.length > 0 && allowed.length <= 32 && allowed.every((model: unknown) => typeof model === 'string' && model.length > 0 && model.length <= 200) && new Set(allowed).size === allowed.length
    const validDefault = typeof contract.defaultModel === 'string' && allowed.includes(contract.defaultModel)
    return { modelPolicy: validAllowed && validDefault, toolCount: Array.isArray(contract.tools) ? contract.tools.filter((x: unknown) => typeof x === 'string').length : 0 }
  })
  const uniqueRoleTools = new Set(source.contracts.flatMap((c: any) => Array.isArray(c.tools) ? c.tools.filter((x: unknown) => typeof x === 'string' && safeName(x)) : []))
  return {
    schema: 'neopi-local-inspection/v1',
    runtime: { registeredToolCount: all.length, activeToolCount: active.length },
    roleContracts: { status: source.status, count: source.contracts.length, distinctDeclaredToolCount: uniqueRoleTools.size, modelPolicyPassed: checks.filter(x => x.modelPolicy).length, modelPolicyFailed: checks.filter(x => !x.modelPolicy).length },
    targetReachability: 'UNKNOWN', accessAssessment: 'not_assessed',
  }
}

export function verifyLocalRuntime(pi: any, agentDir?: string) {
  const inspected = inspectLocalRuntime(pi, agentDir)
  const roles = inspected.roleContracts
  const pass = roles.status === 'read' && roles.count > 0 && roles.modelPolicyFailed === 0
  return { schema: 'neopi-local-verification/v1', pass, checks: { toolRegistryObserved: inspected.runtime.registeredToolCount >= 0, contractsReadable: roles.status === 'read', contractsPresent: roles.count > 0, allDefaultModelsAllowed: roles.modelPolicyFailed === 0 }, runtime: inspected.runtime, roleContracts: roles, targetReachability: 'UNKNOWN', accessAssessment: 'not_assessed' }
}

export function initNeoPiUtilities(pi: any, inputs: any = {}) {
  const caps = {
    requested: Array.isArray(inputs.requested) ? inputs.requested : [],
    installed: Array.isArray(inputs.installed) ? inputs.installed : [],
    policy: Array.isArray(inputs.policy) ? inputs.policy : [],
    approved: Array.isArray(inputs.approved) ? inputs.approved : [],
  }
  pi.registerTool({
    name: 'neopi_doc_text_inspect', label: 'Inspect supplied document text',
    description: 'Measure text supplied directly in this call and list Markdown headings. Does not read files, render, convert, OCR, or contact services.',
    parameters: { type: 'object', additionalProperties: false, required: ['text'], properties: { text: { type: 'string', maxLength: 16000 } } },
    async execute(_id: string, args: any, signal?: AbortSignal) { signal?.throwIfAborted(); return reply(measureDocumentText(args.text)) },
  })
  pi.registerTool({
    name: 'neopi_capability_lens', label: 'Runtime capability lens',
    description: 'Report current Pi tool registration and active state. Does not inspect role files, private settings, MCP caches, command paths, or remote targets.',
    parameters: { type: 'object', additionalProperties: false, properties: { requiredTools: { type: 'array', maxItems: 32, items: { type: 'string', maxLength: 100 } } } },
    async execute(_id: string, args: any, signal?: AbortSignal, _update?: any, ctx?: any) {
      signal?.throwIfAborted()
      return reply(buildCapabilityLens(pi, args.requiredTools, Array.isArray(ctx?.tools) ? ctx.tools.map((x: any) => x.name) : undefined))
    },
  })
  pi.registerTool({
    name: 'neopi_capability_preflight', label: 'Capability preflight',
    description: 'Show the configured requested/installed/policy/approved capability intersection and runtime tool availability. Configuration must be provided by the host; no private files are read.',
    parameters: { type: 'object', additionalProperties: false, properties: { requiredTools: { type: 'array', maxItems: 32, items: { type: 'string', maxLength: 100 } } } },
    async execute(_id: string, args: any, signal?: AbortSignal, _update?: any, ctx?: any) {
      signal?.throwIfAborted()
      const runtime = buildCapabilityLens(pi, args.requiredTools, Array.isArray(ctx?.tools) ? ctx.tools.map((x: any) => x.name) : undefined)
      return reply({ schema: 'neopi-capability-preflight/v1', effectiveCapabilities: effectiveCapabilities(caps), runtime, targetReachability: 'UNKNOWN', accessAssessment: 'not_assessed' })
    },
  })
  pi.registerCommand?.('pi-inspect', {
    description: 'Owner-local read-only summary of runtime tool counts and production role model policy.',
    handler: async (_args: string, ctx: any) => {
      const report = inspectLocalRuntime(pi, process.env.PI_CODING_AGENT_DIR)
      if (ctx?.hasUI) await ctx.ui.notify(JSON.stringify(report, null, 2), 'info')
      return report
    },
  })
  pi.registerCommand?.('pi-verify', {
    description: 'Owner-local deterministic check of production role defaultModel against allowedModels.',
    handler: async (_args: string, ctx: any) => {
      const report = verifyLocalRuntime(pi, process.env.PI_CODING_AGENT_DIR)
      if (ctx?.hasUI) await ctx.ui.notify(JSON.stringify(report, null, 2), report.pass ? 'info' : 'warning')
      return report
    },
  })
}

export default function register(pi: any) { initNeoPiUtilities(pi) }
