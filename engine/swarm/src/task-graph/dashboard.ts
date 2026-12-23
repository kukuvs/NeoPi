import { stripVTControlCharacters } from "node:util";
import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi, type KeybindingsManager, type TUI } from "@earendil-works/pi-tui";
import { swarmStatus } from "./scheduler.ts";
import { missingProof } from "./graph.ts";
import type { GateView, Journal } from "./journal.ts";
import { clean, flatten, objectiveTitle, outcomeLabel, project, type AgentView, type Row, type SwarmView } from "./presentation.ts";

export { clean } from "./presentation.ts";
export const TASK_WIDGET = "pi-subagents.swarm";
type Palette = Pick<Theme, "fg" | "bold">;
const plain: Palette = { fg: (_tone, text) => text, bold: text => text };
const fit = (s: string, width: number) => {
	if (width < 1) return "";
	if (visibleWidth(s) <= width) return s;
	const trimmed = truncateToWidth(s, width, "…");
	return s.includes("\x1b") ? trimmed : stripVTControlCharacters(trimmed);
};
const marks = {
	accepted: ["✓", "success"], running: ["●", "warning"], verifying: ["◆", "accent"], waiting: ["○", "muted"], ready: ["›", "text"],
	blocked: ["!", "error"], failed: ["×", "error"], cancelled: ["−", "muted"], unknown: ["?", "warning"], complete: ["■", "muted"],
} as const;
const count = (n: number | undefined) => n != null && Number.isFinite(n) && n >= 0 ? n : undefined;
function stats(a: AgentView) {
	const seconds = count(a.elapsed), used = count(a.context), capacity = count(a.capacity);
	const elapsed = seconds === undefined ? "—" : seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
	const context = used === undefined ? "ctx —" : capacity ? `ctx ${Math.round(used * 100 / capacity)}% last` : `ctx — (${used} tok)`;
	return [clean(a.role ?? "") || "role —", clean(a.model ?? "") || "model —", elapsed, `tools ${count(a.tools) ?? "—"}`, context];
}
function budgetStats(b: AgentView["budget"]) {
	if (!b || b.status === "unknown") return "Observed budget usage: unknown (live usage snapshot unavailable).";
	return `Observed budget · ${clean(b.status)} · ${b.tools} tools · ${b.tokens} tokens · ${b.contextPercent}% ctx · ${b.resultBytes} result bytes · ${b.retries} retries · ${b.stagnationCalls} stagnant calls · ${b.elapsedMs}ms${b.checkpoint ? ` · ${clean(b.checkpoint)}` : ""}`;
}
function head(v: SwarmView, width: number, theme: Palette) {
	const { graph: g, gate } = v;
	const lines: string[] = [];
	const rule = theme.fg("accent", theme.bold("SWARM"));
	if (v.corrupt) lines.push(`${rule}  ${theme.fg("error", "Invalid journal · acceptance disabled")}`,
		...(v.diagnostic ? [theme.fg("error", `${v.diagnostic.code} · ${clean(v.diagnostic.message)}`)] : []));
	else if (g) {
		const label = outcomeLabel(g);
		const title = theme.bold(objectiveTitle(g));
		const coloredLabel = theme.fg(label === "SUCCESS" ? "success" : label === "BLOCKED" || label === "PARTIAL" ? "error" : "muted", label);
		const tag = `${coloredLabel}${v.historical ? " · history" : ""}`;
		lines.push(width < 42 ? `${rule}  ${tag}` : `${rule}  ${fit(title, width - visibleWidth(rule) - visibleWidth(tag) - 5)}  ${tag}`);
		if (width < 42) lines.push(title);
		const filled = Math.floor(v.accepted / (v.required || 1) * 8);
		const bar = theme.fg("success", "━".repeat(filled)) + theme.fg("muted", "─".repeat(8 - filled));
		const progress = `${v.accepted}/${v.required} required accepted`;
		const agents = `${v.active} active`;
		lines.push(width >= 45 ? `${bar}  ${progress}${v.historical ? "" : `  ·  ${agents}`}` : progress);
		if (width < 45 && !v.historical) lines.push(`${bar}  ${theme.fg("muted", agents)}`);
		if (!v.historical && v.swarm && g.swarm) {
			const q = v.swarm, state = !g.swarm.enabled ? "off" : g.paused ? "paused" : g.cancelled ? "cancelled" : g.finish ? "finished" : g.overlay ? "held" : "ready";
			lines.push(width >= 45 ? `Queue ${state} · ${q.ready} ready · ${q.waiting} waiting · ${q.held} held · ${q.active} active · ${q.unsettled} unsettled · slots unknown · width ${g.swarm.width}` :
				`${q.ready} ready · ${q.waiting} wait · ${q.held} held · ${q.active} active · ${q.unsettled} unsettled · slots ?/${g.swarm.width}`);
		}
		if (v.historical && v.credits !== undefined) lines.push(theme.fg("muted", `Continuation credits used: ${v.credits}`));
		if (v.blocker) lines.push(theme.fg("error", `! ${clean(v.blocker.kind.replaceAll("_", " "))}: ${clean(v.blocker.reason)}`));
	} else lines.push(`${rule}  ${v.active} active · No objective`);
	if (gate) lines.push(theme.fg("muted", `Gate · ${gate.code} · ${gate.consumed ?? "?"}/${gate.max} reserved`));
	return lines;
}
function rowLine({ row, prefix, folded }: ReturnType<typeof flatten>[number], width: number, theme: Palette, selected?: boolean) {
	const [symbol, tone] = marks[row.status];
	const select = selected === undefined ? "" : selected ? theme.fg("accent", "› ") : "  ";
	const tree = theme.fg("dim", prefix ? `${prefix} ` : "");
	const marker = `${theme.fg(tone, symbol)} ${row.children.length ? folded ? "▸ " : "▾ " : ""}`;
	const status = theme.fg(tone, row.label ?? row.status);
	const note = row.note ? ` · ${row.note}` : "";
	const a = row.agent;
	const title = selected ? theme.bold(row.title) : row.title;
	const start = select + tree + marker;
	const usefulTail = row.status === "unknown" && width < 48 ? "? settlement" : status;
	const room = width - visibleWidth(start) - visibleWidth(usefulTail) - 3;
	const name = room >= 4 ? fit(title, width < 65 ? room : Math.min(room, 35)) : fit(title, width - visibleWidth(start));
	return fit(start + name + (room >= 4 ? ` · ${usefulTail}${note}` : "") +
		(a && width >= 51 ? theme.fg("muted", ` · ${stats(a).join(" · ")}${a.activity ? ` · ${clean(a.activity)}` : ""}`) : ""), width);
}
export function renderWidget(view: SwarmView, width: number, theme: Palette = plain, limit = 10) {
	if (!view.graph && !view.rows.length && !view.gate && !view.corrupt) return [];
	if (width < 1) return [];
	const header = head(view, width, theme), rows = flatten(view.rows);
	const space = Math.max(1, limit - header.length);
	const n = rows.length > space ? space - 1 : space;
	return [...header, ...rows.slice(0, n).map(row => rowLine(row, width, theme)),
		...(rows.length > n ? [theme.fg("muted", `+${rows.length - n} rows · /tasks`)] : [])].map(s => fit(s, width));
}
export function dashboard(journal: Journal, limit = 10) { return renderWidget(project(journal), 120, plain, limit); }

