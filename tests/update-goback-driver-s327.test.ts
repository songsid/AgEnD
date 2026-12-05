// S-327: `agend update --go-back <attempt>`'s driver (update-phase2.ts runGoBackUpdate) — Go back on a real host the way
// Phase 2 drives an update: only an offered entry; the three locks in order, held through `runGoBack` and released after;
// the install proven; the opening identity (the current install as `from`, the running fleet as generation old); the
// update's hands minus the install (no npm) and S-230's guard passed through; no refresh. Go back itself is stubbed here
// (its own end-to-end test is update-goback-m3770): this pins what the driver gives it and what it says.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  return { ...real, identityOf: (a: { id: string }) => (a.id === COMMITTED ? { ownership: { prefix: prefixOf() } } : real.identityOf(a as never)) };
});
vi.mock("../src/update-host.js", async orig => {
  const real = await orig<typeof import("../src/update-host.js")>();
  return { ...real, liveHand: (i: { home: string; prefix: string; service: unknown }) => () => provenInstall(i) };
});

import { goBackWords, runGoBackUpdate, type Phase2Env } from "../src/update-phase2.js";
import type { GoBackGuard } from "../src/update-goback.js";
import type { HostEnv } from "../src/update-host.js";

const COMMITTED = "20261127T180000Z-a1b2c3d4";
const START = { processStart: "Thu Nov 27 18:00:00 2026" };
let root = "";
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
afterEach(() => { goBackCalls.length = 0; offer.eligible = []; offer.unavailable = []; goBackResult = null; for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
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
    expect(cli.slice(at, at + 600)).toMatch(/--go-back takes no other update option[\s\S]*gateFleetControl\(DATA_DIR, "update", \{ yes: opts\.yes \}\)[\s\S]*await goBackFromCli\(opts\.goBack\);\s*return;/);
  });

  it("goBackFromCli: S-230's real guard, the transaction's tagged marker, no launchd", () => {
    const fn = cli.slice(cli.indexOf("async function goBackFromCli("), cli.indexOf("\n}\n", cli.indexOf("async function goBackFromCli(")));
    expect(fn).toMatch(/import\("\.\/update-goback-guard\.js"\)/);
    expect(fn).toMatch(/guard: realGoBackGuard,/);
    expect(fn).toMatch(/if \(service\.kind === "launchd"\) \{/);
    expect(fn).toMatch(/\^\\d\{8\}T\\d\{6\}Z-\[a-f0-9\]\{8\}\$/);
  });
});
