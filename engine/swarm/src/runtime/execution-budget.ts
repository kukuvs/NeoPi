export type BudgetMetric = "toolCalls" | "elapsedMs" | "tokens" | "contextPercent" | "resultBytes" | "retries" | "stagnationCalls";
export interface BudgetProfile {
  rationale: string;
  mode?: "time-first";
  limits: { toolCalls: number; elapsedMs: number; resultBytes: number; tokens?: number; contextPercent?: number; contextWindowTokens?: number; retries?: number; stagnationCalls?: number };
  advisory?: Partial<Record<BudgetMetric, number>>;
  warning?: Partial<Record<BudgetMetric, number>>;
  handoffUncertaintyMs?: number;
}
export interface BudgetSnapshot {
  version: 1; id: string; startedAt: number; lastProgressAt: number; toolCalls: number; tokens: number;
  lastCumulativeTokens: number; lastContextTokens: number; lastContextPercent: number; resultBytes: number;
  retries: number; stagnationCalls: number; handoffUncertainSince?: number; acknowledged: BudgetMetric[];
  warningAcknowledged: BudgetMetric[]; checkpointed: boolean; held: boolean;
}
export type BudgetEvent =
  | { type: "tool_attempt" }
  | { type: "usage"; totalTokens?: number; lastContextTokens?: number; contextPercent?: number }
  | { type: "result"; bytes: number } | { type: "retry" } | { type: "progress" }
  | { type: "handoff_uncertain" } | { type: "handoff_resolved" };
export interface BudgetDecision { status: "allow" | "acknowledge" | "checkpoint" | "hold"; reasons: BudgetMetric[]; snapshot: BudgetSnapshot; advisories?: BudgetMetric[] }
export interface ExecutionBudget {
  recordEvent(event: BudgetEvent): BudgetDecision; beforeToolCall(): BudgetDecision;
  acknowledge(metric: BudgetMetric): BudgetDecision; check(): BudgetDecision;
  getSnapshot(): BudgetSnapshot; restore(snapshot: BudgetSnapshot): void;
}
const METRICS: BudgetMetric[] = ["toolCalls", "elapsedMs", "tokens", "contextPercent", "resultBytes", "retries", "stagnationCalls"];
function finiteNonNegative(value: unknown): value is number { return typeof value === "number" && Number.isFinite(value) && value >= 0; }
function validateSnapshot(value: BudgetSnapshot, id: string) {
  if (!value || value.version !== 1 || value.id !== id) throw new Error("budget snapshot identity/version mismatch");
  for (const key of ["startedAt", "lastProgressAt", "toolCalls", "tokens", "lastCumulativeTokens", "lastContextTokens", "resultBytes", "retries", "stagnationCalls"] as const)
    if (!finiteNonNegative(value[key])) throw new Error(`invalid budget snapshot ${key}`);
  if (!Array.isArray(value.acknowledged) || value.acknowledged.some(m => !METRICS.includes(m)) ||
      (value.warningAcknowledged !== undefined && (!Array.isArray(value.warningAcknowledged) || value.warningAcknowledged.some(m => !METRICS.includes(m)))) ||
      typeof value.held !== "boolean" || typeof value.checkpointed !== "boolean") throw new Error("invalid budget snapshot control state");
}

