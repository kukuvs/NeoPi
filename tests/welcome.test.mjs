import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import welcome from '../engine/extensions/neopi-welcome.ts';
import { readiness } from '../engine/runtime/readiness.mjs';

function profile(t) {
  const root = fs.mkdtempSync(join(os.tmpdir(), 'neopi-welcome-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(join(root, 'agent', 'agents'), { recursive: true });
  fs.mkdirSync(join(root, 'instructions'));
  fs.writeFileSync(join(root, 'instructions', 'coordinator.md'), '');
  fs.writeFileSync(join(root, 'agent', 'agents', 'coordinator.md'), '---\nname: coordinator\n---\nCoordinate supplied work.\n');
  fs.writeFileSync(join(root, 'assignments.json'), JSON.stringify({ roles: { reader: { model: 'openai/gpt-6-luna' } } }));
  return root;
}

test('readiness reports missing auth and consent without paths or credentials', t => {
  const root = profile(t);
  const result = readiness(root);
  assert.equal(result.auth.state, 'missing');
  assert.equal(result.selected.provider, 'openai');
  assert.equal(result.consent.allowed, false);
  assert.equal(result.workers.state, 'not_checked');
  assert.ok(result.extensions.some(x => x.name === 'neopi-welcome'));
  assert.equal(JSON.stringify(result).includes(root), false);
});

test('readiness distinguishes expired and unknown provider credentials', t => {
  const root = profile(t), auth = join(root, 'agent', 'auth.json');
  fs.writeFileSync(auth, JSON.stringify({ openai: { expiresAt: 1, access: 'never expose this' } }));
  assert.equal(readiness(root).auth.state, 'expired');
  fs.writeFileSync(auth, JSON.stringify({ openai: { type: 'api_key' } }));
  const output = JSON.stringify(readiness(root));
  assert.equal(JSON.parse(output).auth.state, 'unknown');
  assert.equal(output.includes('never expose this'), false);
});

test('only explicit interactive confirmation writes exact role/provider/model consent and preserves other entries', async t => {
  const root = profile(t), handlers = new Map(), commands = new Map();
  fs.writeFileSync(join(root, 'outbound-policy.json'), JSON.stringify({ schema: 1, roles: { reader: { marker: 'keep' } }, extra: true }));
  const previous = process.env.NEOPI_PROFILE_DIR; process.env.NEOPI_PROFILE_DIR = root; t.after(() => previous === undefined ? delete process.env.NEOPI_PROFILE_DIR : process.env.NEOPI_PROFILE_DIR = previous);
  const pi = { on: (name, fn) => handlers.set(name, fn), registerCommand: (name, def) => commands.set(name, def), setModel: async () => true };
  welcome(pi);
  let confirms = 0;
  const ctx = { hasUI: true, model: { provider: 'openai', id: 'gpt-6-luna' }, ui: { confirm: async () => { confirms++; return true; }, notify() {}, select: async () => undefined } };
  const result = await handlers.get('input')({ text: 'hello', source: 'extension' }, ctx);
  assert.deepEqual(result, { action: 'continue' });
  assert.equal(confirms, 0);
  assert.equal(fs.existsSync(join(root, 'outbound-policy.json')), true);
  assert.equal(JSON.parse(fs.readFileSync(join(root, 'outbound-policy.json'))).roles.coordinator, undefined);
  const blocked = await handlers.get('input')({ text: 'hello', source: 'interactive' }, ctx);
  assert.deepEqual(blocked, { action: 'continue' });
  const policy = JSON.parse(fs.readFileSync(join(root, 'outbound-policy.json')));
  assert.equal(policy.extra, true);
  assert.equal(policy.roles.reader.marker, 'keep');
  assert.deepEqual({ allow: policy.roles.coordinator.allow, provider: policy.roles.coordinator.provider, model: policy.roles.coordinator.model }, { allow: true, provider: 'openai', model: 'gpt-6-luna' });
  assert.equal(confirms, 1);
});

test('cancelled consent blocks input and local exit commands shut Pi down', async t => {
  const root = profile(t), handlers = new Map(), commands = new Map();
  const previous = process.env.NEOPI_PROFILE_DIR; process.env.NEOPI_PROFILE_DIR = root; t.after(() => previous === undefined ? delete process.env.NEOPI_PROFILE_DIR : process.env.NEOPI_PROFILE_DIR = previous);
  const pi = { on: (name, fn) => handlers.set(name, fn), registerCommand: (name, def) => commands.set(name, def), setModel: async () => true };
  welcome(pi);
  const ctx = { hasUI: true, model: { provider: 'openai', id: 'gpt-6-luna' }, ui: { confirm: async () => false, notify() {}, select: async () => undefined }, shutdown() { this.closed = true; } };
  assert.deepEqual(await handlers.get('input')({ text: 'hello', source: 'interactive' }, ctx), { action: 'handled' });
  assert.equal(fs.existsSync(join(root, 'outbound-policy.json')), false);
  assert.deepEqual(await handlers.get('input')({ text: '/exit', source: 'interactive' }, ctx), { action: 'handled' });
  assert.equal(ctx.closed, true);
  await commands.get('close').handler('', ctx);
  assert.equal(ctx.closed, true);
});

test('/permissions lists launched legacy roles with their pinned model', async t => {
  const root = profile(t), commands = new Map();
  const previous = process.env.NEOPI_PROFILE_DIR, oldPins = process.env.NEOPI_STUDIO_PINS, oldRoles = process.env.NEOPI_STUDIO_ROLES;
  process.env.NEOPI_PROFILE_DIR = root;
  process.env.NEOPI_STUDIO_PINS = JSON.stringify({ 'legacy-reader': { model: 'openai/test-model' } });
  process.env.NEOPI_STUDIO_ROLES = JSON.stringify(['coordinator', 'legacy-reader']);
  t.after(() => {
    previous === undefined ? delete process.env.NEOPI_PROFILE_DIR : process.env.NEOPI_PROFILE_DIR = previous;
    oldPins === undefined ? delete process.env.NEOPI_STUDIO_PINS : process.env.NEOPI_STUDIO_PINS = oldPins;
    oldRoles === undefined ? delete process.env.NEOPI_STUDIO_ROLES : process.env.NEOPI_STUDIO_ROLES = oldRoles;
  });
  const pi = { on() {}, registerCommand: (name, def) => commands.set(name, def) };
  welcome(pi);
  let choices = [];
  await commands.get('permissions').handler('', { hasUI: true, model: { provider: 'openai', id: 'gpt-6-luna' }, ui: { select: async (_title, options) => { choices = options; return undefined; } } });
  assert.ok(choices.some(x => x.startsWith('legacy-reader · openai/test-model ·')));
});
