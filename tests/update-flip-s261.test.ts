// S-261 (design update-wiring-m3770.md §8.8, leader 12-12): the flip. This release declares `agend.updateTx` 1, the switch
// is on only with AGEND_UPDATE_TX=1, --resolve and --recover are shown, and gate (b) reads S-230's real installation state on
// both sides: selection keeps today's updater and the fleet refuses its barrier while request-context is On (active or
// draining) or unreadable.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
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
    expect(fm).toContain('.searchParams.get("start") === "manual" ? this.updateManualStartAnswer() : this.updateIdleAnswer()));');
    expect(fm).toMatch(/private updateManualStartAnswer\(\) \{\s*return manualStartAnswer\(this\.updateBarrierSnapshot\(\), process\.env\.AGEND_UPDATE_TX === "1" && this\.updateRequestContextOn\(\), /);
    expect(fm).toMatch(/private updateIdleAnswer\(\) \{\s*return fleetIdleAnswer\(this\.updateBarrierSnapshot\(\), process\.env\.AGEND_UPDATE_TX === "1" && this\.updateRequestContextOn\(\)\);/);
    expect(fm).toMatch(/private armUpdateBarrier\(attempt: UpdateAttemptRecord, manual = false\): ControlResult \{[\s\S]{0,300}?if \(this\.updateRequestContextOn\(\)\) return \{ status: "ok", value: "refused" \};/);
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

  it("cli.ts: the switch is on only with AGEND_UPDATE_TX=1, and selection reads S-230's mode (Off with the switch off: nothing asked)", () => {
    const cli = read("../src/cli.ts");
    const block = cli.slice(cli.indexOf("── M-3770 2.5: the update transaction (Phase 2)"), cli.indexOf("── #2264: the target release installs itself ──"));
    expect(block).toMatch(/const switchedOn = process\.env\.AGEND_UPDATE_TX === "1";/);
    expect(block).not.toMatch(/AGEND_UPDATE_TX !== "0"/);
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

  it("cli.ts: the home lock is taken (and the journal read under it) after --resolve / --recover and launchd's hand-off, before the same-version branch and every probe", () => {
    const cli = readFileSync(new URL("../src/cli.ts", import.meta.url), "utf8");
    const action = cli.slice(cli.indexOf('.command("update")'));
    const at = action.indexOf('const why = takeHome("agend update", installPrefixOf(fileURLToPath(new URL("..", import.meta.url))));\n      if (why) { refuseUpdate(why); return; }');
    expect(at).toBeGreaterThan(action.indexOf("await resolveOrRecover(opts);"));
    expect(at, "round 5: after the hand-off — the detached updater takes the lock itself").toBeGreaterThan(action.indexOf("handOffLaunchdActivation(\"update\")"));
    for (const later of ["if (shouldSkipUpdate(pkgVersion, targetVersion, opts.force)) {", "── M-3770 2.5: the update transaction (Phase 2)"]) {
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
    expect(take).toMatch(/if \(!holdsHomeUpdateLock\(DATA_DIR, process\.pid, homeLockDeps\(\)\)\) return "this update no longer holds the home update lock";[\s\S]*?return unresolvedAttemptSync\(\);/);
    expect(take).toMatch(/unresolved: unresolvedAttemptSync,/);
    expect(action.indexOf("const held = takeHome(`restart onto @songsid/agend@${pkgVersion}`")).toBeLessThan(action.indexOf("markOwnUpdate();\n        await activateVerified(verified, false);"));
    const installer = action.indexOf("const held = takeHome(pkg, installerPrefix) ?? checkLinux();");
    expect(installer).toBeGreaterThan(action.indexOf("if (viaInstaller) {"));
    expect(action.indexOf('const installer = spawnSync("npm", ["exec", "--yes", "--package", pkg, "--", "agend-install", "--upgrade"')).toBeGreaterThan(installer);
    expect(action).toMatch(/const homeRefused = takeHome\(pkg, installPrefix\) \?\? checkLinux\(\);\s*if \(homeRefused\) return \{ ok: false as const, path: DATA_DIR, reason: homeRefused \};\s*markOwnUpdate\(\);/);
    const goBack = cli.slice(cli.indexOf("async function goBackFromCli"), cli.indexOf("async function resolveOrRecover"));
    expect(goBack.indexOf('const homeRefused = takeHome("go back"')).toBeGreaterThan(-1);
    expect(goBack.indexOf('const homeRefused = takeHome("go back"')).toBeLessThan(goBack.indexOf("await startManualUpdate(false)")); // M-5314: its short wait
  });

  it("cli.ts: a terminal ran:false stops before today's updater; both runners get the held lock; the final outcome and the timeout go to this update's own record only", () => {
    const stop = action.indexOf("if (!r.ran && r.terminal) { refuseUpdate(r.reason); return; }");
    expect(stop).toBeGreaterThan(0);
    expect(action.indexOf("The update transaction can't run here")).toBeGreaterThan(stop);
    expect(cli.match(/\.\.\.\(heldHome \? \{ heldHome: \{ installPrefix: heldHome\.installPrefix, retarget: \(prefix: string\) => retargetHome\(prefix\) \} \} : \{\}\),/g)).toHaveLength(2);
    expect(action).toMatch(/updateRecordOutcome\(words\.exitCode \? "failed" : "complete"/);
    // The terminal is localized, but progress consumers keep the original trimmed English error.
    expect(action).toContain("failUpdateRecord(`✗ Not updated to v${targetVersion}: the fleet isn't idle — nothing was changed.`);");
    expect(action).toMatch(/if \(waited === "timeout"\) \{\s*console\.error\(`  ✗ \$\{t\("update\.terminal\.timeout", targetVersion\)\}`\);\s*failUpdateRecord\(/);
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

describe("Prism #5177 round 5: the lock-ownership model (PR comments 7648840089, 7648861333), one test per row", () => {
  const cli = readFileSync(new URL("../src/cli.ts", import.meta.url), "utf8");
  const action = cli.slice(cli.indexOf('.command("update")'));
  const TOKEN = "c".repeat(32), OTHER = "e".repeat(32);
  /** checkQuiet's host, with the lock files as the test says (the real function judges them). */
  const host = (home: string, locks: Record<string, ReturnType<import("../src/update-readiness-host.js").HostDeps["lockHolder"]>>, journal: "none" | "open" = "none") => ({
    env: {}, pid: 4_200_031 /* the fleet */, exists: async () => false, lockHolder: (path: string) => locks[path] ?? { state: "free" as const },
    journalState: () => journal, updateInProgress: () => false,
  }) as unknown as import("../src/update-readiness-host.js").HostDeps;

  it("row: the fleet preflight — the asker's own live home lock (its token) passes P8; no, a wrong or a stale-holder token, another holder of the prefix lock, or an open journal still block", async () => {
    const { checkQuiet } = await import("../src/update-readiness-host.js");
    const home = "/h", lock = join(home, ".update.lock"), prefixLock = join("/p", ".agend-install.lock");
    const live = { state: "live" as const, record: { pid: 4_200_033 /* the asking CLI */, token: TOKEN } };
    const p8 = async (locks: Record<string, any>, token?: string, journal: "none" | "open" = "none") => (await checkQuiet(host(home, locks, journal), home, { prefix: "/p" }, false, undefined, token)).ok;
    expect(await p8({ [lock]: live }, TOKEN), "its own lock, its token").toBe(true);
    expect(await p8({ [lock]: live }), "no token").toBe(false);
    expect(await p8({ [lock]: live }, OTHER), "a wrong token").toBe(false);
    expect(await p8({ [lock]: { state: "unknown", record: { pid: 4_200_033, token: TOKEN } } }, TOKEN), "a holder that can't be told live: never exempt").toBe(false);
    expect(await p8({ [lock]: { state: "live", record: { pid: 4_200_033 } } }, TOKEN), "a record with no token: never exempt").toBe(false);
    expect(await p8({ [lock]: { state: "stale", record: { pid: 4_200_033, token: TOKEN } } }, TOKEN), "stale: the ordinary rule, token or not").toBe(await p8({ [lock]: { state: "stale", record: { pid: 4_200_033 } } }));
    expect(await p8({ [lock]: live, [prefixLock]: { state: "live", record: { pid: 4_200_035, token: TOKEN } } }, TOKEN), "the prefix lock stays independent").toBe(false);
    expect(await p8({ [lock]: live }, TOKEN, "open"), "the journal stays independent").toBe(false);
  });

  it("row: the fleet preflight, through the real lock file — a live lock this process holds, judged by the fleet's own reader", async () => {
    const { checkQuiet } = await import("../src/update-readiness-host.js");
    const { defaultReadinessDeps } = await import("../src/update-readiness.js");
    const { acquireHomeUpdateLock } = await import("../src/home-update-lock.js");
    const home = scratch();
    const real = defaultReadinessDeps();
    const { createRequire } = await import("node:module");
    const adm = createRequire(import.meta.url)("../launcher/install-admission.cjs") as { processStart(pid: number): string | null; startTicks(pid: number): string | null; bootId(): string | null; exists(pid: number): boolean };
    const lock = acquireHomeUpdateLock(home, { spec: "agend update" }, { pid: process.pid, processStart: adm.processStart, startTicks: adm.startTicks, bootId: adm.bootId, exists: adm.exists, newToken: () => TOKEN, now: () => new Date(), log: () => {} });
    expect(lock.ok).toBe(true);
    try {
      const d = { ...real, env: {}, pid: 4_200_031, exists: async () => false, journalState: () => "none" as const, updateInProgress: () => false };
      expect((await checkQuiet(d, home, null, false, undefined, TOKEN)).ok, "the requesting updater (its token): P8 passes, so selection may choose Phase 2").toBe(true);
      expect(await checkQuiet(d, home, null, false), "no token: another update").toMatchObject({ ok: false, code: "update-running" });
    } finally { if (lock.ok) lock.release(); }
  });

  it("row: the fleet preflight — the CLI sends the token to the loopback endpoint only, with redirects refused; the fleet takes it from that header alone", async () => {
    const { askFleetPreflight } = await import("../src/update-selection-preflight.js");
    const seen: Array<{ url: string; init: any }> = [];
    const fetchStub = (async (url: string, init: any) => { seen.push({ url, init }); return { status: 503 } as Response; }) as unknown as typeof fetch;
    await askFleetPreflight(19391, "w".repeat(32), "2.5.1", fetchStub, 1000, undefined, TOKEN);
    expect(seen[0]!.url).toBe("http://127.0.0.1:19391/update/preflight?target=2.5.1");
    expect(seen[0]!.init).toMatchObject({ redirect: "error", headers: { "X-Agend-Update-Home-Lock": TOKEN } });
    expect(cli).toMatch(/askFleet: target => sel\.askFleetPreflight\(port, token, target, fetch, 120_000, UPDATE_LAUNCH\.key, heldHome\?\.token\),/);
    const fm = readFileSync(new URL("../src/fleet-manager.ts", import.meta.url), "utf8");
    const route = fm.slice(fm.indexOf('requestPath === "/update/preflight"'), fm.indexOf('requestPath === "/update/preflight"') + 1600);
    expect(route).toMatch(/const homeLock = req\.headers\["x-agend-update-home-lock"\];/);
    expect(route).toMatch(/typeof homeLock === "string" && \/\^\[0-9a-f\]\{32,\}\$\/\.test\(homeLock\) \? \{ ownHomeLock: homeLock \} : \{\}/);
    expect(route, "never logged").not.toMatch(/log[^\n]*homeLock|homeLock[^\n]*log/i);
  });

  it("row: a change of install prefix keeps the same holder and token — the record is retargeted in place; a lock that isn't its own any more is refused, unchanged", async () => {
    const { acquireInstallLock, retargetInstallLock, parseInstallLock } = await import("../src/install-lock.js");
    const START = "Sat Dec 12 09:00:00 2026";
    const deps = (pid: number) => ({ pid, processStart: (p: number) => (p === process.pid || p === 4_200_037 ? START : null), exists: (p: number) => p === process.pid || p === 4_200_037,
      newToken: () => TOKEN, now: () => new Date(), log: () => {} });
    const home = scratch();
    const lock = acquireInstallLock(home, { spec: "agend update", agendHome: home, installPrefix: "/old" }, deps(process.pid), { file: ".update.lock", name: "home update lock" });
    if (!lock.ok) throw new Error(lock.reason);
    const moved = retargetInstallLock(lock, "/new", deps(process.pid));
    expect(moved.ok).toBe(true);
    const rec = parseInstallLock(readFileSync(join(home, ".update.lock"), "utf8"))!;
    expect([rec.pid, rec.token, rec.installPrefix]).toEqual([process.pid, TOKEN, "/new"]);
    expect(readFileSync(join(home, ".update.lock"), "utf8").length, "never released in between").toBeGreaterThan(0);
    lock.release();
    expect(existsSync(join(home, ".update.lock")), "the old release no longer matches the record").toBe(true);
    if (moved.ok) moved.release();
    expect(existsSync(join(home, ".update.lock")), "the retargeted lock's own release removes it").toBe(false);
    const theirs = acquireInstallLock(home, { spec: "agend update", agendHome: home, installPrefix: "/x" }, deps(4_200_037), { file: ".update.lock", name: "home update lock" });
    if (!theirs.ok) throw new Error(theirs.reason);
    const before = readFileSync(join(home, ".update.lock"), "utf8");
    expect(retargetInstallLock({ path: theirs.path, token: theirs.token }, "/mine", deps(process.pid))).toMatchObject({ ok: false, reason: expect.stringMatching(/isn't this update's own any more/) });
    expect(readFileSync(join(home, ".update.lock"), "utf8")).toBe(before);
    expect(cli).toMatch(/if \(heldHome\.installPrefix !== installPrefix\) \{\s*const why = retargetHome\(installPrefix\);/);
    expect(cli.slice(cli.indexOf("function takeHome("), cli.indexOf("function retargetHome(")), "a held lock is never released to change prefix").not.toMatch(/releaseHome\(\)/);
  });

  it("Prism #5177 (round 6): the retarget stages in a file it creates exclusively — an occupied staging path (a file, or a symlink to another file) is refused, nothing written through it, the lock unchanged, the occupier left alone", async () => {
    const { acquireInstallLock, retargetInstallLock } = await import("../src/install-lock.js");
    const { lstatSync, symlinkSync, writeFileSync: write } = await import("node:fs");
    const START = "Sat Dec 12 09:30:00 2026";
    const deps = { pid: process.pid, processStart: (p: number) => (p === process.pid ? START : null), exists: (p: number) => p === process.pid,
      newToken: () => TOKEN, now: () => new Date(), log: () => {} };
    for (const occupier of ["file", "symlink"] as const) {
      const home = scratch();
      const lock = acquireInstallLock(home, { spec: "agend update", agendHome: home, installPrefix: "/old" }, deps, { file: ".update.lock", name: "home update lock" });
      if (!lock.ok) throw new Error(lock.reason);
      const before = readFileSync(join(home, ".update.lock"), "utf8");
      const staging = `${lock.path}.retarget-${process.pid}-${TOKEN.slice(0, 16)}`, sentinel = join(home, "sentinel");
      write(sentinel, "keep me\n");
      if (occupier === "file") write(staging, "someone else's\n"); else symlinkSync(sentinel, staging);
      expect(retargetInstallLock(lock, "/new", deps), occupier).toMatchObject({ ok: false, reason: expect.stringMatching(/could not be rewritten/) });
      expect(readFileSync(sentinel, "utf8"), `${occupier}: nothing written through it`).toBe("keep me\n");
      expect(readFileSync(join(home, ".update.lock"), "utf8"), `${occupier}: the lock unchanged`).toBe(before);
      expect(lstatSync(join(home, ".update.lock")).isSymbolicLink(), `${occupier}: the lock is still a regular file`).toBe(false);
      expect(lstatSync(staging).isSymbolicLink(), `${occupier}: the occupier is left as it was`).toBe(occupier === "symlink");
      if (occupier === "file") expect(readFileSync(staging, "utf8")).toBe("someone else's\n");
      lock.release();
      expect(existsSync(join(home, ".update.lock")), "the lock's own release still works").toBe(false);
    }
    const home = scratch();                                                  // the normal case: the staging file is gone after
    const lock = acquireInstallLock(home, { spec: "agend update", agendHome: home }, deps, { file: ".update.lock", name: "home update lock" });
    if (!lock.ok) throw new Error(lock.reason);
    const moved = retargetInstallLock(lock, "/new", deps);
    expect(moved.ok).toBe(true);
    expect(existsSync(`${lock.path}.retarget-${process.pid}-${TOKEN.slice(0, 16)}`)).toBe(false);
    expect((lstatSync(join(home, ".update.lock")).mode & 0o777).toString(8)).toBe("600");
    if (moved.ok) moved.release();
  });

  it("row: the detached macOS updater — the parent hands off before the lock; a launch with a receipt never hands off", () => {
    const hand = action.indexOf('handOffLaunchdActivation("update")'), take = action.indexOf('const why = takeHome("agend update"');
    expect(hand).toBeGreaterThan(0);
    expect(take).toBeGreaterThan(hand);
    expect(action).toMatch(/if \(UPDATE_LAUNCH\.receipt === undefined && detectPlatform\(\) === "macos" && !getSystemServicePath\(\) && getServicePath\(\) && await handOffLaunchdActivation\("update"\)\) return;/);
  });

  it("row: a second update while one runs — refused at the lock (another live holder), and its refusal only on its own launch's receipt", async () => {
    const { acquireHomeUpdateLock } = await import("../src/home-update-lock.js");
    const START = "Sat Dec 12 09:00:00 2026";
    const deps = (pid: number) => ({ pid, processStart: (p: number) => (p === process.pid || p === 4_200_039 ? START : null), exists: (p: number) => p === process.pid || p === 4_200_039,
      newToken: () => TOKEN, now: () => new Date(), log: () => {} });
    const home = scratch();
    const first = acquireHomeUpdateLock(home, { spec: "agend update", installPrefix: "/p" }, deps(4_200_039));
    expect(first.ok).toBe(true);
    expect(acquireHomeUpdateLock(home, { spec: "agend update", installPrefix: "/p" }, deps(process.pid))).toMatchObject({ ok: false, reason: expect.stringMatching(/another AgEnD install is running/) });
    expect(cli).toMatch(/const why = takeHome\("agend update"[^\n]*\n\s*if \(why\) \{ refuseUpdate\(why\); return; \}/);
    expect(cli).toMatch(/function refuseUpdate\(why: string\): void \{[\s\S]{0,200}?failUpdateRecord\(`Not updated: \$\{why\}`\);/);
  });

  it("row: recovery — --resolve / --recover run before any updater lock is taken; the report reads, mutations take the lock themselves", () => {
    expect(action.indexOf("await resolveOrRecover(opts);")).toBeLessThan(action.indexOf('const why = takeHome("agend update"'));
    const resolve = readFileSync(new URL("../src/update-resolve.ts", import.meta.url), "utf8");
    expect(resolve).toMatch(/const lock = homeLock\(home, "resolve --clear", d\);/);
    expect(resolve).toMatch(/const lock = homeLock\(home, "recover", d\);/);
    const runner = readFileSync(new URL("../src/update-recovery/runner.ts", import.meta.url), "utf8");
    expect(runner).toMatch(/\[home, `recover:\$\{attemptId\}`, \{ file: HOME_UPDATE_LOCK_FILE, name: "home update lock" \}\]/);
  });
});

describe("S-261 (the #5177 proof run): a service definition with identical bytes is never rewritten — no new mtime, no spurious reload need", () => {
  it("writeIfChanged: identical bytes → not written (the mtime stays); different or absent → written", async () => {
    const { writeIfChanged } = await import("../src/service-installer.js");
    const { statSync, utimesSync, writeFileSync: write } = await import("node:fs");
    const home = scratch(), unit = join(home, "com.agend.fleet.service"), text = "[Service]\nExecStart=/p/bin/agend fleet start\n";
    write(unit, text);
    const old = new Date("2026-12-01T00:00:00Z");
    utimesSync(unit, old, old);
    expect(writeIfChanged(unit, text), "identical").toBe(false);
    expect(statSync(unit).mtimeMs, "the mtime is the old one: systemd sees no change").toBe(old.getTime());
    expect(writeIfChanged(unit, text + "OOMPolicy=continue\n"), "different").toBe(true);
    expect(readFileSync(unit, "utf8")).toBe(text + "OOMPolicy=continue\n");
    expect(writeIfChanged(join(home, "absent.service"), text), "absent").toBe(true);
  });

  it("installService writes the systemd unit and the launchd plist only through writeIfChanged", () => {
    const src = readFileSync(new URL("../src/service-installer.ts", import.meta.url), "utf8");
    const fn = src.slice(src.indexOf("export function installService("), src.indexOf("export function writeIfChanged("));
    expect(fn).toMatch(/writeIfChanged\(plistPath, renderLaunchdPlist\(vars\)\);/);
    expect(fn).toMatch(/writeIfChanged\(unitPath, renderSystemdUnit\(vars\)\);/);
    expect(fn, "no unconditional write left").not.toMatch(/writeFileSync\(/);
  });
});