/** Validate an explicit profile. Recommended/advisory and warning levels remain separate from hard limits. */
export function validateBudgetProfile(value: unknown): BudgetProfile {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("budget profile must be an object");
  const input = value as Record<string, unknown>;
  if (typeof input.rationale !== "string" || !input.rationale.trim()) throw new Error("budget profile rationale is required");
  if (!input.limits || typeof input.limits !== "object" || Array.isArray(input.limits)) throw new Error("budget profile limits are required");
  const raw = input.limits as Record<string, unknown>;
  for (const key of Object.keys(raw)) if (!METRICS.includes(key as BudgetMetric) && key !== "contextWindowTokens") throw new Error(`unknown budget limit: ${key}`);
  for (const metric of ["toolCalls", "elapsedMs", "resultBytes"] as const) {
    if (!finiteNonNegative(raw[metric]) || raw[metric] <= 0) throw new Error(`budget profile requires positive ${metric} limit`);
  }
  const limits: BudgetProfile["limits"] = { toolCalls: raw.toolCalls as number, elapsedMs: raw.elapsedMs as number, resultBytes: raw.resultBytes as number };
  for (const metric of ["tokens", "contextPercent", "retries", "stagnationCalls"] as const) {
    if (raw[metric] !== undefined) {
      if (!finiteNonNegative(raw[metric]) || raw[metric] <= 0) throw new Error(`budget ${metric} limit must be positive`);
      limits[metric] = raw[metric] as number;
    }
  }
  if (raw.contextWindowTokens !== undefined) {
    if (!finiteNonNegative(raw.contextWindowTokens) || raw.contextWindowTokens <= 0) throw new Error("contextWindowTokens must be positive");
    limits.contextWindowTokens = raw.contextWindowTokens as number;
  }
  const thresholds = (key: "advisory" | "warning"): Partial<Record<BudgetMetric, number>> | undefined => {
    const source = input[key];
    if (source === undefined) return undefined;
    if (!source || typeof source !== "object" || Array.isArray(source)) throw new Error(`budget ${key} thresholds must be an object`);
    const result: Partial<Record<BudgetMetric, number>> = {};
    for (const metric of Object.keys(source) as BudgetMetric[]) {
      if (!METRICS.includes(metric)) throw new Error(`unknown budget metric: ${metric}`);
      const threshold = (source as Record<string, unknown>)[metric];
      const hard = metric === "contextPercent" ? (limits.contextPercent ?? 100) : limits[metric];
      if (!finiteNonNegative(threshold) || threshold <= 0 || hard === undefined || threshold > hard) throw new Error(`invalid ${key} threshold for ${metric}`);
      result[metric] = threshold;
    }
    return result;
  };
  const handoff = input.handoffUncertaintyMs;
  if (handoff !== undefined && (!finiteNonNegative(handoff) || handoff <= 0)) throw new Error("handoffUncertaintyMs must be positive");
  if (input.mode !== undefined && input.mode !== "time-first") throw new Error("Unknown execution budget mode");
  return { rationale: input.rationale, ...(input.mode === "time-first" ? { mode: "time-first" as const } : {}), limits, ...(input.advisory !== undefined ? { advisory: thresholds("advisory") } : {}), ...(input.warning !== undefined ? { warning: thresholds("warning") } : {}), ...(handoff !== undefined ? { handoffUncertaintyMs: handoff as number } : {}) };
}

