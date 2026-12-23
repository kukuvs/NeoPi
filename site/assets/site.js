const q=document.querySelector('#q'),result=document.querySelector('#results')
const menu=document.querySelector('#menu'),side=document.querySelector('#side')
const toggle=open=>{side.classList.toggle('open',open);menu.setAttribute('aria-expanded',String(open))}
menu.onclick=()=>toggle(!side.classList.contains('open'))
document.addEventListener('click',e=>{
 if(!side.contains(e.target)&&e.target!==menu)toggle(false)
 if(!e.target.closest('.search'))result.replaceChildren()
})
function search(){
 result.replaceChildren()
 const words=q.value.trim().toLocaleLowerCase().split(/\s+/)
 if(!words[0])return
 const hits=window.guides.filter(d=>words.every(w=>(d.title+' '+d.body).toLocaleLowerCase().includes(w)))
 for(const {title,body,href} of hits.slice(0,8)){
  const a=document.createElement('a'),caption=document.createElement('small')
  const i=Math.max(0,body.toLocaleLowerCase().indexOf(words[0]))
  a.href=href;a.textContent=title
  caption.textContent=(i>30?'…':'')+body.slice(Math.max(0,i-30),i+95)+'…'
  a.append(caption);result.append(a)
 }
 if(!hits.length)result.textContent=document.documentElement.lang==='ru'?'Совпадений нет':'No matches'
}
q.oninput=search;q.onfocus=search
document.addEventListener('keydown',e=>{
 if((e.metaKey||e.ctrlKey)&&e.code==='KeyK'){e.preventDefault();q.focus()}
 if(e.key==='Escape'){result.replaceChildren();q.blur();toggle(false)}
 if(e.key==='Enter'&&e.target===q)result.querySelector('a')?.click()
})
const active=document.querySelector('nav [aria-current]')
if(active?.getBoundingClientRect().bottom>innerHeight)side.scrollTop=active.offsetTop-innerHeight/2
