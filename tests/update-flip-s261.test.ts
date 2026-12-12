// S-261 (design update-wiring-m3770.md §8.8, leader 12-12): the flip. This release declares `agend.updateTx` 1, the switch
// is on unless AGEND_UPDATE_TX=0, --resolve and --recover are shown, and gate (b) reads S-230's real installation state on
// both sides: selection keeps today's updater and the fleet refuses its barrier while request-context is On (active or
// draining) or unreadable.
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DeliveryOutbox } from "../src/delivery-outbox.js";
import { FleetManager } from "../src/fleet-manager.js";
import { selectUpdatePhase, unresolvedAttemptRefusal, updateTxOf, type PhaseInputs } from "../src/update-phase.js";
import { updateRequestContextMode } from "../src/update-request-context.js";

const cleanup: Array<() => void> = [];
afterEach(() => { for (const fn of cleanup.splice(0).reverse()) fn(); });
const scratch = () => { const home = mkdtempSync(join(tmpdir(), "flip-s261-")); cleanup.push(() => rmSync(home, { recursive: true, force: true })); return home; };

/** A home whose delivery-outbox.db holds an activated (On) request-context installation, as S-230's activation writes it. */
function activated(home: string) {
  const box = new DeliveryOutbox(join(home, "delivery-outbox.db"), "fixture-boot", { requestContextDispatchVersion: 1 });
  cleanup.push(() => box.close());
  const owner = { owner: "fleet-fixture", current: () => true }, lease = { current: () => true, release() {} };
  const record = { epoch: "epoch-1", owner: owner.owner, activatedAt: 2000, invalidates: ["20261126T010203Z-0a1b2c3d"], offeredLatestDeadline: 9000 };
  return box.requestContextInstallation().activate(record, owner, lease, () => true, 0);
}

