import { Type as T, type Static, type TSchema } from "typebox";
import { EXECUTION_UUID_PATTERN } from "../runtime/execution-receipt.ts";

export const MAX_TASKS = 24, MAX_DISPATCHES = 48, MAX_EVENTS = 512;
export const MAX_CONTINUATIONS = 6, MAX_HOLDS = 24;
export const MAX_GATE_KEYS = MAX_TASKS * 13 + MAX_DISPATCHES;
const obj = <P extends Record<string, TSchema>>(p: P) => T.Object(p, { additionalProperties: false });
const text = (max: number) => T.String({ minLength: 1, maxLength: max, pattern: "\\S" });
export const Id = T.String({ maxLength: 32, pattern: "^[a-z][a-z0-9-]{0,31}(?![\\s\\S])" });
export const Ref = text(160);
const revision = T.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const taskRevision = T.Integer({ minimum: 0, maximum: MAX_EVENTS + MAX_CONTINUATIONS + MAX_HOLDS });
const list = <S extends TSchema>(schema: S, maxItems: number, minItems = 0) => T.Array(schema, { maxItems, minItems });
const item = obj({ id: Id, text: text(240) });
const items = list(item, 6, 1);
const source = obj({ kind: T.Union([T.Literal("user_input"), T.Literal("authority"), T.Literal("execution"), T.Literal("check")]), ref: Ref,
	reason: text(240), nextInput: text(240) });
const packet = {
	id: Id, title: text(90), description: text(480), goal: text(480), scope: text(480),
	constraints: list(text(240), 6), inputs: list(Ref, 6), outputs: items, criteria: items,
};
const cmd = <A extends string, P extends Record<string, TSchema>>(action: A, p: P) => obj({ action: T.Literal(action), ...p });
const origin = obj({ session: Ref, opening: T.String({ pattern: EXECUTION_UUID_PATTERN }) });
const openEvent = cmd("open", { objective: Id, expectedRevision: revision, packet: obj(packet), nativeCoverage: T.Optional(T.Literal(true)), origin: T.Optional(origin), user: T.Optional(Ref) });
const W = { objective: Id, expectedRevision: revision };
const task = { ...W, id: Id };
const create = cmd("create", { ...W, packet: obj({ ...packet, parent: Id, dependencies: list(Id, 8), required: T.Boolean(), reason: text(240) }) });
const root = cmd("open", { ...W, packet: obj(packet), children: T.Optional(list(create.properties.packet, 8, 1)) });
const receipts = cmd("receipts", { objective: Id });
const update = cmd("update", { ...task, reason: text(240), title: T.Optional(text(90)), addCriteria: T.Optional(items),
	addDependencies: T.Optional(list(Id, 8, 1)), makeRequired: T.Optional(T.Literal(true)), artifact: T.Optional(Ref),
	state: T.Optional(T.Union([T.Literal("clear"), T.Literal("BLOCKED"), T.Literal("FAILED")])), blocker: T.Optional(source) });
const attempt = cmd("attempt", { ...task, attempt: Id, owner: Id, role: Id });
const withdraw = cmd("withdraw", { ...task, attempt: Id, reason: text(240) });
const check = cmd("evidence", { ...task, taskRevision, artifact: Ref, evidence: Id,
	kind: T.Union([T.Literal("criterion"), T.Literal("result")]), target: Id,
	status: T.Union([T.Literal("pass"), T.Literal("fail"), T.Literal("pending")]), ref: Ref,
	supersedes: T.Optional(Id), reason: T.Optional(text(240)) });
const accept = cmd("accept", { ...task, taskRevision, artifact: Ref, evidence: list(Id, 12, 1) });
const reconcile = cmd("reconcile", { ...W, dispatch: T.Integer({ minimum: 1, maximum: MAX_DISPATCHES }) });
const finish = cmd("finish", { ...W, outcome: T.Union([T.Literal("SUCCESS"), T.Literal("PARTIAL"), T.Literal("BLOCKED")]),
	summary: text(2400), blocker: T.Optional(source) });
