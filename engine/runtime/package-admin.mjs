import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {readPackage, discoverPackages} from './packages.mjs';

const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const THINKING = new Set(['off','minimal','low','medium','high','xhigh']);
const json = (ok, data = {}) => ({ok, ...data});
const inside = (root, target) => { const rel = path.relative(root, target); return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel)); };
function safeId(id) { if (!ID.test(id ?? '') || id === '.' || id === '..') throw Error('Invalid package id'); return id; }
function profileRoot(profile) { if (typeof profile !== 'string' || !path.isAbsolute(profile)) throw Error('profile must be an absolute path'); return path.resolve(profile); }
function packageRoot(profile, id) { return path.join(profile, 'packages', safeId(id)); }
function settingsPath(profile, id) { return path.join(profile, 'package-settings', `${safeId(id)}.json`); }
function saveJson(file, value) { fs.mkdirSync(path.dirname(file), {recursive:true}); const tmp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`; fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, {flag:'wx'}); fs.renameSync(tmp, file); }
function copyTree(source, dest) {
  const root = fs.realpathSync(source); fs.mkdirSync(dest, {recursive:true});
  const walk = (src, dst) => { for (const ent of fs.readdirSync(src, {withFileTypes:true})) { const from=path.join(src,ent.name), to=path.join(dst,ent.name); const st=fs.lstatSync(from); if(st.isSymbolicLink()) throw Error('Package links are not allowed'); if(st.isDirectory()){fs.mkdirSync(to,{recursive:true});walk(from,to)} else if(st.isFile()) fs.copyFileSync(from,to,fs.constants.COPYFILE_EXCL); else throw Error('Unsupported package entry'); } };
  walk(root,dest);
}
function atomicInstall(src, dst, targetId = path.basename(dst)) {
  if (fs.existsSync(dst)) throw Error('Destination already exists');
  const tmp = `${dst}.staging-${crypto.randomUUID()}`; fs.mkdirSync(path.dirname(dst),{recursive:true});
  try { copyTree(src,tmp); const manifest=JSON.parse(fs.readFileSync(path.join(tmp,'agent.yaml'),'utf8')); manifest.id=targetId; saveJson(path.join(tmp,'agent.yaml'),manifest); fs.renameSync(tmp,dst); readPackage(dst); } catch(e) { fs.rmSync(tmp,{recursive:true,force:true}); if(fs.existsSync(dst)) fs.rmSync(dst,{recursive:true,force:true}); throw e; }
}
function entries(profile) { return discoverPackages(profile); }
function getPackage(profile, id) { return entries(profile).find(x=>x.id===id); }
function parseOpts(args) { const out={_:[]}; for(let i=0;i<args.length;i++){const a=args[i]; if(!a.startsWith('--')){out._.push(a);continue;} const k=a.slice(2); if(!k) throw Error('Invalid option'); if(args[i+1] && !args[i+1].startsWith('--')) out[k]=args[++i]; else out[k]=true;} return out; }
function csv(value) { if(value === undefined || value === '') return []; let items; try { const parsed=JSON.parse(String(value)); items=Array.isArray(parsed)?parsed:String(value).split(',').map(x=>x.trim()); } catch { items=String(value).split(',').map(x=>x.trim()); } if(items.some(x=>typeof x!=='string'||!ID.test(x)) || new Set(items).size!==items.length) throw Error('Dependencies must be ids as JSON array or comma-separated list'); return items; }
function localSettings(profile,id) { const file=settingsPath(profile,id); return fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{}; }
function validateSource(src) { if(typeof src!=='string' || !path.isAbsolute(src)) throw Error('Source must be an absolute path'); const real=fs.realpathSync(src); if(!fs.statSync(real).isDirectory()) throw Error('Source must be a package directory'); readPackage(real); return real; }
function backupThenRemove(profile, target) {
  const archive=path.join(profile,'package-archive'); fs.mkdirSync(archive,{recursive:true});
  const stamp=new Date().toISOString().replaceAll(':','-'); let dest=path.join(archive,`${path.basename(target)}-${stamp}`);
  if(fs.existsSync(dest)) dest += `-${crypto.randomUUID()}`;
  fs.renameSync(target,dest); return dest;
}

/** Local package lifecycle administration. This function never grants capabilities. */
export function managePackage(profile, args = []) {
  try {
    profile=profileRoot(profile); if(!Array.isArray(args)||args.some(x=>typeof x!=='string')) throw Error('args must be string[]');
    const [action,...rest]=args; if(!action) throw Error('Expected package action'); const o=parseOpts(rest); const id=safeId(o.id ?? o._[0] ?? o.as ?? (action==='install'||action==='import'?'package':undefined));
    const found=getPackage(profile,id); const user=packageRoot(profile,id); const setFile=settingsPath(profile,id);
    switch(action) {
      case 'list': return json(true,{packages:entries(profile).map(p=>({...p,settings:localSettings(profile,p.id)}))});
      case 'inspect': { if(!found) throw Error('Package not found'); return json(true,{package:found,settings:localSettings(profile,id)}); }
      case 'create': {
        if(found) throw Error('Package id already exists'); const description=String(o.description??''); const instructions=String(o.instructions??'');
        if(!instructions.trim()) throw Error('Instructions are required');
        const staging=path.join(profile,'.package-staging',crypto.randomUUID(),id); fs.mkdirSync(staging,{recursive:true}); const manifest={schema:'neopi.agent/v1',id,version:String(o.version??'1.0.0'),description,category:String(o.category??'general'),competencies:[],model:{class:String(o['model-class']??'general')},tools:{required:csv(o.tools),optional:[]},skills:{required:csv(o.skills),optional:[]},mcp:{required:csv(o.mcp),optional:[]},policies:[],instructions};
        try {fs.writeFileSync(path.join(staging,'agent.yaml'),`${JSON.stringify(manifest,null,2)}\n`);fs.writeFileSync(path.join(staging,'INSTRUCTIONS.md'),`${instructions}\n`);readPackage(staging);fs.mkdirSync(path.dirname(user),{recursive:true});fs.renameSync(staging,user)} catch(error){fs.rmSync(path.dirname(staging),{recursive:true,force:true});throw error} return json(true,{id,path:user});
      }
      case 'install': case 'import': case 'clone': {
        const src=action==='clone' ? (found?.dir ?? (()=>{throw Error('Package not found')})()) : validateSource(o.source ?? o._[1]);
        const targetId=action==='clone' ? safeId(o['new-id']??o._[1]??`${id}-copy`) : safeId(o['as']??id);
        if(getPackage(profile,targetId)) throw Error('Package id already exists'); const target=packageRoot(profile,targetId);
        atomicInstall(src,target,targetId); return json(true,{id:targetId,path:target});
      }
      case 'export': {
        if(!found) throw Error('Package not found'); const dest=o.destination??o._[1]; if(!dest||!path.isAbsolute(dest)) throw Error('Destination must be absolute');
        const realParent=path.resolve(path.dirname(dest)); fs.mkdirSync(realParent,{recursive:true}); const resolved=path.join(realParent,id);
        if(fs.existsSync(resolved)) throw Error('Destination already exists'); atomicInstall(found.dir,resolved,id); return json(true,{id,path:resolved});
      }
      case 'edit': {
        if(!found || found.origin!=='user') throw Error('Only user packages can be edited directly'); const field=o.field??o._[1]; const value=o.value??o._[2];
        if(field==='instructions') {if(!value) throw Error('Value required'); fs.writeFileSync(path.join(user,'INSTRUCTIONS.md'),`${value}\n`); const manifest=JSON.parse(fs.readFileSync(path.join(user,'agent.yaml'),'utf8')); manifest.instructions=value; saveJson(path.join(user,'agent.yaml'),manifest);}
        else if(['description','category','version'].includes(field)) {const m=JSON.parse(fs.readFileSync(path.join(user,'agent.yaml'),'utf8'));m[field]=String(value??'');saveJson(path.join(user,'agent.yaml'),m)} else throw Error('Unsupported editable field'); return json(true,{id,field});
      }
      case 'override': {
        if(!found || found.origin!=='core') throw Error('Override target must be a core package'); const field=o.field??o._[1]; const value=o.value??o._[2];
        if(field!=='instructions' || !value) throw Error('Override currently supports non-empty instructions only'); const dir=path.join(profile,'overrides','agents',id); fs.mkdirSync(dir,{recursive:true}); fs.writeFileSync(path.join(dir,'override.yaml'),`${JSON.stringify({id,append:true},null,2)}\n`); fs.writeFileSync(path.join(dir,'APPEND.md'),`${value}\n`); return json(true,{id,override:path.join(dir,'override.yaml')});
      }
      case 'update': {
        if(!found || found.origin!=='user') throw Error('Only user packages can be updated'); const src=validateSource(o.source??o._[1]); const pkg=readPackage(src); if(pkg.id!==id) throw Error('Update package id mismatch');
        const old=backupThenRemove(profile,user); try{atomicInstall(src,user,id)}catch(e){fs.renameSync(old,user);throw e} return json(true,{id,previous:old,version:pkg.version});
      }
      case 'enable': case 'disable': {
        if(!found) throw Error('Package not found'); const settings=localSettings(profile,id); settings.disabled=action==='disable'; saveJson(setFile,settings); return json(true,{id,disabled:settings.disabled});
      }
      case 'model': {
        if(!found) throw Error('Package not found'); const model=o.model??o._[1]; if(!model || !/^[a-z0-9._-]+\/[a-z0-9._-]+$/i.test(model)) throw Error('Model must use provider/model'); const s=localSettings(profile,id);s.model=model;if(o.thinking){if(!THINKING.has(o.thinking)) throw Error('Invalid thinking level');s.thinking=o.thinking}saveJson(setFile,s);return json(true,{id,model,thinking:s.thinking});
      }
      case 'remove': {
        if(!found) throw Error('Package not found'); if(found.origin!=='user') throw Error('Core packages cannot be removed'); const archived=backupThenRemove(profile,user); return json(true,{id,archived});
      }
      case 'test': {
        if(!found) throw Error('Package not found'); const problems=[]; if(!found.instructions?.trim()) problems.push('instructions missing'); for(const group of ['tools','skills','mcp']) for(const dep of [...(found[group]?.required??[]),...(found[group]?.optional??[])]) if(typeof dep!=='string'||!dep.trim()) problems.push(`invalid ${group} dependency`); return json(problems.length===0,{id,valid:problems.length===0,problems,permissionsGranted:false});
      }
      default: throw Error(`Unknown package action: ${action}`);
    }
  } catch(error) { return json(false,{error:String(error?.message??error)}); }
}
