import fs from 'node:fs'
import path from 'node:path'
import {createRequire} from 'node:module'

const root=path.resolve(import.meta.dirname,'..')
const version=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8')).version
const out=path.resolve(process.argv[2]||path.join(root,'.qa/pages'))
const MarkdownIt=createRequire(import.meta.url)('markdown-it')
const md=new MarkdownIt({html:false})
const entries=[
 ['overview','Обзор','Overview','README'],
 ['install','Установка','Install','DOC/install'],
 ['teams','Команда и Swarm','Teams & Swarm','DOC/teams'],
 ['commands','Шпаргалка','Command reference','DOC/commands'],
 ['customization','Настройка','Customization','DOC/customization'],
 ['privacy','Данные и разрешения','Data & permissions','DOC/privacy'],
 ['admin','Роли и навыки','Roles & skills','ADMIN'],
 ['policies','Политики','Policies','POLICIES'],
 ['connectors','Внешние операции','Connectors','CONNECTORS'],
 ['migration','Переход с Pi','Migration','DOC/migration'],
 ['updates','Обновление и откат','Updates & rollback','DOC/updates'],
 ['troubleshooting','Частые проблемы','Troubleshooting','DOC/troubleshooting'],
 ['guide','Проверка установки','Verification','GUIDE'],
 ['architecture','Архитектура','Architecture','DOC/architecture'],
 ['development','Разработка','Development','DOC/development'],
 ['instructions','Для агента','Installer instructions','AGENTS'],
 ['all','Все руководства','All guides','DOC/README'],
 ['changelog','История версий','Changelog','CHANGELOG'],
 ['contribute','Участие в проекте','Contributing','CONTRIBUTING'],
 ['security','Безопасность','Security','SECURITY']
]
const groups={0:['Начало','Get started'],4:['Рабочая среда','Workspace'],9:['Обслуживание','Maintenance'],13:['Справочник','Reference'],17:['Проект','Project']}
const repo='https://github.com/kukuvs/NeoPi'
const file=(src,en)=>!en||['CHANGELOG','SECURITY','CONTRIBUTING'].includes(src)?src+'.md':src.startsWith('DOC/')?src.replace('DOC/','DOC/en/')+'.md':src+'.en.md'
const aliases=new Map(entries.flatMap(([id,,,src])=>[false,true].map(en=>[file(src,en),id])))
fs.mkdirSync(path.join(out,'assets'),{recursive:true})
for(const name of ['logo.svg','banner.svg','tasks.png','detail.png','swarm.gif','site.css','site.js']){
 const folder=/^site\./.test(name)?import.meta.dirname:root
 fs.copyFileSync(path.join(folder,'assets',name),path.join(out,'assets',name))
}
const esc=md.utils.escapeHtml
const page=(id,en)=>(en?'en':'index')+(id==='overview'?'':'-'+id)+'.html'
for(const en of [false,true]){
 const tr=(ru,eng)=>en?eng:ru
 const docs=entries.map(([id,ru,eng,src])=>{
  const source=file(src,en)
  let text=fs.readFileSync(path.join(root,source),'utf8').replace(/\r/g,'')
  if(id==='overview')text=text.slice(text.indexOf('## ')).replace(/<a id="start"><\/a>/,'').replace(/^> \[!NOTE\]\n/gm,'')
  text=text.replace(/^(?:\[Документация\]|\[Documentation\]|\[← NeoPi\]|\[English\]|\*\*RU\*\*|\[Русский\]).*$/gm,'')
    .replace(/<\/?details>/g,'').replace(/<summary>(.*?)<\/summary>/g,'### $1')
  if(id==='overview'){
    const demo=text.match(/!\[Swarm[^\n]*\n\n[^\n]+/)
    if(demo)text=demo[0]+'\n\n'+text.replace(demo[0],'')
  }
  const env={source}
  return {id,title:tr(ru,eng),text,source,env}
 })
 const index=docs.map(d=>({title:d.title,href:page(d.id,en),body:d.text.replace(/!?\[([^\]]*)\]\([^)]+\)/g,'$1').replace(/[#*`>]/g,'').replace(/\s+/g,' ')}))
 const search=(en?'en':'ru')+'-search.js'
 fs.writeFileSync(path.join(out,search),'window.guides='+JSON.stringify(index).replaceAll('<','\\u003c'))
 for(const d of docs){
  const nav=docs.map((other,i)=>(groups[i]?'<h3>'+tr(...groups[i])+'</h3>':'')+'<a '+(other===d?'aria-current="page" ':'')+'href="'+page(other.id,en)+'">'+other.title+'</a>').join('')
  const tokens=md.parse(d.text,d.env)
  function links(list){
   for(const t of list){
    if(t.children)links(t.children)
    if(t.type!=='link_open'&&t.type!=='image')continue
    const key=t.type==='image'?'src':'href',url=t.attrGet(key)
    if(!url||url.startsWith('#')||/^https?:/.test(url))continue
    const target=path.posix.join(path.posix.dirname(d.source),url.split('#')[0])
    const match=aliases.get(target)
    t.attrSet(key,match?page(match,en):target.startsWith('assets/')?target:repo+'/blob/master/'+target)
   }
  }
  links(tokens)
  const html=md.renderer.render(tokens,md.options,d.env).replace(/<table>/g,'<div class="table"><table>').replace(/<\/table>/g,'</table></div>')
  const hero=d.id==='overview'?`<section class="hero">
   <div class="tag">NEOPI &nbsp; / &nbsp; ${version} &nbsp; + &nbsp; WINDOWS</div>
   <h1>${tr('Команда агентов<br><span>в вашем терминале</span>','Your agent team<br><span>in the terminal</span>')}</h1>
   <p>${tr('Соберите команду в диалоге. Назначьте модели, задайте правила и следите за работой агентов в одной боковой панели.','Build your team in chat. Choose models, set boundaries and follow each agent’s progress in one sidebar.')}</p>
   <div class="actions"><a href="${page('install',en)}">${tr('Установить NeoPi','Install NeoPi')} &nbsp; →</a><a href="${page('teams',en)}">${tr('Первая задача','Try a task')}</a></div>
   </section>`:''
  const result=`<!doctype html><html lang="${en?'en':'ru'}"><head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${d.title} · NeoPi</title><link rel="icon" href="assets/logo.svg"><link rel="stylesheet" href="assets/site.css">
<script defer src="${search}"></script><script defer src="assets/site.js"></script></head>
<body><aside id="side"><a class="brand" href="${page('overview',en)}"><img src="assets/logo.svg" alt="">Neo<span>Pi</span></a>
<nav>${nav}</nav></aside><main>
<header><button id="menu" aria-label="${tr('Меню','Menu')}" aria-expanded="false">☰</button>
<span class="crumb">${tr('Документация','Docs')} &nbsp; / &nbsp; <b>${d.title}</b></span>
<div class="search"><input id="q" type="search" autocomplete="off" aria-label="${tr('Поиск','Search')}" placeholder="${tr('Поиск по документации','Search the docs')}"><kbd>Ctrl K</kbd><div id="results"></div></div>
<a class="lang" href="${page(d.id,!en)}">${en?'RU':'EN'}</a><a class="git" href="${repo}">GitHub ↗</a></header>
<article>${hero}${html}<footer>NeoPi · ${version} &nbsp; / &nbsp; <a href="${repo}/blob/master/${d.source}">${tr('Исходник на GitHub','View source on GitHub')}</a></footer></article></main></body></html>`
  fs.writeFileSync(path.join(out,page(d.id,en)),result)
 }
}
console.log('Built',entries.length*2,'pages with local search')
