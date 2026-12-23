import {profileRoot} from '../profile.mjs'
import {readMode,setMode,saveRule,readRules} from '../core/prompt.mjs'
import {inspectOutbound} from '../outbound.mjs'

const modes=['personal','balanced','swarm','research','engineering','custom']
export function registerPolicies(pi:any,getApplied:()=>any=()=>undefined){
  pi.registerCommand('mode',{description:'Choose how NeoPi plans and delegates work',handler:async(_:string,ctx:any)=>{
    if(!ctx.hasUI)return
    const mode=await ctx.ui.select('Режим работы · '+readMode(profileRoot()),modes)
    if(mode)setMode(profileRoot(),mode)
  }})
  pi.registerCommand('policies',{description:'Local policy inventory',handler:async(_:string,ctx:any)=>{
    const applied=getApplied()
    const personal=applied?.personal??[]
    const rows=applied
      ? ['Политики ядра: '+applied.coreScopes.join(', ')+(applied.procedures?' · с процедурами':' · без процедур'),
         'Применённые личные правила: '+(personal.length?personal.map((r:any)=>`${r.scope}:${r.id}`).join(', '):'нет')]
      : ['Состав инструкций ещё не собран для запроса. Выполните запрос и проверьте снова.']
    const stored=readRules(profileRoot()).rules
    rows.push('Сохранено правил: '+stored.length+(stored.length?' · '+stored.map((r:any)=>r.id).join(', '):''))
    if(ctx.hasUI)ctx.ui.notify(rows.join('\n'),'info')
  }})
  pi.registerTool({
    name:'neopi_policy',label:'Propose a personal rule',
    description:'Propose a permanent owner preference, procedure or policy only when requested. Requires a local owner confirmation. No tool privileges. A temporary task constraint stays in the task.',
    parameters:{type:'object',additionalProperties:false,required:['id','scope','kind','text'],properties:{
      priorVersion:{type:'integer',minimum:1},id:{type:'string'},scope:{type:'string',enum:['global','project','role']},role:{type:'string'},
      kind:{type:'string',enum:['policy','preference','procedure']},text:{type:'string',maxLength:8000},
      priority:{type:'integer'},extends:{type:'array',items:{type:'string'}},conflicts:{type:'array',items:{type:'string'}},
      operations:{type:'array',items:{type:'string'}},tools:{type:'array',items:{type:'string'}}
    }},
    async execute(_:string,input:any,signal:AbortSignal,_update:any,ctx:any){
      if(!ctx.hasUI||typeof ctx.ui?.confirm!=='function'||!inspectOutbound(input).ok)throw Error('Use a local owner session and a rule without secrets or private paths.')
      const {id,scope,kind,text,role,priority,operations,tools}=input
      const rule={id,scope,kind,text,version:(input.priorVersion??0)+1,priority,role:scope==='role'?role:undefined,
        activation:{operations,tools},extends:input.extends,conflicts:input.conflicts,
        project:scope==='project'?ctx.cwd:undefined}
      const before=readRules(profileRoot()).rules.find((r:any)=>r.id===id)
      const ok=await ctx.ui.confirm('Сохранить постоянное правило? Потребуется согласие затронутых ролей.',JSON.stringify({before,proposed:rule},null,2))
      signal?.throwIfAborted()
      if(ok)saveRule(profileRoot(),rule,input.priorVersion)
      return {content:[{type:'text',text:ok?'Saved for next request. Review affected model permissions.':'Declined.'}],details:{saved:!!ok}}
    }
  })
}
