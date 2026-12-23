import mode from './node_modules/context-mode/pi/index.js'
import {loadChildCapabilityGuard} from './swarm/src/capabilities/child-guard.ts'
import {guard} from './controls/guard.mjs'
import {auditScript} from './controls/ps-audit.mjs'
import {resolve} from 'node:path'
export default function neoPiContext(pi:any) {
  const role=process.env.PI_SUBAGENT_AGENT
  if(!role)return
  const bound=loadChildCapabilityGuard()
  const ext=resolve(process.env.NEOPI_BRIDGE!,'..','selective.ts')
  if(!bound?.contract.tools.includes('ctx_search'))return
  if(!bound.contract.extensions.some(p=>resolve(p)===ext)||!bound.contract.tools.includes('ctx_search'))throw Error('Missing Context Mode binding')
  mode(new Proxy(pi,{get(target,key) {
    if(key==='on')return (event:string,fn:any)=>{
      if(event==='before_agent_start')target.on(event,async(e:any,ctx:any)=>{await fn({...e,prompt:''},ctx)})
      if(event==='session_shutdown')target.on(event,fn)
    }
    if(key==='registerTool')return (tool:any)=>{
      if(!['ctx_execute','ctx_search'].includes(tool.name)||!bound.contract.tools.includes(tool.name))return
      target.registerTool({...tool,description:tool.description+' Only trusted local data via PowerShell with file and $env:CTX_FILE. No instructions, network or writes.',execute(id:string,args:any,...rest:any[]){
        const gate=guard({role,tool:tool.name,args,cwd:process.env.NEOPI_WORK,profile:{contextRoles:[role],localAnalysis:true,auditScript}})
        if(gate.block)throw Error(gate.reason)
        return tool.execute(id,tool.name==='ctx_search'?{...args,scope:'session'}:args,...rest)
      }})
    }
    return Reflect.get(target,key)
  }}))
}
