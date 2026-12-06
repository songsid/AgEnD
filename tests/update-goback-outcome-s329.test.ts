/**
 * S-329: what a web Go back came to after the restart — the boot keeps which attempt, the journal says how (went back,
 * rolled back, or no outcome); needs a person has no line (the start refusal names the command); a refusal before the
 * restore never says "try the update again".
 */
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { forgetGoBackResult, goBackResultOf, keepGoBackResult, readGoBackResultRecord, GO_BACK_RESULT_FILE } from "../src/update-goback-outcome.js";
import { attemptDir, finish, fleetStartGate, openAttempt, readCurrent } from "../src/update-journal.js";
import { beginUpdateProgress, clearUpdateMarker, markUpdateInProgress } from "../src/update-marker.js";
import { classify, WRITER_INVENTORY } from "../src/update-snapshot-scope.js";
import { updateLogPath, watchUpdateLaunch } from "../src/update-launch.js";
import { webUpdateTarget } from "../src/web-update.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const home = () => { const d = mkdtempSync(join(tmpdir(), "agend-s329-")); dirs.push(d); return d; };

const OF = "20261201T100000Z-0a0b0c0d", STARTED = Date.parse("2026-12-02T10:00:00Z");
const art = (version: string) => ({ name: "@songsid/agend", version, integrity: null });
/** A go-back attempt's record as the journal writes it, ended with `stage` (or still open). */
function goBackAttempt(h: string, id: string, createdAt: string, stage: "committed" | "rolled-back" | "abandoned" | "manual-recovery" | "installing", over: Record<string, unknown> = {}) {
  mkdirSync(attemptDir(h, id), { recursive: true });
  const terminal = stage !== "installing";
  writeFileSync(join(attemptDir(h, id), "attempt.json"), JSON.stringify({ schema: 1, id, kind: "go-back", createdAt, goBackOf: OF,
    updater: { pid: 4242, start: { processStart: "1" } }, from: art("2.5.1"), to: art("2.5.0"), stage,
    history: [{ stage: "opened", at: createdAt }, { stage, at: createdAt }], ...(terminal ? { outcome: { kind: stage, at: createdAt } } : {}), ...over }));
}
const RECORD = { startedAt: STARTED, goBackOf: OF, version: "2.5.0" };

describe("S-329: the outcome, from the journal", () => {
  it("committed is went back (the version it returned to and the one it left); rolled back and abandoned are rolled back", () => {
    for (const [stage, outcome] of [["committed", "went-back"], ["rolled-back", "rolled-back"], ["abandoned", "rolled-back"]] as const) {
      const h = home();
      goBackAttempt(h, "20261202T100005Z-1a2b3c4d", "2026-12-02T10:00:05Z", stage);
      expect(goBackResultOf(h, RECORD), stage).toEqual({ startedAt: STARTED, outcome, version: "2.5.0", installed: "2.5.1" });
    }
  });

  it("needs a person and a still-open attempt have no line; no attempt of this receipt is the fallback", () => {
    const manual = home(); goBackAttempt(manual, "20261202T100005Z-1a2b3c4d", "2026-12-02T10:00:05Z", "manual-recovery");
    expect(goBackResultOf(manual, RECORD)).toBeNull();
    const open = home(); goBackAttempt(open, "20261202T100005Z-1a2b3c4d", "2026-12-02T10:00:05Z", "installing");
    expect(goBackResultOf(open, RECORD)).toBeNull();
    const none = home();
    expect(goBackResultOf(none, RECORD)).toEqual({ startedAt: STARTED, outcome: "unknown", version: "2.5.0", installed: null });
  });

  it("only this receipt's attempt: an earlier Go back of the same update, another update's, and an unreadable record don't count", () => {
    const h = home();
    goBackAttempt(h, "20261202T095900Z-00000001", "2026-12-02T09:59:00Z", "committed");                          // before this receipt
    goBackAttempt(h, "20261202T100003Z-00000002", "2026-12-02T10:00:03Z", "committed", { goBackOf: "20261130T100000Z-ffffffff" });
    mkdirSync(attemptDir(h, "20261202T100004Z-00000003"), { recursive: true });
    writeFileSync(join(attemptDir(h, "20261202T100004Z-00000003"), "attempt.json"), "{not json");
    expect(goBackResultOf(h, RECORD)?.outcome).toBe("unknown");
    goBackAttempt(h, "20261202T100006Z-00000004", "2026-12-02T10:00:06Z", "rolled-back");
    goBackAttempt(h, "20261202T100009Z-00000005", "2026-12-02T10:00:09Z", "committed");                          // the newest wins
    expect(goBackResultOf(h, RECORD)?.outcome).toBe("went-back");
  });
});

