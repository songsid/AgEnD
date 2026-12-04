import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { CacheService } from "../src/cache-service.js";

it("services queued callbacks while applying a multi-instance catch-up and saves each complete cursor", async () => {
  const root = mkdtempSync(join(tmpdir(), "cache-catchup-"));
  const now = Date.now();
  const instances = Array.from({ length: 50 }, (_, index) => {
    const name = `agent-${index}`;
    return { name, backend: "opencode", workingDirectory: join(root, name), ledgerPath: join(root, name, "ledger.json") };
  });
  const turn = { t: now, model: "test", prompt: 1, uncached: 1, read: 0, write: 0, write5m: 0, write1h: 0, output: 2 };
  const turns = [turn];
  let consumed = 0, seenAtCallback = -1;
  const service = new CacheService({
    instances: () => instances, claudeProjectsDir: () => root, claudeKey: x => x,
    codexSessionsDir: () => root, listRollouts: () => [], metaPath: join(root, "meta"),
    now: () => now, zone: () => "UTC", opencodeDbPath: () => join(root, "unused"),
    opencodeScan: async () => ({ instances: instances.map(({ name }) => ({
      name, failed: false, turns,
      cursor: { after: now, get ids() {
        consumed++;
        if (consumed === 1) setImmediate(() => { seenAtCallback = consumed; });
        return ["complete"];
      } },
    })) }),
  });
  try {
    await service.kick();
    for (const inst of instances) {
      const ledger = JSON.parse(readFileSync(inst.ledgerPath, "utf8"));
      expect(ledger.files["opencode:db"].ids).toEqual(["complete"]);
    }
    expect(seenAtCallback).toBeGreaterThan(0);
    expect(seenAtCallback).toBeLessThan(instances.length);
  } finally {
    await service.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
