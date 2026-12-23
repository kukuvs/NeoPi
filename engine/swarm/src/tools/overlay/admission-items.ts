import { LOCAL_EXECUTION_LIMITS, LOCAL_MODEL_LIMITS, type SharedAdmissionSnapshot } from "../../runtime/local-admission.ts";
import type { OverlayItem } from "./render-types.ts";

export function buildSharedAdmissionItem(snapshot: SharedAdmissionSnapshot): OverlayItem {
	const modelFields = Object.entries(snapshot.models)
		.sort(([left], [right]) => left.localeCompare(right))
		.map(([model, count]) => ({ label: model, value: `${count}/${LOCAL_MODEL_LIMITS[model] ?? "?"}` }));
	const leaseFields = snapshot.leases.map((lease, index) => ({
		label: `Record ${index + 1}`,
		value: [
			lease.model,
			lease.mode,
			lease.owner,
			lease.directWriter ? "direct writer" : "non-direct writer",
			`created ${lease.createdAt}`,
			"process state not verified",
		].join(" · "),
	}));
	return {
		id: "shared-admission",
		icon: "◆",
		iconColor: "warning",
		name: "Shared admissions",
		status: snapshot.total >= LOCAL_EXECUTION_LIMITS.total ? "full" : "observed",
		statusColor: snapshot.total >= LOCAL_EXECUTION_LIMITS.total ? "warning" : "dim",
		stats: [`${snapshot.total}/${LOCAL_EXECUTION_LIMITS.total} total`, `${snapshot.async}/${LOCAL_EXECUTION_LIMITS.async} async`, `${snapshot.sync}/${LOCAL_EXECUTION_LIMITS.sync} sync`],
		activity: "Best-effort read-only observation of shared admission records; separate from process-local running tasks. Process state is not verified.",
		detailSections: [
			{
				title: "Observation",
				fields: [
					{ label: "Observed at", value: snapshot.observedAt },
					{ label: "Consistency", value: "best-effort; membership checked before and after reading, not atomic" },
				],
			},
			{
				title: "Capacity",
				fields: [
					{ label: "Total", value: `${snapshot.total}/${LOCAL_EXECUTION_LIMITS.total}` },
					{ label: "Async", value: `${snapshot.async}/${LOCAL_EXECUTION_LIMITS.async}` },
					{ label: "Sync", value: `${snapshot.sync}/${LOCAL_EXECUTION_LIMITS.sync}` },
				],
			},
			{ title: "Models", fields: modelFields.length ? modelFields : [{ label: "Observed", value: "none" }] },
			{
				title: "Retained records",
				fields: leaseFields.length
					? leaseFields
					: [{ label: "Observed", value: "none; no process-liveness inference was made" }],
			},
		],
		canKill: false,
		canResume: false,
	};
}

export function buildSharedAdmissionUnavailableItem(): OverlayItem {
	return {
		id: "shared-admission",
		icon: "!",
		iconColor: "warning",
		name: "Shared admissions",
		status: "unavailable",
		statusColor: "warning",
		stats: [],
		activity: "Could not read the shared admission registry. Capacity remains fail-closed; no records were changed.",
		detailSections: [
			{
				title: "Status",
				fields: [
					{
						label: "Registry",
						value: "unavailable; retry the view after any concurrent registry operation settles",
					},
				],
			},
		],
		canKill: false,
		canResume: false,
	};
}
