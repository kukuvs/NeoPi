import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const CORE = fileURLToPath(new URL('../agents/', import.meta.url));
const ID = /^[a-z][a-z0-9-]{0,47}$/;
const RESOURCE = /^[a-z][a-z0-9_.-]{0,127}$/;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const validResource = x => RESOURCE.test(x) && !RESERVED.test(x) && !x.endsWith('.');
const textValue = x => typeof x === 'string' && !!x.trim() && !/[\x00-\x1f\x7f]/.test(x);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
function parse(text) {
  try { return JSON.parse(text); } catch (jsonError) {
    try { return require('yaml').parse(text); } catch (error) {
      throw new Error(error.code === 'MODULE_NOT_FOUND' ? 'agent.yaml must use JSON syntax (YAML parser unavailable)' : `invalid YAML: ${error.message}`);
    }
  }
}
function plain(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
function names(v, label) {
  if (!Array.isArray(v) || v.some(x => typeof x !== 'string' || !validResource(x)) || new Set(v).size !== v.length) throw new Error(`invalid ${label}`);
  return [...v];
}
function strings(v, label) {
  if (!Array.isArray(v) || v.some(x => typeof x !== 'string' || !x.trim())) throw new Error(`invalid ${label}`);
  return [...v];
}
function deps(v, label) {
  if (v === undefined) return { required: [], optional: [] };
  if (!plain(v) || Object.keys(v).some(k => !['required','optional'].includes(k))) throw new Error(`invalid ${label}`);
  const required = names(v.required ?? [], `${label}.required`), optional = names(v.optional ?? [], `${label}.optional`);
  if (optional.some(x => required.includes(x))) throw new Error(`duplicate ${label} dependency`);
  return { required, optional };
}
function checkPath(target, optional = false) {
  if (!path.isAbsolute(target)) throw new Error('path must be absolute');
  const resolved = path.resolve(target), parsed = path.parse(resolved);
  let current = parsed.root;
  for (const component of resolved.slice(parsed.root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, component);
    let stat;
    try { stat = fs.lstatSync(current); } catch (e) { if (optional && e.code === 'ENOENT') return false; throw e; }
    if (stat.isSymbolicLink()) throw new Error('symlink or junction in path');
  }
  return true;
}
function safeFile(root, rel, optional = false) {
  if (!checkPath(root, optional)) return null;
  if (typeof rel !== 'string' || !rel || path.isAbsolute(rel) || rel.split(/[\\/]/).some(x => x === '..' || x === '.' || !x)) throw new Error('invalid package path');
  let current = root;
  for (const component of rel.split(/[\\/]/)) {
    current = path.join(current, component);
    let stat;
    try { stat = fs.lstatSync(current); } catch (e) { if (optional && e.code === 'ENOENT') return null; throw e; }
    if (stat.isSymbolicLink()) throw new Error('symlink in package path');
  }
  const stat = fs.lstatSync(current);
  if (!stat.isFile() || stat.nlink !== 1) throw new Error('package path is not a regular unlinked file');
  return current;
}
function read(root, rel, optional = false) { const f = safeFile(root, rel, optional); return f ? fs.readFileSync(f, 'utf8') : ''; }
function ensureDir(dir) {
  if (!checkPath(dir) || !fs.statSync(dir).isDirectory()) throw new Error('invalid package directory');
}
export function readPackage(dir) {
  ensureDir(dir);
  const manifest = parse(read(dir, 'agent.yaml'));
  if (!plain(manifest) || manifest.schema !== 'neopi.agent/v1' || (!ID.test(manifest.id ?? '') || RESERVED.test(manifest.id ?? '')) || path.basename(dir) !== manifest.id) throw new Error('invalid package identity or schema');
  if (typeof manifest.version !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(manifest.version)) throw new Error('invalid package version');
  if (!textValue(manifest.description) || !textValue(manifest.category)) throw new Error('invalid package description or category');
  if (!plain(manifest.model) || typeof manifest.model.class !== 'string' || !manifest.model.class) throw new Error('invalid model class');
  const instructions = read(dir, 'INSTRUCTIONS.md');
  if (!instructions.trim()) throw new Error('empty instructions');
  return { schema: manifest.schema, id: manifest.id, version: manifest.version, description: manifest.description, category: manifest.category,
    competencies: strings(manifest.competencies ?? [], 'competencies'), model: { class: manifest.model.class }, tools: deps(manifest.tools, 'tools'), skills: deps(manifest.skills, 'skills'), mcp: deps(manifest.mcp, 'mcp'), policies: names(manifest.policies ?? [], 'policies'), knowledge: names(manifest.knowledge ?? [], 'knowledge'), instructions, dir };
}
function applyOverride(pkg, profile) {
  const root = path.join(profile, 'overrides', 'agents', pkg.id);
  if (!checkPath(root, true)) return pkg;
  ensureDir(root);
  const raw = read(root, 'override.yaml', true);
  const override = raw ? parse(raw) : {};
  if (!plain(override) || Object.keys(override).some(k => !['description','category','competencies','tools','skills','mcp','policies'].includes(k))) throw new Error('invalid override');
  for (const key of ['description','category']) if (own(override,key) && !textValue(override[key])) throw new Error('invalid override field');
  if (own(override, 'competencies')) override.competencies = strings(override.competencies, 'override competencies');
  for (const key of ['tools','skills','mcp']) if (own(override,key)) override[key] = deps(override[key], `override ${key}`);
  if (own(override, 'policies')) override.policies = names(override.policies, 'override policies');
  const append = read(root, 'APPEND.md', true);
  return { ...pkg, ...override, instructions: pkg.instructions + (append ? `\n\n${append}` : '') };
}
export function discoverPackages(profile) {
  if (!path.isAbsolute(profile)) throw new Error('profile must be absolute');
  const result = [], seen = new Map();
  for (const [root, origin] of [[CORE, 'core'], [path.join(profile, 'packages'), 'user']]) {
    if (!checkPath(root, true)) continue;
    ensureDir(root);
    for (const entry of fs.readdirSync(root, { withFileTypes: true }).sort((a,b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const dir = path.join(root, entry.name);
      try {
        let pkg = readPackage(dir);
        if (origin === 'core') pkg = applyOverride(pkg, profile);
        pkg.origin = origin;
        if (seen.has(pkg.id)) {
          const previous = seen.get(pkg.id); previous.status = 'INVALID'; previous.error = 'duplicate package id';
          result.push({ id: pkg.id, dir, origin, status: 'INVALID', error: 'duplicate package id' });
        } else { seen.set(pkg.id, pkg); result.push(pkg); }
      } catch (error) { result.push({ id: entry.name, dir, origin, status: 'INVALID', error: error.message }); }
    }
  }
  const groups = new Map();
  for (const entry of result) {
    const key = entry.id.toLowerCase();
    const group = groups.get(key) ?? []; group.push(entry); groups.set(key, group);
  }
  for (const group of groups.values()) if (group.length > 1) for (const entry of group) {
    entry.status = 'INVALID'; entry.error = 'duplicate package id';
  }
  return result;
}
export function resolvePackage(pkg, profile, available = {}) {
  if (!path.isAbsolute(profile)) throw new Error('profile must be absolute');
  const missing = { required: {}, optional: {} };
  if (pkg.status === 'INVALID' || !pkg.tools || !pkg.skills || !pkg.mcp) return { status: 'INVALID', missing };
  for (const type of ['tools','skills','mcp']) {
    const present = new Set(Array.isArray(available[type]) ? available[type] : []);
    for (const kind of ['required','optional']) missing[kind][type] = pkg[type][kind].filter(x => !present.has(x));
  }
  const has = kind => Object.values(missing[kind]).some(x => x.length);
  const status = available.quarantined ? 'QUARANTINED' : available.disabled ? 'DISABLED' : has('required') || !available.model ? 'MISSING_DEPENDENCY' : available.consent !== true ? 'PENDING_APPROVAL' : has('optional') ? 'DEGRADED' : 'READY';
  return { status, missing, model: available.model || null };
}
function resourceFile(pkg, profile, folder, id) {
  if (!validResource(id)) throw new Error('invalid resource id');
  const local = safeFile(pkg.dir, `${folder}/${id}.md`, true);
  return local || (folder === 'skills' ? safeFile(profile, `skills/${id}/SKILL.md`, true) : null);
}
export function loadContext(pkg, profile, query = '') {
  if (!path.isAbsolute(profile) || pkg.status === 'INVALID') throw new Error('invalid context request');
  checkPath(profile);
  // Required skills and policies always load; optional resources are selected by query.
  const terms = new Set(String(query).toLowerCase().split(/[^a-z0-9-]+/).filter(Boolean));
  const chunks = [pkg.instructions];
  for (const [folder, ids] of [['skills', [...pkg.skills.required, ...pkg.skills.optional]], ['policies', pkg.policies], ['knowledge', pkg.knowledge ?? []]]) {
    for (const id of ids) {
      if (folder !== 'policies' && !(folder === 'skills' && pkg.skills.required.includes(id)) && !terms.has(id)) continue;
      const file = resourceFile(pkg, profile, folder, id);
      if (file) chunks.push(fs.readFileSync(file, 'utf8'));
    }
  }
  return chunks.join('\n\n');
}


// Bind consent to every declared local resource, regardless of the current query.
export function resourceDigest(pkg, profile) {
  if (!path.isAbsolute(profile) || pkg.status === 'INVALID') throw new Error('invalid context request');
  checkPath(profile);
  const resources = [];
  for (const [folder, ids] of [['skills', [...pkg.skills.required, ...pkg.skills.optional]], ['policies', pkg.policies], ['knowledge', pkg.knowledge ?? []]]) {
    for (const id of [...new Set(ids)].sort()) {
      const file = resourceFile(pkg, profile, folder, id);
      if (file) resources.push([`${folder}/${id}.md`, fs.readFileSync(file).toString('base64')]);
    }
  }
  return resources.length ? createHash('sha256').update(JSON.stringify(resources)).digest('hex') : '';
}

export function presentSkills(pkg, profile) {
  if (!path.isAbsolute(profile) || pkg.status === 'INVALID') throw new Error('invalid package request');
  checkPath(profile);
  return [...new Set([...pkg.skills.required, ...pkg.skills.optional])].filter(id =>
    !!resourceFile(pkg, profile, 'skills', id));
}

// Resolve one identifier without loading the complete registry; collisions fail closed.
export function effectivePackage(profile, id) {
  if (!path.isAbsolute(profile) || typeof id !== 'string' || !ID.test(id) || RESERVED.test(id)) return undefined;
  try {
    checkPath(profile);
    const candidates = [[path.join(CORE, id), 'core'], [path.join(profile, 'packages', id), 'user']]
      .filter(([dir]) => checkPath(dir, true));
    if (candidates.length !== 1) return undefined;
    const [dir, origin] = candidates[0];
    let pkg = readPackage(dir);
    if (origin === 'core') pkg = applyOverride(pkg, profile);
    return { ...pkg, origin };
  } catch { return undefined; }
}
