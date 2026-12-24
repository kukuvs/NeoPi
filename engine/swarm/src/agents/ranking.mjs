// Language-neutral signals. Match both the request and the role's own contract
// text against the same vocabulary; a signal never grants a tool or permission.
const concepts = [
 ['review', /\b(?:review\w*|audit\w*|inspect\w*|independent\w*)\b|ревью|аудит\p{L}*|независим\p{L}*/u],
 ['security', /\b(?:secur\w*|vulnerabilit\w*|privacy|safety)\b|безопасност\p{L}*|уязвим\p{L}*|приватност\p{L}*/u],
 ['correctness', /\b(?:correctness|accuracy|accurac\w*|validat\w*|verify|verification)\b|корректност\p{L}*|точност\p{L}*|верификац\p{L}*|провер\p{L}*/u],
 ['tabular', /\b(?:csv|tsv|tabular|tables?|spreadsheets?|xlsx|excel)\b|таблиц\p{L}*|строк\p{L}*|столбц\p{L}*/u],
 ['discovery', /\b(?:locat\w*|discover\w*|find|search\w*|list\w*)\b|найти|найд\p{L}*|поиск\p{L}*|список|перечисл\p{L}*/u],
 ['document', /\b(?:documents?|pdf|docx|reports?)\b|документ\p{L}*|отч[её]т\p{L}*/u],
 ['analysis', /\b(?:analy[sz]\w*|statistics?|statistical|profil\w*|quantitative)\b|анализ\p{L}*|аналит\p{L}*|статист\p{L}*/u],
 ['counting', /\b(?:count\w*|frequenc\w*|aggregat\w*|histograms?|totals?|calculat\w*|comput\w*)\b|подсч\p{L}*|посчит\p{L}*|сосчит\p{L}*|агрегац\p{L}*|частот\p{L}*|вычисл\p{L}*|расч[её]т\p{L}*/u],
 ['comparison', /\b(?:compar\w*|differenc\w*|delta\w*|growth|percent\w*)\b|сравн\p{L}*|разниц\p{L}*|рост\p{L}*|процент\p{L}*/u],
 ['extraction', /\b(?:extract\w*|pars(?:e|ing|er)|ocr)\b|извлек\p{L}*|извлеч\p{L}*|распозна\p{L}*|парсинг\p{L}*/u],
 ['reading', /\b(?:read(?:ing|er)?|inspect\w*|review\w*)\b|прочит\p{L}*|чтен\p{L}*|изуч\p{L}*|просмотр\p{L}*/u],
 ['writing', /\b(?:writ(?:e|ing|er|ten)|draft\w*|author\w*|compos\w*)\b|напис\p{L}*|напиш\p{L}*|пиш\p{L}*|сформулир\p{L}*|черновик\p{L}*/u],
 ['editing', /\b(?:edit\w*|rewrit\w*|revis\w*|correct\w*)\b|редакт\p{L}*|перепиш\p{L}*|исправ\p{L}*/u],
 ['proofreading', /\b(?:proofread\w*|copyedit\w*|spelling|grammar)\b|вычит\p{L}*|опечат\p{L}*|граммат\p{L}*/u],
 ['translation', /\b(?:translat\w*|localiz\w*|localis\w*)\b|перевод\p{L}*|перевед\p{L}*|локализ\p{L}*/u],
 ['documentation', /\b(?:documentat\w*|tutorial\w*|runbooks?|manuals?)\b|документац\p{L}*|руководств\p{L}*|инструкци\p{L}*|туториал\p{L}*/u],
 ['code', /\b(?:code(?:base|s)?|software|programming|typescript|javascript|python|java|kotlin|rust)\b|исходни\p{L}*|программ\p{L}*|код(?:а|у|ом|е|ы|ов)?\b/u],
 ['implementation', /\b(?:implement\w*|fix(?:es|ing)?|patch\w*|modif\w*|develop\w*)\b|реализ\p{L}*|почин\p{L}*|исправ\p{L}*|добав\p{L}*|измен\p{L}*/u],
 ['refactoring', /\brefactor\w*\b|рефактор\p{L}*/u],
 ['testing', /\b(?:test\w*|regression\w*|verif\w*)\b|тест\p{L}*|провер\p{L}*/u],
 ['diagnosis', /\b(?:debug\w*|diagnos\w*|incident\w*|troubleshoot\w*)\b|отлад\p{L}*|диагност\p{L}*|инцидент\p{L}*/u],
 ['planning', /\b(?:plan(?:ning|ner|s)?|architect\w*|design\w*)\b|планир\p{L}*|архитект\p{L}*|проектир\p{L}*/u],
 ['spreadsheet', /\b(?:xlsx|excel|spreadsheet\w*|workbook\w*)\b|электронн\p{L}*\s+таблиц\p{L}*/u],
 ['database', /\b(?:sql|databases?|postgres\w*|mysql)\b|баз\p{L}*\s+данн\p{L}*/u],
 ['containers', /\b(?:docker\w*|containers?|kubernetes|k8s)\b|контейнер\p{L}*|кубернет\p{L}*/u],
 ['presentation', /\b(?:slides?|presentations?)\b|презентац\p{L}*|слайд\p{L}*/u],
 ['visual', /\b(?:visual\w*|graphics?|illustrat\w*|figma|ui)\b|визуал\p{L}*|дизайн\p{L}*/u],
 ['telemetry', /\b(?:telemetry|dashboards?|observability|metrics?)\b|телеметри\p{L}*|дашборд\p{L}*|метрик\p{L}*/u],
]
const stop = new Set('the are and task file files with for use using only this from into local offline read write without must provide allowed output source result report data text input tools work document analysis без для или все только файл файла файлов текст при это'.split(' '))
const normalize = s => s.normalize('NFKC').toLowerCase()
const words = s => (normalize(s).match(/[\p{L}\p{N}]{3,}/gu) || []).filter(w => !stop.has(w))
const signalsFor = s => concepts.filter(([,re]) => re.test(s)).map(([name]) => name)

