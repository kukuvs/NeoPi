export function hasAssignedWork(task, graph) {
  if (task?.state === "FAILED" || task?.state === "BLOCKED") return true;
  if (task?.swarm && !task.swarm.hold) return true;
  if ((task?.attempts || []).some(attempt => !attempt.withdrawn &&
      (attempt.binding || attempt.owner || attempt.role))) return true;
  return (graph?.dispatches || []).some(dispatch =>
    (dispatch.slots || []).some(slot => slot.task === task?.id || slot.taskId === task?.id));
}

export function visibleTaskRows(rows, graph) {
  const result = [], seen = new Set();
  const walk = list => list.forEach(row => {
    if (row.task && (row.task.id !== graph?.root || hasAssignedWork(row.task, graph)) && !seen.has(row.task.id)) {
      seen.add(row.task.id);
      result.push(row);
    }
    walk(row.children || []);
  });
  walk(rows || []);
  return result;
}

export function prioritizeActiveTasks(tasks, graph) {
  const order = new Map((graph?.tasks || []).map((task, index) => [task.id, index]));
  return [...tasks].sort((a, b) => Number(b.status === "active") - Number(a.status === "active") ||
    (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity));
}

export function queueActivity(state) {
  const values = {};
  for (const line of state?.swarm || []) {
    for (const match of line.matchAll(/\b(Active|Held|Unsettled)\s+(\d+)\b/g)) values[match[1]] = Number(match[2]);
  }
  const active = (values.Active || 0) > 0 || (values.Unsettled || 0) > 0;
  const held = (values.Held || 0) > 0;
  const failed = (state?.tasks || []).some(task => task.status === "failed" || task.status === "blocked");
  return { active, held, failed, pending: active || held || failed };
}
