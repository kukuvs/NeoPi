import { AdmissionRefusedError } from "../runtime/admission-refusal.ts";
import { LaunchFailure } from "../runtime/launch-failure.ts";
import type { Graph } from "./graph.ts";
import type { SwarmQueue } from "./schema.ts";

/** Only native, typed evidence can authorize a retry. Error text is untrusted. */
export function classifyLaunchFailure(error: unknown) {
  if (error instanceof AdmissionRefusedError) {
    return { code: error.reason === "capacity" ? "CAPACITY" : error.reason === "model_policy" ? "MODEL_POLICY" : "WRITER_CONFLICT",
      notStarted: true, retry: error.reason === "capacity" } as const;
  }
  if (error instanceof LaunchFailure) {
    const clean = error.process === "not_started" && error.admission === "released" && error.sessionClaim === "released";
    return { code: clean ? "PREFLIGHT" : "UNCERTAIN", notStarted: clean, retry: false } as const;
  }
  return { code: "UNCERTAIN", notStarted: false, retry: false } as const;
}

/** Build a fresh queue only for a proven unstarted capacity refusal. Never reuse an attempt. */
export function capacityRecovery(g: Graph | undefined, previous: SwarmQueue): SwarmQueue | undefined {
  if (!g || g.objective !== previous.objective || !g.swarm?.enabled || g.paused || g.cancelled || g.finish || g.overlay) return;
  const t = g.tasks.find(t => t.id === previous.id), q = t?.swarm;
  if (!t || !q || q.attempt !== previous.attempt || q.hold !== "CAPACITY: native admission refused before launch." ||
      t.revision !== q.taskRevision || t.acceptance || t.state || q.exhausted || q.unknownBudget) return;
  const a = t.attempts.find(a => a.id === q.attempt);
  if (!a?.withdrawn || a.binding || t.attempts.length >= 3) return;
  const attempt = `retry-${t.attempts.length + 1}-${q.id.slice(0, 20)}`;
  if (t.attempts.some(a => a.id === attempt)) return;
  const { action, objective, expectedRevision, id, owner, role, taskRevision, title, prompt, cwd, isolation, annotation, budget } = q;
  return { action, objective, expectedRevision, id, owner, role, taskRevision, title, prompt,
    ...(cwd ? { cwd } : {}), ...(isolation ? { isolation } : {}), annotation, budget, attempt,
    review: "Native admission refused before launch; retry within the unchanged task scope and budget." };
}
