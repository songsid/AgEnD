// S-252 step 2 (systemd rig): a CLI `agend update` (no chat or web receipt) writes update-in-progress.json with no
// progress block, so `setUpdateProgressStage(…, "failed")` writes nothing. A Phase 2 attempt abandoned before the fleet
// stops (the barrier found it busy) therefore left the dead updater's marker; no fleet restarted to clear it, and for its
// 15 minutes every later update's readiness check (P8) said "update-running" — the class `stop`, so today's updater.
// An update that ends in this process ends ITS OWN marker (Prism #4869: fenced by a claim, never a successor's, and a
// receipt is never lost).
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { beginUpdateProgress, endUpdateProgress, isUpdateInProgress, markUpdateInProgress, ownUpdateMarker, readUpdateProgress } from "../src/update-marker.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const home = () => { const d = mkdtempSync(join(tmpdir(), "marker-end-")); dirs.push(d); return d; };
const marker = (d: string) => join(d, "update-in-progress.json");
const read = (d: string) => JSON.parse(readFileSync(marker(d), "utf8")) as Record<string, unknown> & { progress?: Record<string, unknown> };
/** Nothing of the claim is left behind beside the marker. */
const leftovers = (d: string) => readdirSync(d).filter(n => n !== "update-in-progress.json");
const TARGET = { adapterId: "telegram", chatId: "1", messageId: "m1" };
/** Another process: one no real process can have (#4858). */
const OTHER = 4_200_033;

describe("S-252: an update that ends in this process leaves no marker a later update takes for a running one", () => {
  it("a CLI update's marker (no receipt), ended failed or complete: removed, and no update is in progress", () => {
    for (const stage of ["failed", "complete"] as const) {
      const d = home();
      markUpdateInProgress(d);
      const own = ownUpdateMarker(d);
      expect(isUpdateInProgress(d)).toBe(true);
      endUpdateProgress(d, own, stage, stage === "failed" ? { error: "the fleet isn't idle" } : { version: "2.5.1" });
      expect(() => readFileSync(marker(d)), stage).toThrow();
      expect(isUpdateInProgress(d), stage).toBe(false);
      expect(leftovers(d), stage).toEqual([]);
    }
  });

  it("a receipt's marker (chat or web) keeps its receipt: the stage is written, not the file removed", () => {
    const d = home();
    expect(beginUpdateProgress(d, TARGET)).toBe(true);
    markUpdateInProgress(d);
    endUpdateProgress(d, ownUpdateMarker(d), "failed", { error: "the fleet isn't idle" });
    expect(readUpdateProgress(d)?.progress).toMatchObject({ stage: "failed", error: "the fleet isn't idle", target: TARGET });
    expect(isUpdateInProgress(d)).toBe(false);
    expect(leftovers(d)).toEqual([]);
  });

  it("a receipt the fleet advanced since (its own pid, the same receipt) is still this attempt's: it gets the stage", () => {
    const d = home();
    beginUpdateProgress(d, TARGET); markUpdateInProgress(d);
    const own = ownUpdateMarker(d);
    writeFileSync(marker(d), JSON.stringify({ ...read(d), pid: OTHER, progress: { ...read(d).progress, stage: "starting" } }));
    endUpdateProgress(d, own, "complete", { version: "2.5.1" });
    expect(read(d).progress).toMatchObject({ stage: "complete", version: "2.5.1" });
  });

  it("a receipt-less marker another process wrote since (it kept the start: another update took over) is left as it is", () => {
    const d = home();
    markUpdateInProgress(d);
    const own = ownUpdateMarker(d);
    writeFileSync(marker(d), JSON.stringify({ ...read(d), pid: OTHER }));
    endUpdateProgress(d, own, "failed", { error: "x" });
    expect(read(d)).toMatchObject({ pid: OTHER });
    expect(leftovers(d)).toEqual([]);
  });

  it("Prism control 1: another update's receipt is neither restaged nor given this pid", () => {
    const d = home();
    markUpdateInProgress(d);
    const own = ownUpdateMarker(d);
    beginUpdateProgress(d, { ...TARGET, messageId: "theirs" }, Date.now() + 1);
    writeFileSync(marker(d), JSON.stringify({ ...read(d), pid: OTHER }));
    const before = readFileSync(marker(d), "utf8");
    endUpdateProgress(d, own, "failed", { error: "x" });
    expect(readFileSync(marker(d), "utf8")).toBe(before);
  });

  it("Prism control 2: a successor written at the claim boundary is never deleted or overwritten (receipt-less and receipt)", () => {
    for (const withReceipt of [false, true]) {
      const d = home();
      if (withReceipt) beginUpdateProgress(d, TARGET);
      markUpdateInProgress(d);
      const own = ownUpdateMarker(d);
      const successor = JSON.stringify({ startedAt: Date.now() + 5, pid: OTHER });
      endUpdateProgress(d, own, "failed", { error: "x" }, { afterClaim: () => writeFileSync(marker(d), successor) });
      expect(readFileSync(marker(d), "utf8"), `receipt=${withReceipt}`).toBe(successor);
      expect(leftovers(d), `receipt=${withReceipt}`).toEqual([]);
    }
  });

  it("Prism control 3: a terminal write that fails keeps the receipt as it was", () => {
    const d = home();
    beginUpdateProgress(d, TARGET); markUpdateInProgress(d);
    const before = readFileSync(marker(d), "utf8");
    endUpdateProgress(d, ownUpdateMarker(d), "failed", { error: "x" }, { write: () => { throw new Error("ENOSPC"); } });
    expect(readFileSync(marker(d), "utf8")).toBe(before);
    expect(leftovers(d)).toEqual([]);
  });

  it("no marker of its own (none written, or another's when it looked): nothing is touched", () => {
    const d = home();
    endUpdateProgress(d, ownUpdateMarker(d), "failed", { error: "x" });
    writeFileSync(marker(d), JSON.stringify({ startedAt: Date.now(), pid: OTHER }));
    expect(ownUpdateMarker(d)).toBeNull();
    endUpdateProgress(d, ownUpdateMarker(d), "failed", { error: "x" });
    expect(read(d)).toMatchObject({ pid: OTHER });
  });

  it("cli.ts: Phase 2 takes its own marker right after writing it, and ends through endUpdateProgress", () => {
    const cli = readFileSync(new URL("../src/cli.ts", import.meta.url), "utf8");
    const block = cli.slice(cli.indexOf("── M-3770 2.5: the update transaction (Phase 2)"), cli.indexOf("── #2264: the target release installs itself ──"));
    expect(block).toMatch(/markUpdateInProgress\(DATA_DIR\);[^\n]*\n\s*const ownMarker = ownUpdateMarker\(DATA_DIR\);/);
    expect(block).toMatch(/endUpdateProgress\(DATA_DIR, ownMarker, words\.exitCode \? "failed" : "complete",/);
    expect(block).not.toMatch(/setUpdateProgressStage\(DATA_DIR, words\.exitCode/);
  });
});
