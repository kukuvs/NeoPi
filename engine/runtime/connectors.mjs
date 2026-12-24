import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { execFile } from 'node:child_process'
import { spawn } from 'node:child_process'
import { promisify } from 'node:util'
import path from 'node:path'

const execFileAsync = promisify(execFile)
const ID = /^[a-z][a-z0-9._-]{0,79}$/
const MAX_OUTPUT = 16_384
const PRIVATE_VALUE = /(?:\b(?:api[_-]?key|access[_-]?token|password|secret|private[_-]?key)\b\s*[:=]\s*\S+|\bbearer\s+[a-z0-9._~+/-]{8,})/i
function connectorEnvironment() {
  const env = {}
  for (const key of ['PATH', 'Path', 'SystemRoot', 'WINDIR', 'USERPROFILE', 'HOME', 'SSH_AUTH_SOCK']) if (process.env[key]) env[key] = process.env[key]
  return env
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]))
  return value
}
export function connectorOperationHash(role, operation) {
  if (typeof role !== 'string' || !ID.test(role)) throw new Error('Invalid role')
  return createHash('sha256').update(JSON.stringify({ version: 1, role, operation: canonical(operation) })).digest('hex')
}
export function connectorToolName(operationHash) {
  if (typeof operationHash !== 'string' || !/^[a-f0-9]{64}$/.test(operationHash)) throw new Error('Invalid connector operation hash')
  return `neopi_connector_${operationHash.slice(0, 16)}`
}
export function connectorRoleBindings(role, grants = []) {
  const entries = createConnectorEngine({ role, grants }).list()
  return { entries, tools: entries.map(x => connectorToolName(x.operationHash)), shell: entries.some(x => x.connector === 'shell' || x.connector === 'ssh') ? 'contractual' : 'none' }
}

export function validateConnectorOperation(operation) {
  if (!operation || typeof operation !== 'object' || Array.isArray(operation) || typeof operation.id !== 'string' || !ID.test(operation.id)) throw new Error('Invalid connector operation')
  if (PRIVATE_VALUE.test(JSON.stringify(operation))) throw new Error('Connector operation contains credential-like data')
  const { connector } = operation
  if (!['shell', 'ssh', 'mcp', 'web'].includes(connector)) throw new Error('Unknown connector')
  if (connector === 'shell') {
    if (typeof operation.executable !== 'string' || !/^(?:node|git|python|python3|pwsh|powershell)(?:\.exe)?$/i.test(operation.executable) || !Array.isArray(operation.args) || operation.args.length > 16 || operation.args.some(x => typeof x !== 'string' || x.length > 256 || /[\r\n\0]/.test(x))) throw new Error('Unsafe shell operation')
    if (operation.cwd !== undefined && (typeof operation.cwd !== 'string' || !operation.cwd || operation.cwd.length > 512)) throw new Error('Invalid shell working directory')
  } else if (connector === 'ssh') {
    if(operation.bridgeUrl!==undefined && (typeof operation.bridgeUrl!=='string'||!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/mcp$/.test(operation.bridgeUrl)||!new URL(operation.bridgeUrl).port))
      throw Error('Invalid local SSH bridge address')
    if (typeof operation.host !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}$/.test(operation.host) || typeof operation.remoteCommand !== 'string' || !operation.remoteCommand || operation.remoteCommand.length > 512 || /[\r\n\0]/.test(operation.remoteCommand)) throw new Error('Unsafe SSH operation')
  } else if (connector === 'mcp') {
    if(operation.transport?.url!==undefined){
      const {url}=operation.transport
      if(typeof url!=='string'||!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/mcp$/.test(url)||new URL(url).port===''||
         Object.keys(operation.transport).length!==1||typeof operation.server!=='string'||!ID.test(operation.server)||
         operation.method!=='tools/list'||Object.keys(operation.inputSchema?.properties??{}).length)
        throw Error('Only local MCP discovery is supported for this transport')
      operation.inputSchema={type:'object',properties:{},additionalProperties:false}
      return operation
    }
    if (typeof operation.server !== 'string' || !ID.test(operation.server) || typeof operation.method !== 'string' || !ID.test(operation.method) || !operation.transport || typeof operation.transport !== 'object') throw new Error('Invalid MCP operation')
    if (typeof operation.transport.command !== 'string' || !/^(?:node|python|python3)(?:\.exe)?$/i.test(operation.transport.command) || !Array.isArray(operation.transport.args) || operation.transport.args.length > 16 || operation.transport.args.some(x => typeof x !== 'string' || x.length > 256 || /[\r\n\0]/.test(x))) throw new Error('Unsafe MCP stdio transport')
    const schema = operation.inputSchema ?? { type: 'object', properties: {}, additionalProperties: false }
    if (schema.type !== 'object' || !schema.properties || typeof schema.properties !== 'object' || Array.isArray(schema.properties) || Object.keys(schema.properties).length > 16 || schema.additionalProperties !== false || (schema.required !== undefined && (!Array.isArray(schema.required) || schema.required.some(k => typeof k !== 'string' || !Object.hasOwn(schema.properties, k))))) throw new Error('Unsafe MCP input schema')
    for (const [key, spec] of Object.entries(schema.properties)) if (!ID.test(key) || !spec || !['string', 'number', 'boolean'].includes(spec.type) || (spec.maxLength !== undefined && (!Number.isInteger(spec.maxLength) || spec.maxLength < 0 || spec.maxLength > 2048))) throw new Error('Unsafe MCP input field')
    operation.inputSchema = schema
  } else if (connector === 'web') {
    let url
    try { url = new URL(operation.url) } catch { throw new Error('Invalid web URL') }
    if (url.protocol !== 'https:' || url.username || url.password || url.hash || typeof operation.url !== 'string' || operation.url.length > 2048) throw new Error('Unsafe web operation')
  }
  return operation
}

