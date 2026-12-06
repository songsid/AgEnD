/**
 * S-329: what a web Go back came to after the restart — its updater records which attempt, the journal says how (went
 * back, rolled back, or the fallback); needs a person has no line (the start refusal names the command); a refusal before the
 * restore never says "try the update again".
 */
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { forgetGoBackResult, goBackResultOf, keepGoBackResult, readGoBackResultRecord, GO_BACK_RESULT_FILE } from "../src/update-goback-outcome.js";
import { attemptDir, finish, fleetStartGate, openAttempt, readCurrent } from "../src/update-journal.js";
import { beginUpdateProgress, clearUpdateMarker, createWriterBoundMarker, markUpdateInProgress } from "../src/update-marker.js";
import { classify, rollbackEligible, WRITER_INVENTORY } from "../src/update-snapshot-scope.js";
import { joinSentences, updateLogPath, watchUpdateLaunch } from "../src/update-launch.js";
import { setLocale } from "../src/locale.js";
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
const WEB = "20261202T100005Z-1a2b3c4d";
const RECORD = { startedAt: STARTED, goBackOf: OF, attemptId: WEB, version: "2.5.0" };

describe("S-329: the outcome of exactly the recorded attempt", () => {
  it("committed is went back (the version it returned to and the one it left); rolled back and abandoned are rolled back", () => {
    for (const [stage, outcome] of [["committed", "went-back"], ["rolled-back", "rolled-back"], ["abandoned", "rolled-back"]] as const) {
      const h = home();
      goBackAttempt(h, WEB, "2026-12-02T10:00:05Z", stage);
      expect(goBackResultOf(h, RECORD), stage).toEqual({ startedAt: STARTED, outcome, version: "2.5.0", installed: "2.5.1" });
    }
  });

  it("not opened yet, still open, or needing a person: no line; there but unreadable, or another update's: the fallback", () => {
    expect(goBackResultOf(home(), RECORD)).toBeNull();
    const open = home(); goBackAttempt(open, WEB, "2026-12-02T10:00:05Z", "installing");
    expect(goBackResultOf(open, RECORD)).toBeNull();
    const manual = home(); goBackAttempt(manual, WEB, "2026-12-02T10:00:05Z", "manual-recovery");
    expect(goBackResultOf(manual, RECORD)).toBeNull();
    const torn = home(); mkdirSync(attemptDir(torn, WEB), { recursive: true }); writeFileSync(join(attemptDir(torn, WEB), "attempt.json"), "{not json");
    expect(goBackResultOf(torn, RECORD)).toEqual({ startedAt: STARTED, outcome: "unknown", version: "2.5.0", installed: null });
    const other = home(); goBackAttempt(other, WEB, "2026-12-02T10:00:05Z", "committed", { goBackOf: "20261130T100000Z-ffffffff" });
    expect(goBackResultOf(other, RECORD)?.outcome).toBe("unknown");
  });

  it("Prism #4897 P2-1: two Go backs of the same update, only the first the web's: the page reads the first, whatever came after", () => {
    const h = home();
    goBackAttempt(h, WEB, "2026-12-02T10:00:05Z", "rolled-back");                               // the web's: rolled back
    goBackAttempt(h, "20261202T101500Z-0000aaaa", "2026-12-02T10:15:00Z", "committed");          // then a terminal retry went back
    expect(goBackResultOf(h, RECORD)).toEqual({ startedAt: STARTED, outcome: "rolled-back", version: "2.5.0", installed: "2.5.1" });
  });
});

