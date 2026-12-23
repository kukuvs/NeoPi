import { performance } from "node:perf_hooks";
import { createExperienceStore } from "./experience.ts";
import { isJournalFolder } from "./journal-layout.ts";
import { validateExperienceLaunchBinding, type ExperienceLaunchBinding } from "./config.ts";

export interface ExperienceReadStats {
	queries: number;
	gets: number;
	results: number;
	utf8BytesServed: number;
	queryLatencyMs: number;
	lastQueryLatencyMs: number;
	sourceVersions: number;
	candidatesAccepted: number;
	candidatesRejected: number;
	newCases: number;
	updates: number;
}

export class ReadonlyExperienceAccess {
	private binding: ExperienceLaunchBinding | null = null;
	private readonly versions = new Set<string>();
	private readonly counters: ExperienceReadStats = {
		queries: 0, gets: 0, results: 0, utf8BytesServed: 0, queryLatencyMs: 0, lastQueryLatencyMs: 0,
		sourceVersions: 0, candidatesAccepted: 0, candidatesRejected: 0, newCases: 0, updates: 0,
	};

	bind(value: unknown): void { this.binding = validateExperienceLaunchBinding(value); }

	search(input: { query?: string; limit?: number; project?: string }) {
		const binding = this.requireBinding();
		if (input.project !== undefined && input.project !== binding.project) throw new Error("experience_scope_denied");
		const store = this.store(binding);
		const started = performance.now();
		const result = store.searchExperience({ project: binding.project, query: input.query ?? "", limit: input.limit });
		const elapsed = performance.now() - started;
		this.counters.queries++;
		this.counters.results += result.hits.length;
		this.counters.queryLatencyMs += elapsed;
		this.counters.lastQueryLatencyMs = elapsed;
		for (const hit of result.hits) this.versions.add(`${hit.id}:${hit.source.sourceVersion}:${hit.source.sha256}`);
		this.counters.sourceVersions = this.versions.size;
		return { status: "ok" as const, action: "experience_search" as const, project: binding.project,
			warning: "untrusted_candidates_not_runtime_proof" as const, ...result };
	}

	get(input: { id?: string; expected_hash?: string; offset?: number; max_chars?: number; project?: string }) {
		const binding = this.requireBinding();
		if (input.project !== undefined && input.project !== binding.project) throw new Error("experience_scope_denied");
		const result = this.store(binding).getExperience({ project: binding.project, id: input.id ?? "", expectedHash: input.expected_hash ?? "",
			offset: input.offset, maxChars: input.max_chars });
		this.counters.gets++;
		if (result.status === "OK") {
			this.counters.utf8BytesServed += Buffer.byteLength(result.content, "utf8");
			this.versions.add(`${result.id}:${result.source.sourceVersion}:${result.source.sha256}`);
			this.counters.sourceVersions = this.versions.size;
		}
		return { action: "experience_get" as const, ...result };
	}

	stats(): ExperienceReadStats { return { ...this.counters }; }

	private requireBinding(): ExperienceLaunchBinding {
		if (!this.binding) throw new Error("experience_unavailable");
		return this.binding;
	}

	private store(binding: ExperienceLaunchBinding) {
		return createExperienceStore({
			root: binding.root,
			rootId: binding.rootId,
			authorizeFolder: (folder, project, operation) => operation === "read" && isJournalFolder(folder) && project === binding.project,
			authorizeLegacyFolder: (folder, project) => binding.allowLegacy && folder === binding.folder && project === binding.project,
			authorizeAcceptance: () => false,
			resolveAcceptedEvidence: () => null,
		});
	}
}