const status = cmd("status", { objective: T.Optional(Id) });
const get = cmd("get", { id: Id, objective: T.Optional(Id) });
const history = cmd("history", { offset: T.Optional(T.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })) });
const page = cmd("list", { objective: T.Optional(Id), offset: T.Optional(T.Integer({ minimum: 0, maximum: MAX_TASKS })) });
const planningText = (max: number, minLength = 1) => T.String({ minLength, maxLength: max, pattern: "^(?![\\s\\S]*[\\x00-\\x1f\\x7f])(?=[\\s\\S]*\\S)" });
const planningToken = T.String({ maxLength: 96, pattern: "^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,95}(?![\\s\\S])" });
export const annotation = obj({
	id: Id,
	workUnits: T.Optional(list(obj({ id: Id, dependsOn: list(Id, 8) }), 8)),
	ownership: T.Optional(list(obj({ path: planningText(160), access: T.Enum(["read", "write"]) }), 8)),
	contextRefs: T.Optional(list(obj({ ref: planningToken, bytes: T.Optional(T.Integer({ minimum: 0, maximum: 100_000_000 })) }), 8)),
	requiredTools: T.Optional(list(planningToken, 12)),
	textOnly: T.Optional(T.Literal(true)),
	complexity: T.Optional(T.Enum(["T0", "T1", "T2", "T3", "T4"])), mechanical: T.Optional(T.Boolean()),
	couplingReason: T.Optional(planningText(160)),
	couplingReview: T.Optional(obj({ sharedBoundary: planningText(240, 24), splitRisk: planningText(240, 24), jointValidation: planningText(240, 24) })), specializationReason: T.Optional(planningText(160)),
});
const assess = cmd("assess", { ...W, annotations: T.Optional(list(annotation, MAX_TASKS)) });
const threshold = obj({ recommended: T.Number({ exclusiveMinimum: 0 }), warning: T.Number({ exclusiveMinimum: 0 }), hard: T.Number({ exclusiveMinimum: 0 }) });
const budgetMetrics = { toolCalls: threshold, elapsedMs: threshold, tokens: threshold, contextPercent: threshold,
	resultBytes: threshold, retries: threshold, stagnationCalls: threshold };
export const swarmBudget = obj({ rationale: text(480), ...budgetMetrics, mode: T.Optional(T.Literal("time-first")) });
const explicitBudget = obj({ rationale: text(480), ...budgetMetrics });
const queueFields = { ...task, attempt: Id, owner: Id, role: Id, taskRevision,
	title: text(90), prompt: text(4000), cwd: T.Optional(text(480)), isolation: T.Optional(T.Literal("worktree")),
	annotation, review: text(480) };
/** Durable journal event; older events keep the original required explicit budget shape. */
export const swarmQueue = cmd("enqueue", { ...queueFields, budget: swarmBudget, taskEnvelope: T.Optional(swarmBudget) });
/** Public queue input supports either one explicit hard profile or a bounded time allocation. */
const enqueueRequest = cmd("enqueue", { ...queueFields, budget: T.Optional(explicitBudget), taskEnvelope: T.Optional(explicitBudget),
	timeoutSeconds: T.Optional(T.Integer({ minimum: 1, maximum: 600 })) });
const swarmControl = cmd("schedule", { ...W, enabled: T.Boolean(), width: T.Integer({ minimum: 1, maximum: 20 }) });
const swarmHold = cmd("swarm_hold", { id: Id, attempt: Id, reason: text(480) });
export type PlanningAnnotation = Static<typeof annotation>;
export type SwarmQueue = Static<typeof swarmQueue>;
const budgetAdjust = cmd("budget_adjust", { ...task, taskRevision, metric: T.Enum(["toolCalls", "elapsedMs", "tokens", "contextPercent", "resultBytes", "retries", "stagnationCalls"]), value: revision, reason: text(240), evidence: list(Ref, 4, 1) });
// Public convenience action only. Keep the durable transition schema unchanged.
const review = cmd("review", { ...task, taskRevision, artifact: Ref, reason: text(240),
	proofs: list(obj({ evidence: Id, kind: T.Union([T.Literal("criterion"), T.Literal("result")]),
		target: Id, status: T.Literal("pass"), ref: Ref }), 12, 1) });
export const taskToolSchema = obj({ request: T.Union([root, create, update, attempt, withdraw, check, accept, review, receipts, reconcile, finish, status, get, page, history, assess, enqueueRequest, swarmControl, budgetAdjust]) });
// The full discriminated union is the authoritative validator. Advertise the
// action index instead of paying for every low-level packet on every turn.
const actionSchemas = new Map<string, TSchema>(taskToolSchema.properties.request.anyOf.map(item => [item.properties.action.const, item]));
/** Return the selected action schema for bounded, value-free validation hints. */
export function requestSchema(action: unknown) {
 return typeof action === "string" ? actionSchemas.get(action) : undefined;
}
export const taskActionIndex = obj({ request: T.Object({
 action: T.String({enum:[...actionSchemas.keys(),"describe"]}),
 objective: T.Optional(Id), id:T.Optional(Id), operation:T.Optional(T.String({maxLength:40})),
}, { additionalProperties:true }) });
export function describeAction(input:unknown) {
 const req=(input as {request?:Record<string,unknown>})?.request;
 if(req?.action!=="describe")return undefined;
 const schema=typeof req.operation==="string"?actionSchemas.get(req.operation):undefined;
 if(!schema||Object.keys(req).length!==2||Object.keys(input as object).length!==1)return {error:"Use request {action:'describe',operation:'action name'}."};
 return {request:schema};
}
export type Request = Static<typeof taskToolSchema>["request"];
export type EnqueueRequest = Extract<Request, { action: "enqueue" }>;
export type Packet = Static<typeof root>["packet"];
export type Blocker = Static<typeof source>;
export type Evidence = Omit<Static<typeof check>, keyof typeof task | "action">;