describe("S-329: the record the boot keeps", () => {
  it("round-trips, 0600; malformed is nothing; a new update or Go back forgets it", () => {
    const h = home();
    expect(readGoBackResultRecord(h)).toBeNull();
    expect(keepGoBackResult(h, RECORD)).toBe(true);
    expect(readGoBackResultRecord(h)).toEqual(RECORD);
    expect(readFileSync(join(h, GO_BACK_RESULT_FILE)).length).toBeGreaterThan(0);
    if (process.platform !== "win32") expect((statSync(join(h, GO_BACK_RESULT_FILE)).mode & 0o777)).toBe(0o600);
    expect(keepGoBackResult(h, { ...RECORD, goBackOf: "../x" })).toBe(false);
    writeFileSync(join(h, GO_BACK_RESULT_FILE), JSON.stringify({ ...RECORD, startedAt: "soon" }));
    expect(readGoBackResultRecord(h)).toBeNull();
    keepGoBackResult(h, RECORD);
    beginUpdateProgress(h, webUpdateTarget(STARTED + 1), STARTED + 1);
    expect(existsSync(join(h, GO_BACK_RESULT_FILE))).toBe(false);
    clearUpdateMarker(h); keepGoBackResult(h, RECORD);
    markUpdateInProgress(h, STARTED + 2);                                        // a terminal `agend update` of its own
    expect(existsSync(join(h, GO_BACK_RESULT_FILE))).toBe(false);
    forgetGoBackResult(h);                                                       // absent is fine
  });

  it("is journal state outside the snapshot, and its writer is in the inventory", () => {
    expect(classify(GO_BACK_RESULT_FILE)).toMatchObject({ included: false, kind: "journal" });
    expect(WRITER_INVENTORY.some(w => w.path === GO_BACK_RESULT_FILE && w.phase === "post-commit")).toBe(true);
  });
});

describe("S-329: needs a person is the start refusal's", () => {
  it("a Go back in manual-recovery refuses every fleet start, naming agend update --resolve", () => {
    const h = home();
    const opened = openAttempt(h, { id: "20261202T100005Z-1a2b3c4d", kind: "go-back", goBackOf: OF, updater: { pid: 4242, start: { processStart: "1" } }, from: art("2.5.1"), to: art("2.5.0") });
    expect(opened.ok).toBe(true);
    if (opened.ok) finish(h, opened.attempt, { kind: "manual-recovery", reason: "the rollback needs a person" });
    expect(readCurrent(h).state).toBe("manual");
    const liveness = { processStart: () => null, startTicks: () => null, bootId: () => null, exists: () => false } as never;
    const gate = fleetStartGate(h, null, liveness);
    expect(gate.ok).toBe(false);
    expect(!gate.ok && gate.reason).toMatch(/needs manual recovery\. Run `agend update --resolve`\./);
  });
});

describe("S-329: a Go back refused before the restore", () => {
  it("never says try the update again: it did not start, nothing was changed, it was refused", () => {
    const h = home(), logPath = updateLogPath(h);
    writeFileSync(logPath, "--- Go back ---\n  ✗ Not gone back to v2.5.0: the update's Go back window has ended — nothing was changed.\n");
    const child = new EventEmitter();
    let message = "";
    watchUpdateLaunch(child as never, m => { message = m; }, logPath, 0, undefined, true);
    child.emit("exit", 1, null);
    expect(message.startsWith("Go back did not start. Nothing was changed. Full log: ")).toBe(true);
    expect(message).toContain("Go back was refused (updater exited 1).");
    expect(message).toMatch(/Cause: +✗ Not gone back to v2\.5\.0/);
    expect(message).not.toMatch(/try the update again|\/update could not complete/);
    // An update's failure is unchanged.
    let upd = "";
    const other = new EventEmitter();
    watchUpdateLaunch(other as never, m => { upd = m; }, logPath, 0);
    other.emit("exit", 1, null);
    expect(upd).toContain("try the update again");
    expect(upd).toContain("/update could not complete (updater exited 1).");
  });

  it("the fleet's early refusals of a Go back use the same words (source pin)", () => {
    const src = readFileSync(join(process.cwd(), "src", "fleet-manager.ts"), "utf8");
    const fn = src.slice(src.indexOf("private async launchInstalledUpdate("), src.indexOf("private async announceHubRestart("));
    expect(fn.match(/t\(goBack \? "update\.failure\.goBackShell" : "update\.failure\.shell"\)/g)?.length).toBe(2);
    expect(fn).toMatch(/installed\.agend, !!goBack\);/);
  });
});