const showBlocker = (b: NonNullable<SwarmView["blocker"]>) => [`Blocker · ${b.kind}: ${clean(b.reason)}`, `Next: ${clean(b.nextInput)}`, `Reference: ${clean(b.ref)}`];
function details(v: SwarmView, r: Row) {
	if (r.agent) return [r.title, `${r.agent.status} · ${stats(r.agent).join(" · ")}`, budgetStats(r.agent.budget),
		...(r.agent.activity ? [clean(r.agent.activity)] : []), `Agent: ${clean(r.agent.name)} · ${clean(r.agent.id)}`,
		...(r.agent.execution ? [`Execution: ${clean(r.agent.execution)}`] : [])];
	const t = r.task;
	if (!t) return [r.title, "Runtime agents without an exact attempt association in this view."];
	const g = v.graph!;
	const progress = (kind: "criterion" | "result", id: string) => t.evidence.findLast(e => e.taskRevision === t.revision && e.artifact === t.artifact && e.kind === kind && e.target === id);
	const describe = (kind: "criterion" | "result", id: string, text: string) => {
		const proof = progress(kind, id);
		return `  ${proof?.status ?? "unobserved"} · ${clean(text)} [${id}]${proof ? ` · ${clean(proof.ref)}` : ""}`;
	};
	return [r.title, `${r.label} · revision ${t.revision} · task ${t.id}`,
		clean(t.description), `Goal: ${clean(t.goal)}`, `Scope: ${clean(t.scope)}`,
		...t.constraints.map(c => `Constraint: ${clean(c)}`), ...t.inputs.map(i => `Input: ${clean(i)}`),
		...(t.parent ? [`Parent: ${t.parent}`] : []), ...(t.dependencies.length ? [`Depends on: ${t.dependencies.join(", ")}`] : []),
		...(t.artifact ? [`Artifact: ${clean(t.artifact)}`] : []), ...(t.blocker ? showBlocker(t.blocker) : []),
		`Checks · ${missingProof(t).length} proof targets remaining`, ...t.criteria.map(x => describe("criterion", x.id, x.text)),
		"Declared results", ...t.outputs.map(x => describe("result", x.id, x.text)),
		...(r.attempts?.length ? ["Attempts", ...r.attempts.flatMap(a => [
			`  ${a.attempt.id} · ${a.attempt.owner} [${a.attempt.role}] · ${a.state}${a.primary ? ` · shown under ${a.primary}` : ""}`,
			...(a.attempt.withdrawn ? [`    ${clean(a.attempt.withdrawn)}`] : []),
			...(a.execution ? [`    Execution: ${a.execution}`] : []), ...(a.agent ? [`    ${stats(a.agent).join(" · ")}`, `    ${budgetStats(a.agent.budget)}`] : []),
		])] : []),
		...(t.id === g.root && g.swarm ? [`Queue policy · width ${g.swarm.width}; available slots ${v.swarm?.available ?? "unknown"}; budget usage shown only when observed.`] : []),
		...(t.swarm ? [`Budget profile · ${clean(t.swarm.budget.rationale)}`,
				...(["toolCalls", "elapsedMs", "tokens", "contextPercent", "resultBytes", "retries", "stagnationCalls"] as const).map(key => {
					const threshold = t.swarm!.budget[key];
					return `  ${key}: recommended ${threshold.recommended} · warning ${threshold.warning} · hard ${threshold.hard} (limits, not measurements)`;
				}),
				`Live usage: ${r.attempts?.find(a => a.agent?.budget)?.agent ? budgetStats(r.attempts.find(a => a.agent?.budget)!.agent!.budget) : "unknown (no live agent snapshot)."}`] : []),
			...(t.id === g.root && g.finish ? [`Outcome · ${g.finish.outcome}`, clean(g.finish.summary), ...(g.finish.blocker ? showBlocker(g.finish.blocker) : [])] : []),
		...(t.id === g.root && g.overlay && !v.historical ? [`Native /subagents pairing: ${g.overlay.id} → ${g.overlay.attempt}`] : [])];
}

