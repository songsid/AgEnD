// S-252 step 2 (systemd rig): a CLI `agend update` (no chat or web receipt) writes update-in-progress.json with no
// progress block. A Phase 2 attempt abandoned before the fleet stopped (the barrier found it busy) left the dead
// updater's marker — `{"startedAt":…,"pid":1079}` — and no fleet restarted to clear it. For its 15 minutes every later
// update's readiness check (P8) said "update-running" (the class `stop`, so today's updater), and the fleet refused chat
// and Hub updates. The transaction's own marker is an update only while its writer runs (Prism #4869: judged on read,
// nothing deleted; today's updater's marker can outlive its writer — a pending restart — and keeps today's rule).
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { beginUpdateProgress, isUpdateInProgress, markUpdateInProgress } from "../src/update-marker.js";
import { checkQuiet, type HostDeps } from "../src/update-readiness-host.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const home = () => { const d = mkdtempSync(join(tmpdir(), "marker-writer-")); dirs.push(d); return d; };
const marker = (d: string) => join(d, "update-in-progress.json");
/** A pid no process can have (#4858): process.kill answers ESRCH — the writer is gone. */
const GONE = 4_200_035;

describe("S-252: a CLI update's marker counts only while its writer runs", () => {
  it("the rig's marker — the transaction's, no receipt, its updater gone — is no update in progress", () => {
    const d = home();
    markUpdateInProgress(d, Date.now(), GONE, { writerBound: true });
    expect(isUpdateInProgress(d)).toBe(false);
  });

  it("control: the same marker while its writer runs (this process) is an update in progress", () => {
    const d = home();
    markUpdateInProgress(d, Date.now(), process.pid, { writerBound: true });
    expect(isUpdateInProgress(d)).toBe(true);
  });

  it("a writer that can't be proven gone (EPERM, a recycled pid: alive as far as anyone can tell) still counts", () => {
    const d = home();
    markUpdateInProgress(d, Date.now(), GONE, { writerBound: true });
    expect(isUpdateInProgress(d, Date.now(), () => true)).toBe(true);
  });

  it("a receipt's marker (chat or web) is unchanged: it counts whatever its last writer (the fleet and the installer carry it)", () => {
    const d = home();
    beginUpdateProgress(d, { adapterId: "telegram", chatId: "1", messageId: "m1" });
    writeFileSync(marker(d), JSON.stringify({ startedAt: Date.now(), pid: GONE, writerBound: true,
      progress: { operation: "update", stage: "downloading", target: { adapterId: "telegram", chatId: "1", messageId: "m1" } } }));
    expect(isUpdateInProgress(d)).toBe(true);
  });

  it("the 15-minute bound still applies to a live writer's marker", () => {
    const d = home();
    markUpdateInProgress(d, Date.now() - 16 * 60_000, process.pid, { writerBound: true });
    expect(isUpdateInProgress(d)).toBe(false);
  });

  it("P8 (the readiness check the fleet answers for selection): the rig's marker no longer reads as update-running", async () => {
    const d = home();
    markUpdateInProgress(d, Date.now(), GONE, { writerBound: true });
    const deps = { env: {}, exists: async () => false, lockHolder: () => ({ state: "free" }), journalState: () => "none",
      updateInProgress: (h: string) => isUpdateInProgress(h), pid: process.pid } as unknown as HostDeps;
    expect(await checkQuiet(deps, d, null, false)).toEqual({ id: "P8", ok: true });
    markUpdateInProgress(d);
    expect(await checkQuiet(deps, d, null, false)).toMatchObject({ id: "P8", ok: false, code: "update-running" });
  });

  it("Prism control: today's updater's marker (no tag) outlives its writer — a restart job still pending after exit 75 — and still counts", () => {
    const d = home();
    markUpdateInProgress(d, Date.now(), GONE);
    expect(isUpdateInProgress(d)).toBe(true);
  });

  it("a transaction that couldn't run falls back to today's updater: its marker write drops the tag", () => {
    const d = home();
    markUpdateInProgress(d, Date.now(), process.pid, { writerBound: true });
    markUpdateInProgress(d, Date.now(), GONE);
    expect(JSON.parse(readFileSync(marker(d), "utf8"))).not.toHaveProperty("writerBound");
    expect(isUpdateInProgress(d)).toBe(true);
  });

  it("cli.ts: only the transaction writes the tagged marker — Phase 2's update and its Go back (S-327); today's updater's writes don't", () => {
    const cli = readFileSync(new URL("../src/cli.ts", import.meta.url), "utf8");
    const at = cli.indexOf("── M-3770 2.5: the update transaction (Phase 2)"), end = cli.indexOf("── #2264: the target release installs itself ──");
    const goBack = cli.indexOf("async function goBackFromCli("), goBackEnd = cli.indexOf("\n}\n", goBack);
    const tagged = [...cli.matchAll(/markUpdateInProgress\(DATA_DIR, Date\.now\(\), process\.pid, \{ writerBound: true \}\)/g)].map(m => m.index!);
    expect(tagged).toHaveLength(2);
    expect(tagged.filter(t => t > at && t < end)).toHaveLength(1);
    expect(tagged.filter(t => t > goBack && t < goBackEnd)).toHaveLength(1);
    expect(cli.slice(at, end)).toMatch(/markUpdateInProgress\(DATA_DIR, Date\.now\(\), process\.pid, \{ writerBound: true \}\);[^\n]*\n\s*const r = runTransactionUpdate\(/);
    expect(cli.slice(goBack, goBackEnd)).toMatch(/markUpdateInProgress\(DATA_DIR, Date\.now\(\), process\.pid, \{ writerBound: true \}\);\n\s*const r = runGoBackUpdate\(/);
    expect(cli.match(/writerBound/g)).toHaveLength(2);
  });
});
