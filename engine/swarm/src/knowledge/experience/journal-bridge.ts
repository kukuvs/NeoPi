import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { createExperienceStore, validateExperienceCandidate, type AcceptedEvidence, type Binding, type Candidate } from './experience.ts';
import { journalFolder } from './journal-layout.ts';
import type { ExperienceHostConfiguration } from './config.ts';

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const safe = (text: string) => /^[A-Za-z0-9_-]{1,128}(?![\s\S])/.test(text);
const refuse = (condition: unknown, code: string): asserts condition => { if (!condition) throw Error(code); };
const guard: typeof refuse = refuse;

type Evidence = { taskRevision: number; artifact: string; evidence: string; kind: string; status: string; ref: string };
type Slot = { receipt?: string; child?: string; notStarted?: boolean };
type Settlement = { receipt: string; generation: number; outcome: string };
type Dispatch = { session: string; kind: string; batch?: { batchId: string; index: number };
 slots: readonly { owner?: string; role?: string }[]; result?: readonly Slot[]; settlement?: readonly (Settlement | null)[] };
type Graph = { objective: string; origin?: { session: string; opening: string }; nativeCoverage: boolean; paused: boolean; cancelled: boolean;
 tasks: readonly { id: string; revision: number; artifact?: string; evidence: readonly Evidence[];
  acceptance?: { revision: number; artifact: string; evidence: readonly string[] };
  attempts: readonly { id: string; owner: string; role: string; taskRevision: number; withdrawn?: string; binding?: { dispatch: number; index: number } }[] }[];
 dispatches: readonly Dispatch[] };
type Receipt = { executionId: string; kind: string; batchId: string | null; batchIndex: number | null; childId: string | null;
 generationNumber: number; outcome: string; delivery: string; processStop: string; admission: string; sessionClaim: string;
 resultSourceVersion?: string; candidateDigest?: string; candidateCount?: number };
export type JournalRequest = { objective: string; expectedRevision: number; id: string; taskRevision: number; attempt: string;
 artifact: string; candidatesJson: string; index: number; evidence: readonly string[]; expectedHash?: string };
export interface JournalHost {
 /** Only the trusted host may supply the journal root. */
 root: string;
 config: () => ExperienceHostConfiguration | null;
 session: string;
 cwd: string;
 snapshot: () => { graph?: Graph; revision: number };
 stillCurrent(): void;
 readReceipt(id: string): Promise<Receipt | undefined>;
}

