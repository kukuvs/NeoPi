const refined= true
// Input has already passed domain, tool, environment and caller constraints.
// Prefer a consented alternative only for a comparable, read-only local route.
export function preferReady(ranked, access) {
 const best=ranked[0]
 if(!best || !access || best.score<=0)return best
 const local=e=>e.lens.readOnly && e.authority.shell==='none' && !e.mcp.servers.length &&
   !e.tools.some(tool=>tool.startsWith('neopi_connector_'))
 if(!local(best.entry) || access(best.entry.name)==='consent_bound')return best
 const tools=new Set(best.entry.tools)
 return ranked.find(({entry,score})=>score>0 && score>=best.score*0.8 &&
   local(entry) && entry.lens.writeScope===best.entry.lens.writeScope &&
   entry.tools.length===tools.size && entry.tools.every(t=>tools.has(t)) &&
   access(entry.name)==='consent_bound') ?? best
}
const statistics=/статист|подсч|посчит|агреги|вхожден|частот|сосчита|\b(?:count(?:s|ing|ed)?|frequenc\w*|aggregat\w*|statistic\w*|histograms?|profiling)\b/
const extraction=/извле|прочит|вытащ|распозна[йвт]|\b(?:extract\w*|parse|ocr)\b/
const concepts=[
 [/рост|сравн|процент|разниц|подсч|вычисл|расч[её]т|compute|percent|growth/,'compare deltas counts'],
 [/напиши|черновик|перепиши|сформулир|draft|rewrite/,'draft response'],
 [/извлек|выдели|extract/,'extract facts rows'],
 [statistics,'statistical profiling'],
 [extraction,'extract'],
 [/руководств|документаци|туториал|инструкци|runbook|tutorial/,'documentation tutorials'],
 [/перевед|перевод|локализ|translat/,'translate localize'],
 [/электронн.*таблиц|xlsx|excel|spreadsheet/,'workbook spreadsheet'],
 [/контейнер|dockerfile|docker compose/,'docker compose'],
 [/кубернет|k8s/,'kubernetes'],
 [/рефактор/,'refactor'],
 [/опечат|вычит/,'proofread'],
 [/дашборд|телеметри/,'dashboard telemetry'],
 [/презентац|слайд/,refined?'slide presentation':'slides presentation']
]
const tokens=s=>s.toLowerCase().match(/[\p{L}]{3,}/gu)||[]
const stop=new Set(tokens('the are and task file files with for use using only this from into local offline read write without must provide allowed output source result report data text input tools work document analysis без для или все только файл файла файлов текст при это'))
export function score(entry,task){
 const s=task.toLowerCase().replace(/(?:без |не |no |without |do not )(?:запис\p{L}*|писать|изменять|writ\w*|edit\w*|git|network|сети)/gu,' ')
 const main=new Set(tokens(entry.taskTypes.join(' ')))
 const domain=new Set(tokens([entry.purpose,...entry.competencies].join(' ')))
 const tools=new Set(entry.tools)
 const terms=new Set(tokens(s).filter(t=>!stop.has(t)))
 const signals=[]
 let value=entry.name.startsWith('user-') && s.split(/[^a-z0-9-]+/).includes(entry.name)?48:0
 for(const t of terms){
  if(main.has(t))value+=4
  else if(domain.has(t))value+=2
  else if(tools.has(t))value+=1
 }
 for(const [re,words] of concepts)if(re.test(s)){
  const hits=tokens(words).filter(w=>main.has(w)||domain.has(w))
  if(hits.length){signals.push(...hits);value+=hits.length*8+(refined?hits.filter(t=>main.has(t)).length*3:0)}
 }
 // A shell prohibition on the task is different from a role whose contract lacks shell.
 // Hard shell constraints remain in the native filter even if the answer is no-route.
 const source=/\.(?:[cm]?[jt]sx?|py|go|rs|kt|java|cpp|cs|rb)\b|\b(?:typescript|javascript|python|codebase)\b|исходни|программн.{1,8}код/.test(s)
 const change=/исправ|реализ|добав|измен|почин|implement|(?:^|\W)(?:fix|patch|edit|modify)\b/.test(s)
 if(source&&change&&!/перевед|translate|refactor|рефактор|тест(ы|ов)? для|regression tests?/.test(s)){
  if(main.has('code')&&main.has('change')&&tools.has('edit')){
   value+=22
   signals.push('source change')
   if(/worktree/.test(s)?domain.has('worktree'):main.has('direct'))value+=7
  }else if(!main.has('code')&&!domain.has('code')&&!domain.has('software')&&!main.has('implementation')&&!domain.has('implementation')&&!main.has('javascript')&&!main.has('python')){
   return {value:0,signals:[]}
  }
 }
 const authored=/tutorial|runbook|руководств|туториал|написать инструкц|напиши инструкц|перевед|translate|proofread/.test(s)
 // Derive formats from the available contract. A subject noun alone is not
 // an extraction request; respect authorship and analysis of existing data.
 const labels=new Set(s.match(/[a-z][a-z0-9_]*/g)||[])
 const format=[...tools].some(tool=>{const m=/^doc_([a-z0-9]+)_extract$/.exec(tool);return m&&labels.has(m[1])})
 if(format&&!authored&&(!statistics.test(s)||extraction.test(s))){
  value+=12+(refined&&main.has('extract')?3:0); signals.push('typed extraction')
 }
 if(value>0&&[...tools].some(tool=>tool.includes('_')&&labels.has(tool))){
  value+=5;signals.push('named tool')
 }
 if(value&&entry.lens.readOnly&&entry.authority.shell==='none'&&!entry.mcp.servers.length&&!authored){
  value+=2;signals.push('read-only')
 }
 return {value,signals}
}
