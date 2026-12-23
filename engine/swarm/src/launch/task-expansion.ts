export interface SubagentTaskExpansionOptions {
	enabled: boolean;
	cwd: string;
}

export async function expandSubagentTask(task: string, options: SubagentTaskExpansionOptions): Promise<string> {
	if (!options.enabled || (!task.includes("!`") && !task.includes("```!"))) return task;
	throw new Error("Local policy disables parent-side task shell expansion; delegate shell work explicitly");
}
