// S-252 step 2 (systemd rig): a CLI `agend update` (no chat or web receipt) writes update-in-progress.json with no
// progress block, so `setUpdateProgressStage(…, "failed")` writes nothing. A Phase 2 attempt abandoned before the fleet
// stops (the barrier found it busy) therefore left the dead updater's marker; no fleet restarted to clear it, and for its
// 15 minutes every later update's readiness check (P8) said "update-running" — the class `stop`, so today's updater.
// An update that ends in this process ends its marker: the receipt's stage, or a receipt-less marker of its own removed.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { beginUpdateProgress, endUpdateProgress, isUpdateInProgress, markUpdateInProgress, readUpdateProgress } from "../src/update-marker.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const home = () => { const d = mkdtempSync(join(tmpdir(), "marker-end-")); dirs.push(d); return d; };
const marker = (d: string) => join(d, "update-in-progress.json");

describe("S-252: an update that ends in this process leaves no marker a later update takes for a running one", () => {
  it("a CLI update's marker (no receipt), ended failed or complete: removed, and no update is in progress", () => {
    for (const stage of ["failed", "complete"] as const) {
      const d = home();
      markUpdateInProgress(d);
      expect(isUpdateInProgress(d)).toBe(true);
      endUpdateProgress(d, stage, stage === "failed" ? { error: "the fleet isn't idle" } : { version: "2.5.1" });
      expect(() => readFileSync(marker(d)), stage).toThrow();
      expect(isUpdateInProgress(d), stage).toBe(false);
    }
  });

  it("a receipt's marker (chat or web) keeps its receipt: the stage is written, not the file removed", () => {
    const d = home();
    expect(beginUpdateProgress(d, { adapterId: "telegram", chatId: "1", messageId: "m1" })).toBe(true);
    markUpdateInProgress(d);
    endUpdateProgress(d, "failed", { error: "the fleet isn't idle" });
    expect(readUpdateProgress(d)?.progress).toMatchObject({ stage: "failed", error: "the fleet isn't idle" });
    expect(isUpdateInProgress(d)).toBe(false);
  });

  it("a receipt-less marker another process wrote since (another update took over) is not this process's to remove", () => {
    const d = home();
    markUpdateInProgress(d);
    writeFileSync(marker(d), JSON.stringify({ startedAt: Date.now(), pid: 4_200_033 }));
    endUpdateProgress(d, "failed", { error: "x" });
    expect(JSON.parse(readFileSync(marker(d), "utf8"))).toMatchObject({ pid: 4_200_033 });
  });

  it("cli.ts: Phase 2's ending goes through endUpdateProgress (a bare setUpdateProgressStage left a CLI update's marker)", () => {
    const cli = readFileSync(new URL("../src/cli.ts", import.meta.url), "utf8");
    const block = cli.slice(cli.indexOf("── M-3770 2.5: the update transaction (Phase 2)"), cli.indexOf("── #2264: the target release installs itself ──"));
    expect(block).toMatch(/endUpdateProgress\(DATA_DIR, words\.exitCode \? "failed" : "complete",/);
    expect(block).not.toMatch(/setUpdateProgressStage\(DATA_DIR, words\.exitCode/);
  });
});
