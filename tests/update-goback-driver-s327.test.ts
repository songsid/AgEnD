// S-327: `agend update --go-back <attempt>`'s driver (update-phase2.ts runGoBackUpdate) — Go back on a real host the way
// Phase 2 drives an update: only an offered entry; the three locks in order, held through `runGoBack` and released after;
// the install proven; the opening identity (the current install as `from`, the running fleet as generation old); the
// update's hands minus the install (no npm) and S-230's guard passed through; no refresh. Go back itself is stubbed here
// (its own end-to-end test is update-goback-m3770): this pins what the driver gives it and what it says.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

const offer = { eligible: [] as unknown[], latestDeadline: null, unavailable: [] as { attemptId: string; reason: string }[] };
const goBackCalls: { home: string; committedId: string; init: Record<string, unknown>; deps: Record<string, unknown>; locks: string[]; homeLock: string }[] = [];
let goBackResult: unknown = null;
vi.mock("../src/update-goback.js", async orig => ({
  ...(await orig<typeof import("../src/update-goback.js")>()),
  readGoBackOffer: () => offer,
  runGoBack: (home: string, committedId: string, init: Record<string, unknown>, deps: Record<string, unknown>) => {
    const prefix = (init.extra as { ownership: { prefix: string } }).ownership.prefix;
    goBackCalls.push({ home, committedId, init, deps, locks: [join(home, ".update.lock"), join(home, ".service.lock"), join(prefix, ".agend-install.lock")].filter(existsSync),
      homeLock: existsSync(join(home, ".update.lock")) ? readFileSync(join(home, ".update.lock"), "utf8") : "" });
    return goBackResult;
  },
}));
vi.mock("../src/update-journal.js", async orig => {
  const real = await orig<typeof import("../src/update-journal.js")>();
  return { ...real, readAttemptRecord: (home: string, id: string, io?: never) => (id === COMMITTED ? committedRecord : real.readAttemptRecord(home, id, io)) };
});
vi.mock("../src/install-ownership.js", async orig => {
  const real = await orig<typeof import("../src/install-ownership.js")>();
  return { ...real, identityOf: (a: { id: string }) => (a.id === COMMITTED ? { ownership: provenInstall({ home: join(root, "home"), prefix: prefixOf(), service: committedService }).ownership.value } : real.identityOf(a as never)) };
});
/** Prism #4876 r5: while set, each read of the marker file returns the next of these contents (a file changing between reads). */
let markerReads: string[] | null = null, markerReadCount = 0;
const GONE = "\0gone";                                                               // a read that finds the path empty
vi.mock("node:fs", async orig => {
  const real = await orig<typeof import("node:fs")>();
  const readFileSync = ((p: unknown, ...rest: unknown[]) => {
    if (markerReads && typeof p === "string" && p.endsWith("update-in-progress.json")) { markerReadCount++; const next = markerReads.shift();
      if (next === GONE) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      if (next !== undefined) return next; }
    return (real.readFileSync as (...a: unknown[]) => unknown)(p, ...rest);
  }) as typeof real.readFileSync;
  return { ...real, readFileSync, default: { ...real, readFileSync } };
});
/** Prism #4876 r2: runs once, right after claimGoBackProgress's busy check — a fleet publishing its receipt at that moment. */
let afterBusyCheck: (() => void) | null = null;
vi.mock("../src/update-marker.js", async orig => {
  const real = await orig<typeof import("../src/update-marker.js")>();
  return { ...real, isUpdateInProgress: (...a: Parameters<typeof real.isUpdateInProgress>) => {
    const busy = real.isUpdateInProgress(...a);
    const hook = afterBusyCheck; afterBusyCheck = null; hook?.();
    return busy;
  } };
});
vi.mock("../src/update-host.js", async orig => {
  const real = await orig<typeof import("../src/update-host.js")>();
  return { ...real, liveHand: (i: { home: string; prefix: string; service: unknown }) => () => liveOverride?.(i) ?? provenInstall(i) };
});

import { updateMarkerState } from "../src/update-marker.js";
import { claimGoBackProgress, goBackWords, runGoBackUpdate, type Phase2Env } from "../src/update-phase2.js";
import type { GoBackGuard } from "../src/update-goback.js";
import type { HostEnv } from "../src/update-host.js";

const COMMITTED = "20261127T180000Z-a1b2c3d4";
const START = { processStart: "Thu Nov 27 18:00:00 2026" };
let root = "";
/** The service the committed update ran under (null: a detached fleet). */
let committedService: unknown = null;
/** The live read, when a case needs it unproven. */
let liveOverride: ((i: { home: string; prefix: string; service: unknown }) => unknown) | null = null;
const prefixOf = () => join(root, "prefix");
const committedRecord = { id: COMMITTED, to: { name: "@songsid/agend", version: "2.5.1", integrity: null } };
function provenInstall(i: { home: string; prefix: string; service: unknown }) {
  const pkg = join(i.prefix, "lib", "node_modules", "@songsid", "agend");
  return {
    ownership: { ok: true as const, value: { uid: 1000, home: i.home, prefix: i.prefix, packagePath: pkg, binLinks: { agend: join(i.prefix, "bin", "agend"), "agend-agent": join(i.prefix, "bin", "agend-agent") }, service: i.service } },
    tuple: { state: "complete" as const, tuple: { version: "2.5.1", integrity: null, bins: { agend: join(pkg, "launcher", "agend"), "agend-agent": join(pkg, "launcher", "agend-agent") },
      entry: join(pkg, "dist", "cli.js"), interpreter: "/n/node", execStart: ["/n/node", join(pkg, "dist", "cli.js"), "fleet", "start"] } },
  };
}

