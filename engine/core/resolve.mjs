import fs from 'node:fs'
import {join,basename} from 'node:path'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
const hash=text=>createHash('sha256').update(text).digest('hex')
const rulesPath=join(import.meta.dirname,'rules.ru.json')
const signals=[
  ['kubernetes',/kube|k8s|helm|gitops|argo.?cd|кластер|(?:^|\s)под(?:ы|ов|а|ах)(?:\s|$|[.,?!])|(?:^|\W)pods?\b/u],
  ['ssh',/ssh|scp\b|sftp|rsync|bastion|удал[её]нн.{0,15}(уз|машин|сервер)/u],
  ['remote',/https?:|сетев|интернет|веб[ -]?поиск|сервер|удал[её]нн|deploy|ansible|web_|fetch|docker|remote|prod\b|database|(?:^|[\s._-])db\b|sql|observability|sre-|mcp/],
  ['git',/\bgit\b|gitlab|worktree|коммит|репозитор|ветк[уаеи]|pull.request/],
  ['memory',/hermes|memory|session_search|памят|истори[ию]|предыдущ.{0,10}(сесси|задач|диалог)/],
  ['documents',/\.?(?:pdf|docx|xlsx|pptx|typst)|документ|книг|научн|стать[яию]|scientific|doc-|document|слайд|таблиц|презентаци/],
  ['maintenance',/neopi|pi[-_](admin|inspect|verif|extension|architect|runtime)|(?:настро|обнов|конфиг).{0,30}\bpi\b|политик|субагент/],
  ['capabilities',/agent_catalog|контракт|модел[ьи]|capabilit|lens|мсп|mcp|инструмент|агент/],
  ['context',/graphify|контекст|зависимост|context[ -]?(mode|fold)|public api|схем[ауы]/],
  ['tools',/утилит|скрипт|инструмент|tool-engineering|установ|автоматиз|cli\b/],
  ['development',/код[аеу]?(?:\s|$)|coder|debugg|разработ|рефактор|баг|исправ|python|javascript|typescript|\.py\b|\.ts\b/],
  ['verification',/провер|аудит|свер|тест|ревью|verify|review|accept|evidence|receipt|test[-_]/],
  ['local-files',/файл|папк|каталог|прочита|запиши|сохрани|напиши|[a-z]:[\\/]|(?:^|\s)\/\w|\.md\b|\b(read|ls|find|grep|write|edit)\b/],
  ['authorization',/права|разрешен|доступ|секрет|авторизац|удалить|отправ|публи|измен|запис|созда|запус|config|auth|secret|write|edit|execute|shell|bash/],
  ['delegation',/subagent|task_graph|agent_catalog|делеги|исполнител|субагент|выполни|сделай|реализуй/]
]
const dependencies={
  kubernetes:['remote'],ssh:['remote'],remote:['authorization','capabilities','delegation','verification'],
  development:['local-files','verification','delegation'],git:['local-files','authorization','verification'],
  maintenance:['authorization','capabilities','verification','delegation'],documents:['local-files','verification'],
  tools:['capabilities','authorization'],delegation:['capabilities','verification'],
  'local-files':['delegation'],verification:['capabilities']
}
export function selectScopes({prompt='',role='coordinator',tool='',args}){
  assert([prompt,role,tool].every(x=>typeof x==='string'))
  const serialized=JSON.stringify(args??{})
  assert(serialized && serialized.length+prompt.length<=1000000,'Input too large for policy classification')
  const s=[prompt,role,tool,serialized].join(' ').normalize('NFKC').toLowerCase()
  const scopes=new Set(['core'])
  for(const [id,re] of signals)if(re.test(s))scopes.add(id)
  if(role!=='coordinator')scopes.add('delegation')
  if(tool && !['read','grep','find','ls','agent_catalog','orchestrator_policy'].includes(tool))
    scopes.add('authorization')
  for(const id of scopes)for(const d of dependencies[id]||[])scopes.add(d)
  return ['core',...[...scopes].filter(x=>x!=='core').sort()]
}

export function compact(scopes) {
  const rules=JSON.parse(fs.readFileSync(rulesPath,'utf8'))
  return scopes.map(id=>{
    const item=rules[id]
    assert(item?.policy && item.procedure,'Missing rule '+id)
    return '['+id+'] '+item.policy+'\n'+item.procedure
  }).join('\n\n')
}

const mandatory={
  delegation:['routing','installation'],authorization:['authorization'],capabilities:['capability-architecture'],
  memory:['memory'],context:['context'],verification:['verification'],tools:['tool-engineering'],
  documents:['document-engineering']
}
export function resolveContext(localDir,request){
  const scopes=selectScopes(request)
  const manifest=JSON.parse(fs.readFileSync(join(localDir,'index.json'),'utf8'))
  const indexHash=hash(JSON.stringify(manifest))
  assert.equal(basename(localDir),indexHash,'Policy index mismatch')
  assert.equal(hash(fs.readFileSync(rulesPath)),manifest.rules,'Rules changed since import')
  const sources=new Set(['AGENTS.md'])
  for(const key of scopes)for(const file of mandatory[key]||[])sources.add('policy/'+file+'.md')
  for(const file of sources)assert(manifest.sources.some(s=>s.source===file && s.reviewed),'Missing or unreviewed '+file)
  const full=request.detail==='full'
  const exact=request.detail==='sections'||(!request.detail&&process.env.NEOPI_POLICY_DETAIL==='sections')
  const parts=manifest.sections.filter(x=>x.kind!=='archive'&&sources.has(x.source)
    && (full||x.scopes.some(k=>scopes.includes(k))))
  const skills=manifest.skills.filter(x=>scopes.includes(x.scope))
  const selected=[...parts,...skills]
  assert(selected.length)
  const ids=selected.map(x=>x.id)
  const text=compact(scopes)
  const blocks=[]
  for(const x of selected){
    assert(/^[a-f0-9]{64}$/.test(x.sha256))
    const path=join(localDir,'objects',x.sha256)
    assert(fs.lstatSync(path).isFile())
    const body=fs.readFileSync(path,'utf8')
    assert(hash(body)===x.sha256,'Instruction integrity error '+x.id)
    if(full)blocks.push(body)
    else if(exact&&(x.kind==='policy'||x.kind==='procedure'))blocks.push('['+x.id+']\n'+body)
  }
  return {scopes,ids:[indexHash,...scopes,...ids],sources:[...sources],skills:skills.map(s=>s.id),
    text:full?blocks.join(''):[text,...blocks,'Сохраняются все исходные ограничения, обязательные чтения и проверки Pi. Сводка не выдаёт разрешений.'].join('\n\n')}
}