export class TaskOverlay {
	readonly capturesViewportInput = true;
	private screen: "tree" | "history" | "detail";
	private objective?: string;
	private activeKey?: string;
	private historyIndex = 0;
	private scroll = 0;
	private folds = new Map<string, boolean>();
	private height = 16;
	private closed = false;
	private readonly tui: Pick<TUI, "terminal" | "requestRender">;
	private readonly theme: Palette;
	private readonly keys: KeybindingsManager;
	private readonly done: () => void;
	private readonly view: (id?: string) => SwarmView;
	constructor(tui: Pick<TUI, "terminal" | "requestRender">, theme: Palette, keys: KeybindingsManager,
		done: () => void, view: (id?: string) => SwarmView, initial: string) {
		this.tui = tui; this.theme = theme; this.keys = keys; this.done = done; this.view = view;
		this.screen = view().corrupt ? "tree" : initial === "history" ? "history" : initial ? "detail" : "tree";
		if (initial && initial !== "history") this.activeKey = `task:${initial}`;
	}
	invalidate() { /* All ANSI is generated from the current theme and width. */ }
	refresh() { if (!this.closed) this.tui.requestRender?.(); }
	close() { if (!this.closed) { this.closed = true; this.done(); } }
	private rows(v: SwarmView) {
		const rows = flatten(v.rows, this.folds);
		let i = rows.findIndex(x => x.row.key === this.activeKey);
		if (i < 0) i = 0;
		return { rows, i };
	}
	private find(v: SwarmView) {
		const all = new Map<string, boolean>();
		const open = (r: Row) => { all.set(r.key, false); r.children.forEach(open); };
		v.rows.forEach(open);
		return flatten(v.rows, all).find(r => r.row.key === this.activeKey)?.row;
	}
	private footer(width: number, lines: string[]) { return (width >= 58 ? [lines.join("   ")] : lines).map(l => this.theme.fg("dim", l)); }
	render(width: number) {
		if (width < 5) return [fit("Esc", width)];
		const w = width - 4, v = this.view(this.objective), th = this.theme;
		// Use the same height as the overlay solver, never let it clip the footer.
		this.height = Math.min(24, Math.max(3, Math.floor((this.tui.terminal?.rows ?? 28) * 0.85)));
		const frame = (l: string) => { const s = fit(l, w); return th.fg("border", "│ ") + s + " ".repeat(Math.max(0, w - visibleWidth(s))) + th.fg("border", " │"); };
		const title = th.fg("accent", th.bold(this.screen === "history" ? "Objectives · read-only" : this.screen === "detail" ? "Task / agent detail" : "Task explorer"));
		const footer = this.footer(w, this.screen === "history" ? ["↑↓ move · Enter view", "Esc back"] : this.screen === "detail" ?
			["↑↓ scroll · PgUp/PgDn", "Esc back"] : ["↑↓/jk move · ←→ fold", "Enter details · h history", "Esc close"]);
		const budget = this.height - 3 - footer.length;
		if (budget < 1) return [fit(title, width), fit(th.fg("dim", "Esc back"), width)].slice(0, this.height);
		let body: string[];
		if (this.screen === "history") {
			this.historyIndex = Math.min(this.historyIndex, Math.max(0, v.history.length - 1));
			const start = Math.max(0, this.historyIndex - budget + 1);
			body = v.history.slice(start, start + budget).map((obj, j) => `${j + start === this.historyIndex ? "› " : "  "}${obj.current ? "* " : "  "}` +
				`${obj.status} · ${obj.title}`);
			if (!body.length) body = ["No objectives on this branch."];
		} else if (this.screen === "detail") {
			const r = this.find(v);
			const wrapped = (r ? details(v, r) : ["This row is no longer available."]).flatMap(line => wrapTextWithAnsi(line, w));
			this.scroll = Math.max(0, Math.min(this.scroll, wrapped.length - budget));
			body = wrapped.slice(this.scroll, this.scroll + budget);
		} else {
			const header = head(v, w, th).slice(0, Math.max(0, budget - 1));
			const { rows, i } = this.rows(v), available = Math.max(1, budget - header.length);
			const start = Math.max(0, i - available + 1);
			body = [...header, ...rows.slice(start, start + available).map((row, j) => rowLine(row, w, th, j + start === i))];
			if (!body.length) body = ["No tasks or agents on this branch."];
		}
		return [th.fg("border", `╭${"─".repeat(width - 2)}╮`), frame(title), ...body.map(frame), ...footer.map(frame), th.fg("border", `╰${"─".repeat(width - 2)}╯`)];
	}
	handleInput(data: string) {
		if (this.closed) return;
		const v = this.view(this.objective);
		const up = matchesKey(data, "up") || data === "k" || this.keys.matches(data, "tui.select.up");
		const down = matchesKey(data, "down") || data === "j" || this.keys.matches(data, "tui.select.down");
		const enter = matchesKey(data, "enter") || this.keys.matches(data, "tui.select.confirm");
		if (matchesKey(data, "escape") || this.keys.matches(data, "tui.select.cancel")) {
			if (this.screen === "tree") this.close(); else this.screen = "tree";
		} else if (this.screen === "detail") {
			const page = Math.max(1, this.height - 7);
			if (up || down) this.scroll += up ? -1 : 1;
			else if (matchesKey(data, "pageUp")) this.scroll -= page;
			else if (matchesKey(data, "pageDown")) this.scroll += page;
		} else if (this.screen === "history") {
			if (up || down) this.historyIndex = Math.max(0, Math.min(v.history.length - 1, this.historyIndex + (up ? -1 : 1)));
			else if (enter && v.history[this.historyIndex]) {
				const next = v.history[this.historyIndex];
				this.objective = next.current ? undefined : next.id;
				this.activeKey = undefined; this.folds.clear(); this.screen = "tree";
			}
		} else if (data === "h") {
			this.screen = "history";
			this.historyIndex = Math.max(0, v.history.findIndex(x => this.objective ? x.id === this.objective : x.current));
		} else {
			const { rows, i } = this.rows(v), current = rows[i];
			if (!current) return;
			const { row } = current;
			this.activeKey = row.key;
			if (up || down) this.activeKey = rows[Math.max(0, Math.min(rows.length - 1, i + (up ? -1 : 1)))].row.key;
			else if (enter) { this.screen = "detail"; this.scroll = 0; }
			else if (matchesKey(data, "left")) {
				if (row.children.length && !current.folded) this.folds.set(row.key, true);
				else if (current.parent) this.activeKey = current.parent;
			} else if (matchesKey(data, "right")) {
				if (current.folded) this.folds.set(row.key, false);
				else if (rows[i + 1]?.parent === row.key) this.activeKey = rows[i + 1].row.key;
			}
		}
		this.refresh();
	}
}