function createInvoker(operation, adapters, limits) {
  switch (operation.connector) {
    case 'shell': return async () => {
      try {
        const { stdout, stderr } = await execFileAsync(operation.executable, operation.args, { cwd: operation.cwd, env: connectorEnvironment(), shell: false, windowsHide: true, timeout: limits.timeoutMs, maxBuffer: MAX_OUTPUT })
        return { stdout: stdout.slice(0, MAX_OUTPUT), stderr: stderr.slice(0, MAX_OUTPUT) }
      } catch { throw new Error('Shell operation failed') }
    }
    case 'ssh': return async () => {
      if(operation.bridgeUrl)return localMcp(operation.bridgeUrl,limits.timeoutMs,adapters.fetch??globalThis.fetch,operation)
      const systemRoot = process.env.SystemRoot ?? process.env.WINDIR
      if (process.platform !== 'win32' || !systemRoot) throw new Error('SSH operation failed')
      const executable = path.win32.join(systemRoot, 'System32', 'OpenSSH', 'ssh.exe')
      const args = ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=3', '-o', 'StrictHostKeyChecking=yes', '-o', 'ClearAllForwardings=yes', '-o', 'PermitLocalCommand=no', '--', operation.host, operation.remoteCommand]
      try {
        // Windows OpenSSH resolves the system configuration under ProgramData even for -G.
        const env = connectorEnvironment()
        if (process.env.ProgramData) env.ProgramData = process.env.ProgramData
        const result = adapters.ssh?.run ? await adapters.ssh.run(args, { executable, env, timeoutMs: limits.timeoutMs }) : await execFileAsync(executable, args, { env, shell: false, windowsHide: true, timeout: limits.timeoutMs, maxBuffer: MAX_OUTPUT })
        return { stdout: String(result.stdout ?? '').slice(0, MAX_OUTPUT), stderr: String(result.stderr ?? '').slice(0, MAX_OUTPUT),
          ...(!adapters.ssh?.run ? { transport: 'OpenSSH' } : {}) }
      } catch { throw new Error('SSH operation failed') }
    }
    case 'mcp': return async input => {
      if(operation.transport.url)return localMcp(operation.transport.url,limits.timeoutMs,adapters.fetch??globalThis.fetch)
      const transport = adapters.mcp?.[operation.server]
      if (transport && typeof transport.call === 'function') return transport.call(operation.method, input)
      return callMcpStdio(operation.transport, operation.method, input, limits.timeoutMs)
    }
    case 'web': return async () => {
      const fetchImpl = adapters.fetch ?? globalThis.fetch
      const response = await fetchImpl(operation.url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(limits.timeoutMs), headers: { accept: 'application/json, text/plain;q=0.9' } })
      if (!response.ok) throw new Error(`Web request failed (${response.status})`)
      const chunks=[]
      let size=0
      for await(const chunk of response.body??[]){
        size+=chunk.byteLength
        if(size>MAX_OUTPUT)throw new Error('Web response exceeds limit')
        chunks.push(chunk)
      }
      const body=Buffer.concat(chunks).toString('utf8')
      return { status: response.status, contentType: response.headers.get('content-type')?.slice(0, 100) ?? '', body }
    }
  }
}

