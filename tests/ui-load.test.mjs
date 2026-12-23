import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { join, resolve, extname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { registerHooks, stripTypeScriptTypes } from 'node:module';

const ui = resolve(import.meta.dirname, '../engine/extensions/neopi-ui');

test('public UI sources parse and index imports with a minimal Pi TUI mock', async t => {
  const files = fs.readdirSync(ui).filter(name => /\.(?:ts|mjs)$/.test(name));
  assert.ok(files.includes('swarm.ts'));
  for (const name of files) {
    const source = fs.readFileSync(join(ui, name), 'utf8');
    if (name.endsWith('.ts')) assert.doesNotThrow(() => stripTypeScriptTypes(source, { mode: 'transform' }), name);
    else assert.doesNotThrow(() => import(`data:text/javascript,${encodeURIComponent(source)}`), name);
  }

  const hook = registerHooks({
    load(url, context, nextLoad) {
      if (url.startsWith('file:') && url.endsWith('.ts')) {
        const source = fs.readFileSync(new URL(url), 'utf8');
        return { format: 'module', shortCircuit: true, source: stripTypeScriptTypes(source, { mode: 'transform' }) };
      }
      return nextLoad(url, context);
    },
    resolve(specifier, context, nextResolve) {
      if (specifier === '@earendil-works/pi-tui') return {
        format: 'module', shortCircuit: true,
        url: 'data:text/javascript,export%20class%20VStack%7Bconstructor(entries)%7Bthis.entries%3Dentries%7D%7D%3Bexport%20class%20HStack%20extends%20VStack%7B%7D%3Bexport%20const%20matchesKey%3D()%3D%3Efalse%3Bexport%20const%20wrapTextWithAnsi%3Dx%3D%3E%5Bx%5D%3Bexport%20const%20visibleWidth%3Dx%3D%3Ex.length%3Bexport%20const%20truncateToWidth%3Dx%3D%3Ex%3Bexport%20const%20stripTerminalSequences%3Dx%3D%3Ex'
      };
      if (specifier === '@earendil-works/pi-coding-agent') return {
        format: 'module', shortCircuit: true,
        url: 'data:text/javascript,export%20class%20CustomEditor%7B%7D'
      };
      return nextResolve(specifier, context);
    }
  });
  t.after(() => hook.deregister());
  const entry = pathToFileURL(join(ui, 'index.ts')).href + `?regression=${Date.now()}`;
  await assert.doesNotReject(import(entry));
});
