import fs from 'node:fs'
import {join} from 'node:path'
import assert from 'node:assert/strict'
const rulesPath=join(import.meta.dirname,'rules.ru.json')
const signals=[
  ['kubernetes',/kube|k8s|helm|gitops|argo.?cd|кластер|(?:^|\s)под(?:ы|ов|а|ах)(?:\s|$|[.,?!])|(?:^|\W)pods?\b/u],
  ['ssh',/ssh|scp\b|sftp|rsync|bastion|удал[её]нн.{0,15}(уз|машин|сервер)/u],
  ['remote',/https?:|сетев|интернет|веб[ -]?поиск|сервер|удал[её]нн|deploy|ansible|web_|fetch|docker|remote|prod\b|database|(?:^|[\s._-])db\b|sql|observability|sre-|mcp/],
  ['git',/\bgit\b|gitlab|worktree|коммит|репозитор|ветк[уаеи]|pull.request/],
  ['memory',/hermes|memory|session_search|памят|истори[ию] (?:чата|агента|переписки|диалога|сессий)|предыдущ.{0,10}(сесси|задач|диалог)/],
  ['documents',/\.?(?:pdf|docx|xlsx|pptx|typst)|документ|книг|научн|стать[яию]|scientific|doc-|document|слайд|таблиц|презентаци/],
  ['maintenance',/neopi|pi[-_](admin|inspect|verif|extension|architect|runtime)|(?:настро|обнов|конфиг).{0,30}\bpi\b|политик|субагент/],
  ['capabilities',/agent_catalog|контракт|модел[ьи]|capabilit|lens|мсп|mcp|инструмент|агент/],
  ['context',/graphify|контекст|зависимост|context[ -]?(mode|fold)|public api|схем[ауы]/],
  ['tools',/утилит|скрипт|инструмент|tool-engineering|установ|автоматиз|cli\b/],
  ['development',/код[аеу]?(?:\s|$)|coder|debugg|разработ|рефактор|баг|исправ|python|javascript|typescript|\.py\b|\.ts\b/],
  ['verification',/провер|аудит|свер|тест|ревью|verify|review|accept|evidence|receipt|test[-_]/],
  ['local-files',/файл|папк|каталог|диск|накопител|прочита|запиши|сохрани|напиши|[a-z]:[\\/]|(?:^|\s)\/\w|\.md\b|\b(read|ls|find|grep|write|edit|drive|storage)\b/],
  ['authorization',/права|разрешен|доступ|секрет|авторизац|удалить|отправ|публи|измен|запис|созда|запус|config|auth|secret|write|edit|execute|shell|bash/],
  ['delegation',/subagent|task_graph|agent_catalog|делеги|исполнител|субагент|агент[а-яё]*|команд[а-яё]*|выполни|сделай|реализуй/]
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
  // A generated connector id is opaque. Classify its actual operation,
  // retaining the prompt, role, owner rules and mandatory authorization.
  const signalTool=/^neopi_connector_[a-f0-9]{16}$/.test(tool)&&['ssh','shell','mcp','web'].includes(args?.operation)?'':tool
  const s=[prompt,role,signalTool,serialized].join(' ').normalize('NFKC').toLowerCase()
  const scopes=new Set(['core'])
  for(const [id,re] of signals)if(re.test(s))scopes.add(id)
  if(role!=='coordinator')scopes.add('delegation')
  if(tool && !['read','grep','find','ls','agent_catalog','orchestrator_policy'].includes(tool))
    scopes.add('authorization')
  for(const id of scopes)for(const d of dependencies[id]||[])scopes.add(d)
  return ['core',...[...scopes].filter(x=>x!=='core').sort()]
}

export function compact(scopes,includeProcedures=true) {
  const rules=JSON.parse(fs.readFileSync(rulesPath,'utf8'))
  return scopes.map(id=>{
    const item=rules[id]
    assert(item?.policy && item.procedure,'Missing rule '+id)
    return '['+id+'] '+item.policy+(includeProcedures?'\n'+item.procedure:'')
  }).join('\n\n')
}