async function localMcp(url,timeoutMs,send,ssh){
  const signal=AbortSignal.timeout(timeoutMs)
  let version='2025-03-26'
  const headers={'content-type':'application/json',accept:'application/json, text/event-stream'}
  async function post(method,id,params){
    const response=await send(url,{method:'POST',redirect:'error',signal,headers:{...headers},
      body:JSON.stringify({jsonrpc:'2.0',method,id,params})})
    if(!response.ok)throw Error('Local MCP HTTP '+response.status)
    if(id===1){
      const session=response.headers.get('mcp-session-id')
      if(session)headers['mcp-session-id']=session
    }
    if(!id){await response.body?.cancel();return}
    const stream=response.headers.get('content-type')?.includes('text/event-stream')
    let text='',bytes=0
    const decoder=new TextDecoder()
    const result=data=>{
      const message=JSON.parse(data)
      if(message.id!==id)return
      if(message.error||!message.result)throw Error('Local MCP request rejected')
      return message.result
    }
    for await(const chunk of response.body){
      bytes+=chunk.byteLength
      if(bytes>1048576)throw Error('MCP catalog too large')
      text+=decoder.decode(chunk,{stream:true})
      if(stream){
        const events=text.split(/\r?\n\r?\n/)
        text=events.pop()
        for(const event of events){
          const data=event.split(/\r?\n/).filter(x=>x.startsWith('data:')).map(x=>x.slice(5)).join('\n')
          if(data){const value=result(data);if(value)return value}
        }
      }
    }
    if(!stream)return result(text+decoder.decode())
    throw Error('Incomplete MCP response')
  }
  try{
    const init=await post('initialize',1,{protocolVersion:version,capabilities:{},clientInfo:{name:'NeoPi',version:'2.5.2'}})
    if(!/^\d{4}-\d{2}-\d{2}$/.test(init?.protocolVersion))throw Error('Invalid protocol')
    headers['mcp-protocol-version']=init.protocolVersion
    await post('notifications/initialized')
    if(ssh){
      const reply=await post('tools/call',2,{name:'execute_command',arguments:{target:ssh.host,command:ssh.remoteCommand,use_sudo:false,timeout_sec:Math.max(1,Math.floor(timeoutMs/1000)-2)}})
      if(reply?.isError)throw Error()
      const result=reply.structuredContent??JSON.parse(reply.content[0].text)
      if(result.ok===false&&['TARGET_NOT_RESOLVED','SSH_CONNECTION_FAILED','SSH_TIMEOUT','REMOTE_COMMAND_FAILED','COMMAND_BLOCKED'].includes(result.code))throw Object.assign(Error(),{bridgeCode:result.code})
      if(result.ok!==true||result.exit_code!==0||result.target!==ssh.host||result.command!==ssh.remoteCommand||result.use_sudo!==false)throw Error()
      return {stdout:String(result.stdout??'').slice(0,MAX_OUTPUT),stderr:String(result.stderr??'').slice(0,MAX_OUTPUT)}
    }
    const catalog=await post('tools/list',2,{})
    if(!Array.isArray(catalog?.tools))throw Error('Invalid catalog')
    return {tools:catalog.tools.length,more:!!catalog.nextCursor}
  }catch(e){throw Error((ssh?'Local SSH bridge operation failed':'Local MCP discovery failed')+(signal.aborted?' (timeout)':e.bridgeCode?' ('+e.bridgeCode+')':''))}
}

function callMcpStdio(transport, method, input, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn(transport.command, transport.args, { env: connectorEnvironment(), shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    let buffer = '', settled = false
    const finish = (error, value) => { if (settled) return; settled = true; clearTimeout(timer); try { child.kill() } catch {}; error ? reject(error) : resolve(value) }
    const timer = setTimeout(() => finish(new Error('MCP operation timed out')), timeoutMs)
    const write = message => child.stdin.write(JSON.stringify(message) + '\n')
    child.stdout.setEncoding('utf8')
    child.stdin.on('error', () => finish(new Error('MCP transport failed')))
    child.stdout.on('data', chunk => {
      buffer += chunk
      if (buffer.length > MAX_OUTPUT) return finish(new Error('MCP response exceeds limit'))
      let end
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end); buffer = buffer.slice(end + 1)
        let message
        try { message = JSON.parse(line) } catch { continue }
        if (message.id === 1) {
          if (message.error) return finish(new Error('MCP initialization failed'))
          write({ jsonrpc: '2.0', method: 'notifications/initialized' })
          write({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: method, arguments: input } })
        } else if (message.id === 2) {
          if (message.error || message.result?.isError) return finish(new Error('MCP tool call failed'))
          return finish(null, message.result)
        }
      }
    })
    child.once('error', () => finish(new Error('MCP transport failed')))
    child.once('exit', code => { if (!settled && code !== 0) finish(new Error('MCP server exited')) })
    write({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'NeoPi', version: '1' } } })
  })
}