describe("S-329: the record the updater keeps", () => {
  it("round-trips, 0600; malformed, oversized or not a regular file is nothing; a new update or Go back forgets it", () => {
    const h = home();
    expect(readGoBackResultRecord(h)).toBeNull();
    expect(keepGoBackResult(h, RECORD)).toBe(true);
    expect(readGoBackResultRecord(h)).toEqual(RECORD);
    if (process.platform !== "win32") expect((statSync(join(h, GO_BACK_RESULT_FILE)).mode & 0o777)).toBe(0o600);
    for (const bad of [{ goBackOf: "../x" }, { attemptId: "x" }, { version: "2.5.0 <b>" }, { version: "9".repeat(65) }, { startedAt: 0 }]) expect(keepGoBackResult(h, { ...RECORD, ...bad } as never), JSON.stringify(bad)).toBe(false);
    writeFileSync(join(h, GO_BACK_RESULT_FILE), JSON.stringify({ ...RECORD, startedAt: "soon" }));
    expect(readGoBackResultRecord(h)).toBeNull();
    writeFileSync(join(h, GO_BACK_RESULT_FILE), JSON.stringify({ ...RECORD, pad: "x".repeat(5000) }));
    expect(readGoBackResultRecord(h)).toBeNull();                                                  // over 4 KiB
    if (process.platform !== "win32") {
      rmSync(join(h, GO_BACK_RESULT_FILE)); writeFileSync(join(h, "elsewhere.json"), JSON.stringify(RECORD));
      symlinkSync(join(h, "elsewhere.json"), join(h, GO_BACK_RESULT_FILE));
      expect(readGoBackResultRecord(h)).toBeNull();                                                // a link is never followed
      rmSync(join(h, GO_BACK_RESULT_FILE));
    }
    keepGoBackResult(h, RECORD);
    beginUpdateProgress(h, webUpdateTarget(STARTED + 1), STARTED + 1);                              // the fleet starts a new one
    expect(existsSync(join(h, GO_BACK_RESULT_FILE))).toBe(false);
    clearUpdateMarker(h); keepGoBackResult(h, RECORD);
    markUpdateInProgress(h, STARTED + 2);                                                          // a terminal `agend update`
    expect(existsSync(join(h, GO_BACK_RESULT_FILE))).toBe(false);
    clearUpdateMarker(h); keepGoBackResult(h, RECORD);
    expect(createWriterBoundMarker(h, STARTED + 3, process.pid)).toBe("created");                   // a terminal transaction's own record
    expect(existsSync(join(h, GO_BACK_RESULT_FILE))).toBe(false);
    clearUpdateMarker(h); keepGoBackResult(h, RECORD);
    clearUpdateMarker(h);                                                                          // a boot settling the receipt keeps it
    expect(readGoBackResultRecord(h)).toEqual(RECORD);
    forgetGoBackResult(h); forgetGoBackResult(h);                                                  // absent is fine
  });

  it("is journal state outside the snapshot, and its writer is in the inventory", () => {
    expect(classify(GO_BACK_RESULT_FILE)).toMatchObject({ included: false, kind: "journal" });
    expect(WRITER_INVENTORY.some(w => w.path === GO_BACK_RESULT_FILE && w.phase === "pre-commit")).toBe(true);
    expect(rollbackEligible()).toEqual({ ok: true });
  });

  it("the updater writes it for a web Go back, under the locks before the attempt opens, and a terminal one forgets it (source pin)", () => {
    const src = readFileSync(join(process.cwd(), "src", "update-phase2.ts"), "utf8");
    const fn = src.slice(src.indexOf("export function runGoBackUpdate("), src.indexOf("/** What `agend update --go-back` prints"));
    const claim = fn.indexOf("x.claimProgress?.()"), keep = fn.indexOf("keepGoBackResult(i.home, { startedAt: i.webReceipt, goBackOf: i.committedId, attemptId: id, version: entry.from })"),
      forget = fn.indexOf("else forgetGoBackResult(i.home);"), run = fn.indexOf("runGoBack(i.home, i.committedId");
    expect([claim > 0, keep > claim, forget > keep, run > forget]).toEqual([true, true, true, true]);
    const cli = readFileSync(join(process.cwd(), "src", "cli.ts"), "utf8");
    expect(cli).toMatch(/\.\.\.\(launch \? \{ webReceipt: launch\.receipt \} : \{\}\)/);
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
    expect(message).toContain("Cause: ✗ Not gone back to v2.5.0: the update's Go back window has ended — nothing was changed.");
    expect(message).not.toContain("..");                                                         // the updater's own period, once
    expect(message).not.toMatch(/try the update again|\/update could not complete/);
    // An update's failure is unchanged.
    let upd = "";
    const other = new EventEmitter();
    watchUpdateLaunch(other as never, m => { upd = m; }, logPath, 0);
    other.emit("exit", 1, null);
    expect(upd).toContain("try the update again");
    expect(upd).toContain("/update could not complete (updater exited 1).");
  });

  it("zh joins its sentences with no space after full-width punctuation, and names the log 完整紀錄 and the updater 更新程式", () => {
    const h = home(), logPath = updateLogPath(h);
    writeFileSync(logPath, "--- Go back ---\n  ✗ Not gone back to v2.5.0: the update's Go back window has ended — nothing was changed.\n");
    setLocale("zh-TW");
    try {
      const child = new EventEmitter();
      let message = "";
      watchUpdateLaunch(child as never, m => { message = m; }, logPath, 0, undefined, true);
      child.emit("exit", 1, null);
      expect(message).toBe(`退回沒有開始，沒有任何變更。完整紀錄：${logPath}。退回遭到拒絕（更新程式結束，結束碼 1）。原因：✗ Not gone back to v2.5.0: the update's Go back window has ended — nothing was changed。`);
    } finally { setLocale("en"); }
    expect(joinSentences("A.", "B")).toBe("A. B");
    expect(joinSentences("甲。", "乙")).toBe("甲。乙");
    expect(joinSentences("原因：", "✗")).toBe("原因：✗");
    expect(joinSentences("", "B")).toBe("B");
  });

  it("the fleet's early refusals of a Go back use the same words (source pin)", () => {
    const src = readFileSync(join(process.cwd(), "src", "fleet-manager.ts"), "utf8");
    const fn = src.slice(src.indexOf("private async launchInstalledUpdate("), src.indexOf("private async announceHubRestart("));
    expect(fn.match(/fail\(joinSentences\(t\(goBack \? "update\.failure\.goBackShell" : "update\.failure\.shell"\), /g)?.length).toBe(2);
    expect(fn).toMatch(/installed\.agend, !!goBack\);/);
  });
});
