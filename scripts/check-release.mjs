// Acceptance test for a ZIP built locally. No account, working profile or network.
import {spawnSync} from 'node:child_process'
import fs from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
import {unpack} from '../releases.mjs'

const root=resolve(import.meta.dirname,'..')
const version=JSON.parse(fs.readFileSync(join(root,'engine/package.json'))).version
const archive=join(root,'dist','NeoPi-'+version+'.zip')
const bytes=fs.readFileSync(archive)
const digest=fs.readFileSync(archive+'.sha256','utf8').split(' ')[0]
assert.equal(createHash('sha256').update(bytes).digest('hex'),digest)
const temp=fs.mkdtempSync(join(tmpdir(),'neopi-accept-'))
const home=join(temp,'installation'), source=join(temp,'unpacked')
const env={...process.env}
for(const key of Object.keys(env))if(/^(PI_|NEOPI_|OPENAI_|ANTHROPIC_|NODE_OPTIONS)/i.test(key))delete env[key]
Object.assign(env,{NEOPI_HOME:home,PI_OFFLINE:'1',npm_config_offline:'true'})
let launcher=join(source,'neopi.mjs')
function run(args,fail=false){
  const result=spawnSync(process.execPath,[launcher,...args],{cwd:temp,env,encoding:'utf8',timeout:process.env.GITHUB_ACTIONS==='true'?360000:120000,windowsHide:true})
  if(result.error)throw result.error
  assert.equal(result.status===0,!fail,args.slice(0,2).join(' ')+' '+result.stdout+result.stderr)
  return result.stdout
}
const cli=(...args)=>JSON.parse(run(args))
const file=(name,data)=>{
  const p=join(temp,name+'.json')
  fs.writeFileSync(p,JSON.stringify(data))
  return p
}
try{
  await unpack({url:'https://github.com/',digest:'sha256:'+digest,version,size:bytes.length},source,async()=>new Response(bytes))
  run(['install'])
  launcher=join(home,'neopi.mjs')
  assert.equal(cli('status').version,version)
  const health=cli('doctor')
  assert.equal(health.piVersion,'1.10.0')
  assert.equal(health.piUpdateNotifications,false)
  assert.equal(health.roles.length,6)
  assert.equal(cli('doctor','--deep').ok,true)
  const privacy=spawnSync(process.execPath,[join(home,'privacy.mjs'),'status','--role','reader','--provider','local','--model','test'],{env,cwd:temp,encoding:'utf8'})
  assert.equal(privacy.status,0,privacy.stderr)
  const opts=['--model','local/test','--memory','on','--context','on','--auto-update','off']
  const {plan}=cli('onboard','plan',...opts)
  run(['onboard','apply',...opts,'--plan',plan])
  assert.equal(cli('onboard','inspect').model,'local/test')
  assert.equal(cli('doctor').contextMode,true)
  assert.equal(cli('doctor').memoryAuto,true)
  console.log('Clean install, installed launcher, doctor, onboarding PASS')
  const op=JSON.stringify({id:'node_version',connector:'shell',executable:'node',args:['--version']})
  const role=['--role','coordinator']
  const invoke=['connectors','invoke',...role,'--id','node_version']
  run(invoke,true)
  const {allowPlan}=cli('connectors','plan',...role,'--operation',op)
  cli('connectors','allow',...role,'--operation',op,'--plan',allowPlan)
  assert.equal(cli(...invoke).stdout.trim(),process.version)
  const smoke=run(['smoke'])
  assert(smoke.includes('neopi_connector_'+allowPlan.slice(0,16)))
  assert.match(smoke,/pi_admin/)
  cli('connectors','revoke',...role,'--plan',allowPlan)
  run(invoke,true)
  const reader=['--role','reader','--operation',op]
  const grant=cli('connectors','plan',...reader).allowPlan
  cli('connectors','allow',...reader,'--plan',grant)
  cli('doctor')
  const roleFile=join(home,'generated',JSON.parse(fs.readFileSync(join(home,'active.json'),'utf8')).current.slice(0,20),'agents','reader.md')
  assert(fs.readFileSync(roleFile,'utf8').includes('neopi_connector_'+grant.slice(0,16)))
  cli('connectors','revoke','--role','reader','--plan',grant)
  cli('doctor')
  assert(!fs.readFileSync(roleFile,'utf8').includes('neopi_connector_'))
  console.log('Connector deny, grant, invoke, RPC tool registration, revoke PASS')
  cli('admin','inspect')
  const changes=file('changes',[
    {kind:'agent',name:'user-proof',text:JSON.stringify({purpose:'Check references',tasks:['Inspect evidence'],criteria:['Report gaps'],knowledge:[{source:'local-guide',text:'Retain citation identifiers.'}]})},
    {kind:'instruction',name:'user-proof',text:'Keep the source labels.'},
    {kind:'skill',name:'citation',text:JSON.stringify({role:'user-proof',skill:'citation',source:'local-guide',text:'Preserve numbered citations.',examples:[
      {input:'Source [1]',expected:'[1]',actual:'[1]'},{input:'Source [2]',expected:'[2]',actual:'[2]'}
    ]})}
  ])
  const proposal=cli('admin','plan',changes)
  const path=file('proposal',proposal)
  assert(cli('admin','validate',path).valid)
  run(['admin','apply',path,'wrong'],true)
  const receipt=file('receipt',cli('admin','apply',path,proposal.confirmation))
  assert(cli('doctor').roles.includes('user-proof'))
  assert(cli('admin','verify',receipt).valid)
  const undo=cli('admin','rollback-plan',receipt)
  cli('admin','rollback',receipt,undo.confirmation)
  assert(!cli('doctor').roles.includes('user-proof'))
  assert.match(run(['smoke']),/Pi RPC smoke PASS/)
  console.log('Admin plan, approval, role discovery, verification, rollback and RPC PASS')
}finally{
  assert.equal(fs.realpathSync.native(temp),temp)
  fs.rmSync(temp,{recursive:true,maxRetries:4})
}
