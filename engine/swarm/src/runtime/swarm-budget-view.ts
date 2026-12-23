import { existsSync, readFileSync, statSync } from "node:fs";
import type { BudgetSnapshot } from "./execution-budget.ts";

/** Display-only bounded ledger projection, never authority or acceptance evidence. */
export function readSwarmBudgetView(session: string, now = Date.now()) {
	const path = session + ".swarm-usage.json";
	if (!existsSync(session + ".swarm-budget.json")) return undefined;
	try {
		if (statSync(path).size > 256000) return undefined;
		const { snapshot: s, usagePending } = JSON.parse(readFileSync(path, "utf8")) as { snapshot: BudgetSnapshot; usagePending?: string[] };
		const checkpoint = existsSync(session + ".swarm-checkpoint.json") ? session + ".swarm-checkpoint.json" : undefined;
		const contract = JSON.parse(readFileSync(session + ".swarm-budget.json", "utf8"));
		const values = { toolCalls: s.toolCalls, elapsedMs: Math.max(0, now - s.startedAt), tokens: s.tokens,
			contextPercent: s.lastContextPercent, resultBytes: s.resultBytes, retries: s.retries, stagnationCalls: s.stagnationCalls };
		const metrics = Object.keys(values) as (keyof typeof values)[];
		const warning = metrics.some(k => values[k] >= contract.budget[k].warning && !s.warningAcknowledged.includes(k));
		const recommended = metrics.some(k => values[k] >= contract.budget[k].recommended && !s.acknowledged.includes(k));
		return { status: checkpoint ? "checkpoint" : s.held || s.handoffUncertainSince !== undefined ? "hold" : usagePending?.length ? "unknown" : warning ? "warning" : recommended ? "advisory" : "within",
			tools: s.toolCalls, tokens: s.tokens, contextPercent: s.lastContextPercent, resultBytes: s.resultBytes,
			retries: s.retries, stagnationCalls: s.stagnationCalls, elapsedMs: values.elapsedMs, ...(checkpoint ? { checkpoint } : {}) };
	} catch { return { status: "unknown", tools: 0, tokens: 0, contextPercent: 0, resultBytes: 0, retries: 0, stagnationCalls: 0, elapsedMs: 0 }; }
}
