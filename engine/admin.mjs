import fs from 'node:fs'
import path from 'node:path'
import {profileRoot} from './profile.mjs'
import {inspect,plan,validate,apply,verify,rollback,rollbackConfirmation} from './runtime/admin.mjs'
const [action,...args]=process.argv.slice(2)
const root=profileRoot()
const read=f=>{if(!path.isAbsolute(f))throw Error('JSON file path must be absolute');return JSON.parse(fs.readFileSync(f,'utf8').replace(/^\uFEFF/,''))}
const out=x=>process.stdout.write(JSON.stringify(x,null,2)+'\n')
if(action==='inspect')out(inspect(root))
else if(action==='plan'){const changes=read(args[0]);out(plan(root,changes))}
else if(action==='validate')out(validate(root,read(args[0])))
else if(action==='apply')out(apply(root,read(args[0]),args[1]))
else if(action==='verify')out(verify(root,read(args[0])))
else if(action==='rollback')out(rollback(root,read(args[0]),args[1]))
else if(action==='rollback-plan'){const receipt=read(args[0]);out({receipt,confirmation:rollbackConfirmation(receipt)})}
else throw Error('Usage: admin inspect | plan <changes.json> | validate <plan.json> | apply <plan.json> <confirmation> | verify <receipt.json> | rollback-plan <receipt.json> | rollback <receipt.json> <confirmation>')
