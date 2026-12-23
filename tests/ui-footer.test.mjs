import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { registerHooks, stripTypeScriptTypes } from "node:module";

test("footer caches usage between renders and refreshes it after session usage events", async t => {
  const source = resolve(import.meta.dirname, "../engine/extensions/neopi-ui/bottom.ts");
  const hooks = registerHooks({
    load(url, context, nextLoad) {
      if (url.startsWith("file:") && url.endsWith(".ts")) {
        return { format: "module", shortCircuit: true, source: stripTypeScriptTypes(fs.readFileSync(new URL(url), "utf8"), { mode: "transform" }) };
      }
      return nextLoad(url, context);
    },
    resolve(specifier, context, nextResolve) {
      if (specifier === "@earendil-works/pi-coding-agent") return { format: "module", shortCircuit: true, url: "data:text/javascript,export%20class%20CustomEditor%7B%7D" };
      if (specifier === "@earendil-works/pi-tui") return { format: "module", shortCircuit: true, url: "data:text/javascript,export%20const%20truncateToWidth%3Dx%3D%3Ex%3Bexport%20const%20visibleWidth%3Dx%3D%3Ex.length%3Bexport%20const%20stripTerminalSequences%3Dx%3D%3Ex" };
      return nextResolve(specifier, context);
    },
  });
  t.after(() => hooks.deregister());
  const { installBottom } = await import(pathToFileURL(source).href + `?footer-test=${Date.now()}`);
  const { memoryStatusLabel } = await import(pathToFileURL(source).href + `?footer-label-test=${Date.now()}`);
  assert.equal(memoryStatusLabel("off"), "Память выкл");
  assert.equal(memoryStatusLabel("needs-permission"), "Память: нужно согласие");
  assert.equal(memoryStatusLabel("watching"), "Память: авто");
  assert.equal(memoryStatusLabel("watching", 40), "П:авто");
  assert.equal(memoryStatusLabel("unexpected"), "Память: ?");
  const listeners = new Map();
  let scans = 0;
  const firstUsage = { get input() { scans++; return 100; }, output: 20, cacheRead: 50, cacheWrite: 10, cost: { total: 0.25 } };
  let entries = [{ type: "message", message: { role: "assistant", usage: firstUsage } }];
  let reads = 0;
  const footerFactory = { current: undefined };
  const ctx = {
    ui: { setEditorComponent() {}, setFooter(factory) { footerFactory.current = factory; } },
    sessionManager: { getEntries() { reads++; return entries; }, getCwd() { return ""; } },
  };
  const pi = { on(event, callback) { listeners.set(event, callback); }, getThinkingLevel() { return ""; } };
  installBottom(pi, ctx, { tasks: [], calls: [], swarm: [] });
  const footer = footerFactory.current({ requestRender() {} }, {}, { getExtensionStatuses: () => new Map() });
  const previousMemoryStatus = process.env.NEOPI_MEMORY_STATUS;
  process.env.NEOPI_MEMORY_STATUS = "watching";
  t.after(() => { if (previousMemoryStatus === undefined) delete process.env.NEOPI_MEMORY_STATUS; else process.env.NEOPI_MEMORY_STATUS = previousMemoryStatus; });
  const firstRender = footer.render(120);
  assert.match(firstRender.join("\n"), /Память: авто/);
  footer.render(120);
  assert.equal(reads, 2, "footer can retrieve current entries on each frame");
  assert.equal(scans, 2, "scroll renders reuse aggregated usage");

  const secondUsage = { get input() { scans++; return 200; }, output: 30, cacheRead: 100, cacheWrite: 20, cost: 0.5 };
  entries = [{ type: "message", message: { role: "assistant", usage: secondUsage } }];
  listeners.get("turn_end")();
  const lines = footer.render(120).join("\n");
  assert.equal(reads, 3);
  assert.equal(scans, 4, "usage is rescanned after invalidation");
  assert.match(lines, /↑200/);
  assert.match(lines, /\$0\.500/);
  footer.render(120);
  assert.equal(reads, 4);
  assert.equal(scans, 4);
  footer.dispose();
});
