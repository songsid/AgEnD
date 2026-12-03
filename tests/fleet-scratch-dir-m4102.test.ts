/**
 * M-4102: the ENOTEMPTY teardown flake, pinned without depending on timing.
 * finishStartup() returns while the parked-notice sweep is still writing parked-notices.json (tmp file, then rename)
 * into the fleet's data dir; removeFleetDir() waits for that writer before removing the dir.
 */
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FleetManager } from "../src/fleet-manager.js";
import { removeFleetDir, settleFleetWrites } from "./helpers/fleet-scratch-dir.js";

const leftovers: string[] = [];
afterEach(() => { for (const d of leftovers.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }); });
const tick = () => new Promise(res => setTimeout(res, 50));
function started() {
  const dir = mkdtempSync(join(tmpdir(), "agend-m4102-")); leftovers.push(dir);
  const fm = new FleetManager(dir) as any;
  fm.finishStartup();
  return { dir, fm, atReturn: readdirSync(dir) };
}

describe("M-4102: finishStartup leaves a write in flight; the teardown helper waits for it", () => {
  it("evidence: parked-notices.json is not there when finishStartup returns, and lands afterwards", async () => {
    const { dir, fm, atReturn } = started();
    expect(atReturn).not.toContain("parked-notices.json");
    await fm.parkedNoticesStore.dispose();   // the sweep's own writer, however long it takes under load
    expect(readdirSync(dir)).toContain("parked-notices.json");
  });

  it("settleFleetWrites: the write has landed when it resolves, and nothing more is written afterwards", async () => {
    const { dir, fm } = started();
    await settleFleetWrites(fm);
    const settled = readdirSync(dir).sort();
    expect(settled).toContain("parked-notices.json");
    expect(settled.filter(n => n.endsWith(".tmp"))).toEqual([]);
    await tick();
    expect(readdirSync(dir).sort()).toEqual(settled);
  });

  it("removeFleetDir: the dir is gone and stays gone", async () => {
    const { dir, fm } = started();
    await removeFleetDir(dir, fm);
    expect(fm.parkedNoticesStore.retired(), "the fleet's writer finished before the dir went").toBe(true);
    expect(existsSync(dir)).toBe(false);
    await tick();
    expect(existsSync(dir)).toBe(false);
  });

  it("a fleet-like object whose store was never created, or none at all, is fine", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agend-m4102-")); leftovers.push(dir);
    await removeFleetDir(dir, Object.create(FleetManager.prototype), null);
    expect(existsSync(dir)).toBe(false);
  });
});
