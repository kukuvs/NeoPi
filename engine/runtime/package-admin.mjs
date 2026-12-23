import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {readPackage, discoverPackages} from './packages.mjs';

const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const RESOURCE = /^[a-z][a-z0-9_.-]{0,127}$/;
const THINKING = new Set(['off','minimal','low','medium','high','xhigh']);
const json = (ok, data = {}) => ({ok, ...data});
function safeId(id) { if (!ID.test(id ?? '') || id === '.' || id === '..') throw Error('Invalid package id'); return id; }
function profileRoot(profile) { if (typeof profile !== 'string' || !path.isAbsolute(profile)) throw Error('profile must be an absolute path'); const resolved=path.resolve(profile); assertNoLinks(resolved); return resolved; }
function assertNoLinks(target) {
  if (!path.isAbsolute(target)) throw Error('Path must be absolute');
  const resolved=path.resolve(target), root=path.parse(resolved).root; let current=root;
  for (const part of resolved.slice(root.length).split(path.sep).filter(Boolean)) {
    current=path.join(current,part);
    try { if(fs.lstatSync(current).isSymbolicLink()) throw Error('Symlink or junction in path'); }
    catch(error) { if(error.code==='ENOENT') return; throw error; }
  }
}
function safeMkdir(dir) { assertNoLinks(dir); fs.mkdirSync(dir,{recursive:true}); assertNoLinks(dir); }
function packageRoot(profile, id) { return path.join(profile, 'packages', safeId(id)); }
function settingsPath(profile, id) { return path.join(profile, 'package-settings', `${safeId(id)}.json`); }
function saveJson(file, value) { safeMkdir(path.dirname(file)); assertNoLinks(file); const tmp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`; fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, {flag:'wx'}); fs.renameSync(tmp, file); }
function saveText(file, value) { safeMkdir(path.dirname(file)); assertNoLinks(file); const tmp=`${file}.${crypto.randomUUID()}.tmp`; fs.writeFileSync(tmp,value,{flag:'wx'}); fs.renameSync(tmp,file); }
function copyTree(source, dest) {
  assertNoLinks(source); assertNoLinks(dest); const root = fs.realpathSync(source); safeMkdir(dest);
  const walk = (src, dst) => { for (const ent of fs.readdirSync(src, {withFileTypes:true})) { const from=path.join(src,ent.name), to=path.join(dst,ent.name); const st=fs.lstatSync(from); if(st.isSymbolicLink()) throw Error('Package links are not allowed'); if(st.isDirectory()){fs.mkdirSync(to,{recursive:true});walk(from,to)} else if(st.isFile()) fs.copyFileSync(from,to,fs.constants.COPYFILE_EXCL); else throw Error('Unsupported package entry'); } };
  walk(root,dest);
}
function atomicInstall(src, dst, targetId = path.basename(dst)) {
  assertNoLinks(dst); if (fs.existsSync(dst)) throw Error('Destination already exists');
  const tmp = `${dst}.staging-${crypto.randomUUID()}`; safeMkdir(path.dirname(dst));
  try { const pkg=readPackage(src); copyTree(src,tmp); const manifest={schema:'neopi.agent/v1',id:targetId,version:pkg.version,description:pkg.description,category:pkg.category,competencies:pkg.competencies,model:pkg.model,tools:pkg.tools,skills:pkg.skills,mcp:pkg.mcp,policies:pkg.policies,knowledge:pkg.knowledge??[]}; saveJson(path.join(tmp,'agent.yaml'),manifest); fs.renameSync(tmp,dst); readPackage(dst); } catch(e) { fs.rmSync(tmp,{recursive:true,force:true}); if(fs.existsSync(dst)) fs.rmSync(dst,{recursive:true,force:true}); throw e; }
}
function entries(profile) { return discoverPackages(profile); }
function getPackage(profile, id) { return entries(profile).find(x=>x.id===id); }
function parseOpts(args) { const out={_:[]}; for(let i=0;i<args.length;i++){const a=args[i]; if(!a.startsWith('--')){out._.push(a);continue;} const k=a.slice(2); if(!k) throw Error('Invalid option'); if(args[i+1] && !args[i+1].startsWith('--')) out[k]=args[++i]; else out[k]=true;} return out; }
function csv(value) { if(value === undefined || value === '') return []; let items; try { const parsed=JSON.parse(String(value)); items=Array.isArray(parsed)?parsed:String(value).split(',').map(x=>x.trim()); } catch { items=String(value).split(',').map(x=>x.trim()); } if(items.some(x=>typeof x!=='string'||!RESOURCE.test(x)||x.endsWith('.')||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(x)) || new Set(items).size!==items.length) throw Error('Dependencies must be valid package resource ids'); return items; }
function manifestFor(pkg,id=pkg.id) { return {schema:'neopi.agent/v1',id,version:pkg.version,description:pkg.description,category:pkg.category,competencies:pkg.competencies,model:pkg.model,tools:pkg.tools,skills:pkg.skills,mcp:pkg.mcp,policies:pkg.policies,knowledge:pkg.knowledge??[]}; }
function localSettings(profile,id) { const file=settingsPath(profile,id); assertNoLinks(file); return fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{}; }
function validateSource(src) { if(typeof src!=='string' || !path.isAbsolute(src)) throw Error('Source must be an absolute path'); assertNoLinks(src); const real=fs.realpathSync(src); if(real!==path.resolve(src)||!fs.statSync(real).isDirectory()) throw Error('Source must be a package directory without junctions'); readPackage(real); return real; }
function archivePackageAndSettings(profile,id,target) {
  const archive=path.join(profile,'package-archive'); safeMkdir(archive);
  const stamp=new Date().toISOString().replaceAll(':','-')+'-'+crypto.randomUUID(); const dest=path.join(archive,`${id}-${stamp}`); safeMkdir(dest);
  const setting=settingsPath(profile,id), archivedPackage=path.join(dest,'package'), archivedSettings=path.join(dest,'settings.json');
  assertNoLinks(target); assertNoLinks(setting);
  try { fs.renameSync(target,archivedPackage); if(fs.existsSync(setting)) fs.renameSync(setting,archivedSettings); }
  catch(error) { if(fs.existsSync(archivedPackage)&&!fs.existsSync(target)) fs.renameSync(archivedPackage,target); throw error; }
  return dest;
}
function archiveCurrentPackage(profile,id,target) {
  const archive=path.join(profile,'package-archive'); safeMkdir(archive); assertNoLinks(target);
  const dest=path.join(archive,`${id}-update-${new Date().toISOString().replaceAll(':','-')}-${crypto.randomUUID()}`); safeMkdir(dest);
  const archived=path.join(dest,'package'); fs.renameSync(target,archived); return archived;
}

/** Local package lifecycle administration. This function never grants capabilities. */
export function managePackage(profile, args = []) {
  try {
    profile=profileRoot(profile); if(!Array.isArray(args)||args.some(x=>typeof x!=='string')) throw Error('args must be string[]');
    const [action,...rest]=args; if(!action) throw Error('Expected package action'); const o=parseOpts(rest);
    if(action==='list') return json(true,{packages:entries(profile).map(p=>({...p,settings:ID.test(p.id??'')?localSettings(profile,p.id):{}}))});
    let preparedSource,id;
    if(action==='install'||action==='import') {
      const sourceArg=o.source??(action==='import'?o._[0]:(o._.length>1?o._[1]:(path.isAbsolute(o._[0]??'')?o._[0]:undefined)));
      if(sourceArg) preparedSource=validateSource(sourceArg);
      const explicit=o.as??(o.source?o._[0]:(action==='install'&&o._.length>1?o._[0]:undefined));
      id=safeId(explicit??(preparedSource?readPackage(preparedSource).id:'package'));
    } else id=safeId(o.id ?? o._[0]);
    const found=getPackage(profile,id); const user=packageRoot(profile,id); const setFile=settingsPath(profile,id);
    switch(action) {
      case 'inspect': { if(!found) throw Error('Package not found'); return json(true,{package:found,settings:localSettings(profile,id)}); }
      case 'create': {
        if(found) throw Error('Package id already exists'); const description=String(o.description??id); const instructions=String(o.instructions??'');
        if(!instructions.trim()) throw Error('Instructions are required');
        const staging=path.join(profile,'.package-staging',crypto.randomUUID(),id); safeMkdir(staging); const manifest={schema:'neopi.agent/v1',id,version:String(o.version??'1.0.0'),description,category:String(o.category??'general'),competencies:[],model:{class:String(o['model-class']??'general')},tools:{required:csv(o.tools),optional:[]},skills:{required:csv(o.skills),optional:[]},mcp:{required:csv(o.mcp),optional:[]},policies:[]};
        try {saveJson(path.join(staging,'agent.yaml'),manifest);saveText(path.join(staging,'INSTRUCTIONS.md'),`${instructions}\n`);readPackage(staging);safeMkdir(path.dirname(user));fs.renameSync(staging,user)} catch(error){fs.rmSync(path.dirname(staging),{recursive:true,force:true});throw error} return json(true,{id,path:user});
      }
      case 'install': case 'import': case 'clone': {
        const src=action==='clone' ? (found?.dir ?? (()=>{throw Error('Package not found')})()) : preparedSource;
        if(action==='clone'&&found?.status==='INVALID') throw Error('Cannot clone a conflicting package');
        const targetId=action==='clone' ? safeId(o['new-id']??o.name??o._[1]??`${id}-copy`) : safeId(o['as']??id);
        if(getPackage(profile,targetId)) throw Error('Package id already exists'); const target=packageRoot(profile,targetId);
        atomicInstall(src,target,targetId); return json(true,{id:targetId,path:target});
      }
      case 'export': {
        if(!found) throw Error('Package not found'); if(found.status==='INVALID') throw Error('Cannot export a conflicting package'); const dest=o.destination??o._[1]; if(!dest||!path.isAbsolute(dest)) throw Error('Destination must be absolute');
        const realParent=path.resolve(dest)
        const rel=path.relative(found.dir,realParent)
        if(!rel||(!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel)))throw Error('Destination inside package')
        safeMkdir(realParent); const resolved=path.join(realParent,id);
        if(fs.existsSync(resolved)) throw Error('Destination already exists'); atomicInstall(found.dir,resolved,id); return json(true,{id,path:resolved});
      }
      case 'edit': {
        if(!found || found.origin!=='user') throw Error('Only user packages can be edited directly'); const field=o.field??o._[1]; const value=o.value??o._[2];
        if(field==='instructions') {if(!value) throw Error('Value required'); saveText(path.join(user,'INSTRUCTIONS.md'),`${value}\n`); const pkg=readPackage(user); saveJson(path.join(user,'agent.yaml'),manifestFor(pkg));}
        else if(['description','category','version'].includes(field)) {const current=readPackage(user);saveJson(path.join(user,'agent.yaml'),manifestFor({...current,[field]:String(value??'')}))} else throw Error('Unsupported editable field'); return json(true,{id,field});
      }
      case 'override': {
        if(!found || found.origin!=='core') throw Error('Override target must be a core package'); const field=o.field??o._[1]; const value=o.value??o._[2];
        if(found.status==='INVALID') throw Error('Cannot override a conflicting core package'); if(field!=='instructions' || !value) throw Error('Override currently supports non-empty instructions only'); const dir=path.join(profile,'overrides','agents',id); safeMkdir(dir); saveText(path.join(dir,'override.yaml'),'{}\n'); saveText(path.join(dir,'APPEND.md'),`${value}\n`); return json(true,{id,override:path.join(dir,'override.yaml')});
      }
      case 'update': {
        if(!found || found.status==='INVALID' || found.origin!=='user') throw Error('Only valid user packages can be updated'); const src=validateSource(o.source??o._[1]); const pkg=readPackage(src); if(pkg.id!==id) throw Error('Update package id mismatch');
        const old=archiveCurrentPackage(profile,id,user); try{atomicInstall(src,user,id)}catch(e){fs.renameSync(old,user);throw e} return json(true,{id,previous:old,version:pkg.version});
      }
      case 'enable': case 'disable': {
        if(!found) throw Error('Package not found'); if(found.status==='INVALID') throw Error('Package is invalid or conflicts with another package'); const settings=localSettings(profile,id); settings.disabled=action==='disable'; saveJson(setFile,settings); return json(true,{id,disabled:settings.disabled});
      }
      case 'model': {
        if(!found) throw Error('Package not found'); if(found.status==='INVALID') throw Error('Package is invalid or conflicts with another package'); const model=o.model??o._[1]; if(!model || !/^[a-z0-9._-]+\/[a-z0-9._-]+$/i.test(model)) throw Error('Model must use provider/model'); const s=localSettings(profile,id);s.model=model;if(o.thinking){if(!THINKING.has(o.thinking)) throw Error('Invalid thinking level');s.thinking=o.thinking}saveJson(setFile,s);return json(true,{id,model,thinking:s.thinking});
      }
      case 'remove': {
        if(!found) throw Error('Package not found'); if(found.status==='INVALID') throw Error('Cannot remove a conflicting package'); if(found.origin!=='user') throw Error('Core packages cannot be removed'); const archived=archivePackageAndSettings(profile,id,user); return json(true,{id,archived});
      }
      case 'test': {
        if(!found) throw Error('Package not found'); const problems=[]; if(found.status==='INVALID') problems.push('package is invalid or conflicts with another package'); if(!found.instructions?.trim()) problems.push('instructions missing'); for(const group of ['tools','skills','mcp']) for(const dep of [...(found[group]?.required??[]),...(found[group]?.optional??[])]) if(typeof dep!=='string'||!dep.trim()) problems.push(`invalid ${group} dependency`); return json(problems.length===0,{id,valid:problems.length===0,problems,permissionsGranted:false});
      }
      default: throw Error(`Unknown package action: ${action}`);
    }
  } catch(error) { return json(false,{error:String(error?.message??error)}); }
}
