import assert from "node:assert/strict";
import test from "node:test";
import { median, processTree, summary } from "./measure.mjs";

const row = (pid, parent, started = String(pid)) => ({ pid, parent, started });
test("the tree holds the shell and everything below it, and nothing else", () => {
  const rows = [row(1, 0), row(10, 1), row(11, 10), row(12, 11), row(20, 1), row(21, 20)];
  assert.deepEqual(processTree(10, rows).map(r => r.pid), [10, 11, 12]);
  assert.deepEqual(processTree(99, rows), []);
});
test("a process whose parent id was reused is not counted", () => {
  // 30 is older than the shell 40 that now has its dead parent's id.
  assert.deepEqual(processTree(40, [row(40, 1, "5"), row(30, 40, "3"), row(41, 40, "6")]).map(r => r.pid), [40, 41]);
});
test("medians and ranges", () => {
  assert.equal(median([3, 1, 2]), 2); assert.equal(median([4, 1, 2, 3]), 2.5); assert.equal(median([]), null);
  assert.deepEqual(summary([5, 1, 3]), { median: 3, min: 1, max: 5, runs: 3 });
});
