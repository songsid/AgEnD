import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { expect, it } from "vitest";
import { atomicWriteFileSync } from "../src/atomic-write.js";
import { closeSyncWorkBursts, resetSyncWorkAttributionForTests, slowSyncWorkSince } from "../src/sync-work-attribution.js";

it("labels a slow remaining synchronous write without recording a private directory or payload", () => {
  const root = mkdtempSync(join(tmpdir(), "agend-private-attribution-"));
  resetSyncWorkAttributionForTests(); const start = performance.now();
  try {
    atomicWriteFileSync(join(root, "floor.json"), "private payload", { fsync: () => {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30);
    } });
    closeSyncWorkBursts();
    const records = slowSyncWorkSince(start - 1, performance.now());
    expect(records).toHaveLength(1); expect(records[0].caller).toBe("atomicWrite.floor.json");
    expect(records[0].durationMs).toBeGreaterThanOrEqual(50);
    expect(JSON.stringify(records)).not.toContain(root); expect(JSON.stringify(records)).not.toContain("private payload");
  } finally { resetSyncWorkAttributionForTests(); rmSync(root, { recursive: true, force: true }); }
});
