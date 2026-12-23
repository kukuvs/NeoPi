import { isSubagentChildEnvironment } from "./orchestrator-policy.ts";

export function assertTopLevelDispatch(environment: Readonly<Record<string, string | undefined>> = process.env): void {
	if (isSubagentChildEnvironment(environment)) {
		throw new Error("Local policy forbids nested subagent launches and resumes.");
	}
}

export function assertManualDispatch(verifier: boolean | undefined): void {
	if (verifier) throw new Error("Local policy disables verifier fan-out: automatic Git staging is not authorized.");
}