/** Owns exactly one widget slot and the transient overlay, not the editor/session state. */
export function createTaskWidget(agents: () => readonly AgentView[] = () => [], capacity?: () => number) {
	let journal: Journal | undefined, ctx: ExtensionContext | undefined, getGate: (() => GateView | undefined) | undefined;
	let widget: TUI | undefined, installed = false, signature = "", overlay: TaskOverlay | undefined;
	let view: SwarmView = project({ revision: 0, digest: "" });
	const refresh = () => {
		if (!ctx || !journal) return;
		view = project({ ...journal, gateView: getGate ? getGate() : journal.gateView }, agents(), ctx.sessionManager.getSessionId());
		if (view.swarm && capacity) view.swarm = { ...view.swarm, ...swarmStatus(journal.graph, capacity(), ctx.cwd) };
		const next = renderWidget(view, 180).join("\n");
		if (signature !== next) {
			signature = next;
			if (!next && installed) {
				ctx.ui.setWidget(TASK_WIDGET, undefined); installed = false; widget = undefined;
			} else if (next && !installed) {
				ctx.ui.setWidget(TASK_WIDGET, (tui, theme) => {
					widget = tui;
					return { render: width => renderWidget(view, width, theme), invalidate() {} };
				});
				installed = true;
			} else widget?.requestRender?.();
		}
		overlay?.refresh();
	};
	return {
		refresh,
		update(context: ExtensionContext, state: Journal, dynamicGate?: () => GateView | undefined) {
			if (context.mode !== "tui") return;
			ctx = context; journal = state; getGate = dynamicGate; refresh();
		},
		async show(context: ExtensionContext, id: string) {
			if (overlay || !journal) return;
			if (id && id !== "history" && !view.graph?.tasks.some(t => t.id === id)) throw new Error("Unknown task ID.");
			let opened: TaskOverlay | undefined;
			try {
				await context.ui.custom<void>((tui, theme, keys, done) => {
					opened = overlay = new TaskOverlay(tui, theme, keys, () => done(),
						objective => objective && journal ? project(journal, [], undefined, objective) : view, id);
					return opened;
				}, { overlay: true, overlayOptions: { width: "92%", maxHeight: "85%" } });
			} finally { if (overlay === opened) overlay = undefined; }
		},
		close() { overlay?.close(); overlay = undefined; },
		clear(context: ExtensionContext) {
			overlay?.close(); overlay = undefined;
			if (installed && context.mode === "tui") context.ui.setWidget(TASK_WIDGET, undefined);
			installed = false; signature = ""; widget = journal = ctx = getGate = undefined;
		},
	};
}
