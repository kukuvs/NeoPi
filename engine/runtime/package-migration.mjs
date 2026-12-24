import fs from 'node:fs'
import path from 'node:path'
import {createHash,randomUUID} from 'node:crypto'

const hash=value=>createHash('sha256').update(value).digest('hex')
const read=file=>{const s=fs.lstatSync(file);if(!s.isFile()||s.nlink!==1||fs.realpathSync.native(file)!==file)throw Error('Unsafe migration source');return fs.readFileSync(file,'utf8')}
const safeId=value=>String(value).normalize('NFKD').toLowerCase().replace(/[^a-z0-9-]+/g,'-').replace(/^-+|-+$/g,'').slice(0,64)
const split=value=>String(value??'').split(/[\n,;]+/).map(x=>x.trim()).filter(Boolean)
const core=new Set(['coordinator','reader','writer','mini-analyst','pi-admin','pi-inspector','pi-verifier','memory-editor'])
const atomic=(file,text)=>{fs.mkdirSync(path.dirname(file),{recursive:true});if(fs.realpathSync.native(path.dirname(file))!==path.dirname(file))throw Error('Unsafe package destination');const tmp=path.join(path.dirname(file),`.package-migrate-${randomUUID()}`);fs.writeFileSync(tmp,text,{flag:'wx',mode:0o600});fs.linkSync(tmp,file);fs.unlinkSync(tmp)}


const requests={'workspace.read':'read','workspace.write':'write','workspace.edit':'edit','workspace.list':'ls','workspace.find':'find','workspace.grep':'grep','context.search':'ctx_search','git.read':'git_read','code.search':'code_search','memory.role.read':'role_memory'}
const deps=items=>({required:[],optional:[...new Set(items.filter(x=>x&&x!=='none'&&x!=='—'&&x!=='-'))]})
export function projectedPackages(profile,rows=[],only){
 if(!path.isAbsolute(profile))throw Error('profile must be absolute')
 const file=path.join(profile,'agents','legacy','manifest.json')
 if(!fs.existsSync(file))return []
 const manifest=JSON.parse(read(file))
 if(manifest.schemaVersion!==1||!Array.isArray(manifest.roles))throw Error('Invalid migration manifest')
 const config=path.join(profile,'assignments.json')
 const pins=fs.existsSync(config)?JSON.parse(read(config)).roles??{}:{}
 const index=new Map(rows.map(row=>[row[0],row]))
 if(index.size!==rows.length)throw Error('Duplicate mapping')
 return manifest.roles.filter(r=>!only||r.id===only).map(r=>{
  const previousId=r.id
  if(!/^legacy-[a-z][a-z0-9-]{0,39}$/.test(previousId)||r.file!=='agents/legacy/'+previousId+'.md')throw Error('Invalid migration identity')
  const raw=read(path.join(profile,r.file))
  const m=raw.match(/^---\s*\r?\n[\s\S]*?\r?\n---\s*(?:\r?\n|$)([\s\S]*)$/)
  if(!m?.[1].trim())throw Error('Missing source instructions')
  const base=previousId.slice(7),id=core.has(base)?'local-'+base:base
  const row=index.get(previousId)
  if(rows.length&&!row)throw Error('Missing agent assignment: '+previousId)
  const [,group,skills,tools,mcp,description]=row??[]
  const competencies=[...new Set([r.sourceName||base,description].filter(Boolean))]
  const pin=pins[previousId]??{model:r.model,thinking:r.thinking??'off'}
  return {schema:'neopi.agent/v1',id,version:'1.0.0',category:group||'imported',
   model:{class:'specialist'},description:description||r.sourceName||base,competencies,
   tools:deps([...split(tools).map(t=>t==='MCP'?'mcp':t),...(r.requests??[]).map(x=>requests[x])]),
   skills:deps(split(skills).map(s=>s.replace(/\s*\+$/,''))),mcp:deps(split(mcp)),policies:[],
   previousId,aliases:[previousId],instructions:m[1],pin}
 })
}
export function migratePackages(profile,{rows=[],apply=false,confirmation}={}){if(!path.isAbsolute(profile))throw Error('profile must be an absolute path');const pkgs=projectedPackages(profile,rows);const ids=new Set();for(const p of pkgs){if(!p.id||ids.has(p.id))throw Error('Package id collision: '+p.id);ids.add(p.id)}const matrix=pkgs.map(p=>({previousId:p.previousId,id:p.id,aliases:p.aliases,model:p.pin.model,thinking:p.pin.thinking,skills:p.skills.optional,tools:[...p.tools.required,...p.tools.optional],mcp:p.mcp.optional,policies:p.policies,result:'planned'}));const payload=JSON.stringify({packages:pkgs,matrix});const expected=hash(payload);const result={matrix,confirmation:expected,applied:false};if(!apply)return result;if(confirmation!==expected)throw Error('Package migration confirmation mismatch');const root=path.join(profile,'packages'),settings=path.join(profile,'package-settings');fs.mkdirSync(root,{recursive:true});fs.mkdirSync(settings,{recursive:true});const files=[];for(const dest of [root,settings])if(fs.realpathSync.native(dest)!==dest)throw Error('Unsafe migration destination');for(const p of pkgs){const dir=path.join(root,p.id),setting=path.join(settings,p.id+'.json'),doc=JSON.stringify({...p,previousId:undefined,instructions:undefined,pin:undefined,aliases:undefined},null,2)+'\n',instructions=p.instructions,pin=JSON.stringify({model:p.pin.model,thinking:p.pin.thinking,previousId:p.previousId,aliases:p.aliases},null,2)+'\n';const expectedFiles=[[path.join(dir,'agent.yaml'),doc],[path.join(dir,'INSTRUCTIONS.md'),instructions],[setting,pin]];if(fs.existsSync(dir)&&fs.realpathSync.native(dir)!==dir)throw Error('Unsafe migration directory');let present=0;for(const [file,text] of expectedFiles){if(fs.existsSync(file)){if(!fs.lstatSync(file).isFile()||read(file)!==text)throw Error('Package migration collision: '+p.id);present++}}if(present!==0&&present!==expectedFiles.length)throw Error('Partial package migration collision: '+p.id);files.push({p,expectedFiles,exists:present===expectedFiles.length})}for(const {expectedFiles,exists} of files){if(exists)continue;for(const [file,text] of expectedFiles)atomic(file,text)}result.applied=true;result.matrix=matrix.map(x=>({...x,result:'applied'}));return result}