export const ReceiptId = T.String({ minLength: 36, maxLength: 36, pattern: EXECUTION_UUID_PATTERN });
const spend = obj({ toolCalls: revision, elapsedMs: revision, tokens: revision, contextPercent: T.Number({ minimum: 0, maximum: 100 }),
	resultBytes: revision, retries: revision, stagnationCalls: revision });
export type BudgetSpend = Static<typeof spend>;
const budgetCharge = cmd("budget_charge", { id: Id, attempt: Id, receipt: T.String({ minLength: 36, maxLength: 36, pattern: EXECUTION_UUID_PATTERN }), spend, known: T.Boolean() });
const launch = cmd("dispatch", { assistant: T.Optional(Ref), call: Ref, session: Ref, kind: T.Union([T.Literal("launch"), T.Literal("resume")]),
	source: T.Optional(T.Union([T.Literal("model"), T.Literal("overlay"), T.Literal("native"), T.Literal("swarm")])), toolCall: T.Optional(Ref),
	batch: T.Optional(obj({ batchId: ReceiptId, index: T.Integer({ minimum: 0, maximum: 19 }) })),
	slots: list(obj({ owner: T.Optional(Id), role: T.Optional(Id) }), 20, 1) });
const childId = T.String({ maxLength: 8, pattern: "^[a-f0-9]{1,8}(?![\\s\\S])" });
const observation = cmd("native_result", { dispatch: T.Integer({ minimum: 1, maximum: MAX_DISPATCHES }),
	slots: list(obj({ receipt: T.Optional(ReceiptId), child: T.Optional(childId), notStarted: T.Optional(T.Literal(true)) }), 20) });
const settlementSlot = obj({ receipt: ReceiptId, generation: T.Integer({ minimum: 0, maximum: 2 }),
	outcome: T.Union([T.Literal("not_started"), T.Literal("completed"), T.Literal("failed"), T.Literal("cancelled"), T.Literal("pinged")]) });
const settlement = cmd("settle", { dispatch: T.Integer({ minimum: 1, maximum: MAX_DISPATCHES }), slots: list(T.Union([settlementSlot, T.Null()]), 20) });
const native = cmd("owner", { operation: T.Union([T.Literal("pause"), T.Literal("resume"), T.Literal("cancel"), T.Literal("reparent"), T.Literal("overlay"), T.Literal("overlay-clear"), T.Literal("select")]),
	reason: text(240), objective: T.Optional(Id), id: T.Optional(Id), parent: T.Optional(Id), attempt: T.Optional(Id) });
const correction = cmd("correction", {});
const count = T.Integer({ minimum: 0, maximum: MAX_CONTINUATIONS });
const reserve = cmd("gate_reserve", { origin, ordinal: T.Integer({ minimum: 1, maximum: MAX_CONTINUATIONS }),
	assistant: Ref, mode: T.Union([T.Literal("natural"), T.Literal("denied_finish")]), credited: list(text(96), MAX_GATE_KEYS),
	creditPolicy: T.Optional(T.Literal("first_observation")) });
export const holdCodes = ["NO_PROGRESS", "CONTINUATION_LIMIT", "NO_RUNNABLE_WORK", "WAITING_INPUT", "WAITING_AUTHORITY", "WAITING_UI",
	"WAITING_LIVE", "WAITING_DELIVERY", "UNKNOWN_EXECUTION", "WAITING_CHECKS", "OVERLAY_ARMED", "INTERRUPTED", "JOURNAL_LIMIT"] as const;
export type GateHoldCode = typeof holdCodes[number];
const holdCode = T.Enum(holdCodes);
export function isGateHoldCode(code: string): code is GateHoldCode { return holdCodes.some(value => value === code); }
const runnable = obj({ id: Id, kind: T.Union([T.Literal("READY"), T.Literal("PLANNED"), T.Literal("VERIFYING")]) });
const hold = cmd("gate_hold", { origin, code: holdCode, consumed: count, max: T.Literal(MAX_CONTINUATIONS), remaining: list(Id, MAX_TASKS),
	runnable: list(runnable, MAX_TASKS) });
const hash = T.String({ pattern: "^[a-f0-9]{64}(?![\\s\\S])" });
export const transitionSchema = obj({ version: T.Union([T.Literal(1), T.Literal(2)]), revision, prior: hash, digest: hash,
	event: T.Union([openEvent, create, update, attempt, withdraw, check, accept, finish, launch, observation, settlement, native, correction, reserve, hold, swarmQueue, swarmControl, swarmHold, budgetCharge, budgetAdjust]) });
export type Transition = Static<typeof transitionSchema>;
export type Event = Transition["event"];
export type SlotBinding = Static<typeof observation>["slots"][number];
export type Settlement = Static<typeof settlementSlot>;
export type Origin = Static<typeof origin>;
export type GateHold = Static<typeof hold>;
export type GateReserve = Static<typeof reserve>;