describe("S-261 gate (b): the request-context mode as the update transaction sees it", () => {
  it("the persisted installation: none or off is Off; active and draining are On; unreadable or unknown is unknown", () => {
    expect(updateRequestContextMode("/h", () => null)).toBe("off");
    expect(updateRequestContextMode("/h", () => ({ mode: "off" }))).toBe("off");
    expect(updateRequestContextMode("/h", () => ({ mode: "active" }))).toBe("on");
    expect(updateRequestContextMode("/h", () => ({ mode: "draining" }))).toBe("on");
    expect(updateRequestContextMode("/h", () => ({ mode: "later" }))).toBe("unknown");
    expect(updateRequestContextMode("/h", () => { throw new Error("Request-context database path differs"); })).toBe("unknown");
  });

  it("through the real reader: a home with no outbox is Off, an activated installation is On, a database that isn't a file is unknown", () => {
    expect(updateRequestContextMode(scratch())).toBe("off");
    const on = scratch();
    expect(activated(on).mode).toBe("active");
    expect(updateRequestContextMode(on)).toBe("on");
    const odd = scratch();
    mkdirSync(join(odd, "delivery-outbox.db"));
    expect(updateRequestContextMode(odd)).toBe("unknown");
  });

  it("Fable #5177: another user's database is never opened (no -wal/-shm left root-owned): unknown; the owner's own is read", () => {
    let opened = 0;
    const read = () => { opened++; return { mode: "off" }; };
    expect(updateRequestContextMode("/h", read, () => 1000, 0)).toBe("unknown");
    expect(opened).toBe(0);
    expect(updateRequestContextMode("/h", read, () => 1000, 1000)).toBe("off");
    expect(updateRequestContextMode("/h", read, () => null, 0), "no database: the reader decides").toBe("off");
    expect(opened).toBe(2);
  });

  it("Fable #5177 (1): the fleet's /update/idle answer carries its request-context check, as barrier.arm does", () => {
    const fm = readFileSync(new URL("../src/fleet-manager.ts", import.meta.url), "utf8");
    expect(fm).toMatch(/res\.end\(JSON\.stringify\(fleetIdleAnswer\(this\.updateBarrierSnapshot\(\), this\.updateRequestContextOn\(\)\)\)\);/);
    expect(fm).toMatch(/private armUpdateBarrier\(attempt: UpdateAttemptRecord\): ControlResult \{[\s\S]{0,300}?if \(this\.updateRequestContextOn\(\)\) return \{ status: "ok", value: "refused" \};/);
  });

  it("selection: On or unknown keeps today's updater, with the reason; Off with everything else in place is Phase 2", () => {
    const base: PhaseInputs = { switchedOn: true, preflightClass: "self", runningTx: 1, targetTx: 1, service: "systemd", requestContext: "off", journal: "none" };
    expect(selectUpdatePhase(base)).toEqual({ phase: 2, why: "both versions speak the update transaction" });
    expect(selectUpdatePhase({ ...base, requestContext: updateRequestContextMode("/h", () => ({ mode: "draining" })) })).toMatchObject({ phase: 1, why: expect.stringMatching(/request-based contact approvals are on/) });
    expect(selectUpdatePhase({ ...base, requestContext: updateRequestContextMode("/h", () => { throw new Error("x"); }) })).toMatchObject({ phase: 1, why: expect.stringMatching(/can't be read/) });
  });

  it("the fleet's barrier check: its own serving publication (active, draining) or the persisted state On refuses; Off on both is the only pass", () => {
    const fm = (home: string, live?: string) => {
      const f = Object.create(FleetManager.prototype) as any;
      Object.assign(f, { dataDir: home, requestContextPolicy: live === undefined ? undefined : { assert() { throw new Error("unused"); }, installedMode: () => live } });
      return f;
    };
    const off = scratch();
    expect(fm(off).updateRequestContextOn()).toBe(false);
    expect(fm(off, "off").updateRequestContextOn()).toBe(false);
    expect(fm(off, "active").updateRequestContextOn()).toBe(true);
    expect(fm(off, "draining").updateRequestContextOn()).toBe(true);
    const on = scratch(); activated(on);
    expect(fm(on).updateRequestContextOn(), "persisted On, no live publication (it isn't published yet)").toBe(true);
    const odd = scratch(); mkdirSync(join(odd, "delivery-outbox.db"));
    expect(fm(odd).updateRequestContextOn(), "unreadable counts as On").toBe(true);
  });
});

describe("S-261: the flip itself", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

  it("this release declares agend.updateTx 1", () => {
    expect(updateTxOf(JSON.parse(read("../package.json")))).toBe(1);
  });

  it("cli.ts: the switch is on unless AGEND_UPDATE_TX=0, and selection reads S-230's mode (Off with the switch off: nothing asked)", () => {
    const cli = read("../src/cli.ts");
    const block = cli.slice(cli.indexOf("── M-3770 2.5: the update transaction (Phase 2)"), cli.indexOf("── #2264: the target release installs itself ──"));
    expect(block).toMatch(/const switchedOn = process\.env\.AGEND_UPDATE_TX !== "0";/);
    expect(block).not.toMatch(/AGEND_UPDATE_TX === "1"/);
    expect(block).toMatch(/requestContext: switchedOn \? \(await import\("\.\/update-request-context\.js"\)\)\.updateRequestContextMode\(DATA_DIR\) : "off",/);
    expect(block).not.toMatch(/requestContext: "off",/);
  });

  it("cli.ts: --resolve and --recover are shown in help; --clear (named by --resolve when it applies) and --go-back (Settings offers it) stay hidden", () => {
    const cli = read("../src/cli.ts");
    expect(cli).toMatch(/\.option\("--resolve", "Show an interrupted or stuck update and what to do next"\)/);
    expect(cli).toMatch(/\.option\("--recover", "Recover an interrupted update whose updater is gone"\)/);
    expect(cli).toMatch(/\.addOption\(new Option\("--clear <attempt-or-path>", "[^"\n]*"\)\.hideHelp\(\)\)/);
    expect(cli).toMatch(/\.addOption\(new Option\("--go-back <attempt>", "[^"\n]*"\)\.hideHelp\(\)\)/);
  });
});

describe("Prism #5177: an unresolved attempt refuses every updater path, the same-version repair too", () => {
  it("the refusal: open, closing, manual and unreadable refuse (selection says the same); none doesn't", () => {
    const attempt = { id: "20261212T080000Z-abababab", stage: "trial" };
    expect(unresolvedAttemptRefusal({ journal: "none" })).toBeNull();
    expect(unresolvedAttemptRefusal({ journal: "open", attempt })).toBe("an update is already in progress (20261212T080000Z-abababab, trial)");
    expect(unresolvedAttemptRefusal({ journal: "closing" })).toBe("the previous update is still finishing; try again shortly");
    expect(unresolvedAttemptRefusal({ journal: "manual", attempt: { ...attempt, stage: "manual-recovery" } })).toMatch(/needs manual recovery\. Run `agend update --resolve`\.$/);
    expect(unresolvedAttemptRefusal({ journal: "unknown" })).toMatch(/^the update journal can't be read\./);
    const base: PhaseInputs = { switchedOn: false, preflightClass: "stop", runningTx: 0, targetTx: 0, service: null, requestContext: "off", journal: "open", attempt };
    expect(selectUpdatePhase(base)).toEqual({ refuse: true, why: unresolvedAttemptRefusal(base) });
  });

  it("cli.ts: the home lock is taken (and the journal read under it) after --resolve / --recover and before launchd's hand-off, the same-version branch and every probe", () => {
    const cli = readFileSync(new URL("../src/cli.ts", import.meta.url), "utf8");
    const action = cli.slice(cli.indexOf('.command("update")'));
    const at = action.indexOf('const why = takeHome("agend update", installPrefixOf(fileURLToPath(new URL("..", import.meta.url))));\n      if (why) { refuseUpdate(why); return; }');
    expect(at).toBeGreaterThan(action.indexOf("await resolveOrRecover(opts);"));
    for (const later of ["handOffLaunchdActivation(\"update\")", "if (shouldSkipUpdate(pkgVersion, targetVersion, opts.force)) {", "── M-3770 2.5: the update transaction (Phase 2)"]) {
      expect(action.indexOf(later), later).toBeGreaterThan(at);
    }
  });

});

describe("Prism #5177 round 3 / leader: no shared write without the home lock, no snapshot gate, refusals only on the launch's own receipt", () => {
  const cli = readFileSync(new URL("../src/cli.ts", import.meta.url), "utf8");
  const action = cli.slice(cli.indexOf('.command("update")'));
  const SHARED = /\b(setUpdateProgressStage|markUpdateInProgress|markUpdateWaiting|endUpdateWait|clearOwnUpdateMarker|clearUpdateMarker|writeCleanupOutcome|claimGoBackProgress|beginUpdateProgress|beginClaimedUpdateProgress)\(/;

  it("THE CLASS: every shared update-record write in cli.ts goes through sharedWrite (the home-lock check), and sharedWrite refuses without the lock", async () => {
    const unguarded = cli.split("\n").map((line, n) => ({ line, n: n + 1 })).filter(({ line }) => SHARED.test(line) && !/\bimport\b/.test(line) && !line.includes("sharedWrite("));
    expect(unguarded, "a shared write outside sharedWrite").toEqual([]);
    expect(cli).toMatch(/function sharedWrite<T>\(what: string, write: \(\) => T\): T \| false \{\s*return writeUnderHomeLock\(\(\) => holdsHomeUpdateLock\(DATA_DIR, process\.pid, homeLockDeps\(\)\), what, write, line => console\.log\(line\)\);/);
    const { writeUnderHomeLock } = await import("../src/update-home-hold.js");
    const said: string[] = []; let wrote = 0;
    expect(writeUnderHomeLock(() => false, "the restart", () => ++wrote, l => said.push(l))).toBe(false);
    expect([wrote, said]).toEqual([0, ["  (the update record wasn't changed for the restart: this update doesn't hold the home update lock)"]]);
    expect(writeUnderHomeLock(() => true, "the restart", () => ++wrote, l => said.push(l))).toBe(1);
  });

  it("…and the check reads the lock file itself: held by this process is held; free, or another live process's, isn't", async () => {
    const { acquireHomeUpdateLock, holdsHomeUpdateLock } = await import("../src/home-update-lock.js");
    const START = "Sat Dec 12 08:00:00 2026";
    const deps = (pid: number) => ({ pid, processStart: (p: number) => (p === process.pid || p === 4_200_019 ? START : null), exists: (p: number) => p === process.pid || p === 4_200_019,
      newToken: () => "a".repeat(32), now: () => new Date(), log: () => {} });
    const home = scratch();
    expect(holdsHomeUpdateLock(home, process.pid, deps(process.pid)), "free").toBe(false);
    const mine = acquireHomeUpdateLock(home, { spec: "agend update" }, deps(process.pid));
    expect(mine.ok).toBe(true);
    expect(holdsHomeUpdateLock(home, process.pid, deps(process.pid))).toBe(true);
    if (mine.ok) mine.release();
    const other = acquireHomeUpdateLock(home, { spec: "agend update" }, deps(4_200_019));
    expect(other.ok).toBe(true);
    expect(holdsHomeUpdateLock(home, process.pid, deps(process.pid)), "another live updater's").toBe(false);
  });

  it("Fable #5177 (a): a checkout's lock names no prefix, and a fleet start beside it is still admitted (with a note) — so a checkout's restart can act under the lock", async () => {
    const { acquireHomeUpdateLock, admitFleetStart } = await import("../src/home-update-lock.js");
    const START = "Sat Dec 12 08:00:00 2026";
    const deps = (pid: number) => ({ pid, processStart: (p: number) => (p === process.pid || p === 4_200_023 ? START : null), exists: (p: number) => p === process.pid || p === 4_200_023,
      newToken: () => "b".repeat(32), now: () => new Date(), log: () => {} });
    const home = scratch();
    const update = acquireHomeUpdateLock(home, { spec: "agend update" }, deps(4_200_023));      // the updater: no install prefix
    expect(update.ok).toBe(true);
    const start = admitFleetStart(home, null, deps(process.pid));                               // the checkout's fleet starting
    expect(start).toMatchObject({ ok: true, note: expect.stringMatching(/^the home update lock could not be taken/) });
  });

  it("the boundary: clear at the first read but open when the step comes — refused, the lock released at once, nothing held", async () => {
    const { holdHomeForStep } = await import("../src/update-home-hold.js");
    const log: string[] = [];
    const deps = (journal: () => string | null, acquire: "ok" | "busy" = "ok") => ({
      acquire: () => acquire === "ok" ? { ok: true as const, release: () => { log.push("release"); } } : { ok: false as const, reason: "another update holds the home lock" },
      unresolved: () => { log.push("journal"); return journal(); },
      onExit: () => { log.push("held-till-exit"); },
    });
    expect(holdHomeForStep(deps(() => "an update is already in progress (x, opened)"))).toBe("an update is already in progress (x, opened)");
    expect(log).toEqual(["journal", "release"]);
    log.length = 0;
    expect(holdHomeForStep(deps(() => null))).toBeNull();
    expect(log).toEqual(["journal", "held-till-exit"]);
    log.length = 0;
    expect(holdHomeForStep(deps(() => null, "busy"))).toBe("another update holds the home lock");
    expect(log, "refused at the lock: the journal isn't even read").toEqual([]);
    expect(holdHomeForStep(deps(() => { throw new Error("EIO"); }))).toBe("the update journal can't be read (EIO)");
    expect(log).toEqual(["journal", "release"]);
  });

  it("cli.ts: no snapshot gate — the journal is read only under the lock (takeHome); the restart, the installer and the in-process install each act under this install's lock", () => {
    // Read only inside takeHome — under the lock, on both its paths (Fable #5177: a held lock still reads it again).
    const take = cli.slice(cli.indexOf("function takeHome("), cli.indexOf("function sharedWrite<T>"));
    expect(cli.match(/unresolvedAttemptSync\(\)(?!:)/g)?.length, "one direct call: takeHome's held path").toBe(1);
    expect(take).toMatch(/holdsHomeUpdateLock\(DATA_DIR, process\.pid, homeLockDeps\(\)\)\) return unresolvedAttemptSync\(\);/);
    expect(take).toMatch(/unresolved: unresolvedAttemptSync,/);
    expect(action.indexOf("const held = takeHome(`restart onto @songsid/agend@${pkgVersion}`")).toBeLessThan(action.indexOf("markOwnUpdate();\n        await activateVerified(verified, false);"));
    const installer = action.indexOf("const held = takeHome(pkg, installerPrefix);");
    expect(installer).toBeGreaterThan(action.indexOf("if (viaInstaller) {"));
    expect(action.indexOf('const installer = spawnSync("npm", ["exec", "--yes", "--package", pkg, "--", "agend-install", "--upgrade"')).toBeGreaterThan(installer);
    expect(action).toMatch(/const homeRefused = takeHome\(pkg, installPrefix\);\s*if \(homeRefused\) return \{ ok: false as const, path: DATA_DIR, reason: homeRefused \};\s*markOwnUpdate\(\);/);
    const goBack = cli.slice(cli.indexOf("async function goBackFromCli"), cli.indexOf("async function resolveOrRecover"));
    expect(goBack.indexOf('const homeRefused = takeHome("go back"')).toBeLessThan(goBack.indexOf("await waitForIdleFleetBeforeUpdate(false)"));
  });

  it("cli.ts: a terminal ran:false stops before today's updater; both runners get the held lock; the final outcome and the timeout go to this update's own record only", () => {
    const stop = action.indexOf("if (!r.ran && r.terminal) { refuseUpdate(r.reason); return; }");
    expect(stop).toBeGreaterThan(0);
    expect(action.indexOf("The update transaction can't run here")).toBeGreaterThan(stop);
    expect(cli.match(/\.\.\.\(heldHome \? \{ heldHome: \{ installPrefix: heldHome\.installPrefix, release: releaseHome \} \} : \{\}\),/g)).toHaveLength(2);
    expect(action).toMatch(/updateRecordOutcome\(words\.exitCode \? "failed" : "complete"/);
    expect(action).toMatch(/the fleet isn't idle — nothing was changed\.`;\s*console\.error\(line\);\s*failUpdateRecord\(line\.trim\(\)\);/);
    expect(cli).toMatch(/function updateRecordOutcome\([^)]*\): boolean \{\s*if \(ownRecordStartedAt !== null\) return setRecordOutcome\(DATA_DIR, ownRecordStartedAt, \[process\.pid\], stage, details\);/);
    const fm = readFileSync(new URL("../src/fleet-manager.ts", import.meta.url), "utf8");
    expect(fm).toMatch(/\.\.\.\(own \? \{ \[UPDATE_LAUNCH_RECEIPT_ENV\]: String\(own\.markerStartedAt\) \} : \{\}\),/);
  });
});

describe("Prism #5177 round 3: an outcome lands on exactly one record — its startedAt AND its writer", () => {
  it("setRecordOutcome: a takeover (same startedAt, another updater's pid) is never written; the launch's own writer is; a completed record never changes", async () => {
    const { beginUpdateProgress, markUpdateInProgress, setRecordOutcome, readUpdateProgress } = await import("../src/update-marker.js");
    const { webUpdateTarget } = await import("../src/web-update.js");
    const home = scratch(), at = Date.now() - 5_000, LAUNCHER = process.pid, OTHER = 4_200_021;
    beginUpdateProgress(home, webUpdateTarget(at), at);                      // the fleet's launch record (writer: this pid here)
    markUpdateInProgress(home, Date.now(), OTHER);                           // another updater takes it over: startedAt kept, pid changed
    const before = readFileSync(join(home, "update-in-progress.json"), "utf8");
    expect(setRecordOutcome(home, at, [LAUNCHER], "failed", { error: "Not updated: x" }), "same startedAt, another writer").toBe(false);
    expect(readUpdateProgress(home)!.progress.stage).toBe("preparing");
    expect(readFileSync(join(home, "update-in-progress.json"), "utf8")).toBe(before);
    beginUpdateProgress(home, webUpdateTarget(at), at);                      // the launch's own record again
    const shared = readFileSync(join(home, "update-in-progress.json"), "utf8");
    expect(setRecordOutcome(home, at, [LAUNCHER], "failed", { error: "Not updated: x" })).toBe(true);
    expect(readUpdateProgress(home)!.progress).toMatchObject({ stage: "failed", error: "Not updated: x", failedStage: "preparing" });
    expect(readFileSync(join(home, "update-in-progress.json"), "utf8"), "the shared marker itself is never rewritten").toBe(shared);
    beginUpdateProgress(home, webUpdateTarget(at + 1), at + 1);
    expect(setRecordOutcome(home, at + 1, [LAUNCHER], "complete", { version: "2.5.0" })).toBe(true);
    expect(setRecordOutcome(home, at + 1, [LAUNCHER], "failed", { error: "late" }), "completed: never failed afterwards").toBe(false);
    expect(setRecordOutcome(home, at + 2, [LAUNCHER], "failed", { error: "x" }), "another receipt").toBe(false);
  });
});