export function score(entry, task) {
 const s = normalize(task)
 const mainText = normalize(entry.taskTypes.join(' '))
 const domainText = normalize([entry.purpose, ...entry.competencies].join(' '))
 const main = new Set(words(mainText)), domain = new Set(words(domainText))
 const mainSignals = new Set(signalsFor(mainText)), domainSignals = new Set(signalsFor(domainText))
 const requested = signalsFor(s)
 let value = 0
 for (const w of new Set(words(s))) value += main.has(w) ? 3 : domain.has(w) ? 1 : 0
 const signals = []
 for (const signal of requested) {
  if (mainSignals.has(signal)) { value += 12; signals.push(signal) }
  else if (domainSignals.has(signal)) { value += 7; signals.push(signal) }
 }
 // Explicit task intent matters more than shared subject nouns.
 const intents = ['review','correctness','security','discovery','extraction','counting','comparison','translation','proofreading','writing','editing','refactoring','implementation','testing','diagnosis','planning']
 const wanted = requested.filter(x => intents.includes(x))
 if (wanted.length && !wanted.some(x => signals.includes(x))) return {value:0, signals:[]}
 if (value && entry.lens.readOnly && entry.authority.shell === 'none' && !entry.mcp.servers.length) value += 1
 return {value, signals}
}

// Input must be sorted by relevance and already satisfy hard constraints.
export function preferReady(ranked, access) {
 const best = ranked[0]
 if (!best || !access || best.score <= 0) return best
 const local = e => e.lens.readOnly && e.authority.shell === 'none' && !e.mcp.servers.length &&
   !e.tools.some(tool => tool.startsWith('neopi_connector_'))
 if (!local(best.entry) || access(best.entry.name) === 'consent_bound') return best
 const tools = new Set(best.entry.tools)
 return ranked.find(({entry,score}) => score > 0 && score >= best.score * 0.8 &&
   local(entry) && entry.lens.writeScope === best.entry.lens.writeScope &&
   entry.tools.length === tools.size && entry.tools.every(t => tools.has(t)) &&
   access(entry.name) === 'consent_bound') ?? best
}

// Relative model bands are advisory. Unknown models retain relevance ordering.
export function modelCostBand(model) {
 const match = /^openai\/gpt-(5\.6|6|6\.1|6\.2)-(luna|terra|sol|astra)$/i.exec(model)
 if (!match) return 'unknown'
 const version = match[1], band = match[2].toLowerCase()
 const known = {'5.6':['sol'], '6':['luna'], '6.1':['terra','sol'], '6.2':['sol','astra']}
 return known[version].includes(band) ? band : 'unknown'
}
const bands = ['luna', 'terra', 'sol', 'astra']
export function routingCostHint(model, task, complexity) {
 const band = modelCostBand(model)
 const signals = new Set(signalsFor(normalize(task)))
 const complex = complexity === 'T3' || complexity === 'T4'
 const analytical = ['analysis', 'review', 'security', 'diagnosis', 'planning', 'refactoring', 'implementation'].some(s => signals.has(s))
 const target = complex ? (complexity === 'T4' ? 'astra' : 'sol') : analytical || complexity === 'T2' ? 'terra' : 'luna'
 return { band, target }
}

// Promote only a comparably relevant route with no additional authority or tools.
// Consent cannot be weakened, and an unknown model is never assumed cheaper.
export function preferCost(ranked, task, complexity) {
 const best = ranked[0]
 if (!best) return ranked
 const target = bands.indexOf(routingCostHint(best.entry.defaultModel, task, complexity).target)
 const level = e => bands.indexOf(modelCostBand(e.defaultModel))
 const bestLevel = level(best.entry)
 if (bestLevel <= target) return ranked
 const tools = new Set(best.entry.tools)
 const eligible = ranked.filter(row => {
  const e = row.entry, l = level(e)
  return l >= 0 && l < bestLevel && row.score >= best.score * 0.85 && row.score > 0 &&
   (best.outbound !== 'consent_bound' || row.outbound === 'consent_bound') &&
   (best.outbound !== 'unchecked' || row.outbound === 'unchecked') &&
   e.authority.shell === best.entry.authority.shell && e.lens.writeScope === best.entry.lens.writeScope &&
   (!best.entry.lens.readOnly || e.lens.readOnly) &&
   e.tools.every(t => tools.has(t)) && e.mcp.servers.every(s => best.entry.mcp.servers.includes(s)) &&
   Object.entries(e.mcp.operations).every(([s, ops]) => ops.every(op => (best.entry.mcp.operations[s] ?? []).includes(op)))
 })
 const selected = eligible.sort((a,b) => Number(level(a.entry)>target)-Number(level(b.entry)>target) ||
   Math.abs(level(a.entry)-target)-Math.abs(level(b.entry)-target) || b.score-a.score)[0]
 return selected ? [selected, ...ranked.filter(row => row !== selected)] : ranked
}
