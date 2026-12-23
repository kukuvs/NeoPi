/** Worker prompts travel as text; @file CLI arguments expose host-local paths. */
export function buildWorkerTaskPrompt(task: string): string {
	// Positionals starting with -- or @ change CLI parsing. Never interpret a
	// task as flags or as a reference to a local file.
	if (task.length > 16000) throw new Error("Use background mode for large worker prompts.");
	return /^\s*[-@/]/u.test(task) ? "Task:\n" + task : task;
}
