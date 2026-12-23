import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { AdmissionRecoveryError, localAdmission } from "../runtime/local-admission.ts";

/** Operator-only, exact-reservation control; inspection is the default. */
export function registerAdmissionRecoveryCommand(pi: ExtensionAPI): void {
	pi.registerCommand("admission-recovery", {
		description: "Inspect or explicitly recover one proven-drained admission reservation",
		handler: async (args, ctx) => {
			const parts = args.trim().split(/\s+/).filter(Boolean);
			try {
				if (parts.length === 2 && parts[0] === "inspect") {
					const result = localAdmission.inspectRecovery(parts[1]);
					ctx.ui.notify(`Reservation ${result.id}: owner ${result.owner}; proof ${result.proof}; recoverable ${result.recoverable}. Fingerprint ${result.fingerprint}. No changes made.`, result.recoverable ? "info" : "warning");
					return;
				}
				if ((parts[0] === "prepare-boot" || parts[0] === "prepare-boot-local-origin") && parts.length >= 3 && parts.length % 2 === 1) {
					const targets = [];
					for (let i = 1; i < parts.length; i += 2) targets.push({ id: parts[i], fingerprint: parts[i + 1] });
					const result = parts[0] === "prepare-boot" ? localAdmission.prepareBootRecovery(targets) : await localAdmission.prepareBootRecoveryWithLocalWitness(targets, ctx);
					ctx.ui.notify(`Boot intent ${result.intentId}; fingerprint ${result.fingerprint}. No reservations removed and no reboot initiated.`, "info");
					return;
				}
				if (parts.length === 3 && parts[0] === "recover-boot") {
					localAdmission.recoverAfterBoot(parts[1], parts[2]);
					ctx.ui.notify(`Boot intent ${parts[1]} completed after uptime-reset validation.`, "info");
					return;
				}
				if (parts.length === 3 && parts[0] === "recover") {
					localAdmission.recoverExact(parts[1], parts[2]);
					ctx.ui.notify(`Reservation ${parts[1]} released after locked identity and drain-proof revalidation.`, "info");
					return;
				}
				ctx.ui.notify("Usage: /admission-recovery inspect <uuid> | recover <uuid> <fingerprint> | prepare-boot <uuid> <fingerprint> [<uuid> <fingerprint> ...] | prepare-boot-local-origin <uuid> <fingerprint> [<uuid> <fingerprint> ...] | recover-boot <intent-uuid> <fingerprint>. Recovery removes only validated records.", "warning");
			} catch (error) {
				const id = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(parts[1] ?? "") ? ` ${parts[1]}` : "";
				const diagnostic = error instanceof AdmissionRecoveryError && error.code ?
					` [${error.code}${error.osCode ? `; OS ${error.osCode}` : ""}; registry ${error.registryPath?.slice(0, 512) ?? "unknown"}]` : "";
				ctx.ui.notify(`Admission recovery${id} refused: ${error instanceof AdmissionRecoveryError ? error.message : "operation unavailable."}${diagnostic}`, "error");
			}
		},
	});
}
