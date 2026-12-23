import test from "node:test";
import assert from "node:assert/strict";
import { prioritizeActiveTasks, queueActivity, visibleTaskRows } from "../engine/extensions/neopi-ui/task-activity.mjs";

test("retains assigned active root, omits empty objective wrapper, and reports unsettled work", () => {
  const root = { id: "root", attempts: [{ id: "a1", owner: "frontend", role: "frontend-engineer", binding: { dispatch: 1, index: 0 } }] };
  const graph = { root: "root", tasks: [root], dispatches: [{ slots: [{ task: "root" }] }] };
  const rows = [
    { task: root, status: "running", children: [] },
    ...["one", "two", "three"].map(id => ({ task: { id, attempts: [] }, status: "accepted", children: [] })),
  ];
  const visible = visibleTaskRows(rows, graph);
  assert.deepEqual(visible.map(row => row.task.id), ["root", "one", "two", "three"]);
  assert.equal(new Set(visible.map(row => row.task.id)).size, visible.length);
  assert.equal(visible[0].task.attempts.at(-1).role, "frontend-engineer");
  const shown = prioritizeActiveTasks([
    { id: "one", status: "done" }, { id: "two", status: "done" },
    { id: "three", status: "done" }, { id: "root", status: "active", agent: "atlas-frontend" },
  ], graph);
  assert.equal(shown[0].agent, "atlas-frontend");
  assert.deepEqual(visibleTaskRows([{ task: { id: "wrapper", attempts: [] }, children: [] }], { root: "wrapper" }), []);
  assert.deepEqual(visibleTaskRows([{ task: { id: "failed-root", state: "FAILED", attempts: [] }, children: [] }], { root: "failed-root" }).map(row => row.task.id), ["failed-root"]);
  assert.deepEqual(queueActivity({ swarm: ["SWARM OPEN", "Active 1 Held 0 Waiting 0", "Ready 0 Unsettled 1 Width 2"] }),
    { active: true, held: false, failed: false, pending: true });
  assert.deepEqual(queueActivity({ swarm: ["SWARM OPEN", "Active 0 Held 1 Waiting 0", "Ready 0 Unsettled 0 Width 2"] }),
    { active: false, held: true, failed: false, pending: true });
  assert.deepEqual(queueActivity({ tasks: [{ status: "failed" }], swarm: ["SWARM OPEN", "Active 0 Held 1 Waiting 0", "Ready 0 Unsettled 0 Width 2"] }),
    { active: false, held: true, failed: true, pending: true });
});
