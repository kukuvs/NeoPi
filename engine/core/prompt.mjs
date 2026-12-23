import fs from 'node:fs'
import path from 'node:path'
import {randomBytes} from 'node:crypto'
import assert from 'node:assert/strict'
import {selectScopes} from './resolve.mjs'
import {authorize} from './runtime.mjs'


const MODES=new Set(['personal','balanced','swarm','research','engineering','custom'])
const DIR='prompt', FILE='policies.json', MODE='mode.json'
const BUILTIN={
 personal:'Работай в текущей роли без запуска других агентов. Если задача требует чужих полномочий, останови зависимое действие и объясни причину.',
 balanced:'Отвечай напрямую на вопросы и простые задачи. Привлекай специалистов при необходимости отдельного инструмента, независимой проверки или параллельной работы.',
 swarm:'Для составной задачи выдели независимые потоки и выполняй их параллельно в пределах бюджета. Сверяй результаты и закрывай граф только после проверки.',
 research:'Разделяй подтверждённые сведения, источники и выводы. Для спорных утверждений запроси независимую сверку. Обозначай неопределённость.',
 engineering:'Сначала установи причину и границы изменения. Разделяй реализацию и ревью для рискованных изменений, проверяй совместимость и воспроизводимость.',
 custom:''
}
const norm=s=>String(s??'').normalize('NFKC').trim().replace(/\s+/gu,' ').toLocaleLowerCase('en-US')
function safeDir(profile,create=false){
 assert(typeof profile==='string'&&path.isAbsolute(profile),'Expected absolute profile path')
 const dir=path.join(profile,DIR)
 if(create&&!fs.existsSync(dir))fs.mkdirSync(dir,{mode:0o700})
 if(!fs.existsSync(dir))return dir
 const st=fs.lstatSync(dir);assert(st.isDirectory()&&!st.isSymbolicLink(),'Unsafe prompt policy directory')
 assert(fs.realpathSync.native(dir)===dir,'Redirected prompt policy directory')
 return dir
}
export function readRules(profile){
 const file=path.join(safeDir(profile),FILE)
 if(!fs.existsSync(file))return {schemaVersion:1,rules:[]}
 const st=fs.lstatSync(file);assert(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&st.size<=1024*1024,'Unsafe prompt policy file')
 assert(fs.realpathSync.native(file)===file,'Redirected prompt policy file')
 const data=JSON.parse(fs.readFileSync(file,'utf8'))
 assert(data.schemaVersion===1&&Array.isArray(data.rules),'Invalid prompt policy schema')
 assert(new Set(data.rules.map(r=>r.id)).size===data.rules.length,'Duplicate rule identifier')
 return data
}
function validate(rule){
 assert(rule&&typeof rule==='object'&&!Array.isArray(rule),'Invalid prompt rule')
 assert(typeof rule.id==='string'&&/^[a-z][a-z0-9-]{0,47}$/.test(rule.id),'Invalid prompt rule id')
 assert(typeof rule.text==='string'&&rule.text.trim()&&rule.text.length<=8000&&!/[\0]/.test(rule.text),'Invalid prompt rule text')
 assert(['global','project','role'].includes(rule.scope),'Invalid prompt rule scope')
 assert(['policy','preference','procedure'].includes(rule.kind??'preference'),'Invalid prompt rule kind')
 if(rule.scope==='role')assert(typeof rule.role==='string'&&/^[a-z][a-z0-9-]{0,47}$/.test(rule.role),'Invalid role scope')
 if(rule.scope==='project')assert(typeof rule.project==='string'&&path.isAbsolute(rule.project),'Invalid project scope')
 assert(Number.isInteger(rule.priority??0)&&(rule.priority??0)>=-1000&&(rule.priority??0)<=1000,'Invalid priority')
 if(rule.version!==undefined)assert(typeof rule.version==='string'||Number.isInteger(rule.version),'Invalid rule version')
 if(rule.extends!==undefined)assert(Array.isArray(rule.extends)&&rule.extends.length<=32&&rule.extends.every(x=>typeof x==='string'&&/^[a-z][a-z0-9-]{0,47}$/.test(x)),'Invalid rule inheritance')
 if(rule.conflicts!==undefined)assert(Array.isArray(rule.conflicts)&&rule.conflicts.length<=32&&rule.conflicts.every(x=>typeof x==='string'&&/^[a-z][a-z0-9-]{0,47}$/.test(x)),'Invalid rule conflicts')
 if(rule.estimate!==undefined)assert(Number.isInteger(rule.estimate)&&rule.estimate>=0&&rule.estimate<=8000,'Invalid token estimate')
 const a=rule.activation??{};assert(a&&typeof a==='object'&&!Array.isArray(a),'Invalid activation')
 for(const k of ['roles','intents','tools','operations','previous'])if(a[k]!==undefined)assert(Array.isArray(a[k])&&a[k].length<=64&&a[k].every(x=>typeof x==='string'&&x.length<=160),'Invalid activation '+k)
 return {...rule,kind:rule.kind??'preference',version:rule.version??1,priority:rule.priority??0,activation:a}
}
function active(r,c){
 if(r.scope==='role'&&r.role!==c.role)return false
 if(r.scope==='project'&&path.resolve(r.project)!==path.resolve(c.cwd||'.'))return false
 const a=r.activation||{}
 const checks=[['roles',[c.role]],['intents',[c.intent,c.prompt]],['tools',[c.tool]],['operations',[c.operation]],['previous',[c.previous]]]
 for(const [key,vals] of checks)if(a[key]?.length&&!a[key].some(x=>vals.some(v=>v!==undefined&&norm(v)===norm(x))))return false
 return true
}
export function readMode(profile){
 const dir=safeDir(profile),file=path.join(dir,MODE)
 if(!fs.existsSync(file))return 'balanced'
 const st=fs.lstatSync(file);assert(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&st.size<256,'Unsafe prompt mode file')
 const x=JSON.parse(fs.readFileSync(file,'utf8'));assert(x.schemaVersion===1&&MODES.has(x.mode),'Invalid prompt mode');return x.mode
}
export function setMode(profile,mode){
 assert(MODES.has(mode),'Invalid prompt mode');const dir=safeDir(profile,true),file=path.join(dir,MODE),tmp=path.join(dir,'.mode-'+randomBytes(8).toString('hex'))
 fs.writeFileSync(tmp,JSON.stringify({schemaVersion:1,mode})+'\n',{flag:'wx',mode:0o600});fs.renameSync(tmp,file);return mode
}
export function saveRule(profile,rule,priorVersion){
 const value=validate(rule),dir=safeDir(profile,true),data=readRules(profile)
 const index=data.rules.findIndex(x=>x.id===value.id)
 if(priorVersion===undefined){
   assert(index===-1,'Prompt rule id already exists')
   data.rules.push(value)
 }else{
   assert(index!==-1&&String(data.rules[index].version??1)===String(priorVersion),'Rule changed. Review the current version.')
   assert(Number.isSafeInteger(Number(priorVersion))&&Number(value.version)===Number(priorVersion)+1,'Expected the next rule version')
   data.rules[index]=value
 }
 resolveInheritance(data.rules,data.rules)
 assert(Buffer.byteLength(JSON.stringify(data,null,2))<1024*1024,'Policy file too large')
 data.rules.sort((a,b)=>a.id.localeCompare(b.id))
 const file=path.join(dir,FILE),tmp=path.join(dir,'.policies-'+randomBytes(8).toString('hex'))
 fs.writeFileSync(tmp,JSON.stringify(data,null,2)+'\n',{flag:'wx',mode:0o600});fs.renameSync(tmp,file);return value.id
}
export function consentSuffix({profile,role,cwd=process.env.NEOPI_LAUNCH_CWD||process.cwd()}){
 const all=readRules(profile).rules.map(validate),rules=all.filter(r=>scopeActive(r,{role,cwd}))
 const effective=rules.filter(r=>!r.activation.roles?.length||r.activation.roles.includes(role))
 return effective.sort((a,b)=>a.priority-b.priority||a.id.localeCompare(b.id)).map(r=>JSON.stringify(r)).join('\n\n')
}
function scopeActive(r,c){return r.scope==='global'||r.scope==='role'&&r.role===c.role||r.scope==='project'&&path.resolve(r.project)===path.resolve(c.cwd||'.')}
function resolveInheritance(rules,all){
 const byId=new Map(all.map(r=>[r.id,r])),out=[],visiting=new Set(),done=new Set()
 const visit=r=>{if(done.has(r.id))return;if(visiting.has(r.id))throw Error('Prompt rule inheritance cycle');visiting.add(r.id)
  for(const id of r.extends||[]){const p=byId.get(id);assert(p,'Missing inherited prompt rule '+id);assert(p.scope==='global'||p.scope===r.scope&&p.role===r.role&&p.project===r.project,'Cannot inherit from another scope');visit(p)}
  visiting.delete(r.id);done.add(r.id);out.push(r)}
 for(const r of rules)visit(r);return out
}
function resolveConflicts(rules){
 const byId=new Map(rules.map(r=>[r.id,r])),removed=new Map()
 for(const r of rules)for(const id of r.conflicts||[]){const other=byId.get(id);if(!other)continue
  const winner=r.priority>other.priority?r:r.priority<other.priority?other:(r.id.localeCompare(other.id)<0?r:other),loser=winner===r?other:r
  removed.set(loser.id,{winner:winner.id,reason:`conflict with ${winner.id}`})
 }
 return {rules:rules.filter(r=>!removed.has(r.id)),removed}
}
export function canDelegate({profile,mode,prompt=''}){
 const selected=mode??readMode(profile);assert(MODES.has(selected),'Invalid prompt mode')
 if(selected==='personal')return false
 return !/\b(?:do not|don't|never) delegate\b|не делегируй|без делегирования/iu.test(prompt)
}
export function compose({profile,role='coordinator',prompt='',previous='',tool='',args,cwd='',mode,body='',personal=''}){
 assert(typeof role==='string'&&typeof prompt==='string'&&typeof body==='string','Invalid prompt inputs')
 const selectedMode=mode??readMode(profile);assert(MODES.has(selectedMode),'Invalid prompt mode')
 const input=prompt.trim()
 const intent=/^(?:explain|what is|how does|расскажи|объясни|что такое|как работает)/iu.test(input)?'explain':
  /(?:исправ|измени|напиши|создай|удали|редактируй|\b(?:write|edit|create|fix|delete)\b)/iu.test(input)?'change':
  /(?:проверь|оцени|аудит|сверь|\b(?:review|audit|verify|check)\b)/iu.test(input)?'review':
  /(?:запусти|выполни|отправь|опубликуй|\b(?:publish|execute|deploy|run)\b)/iu.test(input)?'execute':
  /(?:прочти|прочитай|открой|изучи|найди|\b(?:read|search|inspect)\b)/iu.test(input)?'read':'conversation'
 const data=readRules(profile),ctx={role,prompt,intent,previous,tool,operation:args?.operation,args,cwd}
 const scoped=data.rules.map(validate).filter(r=>scopeActive(r,ctx)),matched=scoped.filter(r=>active(r,ctx)),inherited=resolveInheritance(matched,data.rules.map(validate)).filter(r=>!r.activation.roles?.length||r.activation.roles.includes(role)),resolved=resolveConflicts(inherited)
 const actionIntent=!!tool||!!args?.operation||intent!=='explain'&&(intent!=='conversation'||/\b(?:do|make|create|write|edit|change|fix|implement|run|execute|send|publish|delete|deploy|check|review|verify|build|test)\b|\b(?:дай|поручи|назначь|попроси|проведи|выполни|сделай)\b|(?:глянут|посмотр|провер|изуч|найд|выясн|диагностир|проанализир|прочита|свер|оцени|исслед)[а-яё]*/iu.test([prompt,previous].join(' ')))
 const scopes=selectScopes({prompt:[prompt,previous].join('\n'),role,tool,args}),binding=authorize({role,action:'infer',target:'provided-data',scopes,includeProcedures:actionIntent})
 const coreText=binding.prompt
 const seen=new Set(),blocks=[],provenance=[],skipped=[]
 const add=(id,text,source,estimate,reason='matched')=>{const key=norm(text);if(!key||seen.has(key)){skipped.push({id,reason:key?'duplicate text':'empty text'});return}seen.add(key);blocks.push(text.trim());provenance.push({id,source,reason,estimate:Math.ceil(text.length/4)})}
 add('authorization',coreText,'core-authorize',Math.ceil(coreText.length/4),actionIntent?'mandatory scopes and applicable procedures':'mandatory scopes; procedures omitted without an action intent')
 if(role==='coordinator'&&BUILTIN[selectedMode])add('mode-'+selectedMode,BUILTIN[selectedMode],'builtin-mode',undefined,'selected mode')
 if(body)add('base',body,'base')
 if(personal)add('personal',personal,'role-personal')
 for(const r of resolved.rules){if(r.kind==='procedure'&&!actionIntent){skipped.push({id:r.id,reason:'procedure requires action intent'});continue}add(r.id,r.text,`${r.scope}:${r.id}`,r.estimate,'activation matched')}
 for(const [id,value] of resolved.removed)skipped.push({id,reason:value.reason})
 return {text:blocks.join('\n\n'),diagnostics:{mode:selectedMode,intent,procedures:actionIntent,scopes,selected:provenance,skipped,conflicts:[...resolved.removed].map(([id,x])=>({loser:id,winner:x.winner})),estimatedTokens:provenance.reduce((n,x)=>n+x.estimate,0),ruleCount:resolved.rules.length}}
}

// Safe inventory for the local /policies command. It intentionally returns
// scope and rule metadata only, never instruction text or project paths.
export function policyInventory(diagnostics){
 assert(diagnostics&&Array.isArray(diagnostics.scopes)&&Array.isArray(diagnostics.selected),'Invalid policy diagnostics')
 return {
  coreScopes:[...diagnostics.scopes],
  procedures:diagnostics.procedures===true,
  personal:diagnostics.selected
   .filter(x=>['global','project','role'].some(scope=>x.source.startsWith(scope+':')))
   .map(x=>({scope:x.source.slice(0,x.source.indexOf(':')),id:x.id}))
 }
}
