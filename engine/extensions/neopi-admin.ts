import {inspect,plan,validate,apply,verify,rollback,rollbackConfirmation} from '../runtime/admin.mjs'
import {profileRoot} from '../profile.mjs'

const reply=(data:any)=>({content:[{type:'text',text:JSON.stringify(data)}],details:{}})
const preview=(value:any)=>JSON.stringify(value,null,2).replace(/[\u202a-\u202e\u2066-\u2069]/g,'?')

export function initNeoPiAdmin(pi:any,profileDir:string){
  let pending:any,receipt:any
  pi.registerTool({
    name:'pi_admin',label:'Pi Admin',
    description:[
      'Inspect profile metadata, propose changes, validate the pending plan or verify the last receipt.',
      'Only a local owner can approve via /admin approve <confirmation>. Never grant tools.',
      'For agent, use a user- name and text containing JSON {purpose,tasks:string[],criteria:string[],knowledge?:[{source,text}]}.',
      'To update an existing user role, use JSON {action:"learn",source,text}, {action:"enable"} or {action:"disable"}.',
      'For instruction, use a role name and plain text. For skill, use a slug and JSON text',
      '{role,skill,source,text,examples:[{input,expected,actual},...]}, with at least two distinct checked examples.'
    ].join(' '),
    parameters:{type:'object',properties:{
      action:{type:'string',enum:['inspect','plan','validate','verify']},
      changes:{type:'array',minItems:1,maxItems:100,items:{
        type:'object',properties:{kind:{type:'string',enum:['agent','instruction','skill']},name:{type:'string'},text:{type:'string'}},
        required:['kind','name','text'],additionalProperties:false
      }}
    },required:['action'],additionalProperties:false},
    async execute(_id:any,a:any){
      if(a.action==='inspect')return reply(inspect(profileDir))
      if(a.action==='plan'){
        pending=plan(profileDir,a.changes)
        return reply({confirmation:pending.confirmation,changes:pending.ops.map(({kind,name,prior,next}:any)=>({kind,name,prior,next}))})
      }
      if(a.action==='validate'&&pending)return reply(validate(profileDir,pending))
      if(a.action==='verify'&&receipt)return reply(verify(profileDir,receipt))
      throw Error('No matching local plan or receipt')
    }
  })
  pi.registerCommand('admin',{
    description:'Pi Admin · /admin review | approve <hash> | rollback <hash>',
    handler:async(arg:string,ctx:any)=>{
      if(!ctx.hasUI)throw Error('Local interactive approval required')
      const [action,token,...extra]=arg.trim().split(/\s+/)
      if(action==='review'&&pending)return ctx.ui.notify(preview(pending.ops),'info')
      if(action==='approve'&&pending&&token===pending.confirmation&&!extra.length){
        const proposed=pending
        validate(profileDir,proposed)
        if(await ctx.ui.confirm('Применить изменения Pi Admin?',preview(proposed.ops))!==true)return
        if(pending!==proposed)throw Error('Plan changed during approval')
        receipt=apply(profileDir,proposed,token)
        pending=undefined
        const valid=verify(profileDir,receipt).valid
        ctx.ui.notify('Проверка '+(valid?'пройдена':'не пройдена')+'. Перезапустите NeoPi для обновления каталога. Откат в этой сессии — /admin rollback '+rollbackConfirmation(receipt),valid?'info':'error')
        return
      }
      if(action==='rollback'&&receipt&&token===rollbackConfirmation(receipt)&&!extra.length){
        const current=receipt
        if(await ctx.ui.confirm('Откатить изменения Pi Admin?',preview(current.records))!==true)return
        rollback(profileDir,current,token)
        receipt=undefined
        ctx.ui.notify('Изменения отменены. Перезапустите NeoPi.','info')
        return
      }
      ctx.ui.notify('Проверьте план и его хеш через /admin review.','warning')
    }
  })
}

export default function register(pi:any){
  if(!process.env.PI_SUBAGENT_AGENT)initNeoPiAdmin(pi,profileRoot())
}
