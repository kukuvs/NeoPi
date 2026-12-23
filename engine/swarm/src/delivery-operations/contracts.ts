import {
	createHash,
	createPrivateKey,
	createPublicKey,
	generateKeyPairSync,
	randomBytes,
	randomUUID,
	sign as signBytes,
	verify as verifyBytes,
} from "node:crypto";
import {
	closeSync,
	existsSync,
	mkdirSync,
	openSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { getArtifactStorageRoot } from "../artifact-storage.ts";

export const OPERATIONAL_ROLES = ["gitlab-delivery", "local-git", "deployment-executor", "sre-observer"] as const;
export type OperationalRole = (typeof OPERATIONAL_ROLES)[number];

export const OPERATION_ACTIONS = [
	"git.inspect", "git.status", "git.diff", "git.stage", "git.commit", "git.push", "git.merge", "git.cherry-pick",
	"local-git.init", "local-git.inspect", "local-git.status", "local-git.diff", "local-git.log", "local-git.stage", "local-git.commit",
	"local-git.branch-create", "local-git.switch", "local-git.worktree-add", "local-git.worktree-list", "local-git.worktree-remove",
	"local-git.merge", "local-git.cherry-pick", "local-git.merge-abort", "local-git.cherry-pick-abort",
	"git.verify-publication", "gitlab.mr-create", "gitlab.ci-read", "gitlab.ci-start",
	"deploy.preflight", "deploy.plan", "deploy.apply", "deploy.rollback", "deploy.verify",
	"observe.linux", "observe.systemd", "observe.kubernetes", "observe.docker", "observe.ci", "observe.monitoring", "observe.logs", "observe.postdeploy",
] as const;
export type OperationAction = (typeof OPERATION_ACTIONS)[number];

export interface ResourceScope { key: string; value: string }
export interface TrustedGrantInput {
	taskId: string;
	role: OperationalRole;
	actions: OperationAction[];
	resources: ResourceScope[];
	impact: string;
	recovery: string;
	lifetime?: "persistent" | "temporal";
	expiresInSeconds?: number;
	maxUses?: number;
}

export interface TrustedGrant extends Omit<TrustedGrantInput, "expiresInSeconds" | "maxUses"> {
	id: string;
	parentSessionId: string;
	issuedAt: number;
	lifetime: "temporal" | "persistent";
	expiresAt: number | null;
	revokedAt?: number;
	maxUses: number | null;
}

interface ReceiptPayload {
	version: 2;
	grantId: string;
	generation: number;
	parentSessionId: string;
	childSessionFile: string;
	launchId: string;
	role: OperationalRole;
	taskId: string;
	actions: OperationAction[];
	resources: ResourceScope[];
	issuedAt: number;
	expiresAt: number;
	nonce: string;
}

export interface SignedReceipt { payload: ReceiptPayload; signature: string }
export interface LaunchAuthorityEnvelope { receipt: SignedReceipt; publicKey: string; launchId: string }
interface SignedGrantState { version: 1; grant: TrustedGrant; signature: string }
interface ActiveGrantPointer {
	version: 2;
	parentSessionId: string;
	role: OperationalRole;
	taskId: string;
	grantId: string;
	generation: number;
	currentLaunchId?: string;
}
interface SignedActiveGrantPointer { pointer: ActiveGrantPointer; signature: string }

function authorityRoot(): string {
	return resolve(getArtifactStorageRoot(), "pi-subagents", "delivery-operations-v1", "authority-v2");
}

function keyPath(): string { return resolve(authorityRoot(), "parent-private-key.pem"); }
function grantPath(id: string): string { return resolve(authorityRoot(), "grants", `${id}.json`); }
function activePath(parentSessionId: string, role: OperationalRole): string {
	const digest = createHash("sha256").update(`${parentSessionId}\0${role}`).digest("hex");
	return resolve(authorityRoot(), "active", `${digest}.json`);
}
function authorityTransactionPath(parentSessionId: string, role: OperationalRole): string {
	const digest = createHash("sha256").update(`${parentSessionId}\0${role}`).digest("hex");
	return resolve(authorityRoot(), "transactions", digest);
}
function useRoot(id: string): string { return resolve(authorityRoot(), "uses", id); }

function canonical(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
	if (value && typeof value === "object") {
		return `{${Object.entries(value as Record<string, unknown>)
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
	}
	return JSON.stringify(value);
}

function assertParentAuthorityProcess(): void {
	if (process.env.PI_SUBAGENT_AGENT) throw new Error("Operational grant authority is parent-only.");
}

function loadParentPrivateKey() {
	assertParentAuthorityProcess();
	const path = keyPath();
	mkdirSync(dirname(path), { recursive: true });
	if (!existsSync(path)) {
		const { privateKey } = generateKeyPairSync("ed25519");
		const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
		try {
			const fd = openSync(path, "wx", 0o600);
			try { writeFileSync(fd, pem, "utf8"); }
			finally { closeSync(fd); }
		} catch (error) {
			if (!existsSync(path)) throw error;
		}
	}
	return createPrivateKey(readFileSync(path, "utf8"));
}

function parentPublicKey(): string {
	return createPublicKey(loadParentPrivateKey()).export({ type: "spki", format: "pem" }).toString();
}

function sign(value: unknown): string {
	return signBytes(null, Buffer.from(canonical(value)), loadParentPrivateKey()).toString("base64url");
}

function verify(value: unknown, signature: string, publicKey: string): boolean {
	try {
		return verifyBytes(null, Buffer.from(canonical(value)), createPublicKey(publicKey), Buffer.from(signature, "base64url"));
	} catch {
		return false;
	}
}

function atomicWriteJson(path: string, value: unknown): void {
	mkdirSync(dirname(path), { recursive: true });
	const temporary = `${path}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`;
	writeFileSync(temporary, `${JSON.stringify(value)}\n`, { encoding: "utf8", mode: 0o600 });
	try {
		renameSync(temporary, path);
	} finally {
		rmSync(temporary, { force: true });
	}
}

function writeGrantState(grant: TrustedGrant): void {
	const unsigned = { version: 1 as const, grant };
	atomicWriteJson(grantPath(grant.id), { ...unsigned, signature: sign(unsigned) } satisfies SignedGrantState);
}

function readGrantState(grantId: string, publicKey = parentPublicKey()): TrustedGrant {
	const path = grantPath(grantId);
	if (!existsSync(path)) throw new Error("Grant state is unavailable; authority fails closed.");
	let state: SignedGrantState;
	try { state = JSON.parse(readFileSync(path, "utf8")) as SignedGrantState; }
	catch { throw new Error("Grant state is malformed."); }
	const unsigned = { version: state.version, grant: state.grant };
	if (state.version !== 1 || !state.grant || !verify(unsigned, state.signature ?? "", publicKey)) {
		throw new Error("Grant state signature is invalid.");
	}
	return state.grant;
}

function writeActivePointer(pointer: ActiveGrantPointer): void {
	atomicWriteJson(activePath(pointer.parentSessionId, pointer.role), { pointer, signature: sign(pointer) } satisfies SignedActiveGrantPointer);
}

function readActivePointer(parentSessionId: string, role: OperationalRole, publicKey = parentPublicKey()): ActiveGrantPointer | undefined {
	const path = activePath(parentSessionId, role);
	if (!existsSync(path)) return undefined;
	let state: SignedActiveGrantPointer;
	try { state = JSON.parse(readFileSync(path, "utf8")) as SignedActiveGrantPointer; }
	catch { throw new Error("Active grant mapping is malformed."); }
	if (state.pointer?.version !== 2 || state.pointer.parentSessionId !== parentSessionId || state.pointer.role !== role
		|| !Number.isSafeInteger(state.pointer.generation) || state.pointer.generation < 1
		|| !verify(state.pointer, state.signature ?? "", publicKey)) {
		throw new Error("Active grant mapping signature is invalid.");
	}
	return state.pointer;
}

function withAuthorityTransaction<T>(parentSessionId: string, role: OperationalRole, action: () => T): T {
	const path = authorityTransactionPath(parentSessionId, role);
	mkdirSync(dirname(path), { recursive: true });
	const token = randomUUID();
	try {
		mkdirSync(path);
		writeFileSync(resolve(path, "owner.json"), `${JSON.stringify({ token, pid: process.pid, acquiredAt: Date.now() })}\n`, "utf8");
	} catch {
		throw new Error("Grant state is busy or has unknown settlement; authority fails closed.");
	}
	try { return action(); }
	finally {
		let owner: { token?: string } = {};
		try { owner = JSON.parse(readFileSync(resolve(path, "owner.json"), "utf8")) as { token?: string }; }
		catch { throw new Error("Cannot prove grant transaction ownership; lock retained."); }
		if (owner.token !== token) throw new Error("Grant transaction ownership changed; lock retained.");
		rmSync(path, { recursive: true, force: false });
	}
}

export function normalizeResources(resources: ResourceScope[]): ResourceScope[] {
	const normalized = resources.map(({ key, value }) => ({ key: key.trim(), value: value.trim() }));
	if (normalized.some(({ key, value }) => !/^[a-z][a-z0-9-]{1,31}$/.test(key) || !value || value.length > 2048)) {
		throw new Error("Every resource needs a lower-case key and a non-empty bounded value.");
	}
	const unique = new Map(normalized.map((scope) => [`${scope.key}\0${scope.value}`, scope]));
	return [...unique.values()].sort((a, b) => `${a.key}\0${a.value}`.localeCompare(`${b.key}\0${b.value}`));
}

function resourceKeys(resources: ResourceScope[]): Set<string> {
	return new Set(resources.map(({ key }) => key));
}

export function assertMandatoryResourceSet(action: OperationAction, resources: ResourceScope[]): void {
	const keys = resourceKeys(resources);
	const required = action.startsWith("local-git.")
		? ["repository", "worktree"]
		: action.startsWith("git.") || action.startsWith("gitlab.")
			? ["repository", "branch"]
			: action.startsWith("deploy.")
				? ["environment", "target-id", "artifact", "adapter"]
				: ["environment", "target-id"];
	if (["local-git.worktree-add", "local-git.worktree-remove"].includes(action)) required.push("worktree-target");
	if (["git.push", "git.verify-publication"].includes(action)) required.push("remote-name", "remote-url");
	if (action.startsWith("gitlab.")) required.push("endpoint", "project");
	const missing = required.filter((key) => !keys.has(key));
	if (missing.length > 0) throw new Error(`Mandatory resources are missing for ${action}: ${missing.join(", ")}.`);
}

export function isOperationalRole(value: string | undefined): value is OperationalRole {
	return OPERATIONAL_ROLES.includes(value as OperationalRole);
}

export function normalizeTrustedGrantInput(input: TrustedGrantInput) {
	if (!input.taskId?.trim() || !/^[A-Za-z0-9._:-]{3,128}$/.test(input.taskId)) throw new Error("taskId must be a stable 3-128 character identifier.");
	if (!isOperationalRole(input.role)) throw new Error("Unknown operational role.");
	if (!Array.isArray(input.actions) || input.actions.length === 0) throw new Error("At least one known action is required.");
	const unknownActions = input.actions.filter(action => !OPERATION_ACTIONS.includes(action));
	if (unknownActions.length) throw new Error(`At least one known action is required; unknown entries: ${unknownActions.slice(0, 8).map(action => JSON.stringify(String(action).slice(0, 100))).join(", ")}.`);
	const roleAllows = (action: OperationAction) => input.role === "local-git"
		? action.startsWith("local-git.")
		: input.role === "gitlab-delivery"
			? action.startsWith("git.") || action.startsWith("gitlab.")
			: input.role === "deployment-executor" ? action.startsWith("deploy.") : action.startsWith("observe.");
	if (input.actions.some((action) => !roleAllows(action))) throw new Error(`Action is outside the ${input.role} contract.`);
	if (input.lifetime !== undefined && input.lifetime !== "persistent" && input.lifetime !== "temporal") throw new Error("Unknown grant lifetime.");
	const persistent = input.lifetime === "persistent";
	if (persistent && input.role !== "local-git") throw new Error("Persistent grants are only allowed for local-git.");
	if (persistent && (input.expiresInSeconds !== undefined || input.maxUses !== undefined)) throw new Error("Persistent grants do not accept expiresInSeconds or maxUses.");
	if (!persistent && (!Number.isInteger(input.expiresInSeconds) || input.expiresInSeconds! < 30 || input.expiresInSeconds! > 86400)) throw new Error("expiresInSeconds must be 30..86400.");
	if (!input.impact?.trim() || !input.recovery?.trim()) throw new Error("Impact and recovery are required.");
	const maxUses = persistent ? undefined : (input.maxUses ?? 32);
	if (!persistent && (!Number.isInteger(maxUses) || maxUses! < 1 || maxUses! > 256)) throw new Error("maxUses must be 1..256.");
	const actions = [...new Set(input.actions)].sort();
	const resources = normalizeResources(input.resources ?? []);
	for (const action of actions) assertMandatoryResourceSet(action, resources);
	return { taskId: input.taskId.trim(), role: input.role, actions, resources, impact: input.impact.trim(), recovery: input.recovery.trim(), lifetime: input.lifetime ?? "temporal", expiresInSeconds: input.expiresInSeconds, maxUses };
}

function sameGrantScope(grant: TrustedGrant, input: ReturnType<typeof normalizeTrustedGrantInput>): boolean {
	return grant.taskId === input.taskId && grant.role === input.role && grant.impact === input.impact && grant.recovery === input.recovery
		&& (grant.lifetime ?? "temporal") === input.lifetime && grant.maxUses === (input.lifetime === "persistent" ? null : input.maxUses) && canonical(grant.actions) === canonical(input.actions) && canonical(grant.resources) === canonical(input.resources);
}

function findReusableTrustedGrantUnlocked(
	parentSessionId: string,
	normalized: ReturnType<typeof normalizeTrustedGrantInput>,
): TrustedGrant | undefined {
	const active = readActivePointer(parentSessionId, normalized.role);
	if (!active) return undefined;
	const grant = readGrantState(active.grantId);
	if (grant.revokedAt || (grant.expiresAt !== null && grant.expiresAt <= Date.now()) || !sameGrantScope(grant, normalized)) return undefined;
	if (active.taskId !== grant.taskId) throw new Error("Active grant task binding is invalid.");
	return grant;
}

export function findReusableTrustedGrant(parentSessionId: string, input: TrustedGrantInput): TrustedGrant | undefined {
	assertParentAuthorityProcess();
	if (!parentSessionId.trim()) throw new Error("A trusted parent session id is required.");
	const normalized = normalizeTrustedGrantInput(input);
	return withAuthorityTransaction(parentSessionId, normalized.role, () => findReusableTrustedGrantUnlocked(parentSessionId, normalized));
}

/** Reuses an exact valid scope or commits a new signed generation that supersedes every prior grant for this parent session and role. */
export function issueTrustedGrant(parentSessionId: string, input: TrustedGrantInput): TrustedGrant {
	assertParentAuthorityProcess();
	if (!parentSessionId.trim()) throw new Error("A trusted parent session id is required.");
	const normalized = normalizeTrustedGrantInput(input);
	return withAuthorityTransaction(parentSessionId, normalized.role, () => {
		const reusable = findReusableTrustedGrantUnlocked(parentSessionId, normalized);
		if (reusable) return reusable;
		const previous = readActivePointer(parentSessionId, normalized.role);
		const issuedAt = Date.now();
		const grant: TrustedGrant = {
			id: randomUUID(), parentSessionId, taskId: normalized.taskId, role: normalized.role,
			actions: normalized.actions, resources: normalized.resources, impact: normalized.impact, recovery: normalized.recovery,
			issuedAt, lifetime: normalized.lifetime,
			expiresAt: normalized.lifetime === "persistent" ? null : issuedAt + normalized.expiresInSeconds! * 1000,
			maxUses: normalized.lifetime === "persistent" ? null : normalized.maxUses!,
		};
		writeGrantState(grant);
		writeActivePointer({
			version: 2, parentSessionId, role: grant.role, taskId: grant.taskId, grantId: grant.id,
			generation: (previous?.generation ?? 0) + 1,
		});
		return grant;
	});
}

export function activatePersistentTrustedGrant(parentSessionId: string, grantId: string): TrustedGrant {
	assertParentAuthorityProcess();
	if (!parentSessionId.trim()) throw new Error("A trusted parent session id is required.");
	if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(grantId)) throw new Error("Invalid persistent grant identifier.");
	const initial = readGrantState(grantId);
	if (initial.lifetime !== "persistent" || initial.role !== "local-git") throw new Error("Only persistent local-git grants may be activated across parents.");
	return withAuthorityTransaction(parentSessionId, initial.role, () => {
		const grant = readGrantState(grantId);
		if (grant.lifetime !== "persistent" || grant.role !== "local-git" || grant.revokedAt) throw new Error("Persistent grant is invalid or revoked.");
		const previous = readActivePointer(parentSessionId, grant.role);
		writeActivePointer({ version: 2, parentSessionId, role: grant.role, taskId: grant.taskId, grantId: grant.id, generation: (previous?.generation ?? 0) + 1 });
		return grant;
	});
}

export function revokeTrustedGrant(parentSessionId: string, grantId: string): TrustedGrant {
	assertParentAuthorityProcess();
	const initial = readGrantState(grantId);
	if (initial.parentSessionId !== parentSessionId && !(initial.lifetime === "persistent" && initial.role === "local-git")) throw new Error("Grant is absent or belongs to another session.");
	return withAuthorityTransaction(parentSessionId, initial.role, () => {
		const grant = readGrantState(grantId);
		if ((grant.parentSessionId !== parentSessionId && !(grant.lifetime === "persistent" && grant.role === "local-git")) || grant.role !== initial.role) throw new Error("Grant binding changed unexpectedly.");
		const revoked = { ...grant, revokedAt: grant.revokedAt ?? Date.now() };
		writeGrantState(revoked);
		const active = readActivePointer(parentSessionId, grant.role);
		if (active?.grantId === grantId) {
			const { currentLaunchId: _currentLaunchId, ...cleared } = active;
			writeActivePointer(cleared);
		}
		return revoked;
	});
}

/**
 * Binds the active grant generation to one native launch. Every successful call
 * invalidates receipts retained by earlier launches, including earlier resumes.
 */
export function createLaunchAuthority(parentSessionId: string, role: string | undefined, childSessionFile: string): LaunchAuthorityEnvelope | undefined {
	assertParentAuthorityProcess();
	if (!isOperationalRole(role)) return undefined;
	return withAuthorityTransaction(parentSessionId, role, () => {
		const active = readActivePointer(parentSessionId, role);
		if (!active) return undefined;
		const grant = readGrantState(active.grantId);
		if ((grant.parentSessionId !== parentSessionId && !(grant.lifetime === "persistent" && grant.role === "local-git")) || grant.role !== role || grant.taskId !== active.taskId
			|| grant.revokedAt || (grant.expiresAt !== null && grant.expiresAt <= Date.now())) return undefined;
		const launchId = randomUUID();
		const payload: ReceiptPayload = {
			version: 2, grantId: grant.id, generation: active.generation, parentSessionId,
			childSessionFile: resolve(childSessionFile), launchId,
			role: grant.role, taskId: grant.taskId, actions: grant.actions, resources: grant.resources,
			issuedAt: Date.now(), expiresAt: grant.expiresAt ?? Number.MAX_SAFE_INTEGER, nonce: randomBytes(18).toString("base64url"),
		};
		const receipt = { payload, signature: sign(payload) } satisfies SignedReceipt;
		writeActivePointer({ ...active, currentLaunchId: launchId });
		return { receipt, publicKey: parentPublicKey(), launchId };
	});
}

export interface OperationalGrantStatus {
	role: OperationalRole;
	state: "absent" | "active" | "expired" | "revoked" | "invalid";
	grantId?: string;
	taskId?: string;
	expiresAt?: number | null;
	launchBound?: boolean;
}

/** Read-only diagnostic snapshot, never a substitute for assertAuthorized. */
export function getOperationalGrantStatus(parentSessionId: string): OperationalGrantStatus[] {
	assertParentAuthorityProcess();
	if (!parentSessionId.trim()) throw new Error("A trusted parent session id is required.");
	return OPERATIONAL_ROLES.map(role => {
		if (!existsSync(activePath(parentSessionId, role))) return { role, state: "absent" };
		try {
			// Do not use loadParentPrivateKey: status must never create missing authority state.
			const publicKey = createPublicKey(readFileSync(keyPath(), "utf8")).export({ type: "spki", format: "pem" }).toString();
			const active = readActivePointer(parentSessionId, role, publicKey);
			if (!active) return { role, state: "absent" };
			const grant = readGrantState(active.grantId, publicKey);
			if (grant.role !== role || grant.taskId !== active.taskId
				|| (grant.parentSessionId !== parentSessionId && !(grant.lifetime === "persistent" && role === "local-git"))) {
				return { role, state: "invalid" };
			}
			return {
				role, state: grant.revokedAt ? "revoked" : grant.expiresAt !== null && grant.expiresAt <= Date.now() ? "expired" : "active",
				grantId: grant.id, taskId: grant.taskId, expiresAt: grant.expiresAt, launchBound: Boolean(active.currentLaunchId),
			};
		} catch {
			return { role, state: "invalid" };
		}
	});
}

export function encodeReceipt(receipt: SignedReceipt): string {
	return Buffer.from(JSON.stringify(receipt), "utf8").toString("base64url");
}

export function decodeAndVerifyReceipt(encoded: string, publicKey: string): SignedReceipt {
	let receipt: SignedReceipt;
	try { receipt = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as SignedReceipt; }
	catch { throw new Error("Operational authority receipt is malformed."); }
	if (receipt?.payload?.version !== 2 || !verify(receipt.payload, receipt.signature ?? "", publicKey)) throw new Error("Operational authority receipt is forged or invalid.");
	return receipt;
}

export interface AuthorityRequest {
	role: OperationalRole;
	taskId: string;
	action: OperationAction;
	resources: ResourceScope[];
	parentSessionId: string;
	childSessionFile: string;
	launchId: string;
}

function claimUse(grant: TrustedGrant, receipt: SignedReceipt): number {
	if (grant.lifetime === "persistent") return 0;
	if (grant.maxUses === null) throw new Error("Temporal grant use limit is invalid.");
	mkdirSync(useRoot(grant.id), { recursive: true });
	for (let slot = 1; slot <= grant.maxUses; slot += 1) {
		const path = resolve(useRoot(grant.id), String(slot).padStart(4, "0"));
		try {
			mkdirSync(path);
			writeFileSync(resolve(path, "claim.json"), `${JSON.stringify({ slot, nonce: receipt.payload.nonce, launchId: receipt.payload.launchId, pid: process.pid, claimedAt: Date.now() })}\n`, "utf8");
			return slot;
		} catch {
			if (!existsSync(path)) throw new Error("Use accounting failed closed.");
		}
	}
	throw new Error("Receipt replay/use limit exceeded.");
}

/**
 * Authorizes one exact operation against the signed current generation/launch.
 * The current receipt may be used repeatedly up to maxUses; failed generation,
 * launch, action, or resource checks never consume a use.
 */
export function assertAuthorized(encodedReceipt: string | undefined, publicKey: string | undefined, request: AuthorityRequest): TrustedGrant {
	if (!encodedReceipt || !publicKey) throw new Error("No trusted top-level-user operational grant is attached.");
	const receipt = decodeAndVerifyReceipt(encodedReceipt, publicKey);
	const payload = receipt.payload;
	if (payload.parentSessionId !== request.parentSessionId) throw new Error("Receipt belongs to another parent session.");
	if (resolve(payload.childSessionFile) !== resolve(request.childSessionFile)) throw new Error("Receipt belongs to another child session.");
	if (payload.launchId !== request.launchId) throw new Error("Receipt belongs to another launch or resumed-old process.");
	if (payload.role !== request.role) throw new Error("Receipt belongs to another role.");
	if (payload.taskId !== request.taskId) throw new Error("Receipt belongs to another task.");
	const resources = normalizeResources(request.resources);
	assertMandatoryResourceSet(request.action, resources);
	return withAuthorityTransaction(request.parentSessionId, request.role, () => {
		const active = readActivePointer(request.parentSessionId, request.role, publicKey);
		if (!active) throw new Error("No active signed grant generation exists.");
		if (active.grantId !== payload.grantId || active.taskId !== payload.taskId || active.generation !== payload.generation) {
			throw new Error("Receipt belongs to a superseded grant generation.");
		}
		if (!active.currentLaunchId || active.currentLaunchId !== payload.launchId || active.currentLaunchId !== request.launchId) {
			throw new Error("Receipt belongs to a superseded launch or resumed-old process.");
		}
		const grant = readGrantState(payload.grantId, publicKey);
		if ((grant.parentSessionId !== request.parentSessionId && !(grant.lifetime === "persistent" && grant.role === "local-git")) || grant.role !== request.role || grant.taskId !== request.taskId) throw new Error("Signed grant state does not match the receipt binding.");
		if (grant.revokedAt) throw new Error("Grant was revoked.");
		if (grant.expiresAt !== null && (grant.expiresAt <= Date.now() || payload.expiresAt <= Date.now())) throw new Error("Grant expired.");
		if (canonical(payload.actions) !== canonical(grant.actions) || canonical(payload.resources) !== canonical(grant.resources)) throw new Error("Receipt scope does not match durable grant state.");
		if (!grant.actions.includes(request.action)) throw new Error(`Action ${request.action} is not granted.`);
		const allowed = new Set(grant.resources.map(({ key, value }) => `${key}\0${value}`));
		for (const scope of resources) if (!allowed.has(`${scope.key}\0${scope.value}`)) throw new Error(`Resource ${scope.key}=${scope.value} is not granted.`);
		claimUse(grant, receipt);
		return grant;
	});
}

export function canonicalExistingPath(path: string): string {
	if (!isAbsolute(path)) throw new Error("Path must be absolute.");
	return realpathSync(resolve(path));
}

function assertRelativeContainedPath(root: string, candidate: string, allowRoot = false): string {
	const rel = relative(root, candidate);
	if ((!rel && !allowRoot) || rel === ".." || rel.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) || isAbsolute(rel)) {
		throw new Error("Path must name a descendant inside the canonical repository root.");
	}
	if (rel.split(/[\\/]/).some((part) => part.toLowerCase() === ".git")) throw new Error("Git administrative paths are forbidden.");
	return rel;
}

/**
 * Canonicalizes through the nearest existing ancestor. Callers performing a
 * later filesystem mutation must still revalidate at the operation boundary.
 */
export function assertContainedPath(root: string, candidate: string): string {
	const canonicalRoot = canonicalExistingPath(root);
	const absolute = resolve(canonicalRoot, candidate);
	assertRelativeContainedPath(canonicalRoot, absolute);
	let existingAncestor = absolute;
	const missing: string[] = [];
	while (!existsSync(existingAncestor)) {
		const parent = dirname(existingAncestor);
		if (parent === existingAncestor) throw new Error("Cannot resolve an existing path ancestor inside the repository root.");
		missing.unshift(relative(parent, existingAncestor));
		existingAncestor = parent;
	}
	const canonicalAncestor = realpathSync(existingAncestor);
	assertRelativeContainedPath(canonicalRoot, canonicalAncestor, true);
	const canonicalCandidate = resolve(canonicalAncestor, ...missing);
	assertRelativeContainedPath(canonicalRoot, canonicalCandidate);
	if (existsSync(canonicalCandidate)) {
		const actual = realpathSync(canonicalCandidate);
		assertRelativeContainedPath(canonicalRoot, actual);
		return actual;
	}
	return canonicalCandidate;
}

export function expireTrustedGrantForTest(grantId: string): void {
	assertParentAuthorityProcess();
	const initial = readGrantState(grantId);
	withAuthorityTransaction(initial.parentSessionId, initial.role, () => {
		const grant = readGrantState(grantId);
		if (grant.lifetime === "persistent") throw new Error("Persistent grants cannot be expired.");
		writeGrantState({ ...grant, expiresAt: Date.now() - 1 });
	});
}

export function resetDeliveryAuthorityForTest(): void {
	assertParentAuthorityProcess();
	rmSync(resolve(authorityRoot(), "grants"), { recursive: true, force: true });
	rmSync(resolve(authorityRoot(), "active"), { recursive: true, force: true });
	rmSync(resolve(authorityRoot(), "uses"), { recursive: true, force: true });
	rmSync(resolve(authorityRoot(), "transactions"), { recursive: true, force: true });
}
