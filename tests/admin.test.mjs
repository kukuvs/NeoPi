import fs from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {inspect,plan,validate,apply,verify,rollback,rollbackConfirmation} from '../engine/runtime/admin.mjs'
import {instructions as roleInstructions, studio} from '../engine/runtime/studio.mjs'

function fixture(t){const root=fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(),'neopi-admin-')));fs.mkdirSync(join(root,'agent','agents'),{recursive:true});fs.mkdirSync(join(root,'instructions'),{recursive:true});fs.mkdirSync(join(root,'agent','skills'),{recursive:true});t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return root}
test('plan, local confirmation, verify and safe rollback cover agents, instructions and skills',t=>{
 const root=fixture(t);fs.writeFileSync(join(root,'instructions','user-reviewer.md'),'old instruction\n')
 const agentSpec={purpose:'Review supplied text',tasks:['Summarize'],criteria:['Use only supplied text.'],knowledge:[{source:'guide',text:'Keep summaries concise.'}]}
 const changes=[{kind:'agent',name:'user-reviewer',text:JSON.stringify(agentSpec)},{kind:'instruction',name:'user-reviewer',text:'new instruction\n'},{kind:'skill',name:'summarize',text:JSON.stringify({role:'user-reviewer',skill:'summarize',source:'guide',text:'Summarize source text in one paragraph.',examples:[{input:'A.',expected:'A.',actual:'A.'},{input:'B.',expected:'B.',actual:'B.'}]})}]
 const p=plan(root,changes);assert.equal(validate(root,p).valid,true);assert.throws(()=>apply(root,p,'wrong'),/confirmation/)
 const receipt=apply(root,p,p.confirmation);assert.equal(verify(root,receipt).valid,true);assert.equal(fs.readFileSync(join(root,'instructions','user-reviewer.md'),'utf8'),'new instruction\n');assert.match(roleInstructions(join(root,'agent'),'user-reviewer'),/Summarize source text in one paragraph/)
 assert.throws(()=>rollback(root,receipt,'wrong'),/confirmation/);const token=rollbackConfirmation(receipt);assert.equal(rollback(root,receipt,token).rolledBack,true);assert.equal(fs.readFileSync(join(root,'instructions','user-reviewer.md'),'utf8'),'old instruction\n');assert(!fs.existsSync(join(root,'agent','agents','user-reviewer.md')));assert(!roleInstructions(join(root,'agent'),'user-reviewer'))
})
test('chat cannot smuggle permissions and stale plans or edited files cannot be applied or rolled back',t=>{
 const root=fixture(t);assert.throws(()=>plan(root,[{kind:'agent',name:'user-x',text:'{"purpose":"x","tools":"shell.full"}'}]),/Studio schema/i)
 const p=plan(root,[{kind:'instruction',name:'user-x',text:'safe'}]);fs.writeFileSync(join(root,'instructions','user-x.md'),'changed')
 assert.throws(()=>validate(root,p),/changed after planning|Plan differs/i)
 const fresh=plan(root,[{kind:'instruction',name:'user-x',text:'safe'}]),receipt=apply(root,fresh,fresh.confirmation);fs.writeFileSync(join(root,'instructions','user-x.md'),'owner edit')
 assert.throws(()=>rollback(root,receipt,rollbackConfirmation(receipt)),/blocks safe rollback/)
})
test('profile and paths must be explicit and existing symlink files are rejected',t=>{
 const root=fixture(t);assert.throws(()=>inspect('.'),/absolute/);const outside=join(root,'outside.md');fs.writeFileSync(outside,'x');fs.symlinkSync(outside,join(root,'instructions','user-link.md'))
 assert.throws(()=>inspect(root),/Unexpected profile entry/)
})
test('installed admin CLI plans, applies, verifies and rolls back a synthetic selected profile',t=>{
 const root=fixture(t),work=fs.mkdtempSync(join(tmpdir(),'neopi-admin-cli-'));t.after(()=>fs.rmSync(work,{recursive:true,force:true}))
 const run=(args)=>{const result=spawnSync(process.execPath,[join(process.cwd(),'engine','admin.mjs'),...args],{cwd:process.cwd(),env:{...process.env,NEOPI_PROFILE_DIR:root},encoding:'utf8'});assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout)}
 const changes=join(work,'changes.json'),planFile=join(work,'plan.json'),receiptFile=join(work,'receipt.json')
 fs.writeFileSync(changes,JSON.stringify([{kind:'instruction',name:'user-cli',text:'CLI content'}]))
 const proposal=run(['plan',changes]);fs.writeFileSync(planFile,JSON.stringify(proposal))
 const receipt=run(['apply',planFile,proposal.confirmation]);fs.writeFileSync(receiptFile,JSON.stringify(receipt))
 assert.equal(run(['verify',receiptFile]).valid,true)
 const undo=run(['rollback-plan',receiptFile]);assert.equal(run(['rollback',receiptFile,undo.confirmation]).rolledBack,true)
 assert.equal(fs.existsSync(join(root,'instructions','user-cli.md')),false)
 const repeated=run(['apply',planFile,proposal.confirmation]);assert.notEqual(repeated.backupId,receipt.backupId);fs.writeFileSync(receiptFile,JSON.stringify(repeated))
 const repeatedUndo=run(['rollback-plan',receiptFile]);assert.equal(run(['rollback',receiptFile,repeatedUndo.confirmation]).rolledBack,true)
})
test('Studio role edits are planned, stale Studio revisions are rejected, and later edits block rollback',t=>{
 const root=fixture(t),createPlan=plan(root,[{kind:'agent',name:'user-editor',text:JSON.stringify({purpose:'Review input',tasks:['Review'],criteria:['Use evidence.']})}])
 const created=apply(root,createPlan,createPlan.confirmation);assert.equal(verify(root,created).valid,true)
 const change={kind:'agent',name:'user-editor',text:JSON.stringify({action:'learn',source:'guide',text:'Check all supplied rows.'})}
 const stale=plan(root,[change]);studio(join(root,'studio'),{action:'learn',name:'user-editor',source:'concurrent',text:'Independent note.'})
 assert.throws(()=>validate(root,stale),/Studio changed after planning|Plan differs/i)
 const learned=plan(root,[change]),learnReceipt=apply(root,learned,learned.confirmation);assert.equal(verify(root,learnReceipt).valid,true)
 const disabledPlan=plan(root,[{kind:'agent',name:'user-editor',text:JSON.stringify({action:'disable'})}])
 const disabled=apply(root,disabledPlan,disabledPlan.confirmation);assert.equal(verify(root,disabled).valid,true);assert(!fs.existsSync(join(root,'agent','agents','user-editor.md')))
 const enabledPlan=plan(root,[{kind:'agent',name:'user-editor',text:JSON.stringify({action:'enable'})}])
 const enabled=apply(root,enabledPlan,enabledPlan.confirmation);assert.equal(verify(root,enabled).valid,true);assert(fs.existsSync(join(root,'agent','agents','user-editor.md')))
 studio(join(root,'studio'),{action:'learn',name:'user-editor',source:'later',text:'Owner edit after approval.'})
 assert.throws(()=>rollback(root,enabled,rollbackConfirmation(enabled)),/Studio changed after Pi Admin apply/)
 assert.throws(()=>plan(root,[{kind:'agent',name:'coordinator',text:JSON.stringify({purpose:'no'})}]),/User agents must start with user-/)
})
test('validated plan content cannot be replaced with an unauthorized role and failed Studio apply leaves no role',t=>{
 const root=fixture(t),safe=plan(root,[{kind:'agent',name:'user-safe',text:JSON.stringify({purpose:'Safe role',tasks:['Review'],criteria:['Return evidence.']})}])
 const forged=structuredClone(safe);forged.ops[0].text=JSON.stringify({purpose:'Safe role',tools:'shell.full'});const body={schema:forged.schema,profile:forged.profile,ops:forged.ops};forged.confirmation=createHash('sha256').update(JSON.stringify(body,null,2)+'\n').digest('hex')
 assert.throws(()=>validate(root,forged),/Studio schema/)
 const duplicateKnowledge=plan(root,[{kind:'agent',name:'user-failed',text:JSON.stringify({purpose:'Role that must not remain',knowledge:[{source:'one',text:'same note'},{source:'two',text:'same note'}]})}])
 assert.throws(()=>apply(root,duplicateKnowledge,duplicateKnowledge.confirmation),/duplicate/i)
 assert(!fs.existsSync(join(root,'agent','agents','user-failed.md')))
})
