import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

test("NeoPi Orca compatibility tracks synthetic UI lifecycle and sanitizes titles", async t => {
  const file = resolve(import.meta.dirname, "../engine/extensions/neopi-orca.ts");
  const source = fs.readFileSync(file, "utf8");
  const hooks = registerHooks({
    load(url, context, nextLoad) {
      if (url.startsWith("file:") && url.endsWith(".ts")) return { format: "module", shortCircuit: true, source: stripTypeScriptTypes(fs.readFileSync(new URL(url), "utf8"), { mode: "transform" }) };
      return nextLoad(url, context);
    },
  });
  t.after(() => hooks.deregister());
  const { default: install } = await import(pathToFileURL(file).href + `?orca-test=${Date.now()}`);
  const listeners = new Map();
  const titles = [], statuses = [];
  const ctx = { cwd: "synthetic/project", ui: { setTitle: x => titles.push(x), setStatus: (...x) => statuses.push(x) } };
  install({ on: (name, fn) => listeners.set(name, fn), getSessionName: () => "bad\u001b]0;owned\u0007title" });
  listeners.get("session_start")({}, ctx);
  listeners.get("agent_start")({}, ctx);
  assert.match(titles.at(-1), /π - bad \]0;owned title - project$/);
  assert.doesNotMatch(titles.at(-1), /[\x00-\x1f\x7f-\x9f]/);
  listeners.get("ui_prompt_start")({}, ctx);
  assert.match(titles.at(-1), /^! π - bad \]0;owned title - project$/);
  listeners.get("ui_prompt_end")({}, ctx);
  listeners.get("agent_settled")({}, ctx);
  assert.deepEqual(statuses.map(x => x[1]), ["● Готов", "● В работе", "? Жду решения", "● В работе", "● Готов"]);
  listeners.get("session_shutdown")({}, ctx);
  assert.equal(statuses.at(-1)[1], undefined);
  assert.doesNotMatch(source, /fetch\s*\(|https?:\/\/|spawn\s*\(|exec\s*\(|ORCA_AGENT_HOOK_/);
});

test("prefill becomes a one-shot visible draft only in interactive Orca startup", async t => {
  const file = resolve(import.meta.dirname, "../engine/extensions/neopi-orca.ts");
  const hooks = registerHooks({
    load(url, context, nextLoad) {
      if (url.startsWith("file:") && url.endsWith(".ts")) return { format: "module", shortCircuit: true, source: stripTypeScriptTypes(fs.readFileSync(new URL(url), "utf8"), { mode: "transform" }) };
      return nextLoad(url, context);
    },
  });
  t.after(() => hooks.deregister());
  const { default: install } = await import(pathToFileURL(file).href + `?prefill-test=${Date.now()}`);
  const saved = { draft: process.env.ORCA_PI_PREFILL, pane: process.env.ORCA_PANE_KEY, child: process.env.PI_SUBAGENT_AGENT };
  t.after(() => {
    for (const [key, value] of [["ORCA_PI_PREFILL", saved.draft], ["ORCA_PANE_KEY", saved.pane], ["PI_SUBAGENT_AGENT", saved.child]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  const attempt = (reason, { pane = true, child = false, hasUI = true, editor = "" } = {}) => {
    const listeners = new Map(), writes = [];
    process.env.ORCA_PI_PREFILL = "Draft stays visible";
    if (pane) process.env.ORCA_PANE_KEY = "synthetic-pane"; else delete process.env.ORCA_PANE_KEY;
    if (child) process.env.PI_SUBAGENT_AGENT = "worker"; else delete process.env.PI_SUBAGENT_AGENT;
    install({ on: (name, fn) => listeners.set(name, fn), getSessionName: () => "synthetic" });
    const ui = { setTitle() {}, setStatus() {}, hasUI, getEditorText: () => editor, setEditorText: value => writes.push(value) };
    listeners.get("session_start")({ reason }, { hasUI, ui, cwd: "synthetic" });
    assert.equal(process.env.ORCA_PI_PREFILL, undefined, "draft env is cleared synchronously");
    return writes;
  };
  assert.deepEqual(attempt("startup"), ["Draft stays visible"]);
  assert.deepEqual(attempt("startup", { editor: "user text" }), [], "existing editor text is preserved");
  assert.deepEqual(attempt("resume"), [], "non-startup sessions do not prefill");
  assert.deepEqual(attempt("startup", { pane: false }), [], "pane identity is required");
  assert.deepEqual(attempt("startup", { child: true }), [], "subagents do not prefill");
  assert.deepEqual(attempt("startup", { hasUI: false }), [], "headless sessions do not prefill");
  const listeners = new Map(), writes = [];
  process.env.ORCA_PANE_KEY = "synthetic-pane";
  delete process.env.PI_SUBAGENT_AGENT;
  process.env.ORCA_PI_PREFILL = "first draft";
  install({ on: (name, fn) => listeners.set(name, fn), getSessionName: () => "synthetic" });
  const ctx = { cwd: "synthetic", ui: { setTitle() {}, setStatus() {}, getEditorText: () => "", setEditorText: value => writes.push(value) } };
  listeners.get("session_start")({ reason: "startup" }, ctx);
  process.env.ORCA_PI_PREFILL = "must not repeat";
  listeners.get("session_start")({ reason: "startup" }, ctx);
  assert.deepEqual(writes, ["first draft"], "prefill is consumed once per extension instance");
  assert.equal(process.env.ORCA_PI_PREFILL, undefined, "repeat startup clears newly inherited env too");
});
