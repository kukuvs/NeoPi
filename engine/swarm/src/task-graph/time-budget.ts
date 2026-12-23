import { need } from "./graph.ts";
import type { EnqueueRequest, SwarmQueue } from "./schema.ts";

const threshold = (value: number) => ({ recommended: value, warning: value, hard: value });
const profile = (seconds: number) => ({ rationale: "Time-first scheduled allocation; usage metrics remain telemetry.",
	toolCalls: threshold(Number.MAX_SAFE_INTEGER), elapsedMs: threshold(seconds * 1000), tokens: threshold(Number.MAX_SAFE_INTEGER),
	contextPercent: threshold(100), resultBytes: threshold(Number.MAX_SAFE_INTEGER), retries: threshold(Number.MAX_SAFE_INTEGER),
	stagnationCalls: threshold(Number.MAX_SAFE_INTEGER), mode: "time-first" as const });

/** Convert the small public time-first request into the existing durable enqueue event shape. */
export function normalizeEnqueueRequest(request: EnqueueRequest, remainingMs?: number): SwarmQueue {
	const { timeoutSeconds: _timeoutSeconds, ...event } = request;
	if (request.budget) {
		need(request.timeoutSeconds === undefined, "Choose either an explicit hard budget profile or timeoutSeconds, not both.");
		return { ...event, budget: request.budget } as SwarmQueue;
	}
	need(!request.taskEnvelope, "taskEnvelope is available only with an explicit hard budget profile.");
	let seconds = request.timeoutSeconds ?? 300;
	need(Number.isInteger(seconds) && seconds >= 1 && seconds <= 600, "timeoutSeconds must be an integer from 1 to 600.");
	if (remainingMs !== undefined) {
		const remainingSeconds = Math.floor(remainingMs / 1000);
		need(remainingSeconds >= 1, "No authorized elapsed time remains for another attempt.");
		if (request.timeoutSeconds === undefined) seconds = Math.min(seconds, remainingSeconds);
		else need(seconds <= remainingSeconds, `timeoutSeconds ${seconds} exceeds the ${remainingSeconds} seconds of remaining authorized elapsed time.`);
	}
	if (seconds > 300) need(request.review.trim().length >= 40 && !/^(review|looks good|approved|time budget)$/i.test(request.review.trim()),
		"Allocations above five minutes require a specific review reason of at least 40 characters.");
	return { ...event, budget: profile(seconds), taskEnvelope: profile(600) } as SwarmQueue;
}
