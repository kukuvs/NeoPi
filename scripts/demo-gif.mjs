// JS rendering of the local scheduler trace. Time is expanded for readability.
import fs from 'node:fs'
import {createRequire} from 'node:module'
const require=createRequire(import.meta.url)
const {createCanvas}=require('@napi-rs/canvas')
const gifenc=require('gifenc')
const {GIFEncoder, quantize, applyPalette}=gifenc
const trace=JSON.parse(fs.readFileSync('.qa/swarm-demo/events.json'))
const parallel=trace.find(f=>f.active===2), done=trace.at(-1)
if (!parallel||done.results.compare!==1140) throw Error('Incomplete demo trace')
const W=960,H=384
const canvas=createCanvas(W,H),c=canvas.getContext('2d')
const bg='#101323',ink='#f2f5ff',sub='#aab4cf',mint='#70ebce',violet='#b19aff',blue='#78cfff'
function box(x,y,w,h,r,fill,border){
 c.beginPath();c.roundRect(x,y,w,h,r);c.fillStyle=fill;c.fill()
 if(border){c.strokeStyle=border;c.lineWidth=1.5;c.stroke()}
}
function txt(str,x,y,size,color=ink,bold=false,mono=false){
 c.font=(bold?'bold ':'')+size+'px "'+(mono?'Consolas':'Segoe UI')+'"'
 c.fillStyle=color;c.fillText(str,x,y)
}
function dot(x,y,r,col){
 c.beginPath();c.arc(x,y,r,0,Math.PI*2);c.fillStyle=col;c.fill()
}
const clamp=v=>Math.min(1,Math.max(0,v))
const ease=v=>{v=clamp(v);return v*v*(3-2*v)}
function wire(x,y,endX,endY,p,color,t){
 const mid=(x+endX)/2
 c.beginPath();c.moveTo(x,y);c.bezierCurveTo(mid,y,mid,endY,endX,endY)
 c.strokeStyle='#36405d';c.lineWidth=2;c.stroke()
 if(p<=0)return
 c.strokeStyle=color;c.setLineDash([cLength(p),500]);c.stroke();c.setLineDash([])
 function cLength(p){return p*(endX-x+Math.abs(y-endY)*.63)}
 const k=1-p
 const X=x*k*k*k+3*mid*p*k+endX*p*p*p,Y=y+(endY-y)*p*p*(3-2*p)
 dot(X,Y,9,color+'28');dot(X,Y,4,color)
 if(p===1&&t<6.2){const u=(t*1.15+y*.012)%1;dot(x+(endX-x)*(1.5*u-1.5*u*u+u**3),y+(endY-y)*u*u*(3-2*u),3,color)}
}
function frame(t){
 c.fillStyle=bg;c.fillRect(0,0,W,H)
 for(let i=18;i<W;i+=22)for(let j=77;j<350;j+=22)dot(i,j,.75,'#293048')
 txt('π',29,41,31,mint,true)
 txt('NeoPi',65,40,22,ink,true);txt('/  SWARM',145,40,17,sub,false,true)
 const total=trace.length-1
 const first=trace.find(f=>f.state==='done').id
 const step=t<.7?0:t<1.6?1:t<3.6?2:t<4.4?3:t<5?4:t<6.2?5:total
 const snapshot=trace[step]
 const finished=step===total
 dot(722,34,4,finished?mint:violet);dot(722,34,8+3*Math.sin(t*5),finished?mint+'35':violet+'35')
 txt(finished?'3 / 3  VERIFIED':snapshot.active+' ACTIVE   /   3 JOBS',739,40,16,finished?mint:sub,false,true)
 box(28,60,904,1,0,'#30364e')
 const card=(x,y,w,title,large,foot,col)=>{
  box(x,y,w,106,14,'#1a2035',col+'85')
  txt(title,x+18,y+27,15,col,true,true)
  txt(large,x+18,y+61,24,ink,true)
  txt(foot,x+18,y+88,15,sub,false,true)
 }
 for(const [i,id] of ['alpha','beta'].entries()){
  const y=79+i*137,col=i?blue:violet
  const p=ease((t-.35-i*.2)/1.1),earned=snapshot.results[id]
  const end=i===Number(first==='beta')?3.6:4.4
  wire(236,200,354,y+53,p,col,t)
  wire(598,y+53,716,200,ease((t-end)/1.1),mint,t)
  card(354,y,244,'0'+(i+1)+'   /   '+id.toUpperCase(),earned?money(earned):i?'Promo rate':'Setup + monthly',i?'3 × 3 780 + 9 × 4 200':'12 000 + 12 × 3 000',earned?mint:col)
  box(369,y+101,210*ease((t-1.4)/(end-1.4)),3,1,earned?mint:col)
 }
 card(28,147,208,'COORDINATOR','Compare plans','12 months  /  RUB',violet)
 card(716,147,216,'03   /   REVIEW',finished?money(snapshot.results.compare):'Difference',finished?'Alpha costs less':step===5?'Checking totals':'Awaiting totals',finished?mint:sub)
 const status=['Plan two independent calculations','Dispatch local workers','Two workers running in parallel','First total verified','Both totals verified','Check the annual difference','Alpha saves 1 140 RUB per year'][step]
 if(finished){c.strokeStyle=mint;c.lineWidth=3;c.beginPath();c.moveTo(30,352);c.lineTo(36,358);c.lineTo(46,345);c.stroke()}else txt('›',31,360,25,mint,true)
 txt(status,60,359,18,finished?mint:ink,true)
 txt('LOCAL DEMO  /  NO LLM',739,358,15,sub,false,true)
 box(0,380,W*clamp(t/7),4,0,mint)
}
function money(n){return n.toLocaleString('en-US').replace(',',' ')+' RUB'}
const gif=GIFEncoder()
let prior;const frames=[]
for(let i=0;i<=85;i++){
 frame(i/12)
 const rgba=c.getImageData(0,0,W,H).data
 if([26,84].includes(i))fs.writeFileSync('.qa/swarm-demo/sample'+i+'.png',canvas.toBuffer('image/png'))
 if(i%6===0)frames.push(rgba)
}
const palette=quantize(Buffer.concat(frames.map(x=>Buffer.from(x))),127)
palette.push([0,0,0])
for(let i=0;i<=85;i++){
 frame(i/12)
 const pixels=applyPalette(c.getImageData(0,0,W,H).data,palette.slice(0,-1))
 const fresh=pixels.slice();if(prior)for(let k=0;k<pixels.length;k++)if(prior[k]===pixels[k])pixels[k]=127
 gif.writeFrame(pixels,W,H,{palette,delay:i===85?2350:80,repeat:0,dispose:1,transparent:!!prior,transparentIndex:127});prior=fresh
}
gif.finish()
fs.writeFileSync('.qa/swarm-demo/swarm.gif',gif.bytes())
