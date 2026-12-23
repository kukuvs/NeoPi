export type OwnerOperation = "pause" | "resume" | "cancel" | "reparent" | "overlay" | "overlay-clear" | "select";

export interface OwnerCommand {
	operation: OwnerOperation;
	reason: string;
	id?: string;
	parent?: string;
	attempt?: string;
	objective?: string;
}

export class OwnerCommandUsageError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "OwnerCommandUsageError";
	}
}

/** Recognize only a direct, standalone interactive user control phrase. */
export function classifyUserControl(event: unknown): "pause" | "resume" | undefined {
	if (!event || typeof event !== "object") return undefined;
	const input = event as { source?: unknown; text?: unknown };
	if (input.source !== "interactive" || typeof input.text !== "string") return undefined;
	const text = input.text.trim().toLocaleLowerCase("ru-RU").replace(/[.!?…]+$/u, "").trim();
	if (["остановись", "стоп", "погоди", "остановись на сек", "стоп погоди остановись на сек"].includes(text)) return "pause";
	if (["продолжай", "так теперь продолжай"].includes(text)) return "resume";
	return undefined;
}

const idPattern = /^[a-z][a-z0-9-]{0,31}$/;
const supported = new Set<OwnerOperation>(["pause", "resume", "cancel", "reparent", "overlay", "overlay-clear", "select"]);
const viewCommands = new Set(["", "dashboard", "id", "history"]);
const usage = "Usage: /tasks <pause|resume|cancel|reparent|overlay|overlay-clear|select> ...";

function validId(value: string, label: string): string {
	if (!idPattern.test(value)) throw new OwnerCommandUsageError(`Invalid ${label} ID. ${usage}`);
	return value;
}

function validReason(words: string[], offset: number): string {
	const reason = words.slice(offset).join(" ").trim();
	if (!reason || reason.length > 240 || !/\S/.test(reason))
		throw new OwnerCommandUsageError(`A non-empty reason of at most 240 characters is required. ${usage}`);
	return reason;
}

/** Parse owner-only task graph command arguments without reading or mutating state. */
export function parseOwnerCommand(args: string): OwnerCommand | undefined {
	const words = args.trim().split(/\s+/).filter(Boolean);
	const operation = (words[0] ?? "").toLowerCase();
	if (viewCommands.has(operation)) return undefined;
	if (!supported.has(operation as OwnerOperation)) return undefined;
	const op = operation as OwnerOperation;
	const rest = words.slice(1);
	if (op === "select") {
		if (rest.length < 2) throw new OwnerCommandUsageError(`Usage: /tasks select OBJECTIVE REASON`);
		return { operation: op, objective: validId(rest[0], "objective"), reason: validReason(rest, 1) };
	}
	if (op === "reparent") {
		if (rest.length < 3) throw new OwnerCommandUsageError(`Usage: /tasks reparent ID PARENT REASON`);
		return { operation: op, id: validId(rest[0], "task"), parent: validId(rest[1], "parent"), reason: validReason(rest, 2) };
	}
	if (op === "overlay") {
		if (rest.length < 3) throw new OwnerCommandUsageError(`Usage: /tasks overlay TASK ATTEMPT REASON`);
		return { operation: op, id: validId(rest[0], "task"), attempt: validId(rest[1], "attempt"), reason: validReason(rest, 2) };
	}
	if (op === "overlay-clear") {
		if (rest.length < 1) throw new OwnerCommandUsageError(`Usage: /tasks overlay-clear REASON`);
		return { operation: op, reason: validReason(rest, 0) };
	}
	let objective: string | undefined;
	let offset = 0;
	if (rest[0]?.startsWith("@")) {
		objective = validId(rest[0].slice(1), "objective");
		offset = 1;
	}
	if (rest.length <= offset) throw new OwnerCommandUsageError(`Usage: /tasks ${op}${objective ? " @OBJECTIVE" : ""} REASON`);
	return { operation: op, ...(objective ? { objective } : {}), reason: validReason(rest, offset) };
}