const dirs: string[] = [];
afterEach(() => { committedService = null; liveOverride = null; goBackCalls.length = 0; offer.eligible = []; offer.unavailable = []; goBackResult = null; for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
function world() {
  root = mkdtempSync(join(tmpdir(), "goback-driver-")); dirs.push(root);
  const home = join(root, "home");
  mkdirSync(home); mkdirSync(prefixOf());
  const host: HostEnv = { run: () => ({ status: 1, stdout: "" }), uid: () => 1000, sleep: () => {}, now: () => 0, realpath: p => p, readFile: () => null,
    exists: pid => pid === process.pid, kill: () => true, spawnDetached: () => true, execPath: "/n/node", unlink: () => true };
  const lockDeps = { pid: process.pid, processStart: (pid: number) => (pid === process.pid ? START.processStart : null), exists: (pid: number) => pid === process.pid,
    newToken: () => "f".repeat(32), now: () => new Date(), log: () => {} };
  const guard: GoBackGuard = () => true;
  const env: Phase2Env & { guard: GoBackGuard } = { host, liveness: lockDeps, lockDeps, self: { pid: process.pid, start: START }, hex8: () => "e5f6a7b8",
    date: () => new Date("2026-11-28T09:00:00Z"), installEnv: { run: () => { throw new Error("npm must never run for a Go back"); } },
    proveWritersGone: () => ({ ok: true }), waitHandedBack: () => true, log: () => {}, guard };
  return { home, env, guard, input: { home, committedId: COMMITTED, service: null, cliEntry: join(prefixOf(), "dist", "cli.js") } };
}
const offered = () => { offer.eligible = [{ attemptId: COMMITTED, committedAt: Date.parse("2026-11-27T18:00:00Z"), expiresAt: Date.parse("2026-12-04T18:00:00Z"), from: "2.5.0", version: "2.5.1" }]; };

describe("S-327: agend update --go-back's driver", () => {
  it("an entry not offered: not run, with the offer's own reason; no lock taken, Go back never asked", () => {
    const w = world();
    offer.unavailable = [{ attemptId: COMMITTED, reason: "the Go back window to 2.5.0 ended 2026-12-04T18:00:00.000Z" }];
    expect(runGoBackUpdate(w.input, w.env)).toEqual({ ran: false, reason: "the Go back window to 2.5.0 ended 2026-12-04T18:00:00.000Z" });
    expect(goBackCalls).toEqual([]);
    expect(existsSync(join(w.home, ".update.lock"))).toBe(false);
  });

  it("M-5321: a program outside the service uses the home: refused by name before the progress is claimed; Go back never asked", () => {
    const w = world(); offered();
    const service = { kind: "systemd" as const, unit: "com.agend.fleet.service", fragmentPath: "/u/com.agend.fleet.service" };
    committedService = service;
    writeFileSync(join(w.home, "fleet.lock"), JSON.stringify({ role: "fleet", pid: process.pid, nonce: "b".repeat(32), startedAt: new Date(0).toISOString() }));
    const asked: unknown[] = [], claim = vi.fn(() => null), beforeHold = vi.fn();
    const host: HostEnv = { ...w.env.host, run: (_, a) => (a.includes("MainPID") ? { status: 0, stdout: `${process.pid}\n` } : { status: 1, stdout: "" }) };
    const r = runGoBackUpdate({ ...w.input, service }, { ...w.env, host, claimProgress: claim, beforeHold, outsidePrograms: (u, pid) => { asked.push([u, pid]); return { reason: "in use by vim", said: "vim 正在使用" }; } });
    expect(r).toEqual({ ran: false, reason: "in use by vim", said: "vim 正在使用" });
    expect(asked).toEqual([["com.agend.fleet.service", process.pid]]);
    expect([claim.mock.calls, beforeHold.mock.calls, goBackCalls]).toEqual([[], [], []]);
    expect(existsSync(join(w.home, ".update.lock"))).toBe(false);
  });

  it("M-5314: its hold asks as a manual update, so a working agent doesn't refuse a Go back", () => {
    const w = world(); offered();
    goBackResult = { ok: true, attempt: { id: "x" } };
    writeFileSync(join(w.home, "fleet.lock"), JSON.stringify({ role: "fleet", pid: process.pid, nonce: "b".repeat(32), startedAt: new Date(0).toISOString() }));
    let t = 0;
    const asked = join(w.home, ".update-journal", "attempts", "20261128T090000Z-e5f6a7b8", "control"), beforeHold = vi.fn(() => { expect(existsSync(asked)).toBe(false); });
    runGoBackUpdate(w.input, { ...w.env, beforeHold, host: { ...w.env.host, now: () => t, sleep: (ms: number) => { t += ms; } } });
    expect(beforeHold).not.toHaveBeenCalled();
    expect((goBackCalls[0]!.deps as unknown as { barrier(a: unknown): unknown }).barrier({ id: "20261128T090000Z-e5f6a7b8", stage: "opened" })).toMatchObject({ ok: false });   // nobody answers here
    expect(beforeHold).toHaveBeenCalledTimes(1);                                                      // M-5321: said before the fleet is asked
    expect(JSON.parse(readFileSync(join(asked, "00000001-barrier.arm.req.json"), "utf8"))).toMatchObject({ op: "barrier.arm", args: { manual: true } });
  });

  it("offered: Go back runs under all three locks with the opening identity, the update's hands minus the install, the guard; every lock released after", () => {
    const w = world(); offered();
    goBackResult = { ok: true, attempt: { id: "x" } };
    const r = runGoBackUpdate(w.input, w.env);
    expect(r).toEqual({ ran: true, from: "2.5.0", result: goBackResult });
    expect(goBackCalls).toHaveLength(1);
    const call = goBackCalls[0]!;
    expect(call.committedId).toBe(COMMITTED);
    expect(call.locks).toHaveLength(3);                                                               // home, service, prefix: held through it
    expect(call.init).toMatchObject({ id: "20261128T090000Z-e5f6a7b8", updater: { pid: process.pid }, from: { name: "@songsid/agend", version: "2.5.1" } });
    expect(call.init).not.toHaveProperty("kind");
    expect(call.init).not.toHaveProperty("to");
    expect((call.init.extra as { expected: { old: { version: string } }; ownership: { prefix: string } })).toMatchObject({ expected: { old: { version: "2.5.1" } }, ownership: { prefix: prefixOf() } });
    expect(call.deps.guard).toBe(w.guard);
    expect(call.deps).not.toHaveProperty("install");
    expect(call.deps).not.toHaveProperty("beforeInstall");
    expect(call.deps.kit).toBeTruthy();
    expect(call.deps.commit).toBeTruthy();
    expect(call.deps.manager).toBeTruthy();
    for (const hand of ["barrier", "drain", "live", "prove", "handBack", "waitTakeover", "proveWritersGone"]) expect(typeof call.deps[hand], hand).toBe("function");
    for (const lock of [join(w.home, ".update.lock"), join(w.home, ".service.lock"), join(prefixOf(), ".agend-install.lock")]) expect(existsSync(lock), lock).toBe(false);
  });

  it("the home lock records the Go back's target (the version it returns to) and the committed install's prefix", () => {
    const w = world(); offered();
    goBackResult = { ok: true, attempt: { id: "x" } };
    runGoBackUpdate(w.input, w.env);
    expect(JSON.parse(goBackCalls[0]!.homeLock)).toMatchObject({ targetSpec: "@songsid/agend@2.5.0", installPrefix: prefixOf() });
  });

  it("another live update's home lock: not run, Go back never asked", () => {
    const w = world(); offered();
    writeFileSync(join(w.home, ".update.lock"), JSON.stringify({ pid: process.pid, processStart: START.processStart, prefix: w.home, targetSpec: "x", agendHome: w.home,
      token: "e".repeat(32), createdAt: new Date().toISOString() }) + "\n");
    const r = runGoBackUpdate(w.input, { ...w.env, lockDeps: { ...w.env.lockDeps, pid: 4_200_037 } });
    expect(r.ran).toBe(false);
    expect(goBackCalls).toEqual([]);
    expect(existsSync(join(prefixOf(), ".agend-install.lock"))).toBe(false);
  });

  it("Prism #4876 P2-2: the retained update was a detached fleet's, the install now runs a service — refused before anything stops or is claimed", () => {
    const w = world(); offered();
    let claims = 0;
    const service = { kind: "systemd" as const, unit: "com.agend.fleet.service", fragmentPath: join(root, "com.agend.fleet.service") };
    const r = runGoBackUpdate({ ...w.input, service }, { ...w.env, claimProgress: () => { claims++; return null; } });
    expect(r).toEqual({ ran: false, reason: "the install changed since that update (service)" });
    expect(goBackCalls).toEqual([]);
    expect(claims).toBe(0);
    for (const lock of [join(w.home, ".update.lock"), join(w.home, ".service.lock"), join(prefixOf(), ".agend-install.lock")]) expect(existsSync(lock), lock).toBe(false);
  });

  it("Prism #4876 P2-1: the progress record is claimed under all three locks, after the proofs, before Go back; a refusal there runs nothing", () => {
    const w = world(); offered();
    const atClaim: string[] = [];
    goBackResult = { ok: true, attempt: { id: "x" } };
    const claimProgress = () => { atClaim.push(...[join(w.home, ".update.lock"), join(w.home, ".service.lock"), join(prefixOf(), ".agend-install.lock")].filter(existsSync)); return null; };
    expect(runGoBackUpdate(w.input, { ...w.env, claimProgress }).ran).toBe(true);
    expect(atClaim).toHaveLength(3);
    // Not offered: never claimed.
    offer.eligible = [];
    let claims = 0;
    runGoBackUpdate(w.input, { ...w.env, claimProgress: () => { claims++; return null; } });
    expect(claims).toBe(0);
    // Claimed elsewhere: not run.
    offered(); goBackCalls.length = 0;
    expect(runGoBackUpdate(w.input, { ...w.env, claimProgress: () => "another update's progress is on record" })).toEqual({ ran: false, reason: "another update's progress is on record" });
    expect(goBackCalls).toEqual([]);
  });

  it("Fable #4876 P2-1: the running fleet (fleet.lock's holder) isn't the service's MainPID — not run, Go back never asked, locks released", () => {
    const w = world(); offered();
    const service = { kind: "systemd" as const, unit: "com.agend.fleet.service", fragmentPath: join(root, "com.agend.fleet.service") };
    committedService = service;
    writeFileSync(join(w.home, "fleet.lock"), JSON.stringify({ pid: process.pid, nonce: "n".repeat(32), createdAt: new Date().toISOString(), role: "fleet" }));
    const host: HostEnv = { ...w.env.host, run: (command, args) => (command === "systemctl" && args.includes("MainPID") ? { status: 0, stdout: "4200045\n" } : { status: 1, stdout: "" }) };
    const r = runGoBackUpdate({ ...w.input, service }, { ...w.env, host });
    expect(r).toEqual({ ran: false, reason: `the running fleet (pid ${process.pid}) isn't com.agend.fleet.service's (its MainPID is 4200045)` });
    expect(goBackCalls).toEqual([]);
    for (const lock of [join(w.home, ".update.lock"), join(w.home, ".service.lock"), join(prefixOf(), ".agend-install.lock")]) expect(existsSync(lock), lock).toBe(false);
  });

  it.each([
    ["the install can't be proven", { ownership: { ok: false, reason: "the bin link is someone else's" }, tuple: { state: "partial", reason: "x" } }, "the install can't be proven: the bin link is someone else's"],
    ["the installed AgEnD can't be read whole", null, "the installed AgEnD can't be read whole: its entry is missing"],
  ] as const)("Fable #4876 P2-2: %s — not run, Go back never asked, locks released", (_label, read, reason) => {
    const w = world(); offered();
    liveOverride = read ? () => read : i => ({ ...provenInstall(i), tuple: { state: "partial", reason: "its entry is missing", paths: [], interpreter: null, execStart: null, unresolved: [] } });
    expect(runGoBackUpdate(w.input, w.env)).toEqual({ ran: false, reason });
    expect(goBackCalls).toEqual([]);
    for (const lock of [join(w.home, ".update.lock"), join(w.home, ".service.lock"), join(prefixOf(), ".agend-install.lock")]) expect(existsSync(lock), lock).toBe(false);
  });

  it("the words: not run, refused, each way back, gone back", () => {
    const at = { id: "x" } as never;
    expect(goBackWords({ ran: false, reason: "no Go back is offered for x" })).toEqual({ lines: ["  ✗ Not gone back: no Go back is offered for x. Nothing was changed."], exitCode: 1 });
    expect(goBackWords({ ran: true, from: "2.5.0", result: { ok: false, outcome: "refused", reason: "On was turned on" } }).lines).toEqual(["  ✗ Not gone back to v2.5.0: On was turned on — nothing was changed."]);
    expect(goBackWords({ ran: true, from: "2.5.0", result: { ok: false, outcome: "rolled-back", reason: "r", attempt: at } }).lines[0]).toContain("the current version runs again");
    expect(goBackWords({ ran: true, from: "2.5.0", result: { ok: false, outcome: "manual", reason: "r", attempt: at } }).lines[0]).toContain("agend update --resolve");
    expect(goBackWords({ ran: true, from: "2.5.0", result: { ok: true, attempt: at } })).toEqual({ lines: ["  ✓ Went back to v2.5.0."], exitCode: 0 });
  });
});

describe("S-327: cli.ts wires --go-back", () => {
  const cli = readFileSync(new URL("../src/cli.ts", import.meta.url), "utf8");
  it("a hidden flag, alone, gated like any fleet control, dispatched before today's updater", () => {
    expect(cli).toMatch(/\.addOption\(new Option\("--go-back <attempt>", "[^"\n]*"\)\.hideHelp\(\)\)/);
    const at = cli.indexOf("if (opts.goBack !== undefined) {"), installer = cli.indexOf("── #2264: the target release installs itself ──");
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(cli.indexOf("if (opts.resolve || opts.recover || opts.clear !== undefined) {"));
    expect(at).toBeLessThan(installer);
    expect(cli.slice(at, cli.indexOf("if (opts.resolve || opts.recover || opts.clear !== undefined) {", at))).toMatch(/--go-back takes no other update option[\s\S]*gateFleetControl\(DATA_DIR, "update", \{ yes: opts\.yes \}\)[\s\S]*if \(process\.env\.AGEND_UPDATE_TX !== "1"\) \{[\s\S]*return;\s*\}\s*await goBackFromCli\(opts\.goBack\);\s*return;/);
  });

  it("goBackFromCli: S-230's real guard, an update marked running only through claimGoBackProgress, no stage written, no launchd", () => {
    const fn = cli.slice(cli.indexOf("async function goBackFromCli("), cli.indexOf("\n}\n", cli.indexOf("async function goBackFromCli(")));
    expect(fn).toMatch(/import\("\.\/update-goback-guard\.js"\)/);
    expect(fn).toMatch(/guard: realGoBackGuard,/);
    expect(fn).not.toMatch(/markUpdateInProgress|clearUpdateMarker/);
    // Prism #4876 r3: the CLI writes no stage at all; a web launch's record is the fleet's, recognised by its receipt (PR B).
    expect(fn).not.toMatch(/setUpdateProgressStage\(|setClaimedProgressStage|adoptUpdateMarker|markUpdateInProgress|progress: stage/);
    expect(fn).toMatch(/UPDATE_LAUNCH\.receipt !== undefined && fleetPid !== null \? \{ receipt: UPDATE_LAUNCH\.receipt, fleetPid \} : undefined/);
    // Prism #5177 (round 3): the claim is a shared write — made only through sharedWrite, under the home lock.
    expect(fn).toMatch(/claimProgress: \(\) => \{ const claimed = sharedWrite\("Go back's claim", \(\) => claimGoBackProgress\(DATA_DIR, Date\.now\(\), process\.pid, launch\)\);/);
    expect(fn).toMatch(/if \(service\.kind === "launchd"\) \{/);
    expect(fn).toMatch(/\^\\d\{8\}T\\d\{6\}Z-\[a-f0-9\]\{8\}\$/);
  });
});

describe("Prism #4876 r1–r3: claimGoBackProgress — an exclusive create only; nobody else's record touched", () => {
  const path = (home: string) => join(home, "update-in-progress.json");
  const recordOf = (home: string) => readFileSync(path(home), "utf8");
  const scratchHome = () => { const h = mkdtempSync(join(tmpdir(), "goback-claim-")); dirs.push(h); return h; };
  const FLEET = 4_200_041, STARTED = Date.now() - 60_000;              // fresh: within the marker's 15 minutes
  const webReceipt = (stage: string, startedAt = STARTED, pid = FLEET) => JSON.stringify({ startedAt, pid,
    progress: { operation: "update", stage, target: { surface: "web", adapterId: "web-update", chatId: "web", messageId: `web-update:${startedAt}` } } });
  const BUSY = "another update's progress is on record";
  const undo: (() => void)[] = [];
  afterEach(() => { afterBusyCheck = null; for (const u of undo.splice(0)) u(); });

  it("a receipt in progress — another update's, or even the fleet's preparing one for a web launch: refused, byte-identical", () => {
    const h = scratchHome();
    for (const record of [webReceipt("downloading", STARTED, process.pid), webReceipt("preparing")]) {
      writeFileSync(path(h), record);
      expect(claimGoBackProgress(h)).toBe(BUSY);
      expect(recordOf(h)).toBe(record);
    }
  });

  it("no record: a fresh, tagged record of its own, made by an exclusive create", () => {
    const h = scratchHome();
    expect(claimGoBackProgress(h, 1_000, 4_200_043)).toBeNull();
    expect(JSON.parse(recordOf(h))).toEqual({ startedAt: 1_000, pid: 4_200_043, writerBound: true });
  });

  it("r2: a settled record, an expired one, or a gone writer's, is left exactly as it is", () => {
    const h = scratchHome();
    for (const record of [webReceipt("complete", Date.now() - 1000), webReceipt("failed", Date.now() - 1000), JSON.stringify({ startedAt: Date.now() - 1000, pid: 4_200_097, writerBound: true }),
      webReceipt("downloading", Date.now() - 16 * 60_000, process.pid)]) {
      writeFileSync(path(h), record);
      expect(claimGoBackProgress(h, 2_000, 4_200_043)).toBeNull();
      expect(recordOf(h)).toBe(record);
    }
  });

  it("r2: a fleet's receipt published right after the busy check is kept — refused, byte-identical (no clear, no overwrite)", () => {
    const h = scratchHome();
    const published = webReceipt("preparing", Date.now(), FLEET);
    afterBusyCheck = () => writeFileSync(path(h), published);
    expect(claimGoBackProgress(h, 1_000, 4_200_043)).toBe(BUSY);
    expect(recordOf(h)).toBe(published);
    // Over a settled record too: it is never cleared first, so the new receipt survives.
    writeFileSync(path(h), webReceipt("complete", Date.now() - 1000));
    afterBusyCheck = () => writeFileSync(path(h), published);
    expect(claimGoBackProgress(h, 1_000, 4_200_043)).toBe(BUSY);
    expect(recordOf(h)).toBe(published);
  });

  it("r4: an entry at the marker's path that can't be read as one — a directory, a truncated write, not a marker — refuses, unchanged", () => {
    const h = scratchHome();
    mkdirSync(path(h));
    expect(claimGoBackProgress(h, 1_000, 4_200_043)).toBe("the update's progress record can't be read");
    expect(statSync(path(h)).isDirectory()).toBe(true);
    rmSync(path(h), { recursive: true });
    for (const record of [webReceipt("complete", Date.now() - 1000).slice(0, 40), "", JSON.stringify({ startedAt: "x", pid: 1 })]) {
      writeFileSync(path(h), record);
      expect(claimGoBackProgress(h, 1_000, 4_200_043)).toBe("the update's progress record can't be read");
      expect(recordOf(h)).toBe(record);
    }
  });

  it("r5: the existing marker is classified from ONE read — active then truncated is busy, never free", () => {
    const h = scratchHome();
    writeFileSync(path(h), webReceipt("complete", Date.now() - 1000));                // there, so the create meets EEXIST
    const active = webReceipt("preparing", Date.now(), FLEET), truncated = active.slice(0, 30);
    // The busy check sees it settled; the next read (after EEXIST) sees a fleet's active receipt; any read after, truncated.
    markerReads = [webReceipt("complete", Date.now() - 1000), active, truncated, truncated]; markerReadCount = 0;
    try { expect(claimGoBackProgress(h, 1_000, 4_200_043)).toBe(BUSY); }
    finally { markerReads = null; }
    expect(markerReadCount).toBe(2);                                                 // one for the busy check, one after EEXIST
    // Settled then truncated: refused as unreadable, not free.
    markerReads = [webReceipt("complete", Date.now() - 1000), truncated, webReceipt("complete", Date.now() - 1000)];
    try { expect(claimGoBackProgress(h, 1_000, 4_200_043)).toBe("the update's progress record can't be read"); }
    finally { markerReads = null; }
    // Gone again between the create and the read: nothing was classified, so nothing is free.
    markerReads = [webReceipt("complete", Date.now() - 1000), GONE];
    try { expect(claimGoBackProgress(h, 1_000, 4_200_043)).toBe("the update's progress record can't be read"); }
    finally { markerReads = null; }
  });

  it("PR B: this web launch's own record (the fleet's preparing receipt at the named startedAt, by the running fleet): proceeds, writing nothing", () => {
    const h = scratchHome();
    const own = webReceipt("preparing");
    writeFileSync(path(h), own);
    expect(claimGoBackProgress(h, 1_000, 4_200_043, { receipt: STARTED, fleetPid: FLEET })).toBeNull();
    expect(recordOf(h)).toBe(own);
    // Another startedAt, another fleet, or no longer preparing: busy, untouched.
    expect(claimGoBackProgress(h, 1_000, 4_200_043, { receipt: STARTED + 1, fleetPid: FLEET })).toBe(BUSY);
    expect(claimGoBackProgress(h, 1_000, 4_200_043, { receipt: STARTED, fleetPid: FLEET + 1 })).toBe(BUSY);
    const moved = webReceipt("downloading");
    writeFileSync(path(h), moved);
    expect(claimGoBackProgress(h, 1_000, 4_200_043, { receipt: STARTED, fleetPid: FLEET })).toBe(BUSY);
    expect(recordOf(h)).toBe(moved);
  });

  it("updateMarkerState: absent, active, inactive, unverifiable", () => {
    const h = scratchHome();
    expect(updateMarkerState(h)).toBe("absent");
    writeFileSync(path(h), webReceipt("preparing", Date.now(), FLEET)); expect(updateMarkerState(h)).toBe("active");
    writeFileSync(path(h), webReceipt("complete", Date.now())); expect(updateMarkerState(h)).toBe("inactive");
    writeFileSync(path(h), "{"); expect(updateMarkerState(h)).toBe("unverifiable");
    rmSync(path(h)); mkdirSync(path(h)); expect(updateMarkerState(h)).toBe("unverifiable");
  });

  it("r2: a record that can't be written refuses the claim", () => {
    if (process.getuid?.() === 0) return;                              // root writes anyway
    const h = scratchHome();
    chmodSync(h, 0o500); undo.push(() => chmodSync(h, 0o700));
    expect(claimGoBackProgress(h, 1_000, 4_200_043)).toBe("the update's progress can't be recorded");
    expect(existsSync(path(h))).toBe(false);
  });
});

describe("S-327 PR B: the web launch names its receipt — read once, removed from the environment", () => {
  it("takeUpdateLaunch: the receipt's startedAt (digits only), taken out like the key", async () => {
    const { takeUpdateLaunch, UPDATE_LAUNCH_RECEIPT_ENV } = await import("../src/update-selection-preflight.js");
    const env: NodeJS.ProcessEnv = { [UPDATE_LAUNCH_RECEIPT_ENV]: "1796000000123" };
    expect(takeUpdateLaunch(env)).toEqual({ key: undefined, chat: false, receipt: 1796000000123 });
    expect(env).toEqual({});
    expect(takeUpdateLaunch({ [UPDATE_LAUNCH_RECEIPT_ENV]: "12x" })).toEqual({ key: undefined, chat: false });
    expect(takeUpdateLaunch({ [UPDATE_LAUNCH_RECEIPT_ENV]: "99999999999999999" })).toEqual({ key: undefined, chat: false });
  });
});

describe("Prism #4896: the confirmed list and the receipt's own writes", () => {
  const path = (home: string) => join(home, "update-in-progress.json");
  const scratchHome = () => { const h = mkdtempSync(join(tmpdir(), "goback-own-")); dirs.push(h); return h; };
  it("P2-1: takeUpdateLaunch takes the confirmed list out of the environment; malformed is 'invalid', never absent", async () => {
    const { takeUpdateLaunch, GO_BACK_SET_ASIDE_ENV } = await import("../src/update-selection-preflight.js");
    const env: NodeJS.ProcessEnv = { [GO_BACK_SET_ASIDE_ENV]: JSON.stringify(["fleet.yaml", "instances"]) };
    expect(takeUpdateLaunch(env)).toEqual({ key: undefined, chat: false, setAside: ["fleet.yaml", "instances"] });
    expect(env).toEqual({});
    expect(takeUpdateLaunch({ [GO_BACK_SET_ASIDE_ENV]: "[]" }).setAside).toEqual([]);
    for (const bad of ["x", "{}", "[1]", "[\"a/b\"]", "[\"\"]"]) expect(takeUpdateLaunch({ [GO_BACK_SET_ASIDE_ENV]: bad }).setAside, bad).toBe("invalid");
    expect("setAside" in takeUpdateLaunch({})).toBe(false);
  });

  it("P2-1 (r4): the lists are items at the source; compared as they are", async () => {
    const { beyondConfirmed } = await import("../src/update-goback.js");
    expect(beyondConfirmed(["task-board.db", "fleet.yaml"], ["task-board.db", "fleet.yaml", "instances"])).toEqual([]);
    expect(beyondConfirmed(["new.json", "fleet.yaml", "new.json"], ["fleet.yaml"])).toEqual(["new.json"]);
  });

  it("Prism r4: a WAL-only change previews as its database; the settled snapshot (checkpointed, no WAL) compares equal", async () => {
    const { goBackChanges, snapshotChanges, beyondConfirmed } = await import("../src/update-goback.js");
    const { SNAPSHOT_MANIFEST } = await import("../src/update-snapshot-manifest.js");
    const home = scratchHome(), before = scratchHome(), after = scratchHome();
    const sha = (t: string) => createHash("sha256").update(t).digest("hex");
    writeFileSync(join(home, "task-board.db"), "db0"); chmodSync(join(home, "task-board.db"), 0o600);
    writeFileSync(join(home, "task-board.db-wal"), "wal"); chmodSync(join(home, "task-board.db-wal"), 0o600);
    mkdirSync(join(home, "notes-journal"), { mode: 0o700 }); chmodSync(join(home, "notes-journal"), 0o700);
    const m = (entries: unknown[]) => JSON.stringify({ schema: 1, home, databases: [{ rel: "task-board.db", userVersion: 1, schemaSha256: "x" }], entries });
    writeFileSync(join(before, SNAPSHOT_MANIFEST), m([{ rel: "task-board.db", type: "file", mode: 0o600, size: 3, sha256: sha("db0") }]));
    const preview = goBackChanges(home, before);
    // The WAL is named as its database; an ordinary directory with a SQLite-like suffix stays its own item.
    expect(preview).toEqual({ ok: true, changed: ["notes-journal", "task-board.db"] });
    // Stopped and settled: the WAL checkpointed into the database, no WAL file left.
    writeFileSync(join(after, SNAPSHOT_MANIFEST), m([{ rel: "task-board.db", type: "file", mode: 0o600, size: 3, sha256: sha("db1") },
      { rel: "notes-journal", type: "dir", mode: 0o700 }]));
    const final = snapshotChanges(before, after);
    expect(final).toEqual({ ok: true, changed: ["notes-journal", "task-board.db"] });
    expect(beyondConfirmed(final.ok ? final.changed : [], preview.ok ? preview.changed : [])).toEqual([]);
    // A directory or link named like a sidecar of a classified database is never folded into it.
    writeFileSync(join(after, SNAPSHOT_MANIFEST), m([{ rel: "task-board.db", type: "file", mode: 0o600, size: 3, sha256: sha("db0") },
      { rel: "task-board.db-journal", type: "dir", mode: 0o700 }, { rel: "task-board.db-shm", type: "link", mode: 0o777, target: "x" }]));
    expect(snapshotChanges(before, after)).toEqual({ ok: true, changed: ["task-board.db-journal", "task-board.db-shm"] });
  });

  it("P2-1 (r2): a mode-only change is a change, in the preview and in the stopped snapshot's comparison", async () => {
    const { goBackChanges, snapshotChanges } = await import("../src/update-goback.js");
    const { SNAPSHOT_MANIFEST } = await import("../src/update-snapshot-manifest.js");
    const home = scratchHome(), before = scratchHome(), after = scratchHome();
    writeFileSync(join(home, "fleet.yaml"), "x"); chmodSync(join(home, "fleet.yaml"), 0o600);
    const sha = createHash("sha256").update("x").digest("hex");
    const manifest = (mode: number) => JSON.stringify({ schema: 1, home, databases: [], entries: [{ rel: "fleet.yaml", type: "file", mode, size: 1, sha256: sha }] });
    writeFileSync(join(before, SNAPSHOT_MANIFEST), manifest(0o644)); writeFileSync(join(after, SNAPSHOT_MANIFEST), manifest(0o600));
    expect(goBackChanges(home, before)).toEqual({ ok: true, changed: ["fleet.yaml"] });
    expect(snapshotChanges(before, after)).toEqual({ ok: true, changed: ["fleet.yaml"] });
    expect(snapshotChanges(after, after)).toEqual({ ok: true, changed: [] });
  });


  it("P2-1: the CLI refuses an unreadable confirmed list before anything; a readable one goes to the driver", () => {
    const src = readFileSync(join(process.cwd(), "src", "cli.ts"), "utf8");
    const fn = src.slice(src.indexOf("async function goBackFromCli("), src.indexOf("async function resolveOrRecover("));
    expect(fn.indexOf('UPDATE_LAUNCH.setAside === "invalid"')).toBeGreaterThan(-1);
    // Prism r2: a receipt-bound (web) launch without the list refuses; a person's `agend update --go-back` has neither.
    expect(fn).toContain('(UPDATE_LAUNCH.receipt !== undefined && UPDATE_LAUNCH.setAside === undefined)');
    expect(fn.indexOf('UPDATE_LAUNCH.setAside === "invalid"')).toBeLessThan(fn.indexOf("transactionServiceOf()"));
    expect(fn).toMatch(/Array\.isArray\(UPDATE_LAUNCH\.setAside\) \? \{ confirmedSetAside: UPDATE_LAUNCH\.setAside \} : \{\}/);
    expect(readFileSync(join(process.cwd(), "src", "update-phase2.ts"), "utf8")).toMatch(/\.\.\.\(i\.confirmedSetAside \? \{ confirmedSetAside: i\.confirmedSetAside \} : \{\}\),/);
  });

  it("P2-2 (r2): a receipt's failure lives under its own name: a successor published meanwhile is never rewritten, nor shown failed", async () => {
    const { beginUpdateProgress, setOwnUpdateProgressStage, readUpdateProgress, clearUpdateMarker, isUpdateInProgress } = await import("../src/update-marker.js");
    const { webUpdateTarget } = await import("../src/web-update.js");
    const h = scratchHome(), A = Date.now() - 2_000, B = A + 1_000;
    beginUpdateProgress(h, webUpdateTarget(A), A, { version: "2.4.0" });
    // A successor replaces the receipt between the failure's check and its write: simulate by failing after it landed.
    beginUpdateProgress(h, webUpdateTarget(B), B);
    const successor = readFileSync(path(h), "utf8");
    expect(setOwnUpdateProgressStage(h, A, "failed", { error: "x" })).toBe(false);
    expect(readFileSync(path(h), "utf8")).toBe(successor);
    expect(readUpdateProgress(h)!.progress.stage).toBe("preparing");
    // The failure written for the first receipt (as if it raced in): stays under that receipt's name, never the successor's.
    beginUpdateProgress(h, webUpdateTarget(A), A, { version: "2.4.0" });
    expect(setOwnUpdateProgressStage(h, A, "failed", { error: "x" })).toBe(true);
    beginUpdateProgress(h, webUpdateTarget(B), B);
    expect(readUpdateProgress(h)!.progress.stage).toBe("preparing");                 // the successor, as published
    expect(isUpdateInProgress(h)).toBe(true);
    // Prism's race exactly: the failure's one read sees its own receipt, the successor is on disk by the write.
    const own = JSON.stringify({ startedAt: A, pid: process.pid, progress: { operation: "update", stage: "preparing", target: webUpdateTarget(A), version: "2.4.0", goBack: true } });
    markerReads = [own];
    try { expect(setOwnUpdateProgressStage(h, A, "failed", { error: "late" })).toBe(true); } finally { markerReads = null; }
    expect(readFileSync(path(h), "utf8")).toBe(successor);
    expect(readUpdateProgress(h)!.progress.stage).toBe("preparing");
    clearUpdateMarker(h);
    expect(readdirSync(h).filter(n => n.startsWith("update-in-progress"))).toEqual([]);
  });

  it("P2-2: setOwnUpdateProgressStage writes only on its own receipt (startedAt and this process)", async () => {
    const { beginUpdateProgress, setOwnUpdateProgressStage, readUpdateProgress } = await import("../src/update-marker.js");
    const h = scratchHome();
    const { webUpdateTarget } = await import("../src/web-update.js");
    expect(beginUpdateProgress(h, webUpdateTarget(1_000), 1_000, { version: "2.4.0" })).toBe(true);
    expect(readUpdateProgress(h)!.progress).toMatchObject({ stage: "preparing", version: "2.4.0", goBack: true });   // whole in one write
    const mine = readFileSync(path(h), "utf8");
    expect(setOwnUpdateProgressStage(h, 999, "failed", { error: "x" })).toBe(false);
    expect(readFileSync(path(h), "utf8")).toBe(mine);
    expect(setOwnUpdateProgressStage(h, 1_000, "failed", { error: "x" })).toBe(true);
    expect(readFileSync(path(h), "utf8")).toBe(mine);                                  // the shared record itself untouched
    expect(readUpdateProgress(h)!.progress).toMatchObject({ stage: "failed", error: "x", failedStage: "preparing", goBack: true });   // projected
  });

  it("P2-2: the web Go back writes its receipt once (no stage write after it) and fails only its own", () => {
    const src = readFileSync(join(process.cwd(), "src", "fleet-manager.ts"), "utf8");
    const fn = src.slice(src.indexOf("private async startWebGoBack("), src.indexOf("private startWebGoBackOnce("));
    expect(fn).toMatch(/persistUpdateProgress\(this\.dataDir, webUpdateTarget\(startedAt\), startedAt, \{ version: entry\.from \}\)/);
    expect(fn).not.toMatch(/setUpdateProgressStage\(|failUpdateProgress\(/);
    expect(fn).toMatch(/setOwnUpdateProgressStage\(this\.dataDir, startedAt, "failed"/);
  });
});