export function createExecutionBudget(options: { id: string; profile: BudgetProfile; now?: () => number; snapshot?: BudgetSnapshot; startedAt?: number }): ExecutionBudget {
  const profile = validateBudgetProfile(options.profile);
  const now = options.now ?? Date.now;
  const validate = (snapshot: BudgetSnapshot) => {
    validateSnapshot(snapshot, options.id);
    if (options.startedAt !== undefined && snapshot.startedAt !== options.startedAt)
      throw new Error("Execution ledger does not match the trusted parent start time.");
  };
  let state: BudgetSnapshot = options.snapshot ? structuredClone(options.snapshot) : {
    version: 1, id: options.id, startedAt: options.startedAt ?? now(), lastProgressAt: now(), toolCalls: 0, tokens: 0,
    lastCumulativeTokens: 0, lastContextTokens: 0, lastContextPercent: 0, resultBytes: 0, retries: 0,
    stagnationCalls: 0, acknowledged: [], warningAcknowledged: [], checkpointed: false, held: false,
  };
  validate(state);
  // Old snapshots are accepted with safe defaults for fields introduced in v1.
  state.lastContextPercent ??= 0; state.warningAcknowledged ??= [];
  const value = (metric: BudgetMetric): number => metric === "elapsedMs" ? Math.max(0, now() - state.startedAt) : metric === "contextPercent" ? (profile.limits.contextPercent !== undefined ? state.lastContextPercent : profile.limits.contextWindowTokens ? state.lastContextTokens / profile.limits.contextWindowTokens * 100 : state.lastContextPercent) : state[metric];
  const clone = (): BudgetSnapshot => structuredClone(state);
  const decision = (): BudgetDecision => {
    const hard = METRICS.filter((m) => (profile.mode !== "time-first" || m === "elapsedMs" || m === "contextPercent") && profile.limits[m] !== undefined && value(m) >= profile.limits[m]!);
    if (hard.length) { state.checkpointed = true; state.held = true; return { status: "hold", reasons: hard, snapshot: clone() }; }
    if (state.held || state.handoffUncertainSince !== undefined) return { status: "hold", reasons: [], snapshot: clone() };
    const due: BudgetMetric[] = [], advisories: BudgetMetric[] = [];
    for (const metric of METRICS) {
      const warning = profile.warning?.[metric]; const advisory = profile.advisory?.[metric];
      if (profile.mode !== "time-first" && warning !== undefined && value(metric) >= warning && !state.warningAcknowledged.includes(metric)) due.push(metric);
      if (advisory !== undefined && value(metric) >= advisory && !state.acknowledged.includes(metric)) advisories.push(metric);
    }
    return { status: due.length ? "acknowledge" : "allow", reasons: due, advisories, snapshot: clone() };
  };
  return {
    recordEvent(event) {
      switch (event.type) {
        case "tool_attempt": state.toolCalls++; state.stagnationCalls++; break;
        case "usage":
          if (event.totalTokens !== undefined) { if (!finiteNonNegative(event.totalTokens)) throw new Error("invalid cumulative token usage"); state.tokens += Math.max(0, event.totalTokens - state.lastCumulativeTokens); state.lastCumulativeTokens = Math.max(state.lastCumulativeTokens, event.totalTokens); }
          if (event.lastContextTokens !== undefined) { if (!finiteNonNegative(event.lastContextTokens)) throw new Error("invalid context token usage"); state.lastContextTokens = event.lastContextTokens; }
          if (event.contextPercent !== undefined) { if (!finiteNonNegative(event.contextPercent) || event.contextPercent > 100) throw new Error("invalid context percentage"); state.lastContextPercent = event.contextPercent; }
          break;
        case "result": if (!finiteNonNegative(event.bytes)) throw new Error("invalid result bytes"); state.resultBytes += event.bytes; break;
        case "retry": state.retries++; break;
        case "progress": state.lastProgressAt = now(); state.stagnationCalls = 0; break;
        case "handoff_uncertain": state.handoffUncertainSince ??= now(); break;
        case "handoff_resolved": state.handoffUncertainSince = undefined; state.held = false; break;
      }
      return decision();
    },
    beforeToolCall: decision,
    acknowledge(metric) {
      const warning = profile.warning?.[metric];
      if (warning !== undefined && value(metric) >= warning) {
        if (!state.warningAcknowledged.includes(metric)) state.warningAcknowledged.push(metric);
        if (!state.acknowledged.includes(metric)) state.acknowledged.push(metric);
      } else if (!state.acknowledged.includes(metric)) state.acknowledged.push(metric);
      return decision();
    },
    check() {
      if (state.handoffUncertainSince !== undefined && profile.handoffUncertaintyMs !== undefined && now() - state.handoffUncertainSince >= profile.handoffUncertaintyMs) { state.checkpointed = true; state.held = true; }
      return decision();
    },
    getSnapshot: clone,
    restore(snapshot) {
      validate(snapshot);
      for (const key of ["toolCalls", "tokens", "lastCumulativeTokens", "resultBytes", "retries"] as const)
        if (snapshot[key] < state[key]) throw new Error("budget restore cannot reset cumulative spend");
      if (snapshot.startedAt > state.startedAt || (state.held && !snapshot.held)) throw new Error("budget restore cannot renew a spent execution");
      state = structuredClone(snapshot); state.lastContextPercent ??= 0; state.warningAcknowledged ??= [];
    },
  };
}

/** Append-only durable JSONL snapshots. Load selects the last valid snapshot; torn tails are ignored. */
export class BudgetJournal {
  private writes: Promise<void> = Promise.resolve();
  readonly path: string;
  private readonly profile: BudgetProfile;
  private readonly id: string;
  constructor(path: string, profile: BudgetProfile, id: string) { this.path = path; this.profile = profile; this.id = id; }
  append(snapshot: BudgetSnapshot): Promise<void> {
    if (snapshot.version !== 1 || snapshot.id !== this.id) return Promise.reject(new Error("budget journal identity/version mismatch"));
    const line = `${JSON.stringify(snapshot)}\n`;
    this.writes = this.writes.then(async () => {
      const fs = await import("node:fs/promises"); const path = await import("node:path");
      await fs.mkdir(path.dirname(this.path), { recursive: true }); await fs.appendFile(this.path, line, "utf8");
    });
    return this.writes;
  }
  async load(now = Date.now()): Promise<BudgetSnapshot> {
    let data: string;
    try { data = await (await import("node:fs/promises")).readFile(this.path, "utf8"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return createExecutionBudget({ id: this.id, profile: this.profile, now: () => now }).getSnapshot(); throw error; }
    let last: BudgetSnapshot | undefined;
    for (const line of data.split(/\r?\n/)) { try { const parsed = JSON.parse(line) as BudgetSnapshot; if (parsed.version === 1 && parsed.id === this.id && Number.isFinite(parsed.tokens)) last = parsed; } catch { /* tolerate torn/invalid lines */ } }
    if (!last) throw new Error("Existing budget journal has no recoverable snapshot; refusing to reset spend.");
    validateSnapshot(last, this.id);
    return last;
  }
  async compact(snapshot: BudgetSnapshot): Promise<void> { await this.append(snapshot); }
}