/** Explicit coordinator acceptance; never called by worker delivery or settle events. */
export async function captureJournalCandidate(req: JournalRequest, host: JournalHost) {
 host.stillCurrent();
 const config = host.config(), folder = journalFolder(host.session);
 guard(config && folder && config.authorizeJournal && resolve(config.root) === resolve(host.root), 'journal_configuration_unavailable');
 const logicalRoot = realpathSync.native(host.cwd);
 const authorization = config.resolveProject(logicalRoot);
 guard(authorization && safe(authorization.project), 'journal_scope_denied');
 const project = authorization.project;
 const { graph, revision } = host.snapshot();
 guard(graph?.nativeCoverage && !graph.paused && !graph.cancelled && graph.origin?.session === host.session &&
  graph.objective === req.objective && revision === req.expectedRevision, 'journal_stale_graph');
 const scope = Object.freeze({ project, session: host.session, objective: graph.objective, opening: graph.origin.opening });
 guard(config.authorizeJournal(scope), 'journal_scope_denied');
 const task = graph.tasks.find(t => t.id === req.id);
 const attempt = task?.attempts.find(a => a.id === req.attempt);
 guard(task?.artifact && task.artifact === req.artifact && task.revision === req.taskRevision && attempt?.binding &&
  !attempt.withdrawn && attempt.taskRevision === task.revision, 'journal_stale_task');
 const { dispatch, index } = attempt.binding;
 const d = graph.dispatches[dispatch - 1], slot = d?.result?.[index], settled = d?.settlement?.[index];
 const receiptId = slot?.receipt;
 guard(d?.session === host.session && d.slots[index]?.owner === attempt.owner && d.slots[index]?.role === attempt.role &&
  receiptId && !slot?.notStarted && settled?.receipt === receiptId && settled.generation > 0 &&
  ['completed', 'failed', 'cancelled', 'pinged'].includes(settled.outcome), 'journal_settlement_unavailable');
 guard(typeof req.candidatesJson === 'string' && Buffer.byteLength(req.candidatesJson) <= 32 * 1024, 'journal_invalid_candidates');
 let batch: unknown;
 try { batch = JSON.parse(req.candidatesJson); } catch { throw Error('journal_invalid_candidates'); }
 guard(Array.isArray(batch) && batch.length >= 1 && batch.length <= 4 && Number.isInteger(req.index) &&
  req.index >= 0 && req.index < batch.length && batch.every(c => validateExperienceCandidate(c).ok), 'journal_invalid_candidates');
 const proposal = (batch as Candidate[])[req.index]!;
 const revisionId = String(task.revision), artifactId = safe(task.artifact) ? task.artifact : `sha256-${sha(task.artifact)}`;
 guard(proposal.project === project && proposal.taskId === task.id && proposal.taskRevision === revisionId &&
  (proposal.artifact === artifactId || proposal.artifact === 'pending') &&
  (proposal.receipt === receiptId || proposal.receipt === 'pending') && proposal.role === attempt.role, 'journal_candidate_scope_denied');
 guard(proposal.significant && proposal.status !== 'superseded', 'journal_not_significant_or_unsupported');

 const receipt = await host.readReceipt(receiptId);
 host.stillCurrent();
 guard(host.config() === config && config.resolveProject(logicalRoot)?.project === project && config.authorizeJournal(scope), 'journal_scope_changed');
 guard(receipt?.executionId === receiptId && receipt.kind === d.kind && receipt.batchId === (d.batch?.batchId ?? null) &&
  receipt.batchIndex === (d.batch?.index ?? null) && receipt.childId && (!slot?.child || slot.child === receipt.childId) &&
  receipt.generationNumber === settled.generation && receipt.outcome === settled.outcome && receipt.delivery !== 'unknown' &&
  receipt.processStop === 'observed' && receipt.admission === 'observed' && receipt.sessionClaim === 'observed' &&
  receipt.resultSourceVersion && receipt.candidateCount === batch.length && receipt.candidateDigest === sha(JSON.stringify(batch)), 'journal_result_proof_denied');

 const accepted = task.acceptance;
 const chosen = req.evidence.map(id => task.evidence.find(e => e.evidence === id && e.taskRevision === task.revision && e.artifact === task.artifact));
 guard(chosen.length > 0 && chosen.length <= 12 && new Set(req.evidence).size === chosen.length && chosen.every(Boolean), 'journal_evidence_denied');
 // This is an explicit coordinator observation of the exact native result linked to this artifact, not worker PASS.
 guard(chosen.some(e => e?.kind === 'result' && e.ref === `execution:${receiptId}`), 'journal_result_link_required');
 const checks = chosen.flatMap(e => e?.kind === 'criterion' && e.status === 'pass' && accepted?.evidence.includes(e.evidence) ? [e.evidence] : []);
 if (proposal.status === 'verified') {
  guard(settled.outcome === 'completed' && accepted?.revision === task.revision && accepted.artifact === task.artifact &&
   chosen.every(e => e?.status === 'pass' && accepted.evidence.includes(e.evidence)) && checks.length && proposal.fix.trim(), 'journal_verified_check_required');
 }
	const candidate: Candidate = { ...proposal, cause: { ...proposal.cause, certainty: 'unknown' }, taskRevision: revisionId, receipt: receiptId, artifact: artifactId,
  checks: proposal.status === 'verified' ? checks : [], fix: proposal.status === 'open' ? '' : proposal.fix };
 const proof: AcceptedEvidence = { accepted: true, current: true, project, taskId: task.id, taskRevision: revisionId,
  artifact: artifactId, receipt: receiptId, acceptedChecks: checks };
 const matches = (b: Binding) => b.project === project && b.session === folder && b.taskId === proof.taskId &&
  b.taskRevision === proof.taskRevision && b.receipt === proof.receipt && b.artifact === proof.artifact &&
  JSON.stringify(b.checks) === JSON.stringify(candidate.checks);
 host.stillCurrent();
 const store = createExperienceStore({ root: host.root, rootId: config.rootId,
  authorizeFolder: (name, p, operation) => operation === 'write' && name === folder && p === project,
  authorizeLegacyFolder: () => false, authorizeAcceptance: matches, resolveAcceptedEvidence: b => matches(b) ? proof : null });
 try {
  const trustedHash = store.lookupAcceptanceHash({ project, session: folder, candidate });
 guard(req.expectedHash === undefined || req.expectedHash === trustedHash, 'journal_stale_hash');
 return { ...store.acceptExperienceCandidate({ project, session: folder, candidate, expectedHash: trustedHash }),
   recordedStatus: candidate.status, project, objective: graph.objective, opening: scope.opening, task: task.id, taskRevision: task.revision,
   artifactId, receipt: receiptId, resultSourceVersion: receipt.resultSourceVersion, evidence: req.evidence };
 } catch {
  // An interrupted issue/index commit is possible. Do not retry blindly or disclose file paths or payloads.
  throw Error('journal_write_refused_or_incomplete');
 }
}