/** Local owner-created grants only. The engine never creates grants from role requests. */
export function createConnectorEngine({ role, grants = [], adapters = {}, timeoutMs = 5_000, policyFile } = {}) {
  if (typeof role !== 'string' || !ID.test(role)) throw new Error('Invalid role')
  if (!Array.isArray(grants) || !Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30_000) throw new Error('Invalid connector policy')
  const active = new Map()
  for (const grant of grants) {
    if (!grant || grant.role !== role || grant.approved !== true) continue
    const operation = validateConnectorOperation(structuredClone(grant.operation))
    const hash = connectorOperationHash(role, operation)
    if (grant.operationHash !== hash || active.has(operation.id)) throw new Error('Connector grant hash mismatch or duplicate operation')
    active.set(operation.id, { operation, invoke: createInvoker(operation, adapters, { timeoutMs }) })
  }
  return Object.freeze({
    list: () => [...active].map(([id, x]) => ({ id, connector: x.operation.connector, inputSchema: x.operation.inputSchema, operationHash: connectorOperationHash(role, x.operation) })),
    invoke: async (id, input = {}) => {
      const entry = active.get(id)
      if (!entry) throw new Error('Connector operation denied')
      if (policyFile) {
        try {
          const stat = fs.lstatSync(policyFile)
          if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || fs.realpathSync.native(policyFile) !== policyFile || stat.size > 1_048_576) throw new Error()
          const current = JSON.parse(fs.readFileSync(policyFile, 'utf8'))
          const hash = connectorOperationHash(role, entry.operation)
          if (current?.schemaVersion !== 1 || !Array.isArray(current.grants) || !current.grants.some(g => g?.role === role && g?.approved === true && g?.operationHash === hash)) throw new Error()
        } catch { throw new Error('Connector operation revoked or policy unavailable') }
      }
      if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length > 8) throw new Error('Invalid connector input')
      if (entry.operation.connector !== 'mcp' && Object.keys(input).length) throw new Error('Operation takes no input')
      if (entry.operation.connector === 'mcp') {
        const schema = entry.operation.inputSchema
        if (Object.keys(input).some(k => !Object.hasOwn(schema.properties, k)) || (schema.required ?? []).some(k => !Object.hasOwn(input, k))) throw new Error('MCP input is outside the approved schema')
        for (const [key, value] of Object.entries(input)) {
          const spec = schema.properties[key]
          if (typeof value !== spec.type || (spec.type === 'string' && (value.length > (spec.maxLength ?? 512) || /[\0]/.test(value))) || (spec.type === 'number' && !Number.isFinite(value))) throw new Error('Invalid MCP input value')
        }
      }
      return entry.invoke(input)
    },
  })
}

export function registerConnectorTools(pi, engine) {
  if (!pi || typeof pi.registerTool !== 'function' || !engine || typeof engine.list !== 'function') throw new Error('Invalid connector registration')
  // The extension loader cannot call Pi action methods until session_start.
  const names = [], seen = new Set()
  for (const entry of engine.list()) {
    const name = connectorToolName(entry.operationHash)
    if (seen.has(name)) throw new Error('Connector tool name collision')
    seen.add(name)
    const properties = entry.connector === 'mcp' ? entry.inputSchema.properties : {}
    pi.registerTool({ name, label: `Approved ${entry.connector} operation`, description: `Run locally approved operation ${entry.id}.`, parameters: { type: 'object', properties, required: entry.connector === 'mcp' ? (entry.inputSchema.required ?? []) : [], additionalProperties: false }, async execute(_callId, input) { const result = await engine.invoke(entry.id, input); return { content: [{ type: 'text', text: JSON.stringify(result).slice(0, MAX_OUTPUT) }], details: { operation: entry.id, connector: entry.connector } } } })
    names.push(name)
  }
  return names
}
