// M-5321: before an update stops a fleet systemd runs, a program outside the service that uses the home is named.
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OUTSIDE_GRACE_MS, outsidePrograms, readCgroup, type OutsideDeps } from "../src/update-outside.js";
import type { Exempt } from "../src/update-writers.js";
import { readCurrent } from "../src/update-journal.js";
import { phase2Words, runTransactionUpdate, type Phase2Env } from "../src/update-phase2.js";

/** The install, proven, without a real one on disk. */
vi.mock("../src/update-host.js", async orig => ({ ...await orig<typeof import("../src/update-host.js")>(),
  liveHand: () => () => ({ ownership: { ok: true, value: { binLinks: {} } }, tuple: { state: "complete", tuple: { version: "2.4.0", integrity: null } } }) }));

const dirs: string[] = [];
afterEach(() => { vi.unstubAllEnvs(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

interface Proc { env?: string | null; cwd?: string; files?: string[]; name?: string; cgroup?: string | null; uid?: number }
const UNIT = "com.agend.fleet.service", SERVICE = `/user.slice/user-1000.slice/user@1000.service/app.slice/${UNIT}`, SESSION = "/user.slice/user-1000.slice/session-3.scope";
const FLEET = 100, UPDATER = 10, START = { processStart: "s" };
const exempt: Exempt = { updater: { pid: UPDATER, start: START }, runner: null, helpers: [] };

/** A home and processes: each has the home in its environment and runs in a login session, unless given. */
function world(more: Record<number, Proc>, o: { platform?: NodeJS.Platform; onSleep?: (now: number, procs: Record<number, Proc>) => void } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "outside-"))); dirs.push(home);
  const procs: Record<number, Proc> = { [UPDATER]: {}, [FLEET]: { cgroup: `0::${SERVICE}\n` }, ...more };
  let now = 0;
  const p = (pid: number) => procs[pid];
  const d: OutsideDeps = {
    cgroupOf: pid => (p(pid)?.cgroup === undefined ? `0::${SESSION}\n` : p(pid)!.cgroup!), now: () => now, sleep: ms => { now += ms; o.onSleep?.(now, procs); },
    writers: {
      listPids: () => Object.keys(procs).map(Number), uidOf: pid => (p(pid) ? p(pid)!.uid ?? 1000 : "gone"),
      agendHomeOf: pid => { const q = p(pid); return !q ? "gone" : q.env === undefined ? home : q.env === "" ? undefined : q.env; },
      cwdOf: pid => p(pid)?.cwd?.replace("HOME", home) ?? "/tmp", filesOf: pid => (p(pid)?.files ?? []).map(f => f.replace("HOME", home)), ppidOf: () => 1,
      startOf: () => START, sleep: () => {}, sealed: () => false, nameOf: pid => p(pid)?.name ?? null,
      sameProcess: () => true, uid: 1000, platform: o.platform ?? "linux",
    },
  };
  return { home, now: () => now, ask: (unit = UNIT) => outsidePrograms(home, unit, FLEET, exempt, d) };
}

describe("M-5321: programs outside the service", () => {
  it("what runs in the service, or in a cgroup under it, ends with it: not in the way, and no wait", () => {
    const w = world({ 101: { cgroup: `0::${SERVICE}\n` }, 102: { cgroup: `0::${SERVICE}/agent\n` }, 103: { env: "" }, 104: { uid: 0 } });
    expect(w.ask()).toBeNull();
    expect(w.now()).toBe(0);
  });

  it("a terminal, a program with a file open and one started with AGEND_HOME are each named in plain words", () => {
    const terminal = world({ 400: { name: "bash", env: "", cwd: "HOME/workspaces" } });
    expect(terminal.ask()).toBe(`AgEnD's folder is in use by a terminal open in ${terminal.home}/workspaces (bash, process 400). Close it, then try again`);
    expect(terminal.now()).toBeGreaterThanOrEqual(OUTSIDE_GRACE_MS);
    const several = world({ 400: { name: "sqlite3", env: "", files: ["HOME/scheduler.db"] }, 401: { name: "node" }, 402: { env: "", cwd: "HOME" } });
    expect(several.ask()).toBe(`AgEnD's folder is in use by 3 programs: sqlite3 with ${several.home}/scheduler.db open (process 400); `
      + `node started with AGEND_HOME=${several.home} (process 401); a program running in ${several.home} (process 402). Close them, then try again`);
  });

  it("five are named and the rest counted; a control character in a name never reaches the terminal", () => {
    const w = world(Object.fromEntries([400, 401, 402, 403, 404, 405, 406].map(pid => [pid, { name: "no\x1bde" }])));
    expect(w.ask()).toMatch(/^AgEnD's folder is in use by 7 programs: (no\?de started with \S+ \(process 40[0-4]\); ){5}and 2 more\. Close them, then try again$/);
  });

  it("a folder whose name only starts like the service's is outside it", () => {
    expect(world({ 400: { name: "vim", cgroup: `0::${SERVICE}2\n` } }).ask()).toContain("vim");
  });

  it("one that ends by itself meanwhile isn't in the way", () => {
    expect(world({ 400: {} }, { onSleep: (now, procs) => { if (now >= 1500) delete procs[400]; } }).ask()).toBeNull();
  });

  it("cgroup v1: systemd's own hierarchy decides, not the others", () => {
    const v1 = (path: string) => `5:cpu,cpuacct:/\n1:name=systemd:${path}\n0::/\n`;
    expect(world({ [FLEET]: { cgroup: v1(SERVICE) }, 400: { name: "vim", cgroup: v1(SESSION) } }).ask()).toContain("vim");
    expect(world({ [FLEET]: { cgroup: v1(SERVICE) }, 400: { name: "vim", cgroup: v1(SERVICE) } }).ask()).toBeNull();
  });

  it("nothing unproven refuses: an unreadable cgroup or process, a fleet not in that service, another system", () => {
    expect(world({ 400: { cgroup: null } }).ask()).toBeNull();
    expect(world({ [FLEET]: { cgroup: null }, 400: {} }).ask()).toBeNull();
    expect(world({ 400: {}, 401: { env: null } }).ask()).toBeNull();
    expect(world({ 400: {} }).ask("other.service")).toBeNull();
    expect(world({ 400: {} }, { platform: "darwin" }).ask()).toBeNull();
  });

  it("a path in the user's own folder is shortened, and only there", () => {
    const w = world({ 400: { name: "zsh", env: "", cwd: "HOME" } });
    vi.stubEnv("HOME", dirname(w.home));
    expect(w.ask()).toContain(`a terminal open in ~/${w.home.split("/").pop()} (zsh, process 400)`);
    vi.stubEnv("HOME", w.home.slice(0, -1));
    expect(w.ask()).toContain(`open in ${w.home} (`);
  });

  it.runIf(process.platform === "linux")("this process's own cgroup is readable; a pid that isn't there is null", () => {
    expect(readCgroup(process.pid)).toMatch(/^\d+:[^:]*:\//m);
    expect(readCgroup(2 ** 30)).toBeNull();
  });
});

describe("M-5321: the update it stops", () => {
  function update(service: boolean, asked: unknown[] = []) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "outside-update-"))); dirs.push(root);
    const home = join(root, "home"), prefix = join(root, "prefix"), unit = join(root, UNIT);
    mkdirSync(home); mkdirSync(prefix); writeFileSync(unit, "[Service]\n");
    writeFileSync(join(home, "fleet.lock"), JSON.stringify({ pid: process.pid, nonce: "a".repeat(32), createdAt: new Date().toISOString(), role: "fleet" }) + "\n");
    const live = (pid: number) => pid === process.pid;
    const lockDeps = { pid: process.pid, processStart: (pid: number) => (live(pid) ? "s" : null), exists: live, newToken: () => "f".repeat(32), now: () => new Date(), log: () => {} };
    let now = 0;
    const env: Phase2Env = {
      host: { run: (_, args) => (args.includes("MainPID") ? { status: 0, stdout: `${process.pid}\n` } : { status: 1, stdout: "" }), uid: () => 1000, sleep: ms => { now += ms; }, now: () => now,
        realpath: p => p, readFile: () => null, exists: live, kill: () => { throw new Error("nothing is ended"); }, spawnDetached: () => true, execPath: "/n/node", unlink: () => true },
      liveness: lockDeps, lockDeps, self: { pid: process.pid, start: START }, hex8: () => "a1b2c3d4", date: () => new Date(), installEnv: { run: () => { throw new Error("nothing is installed"); } },
      proveWritersGone: () => ({ ok: true }), waitHandedBack: () => true, log: () => {},
      outsidePrograms: (u, pid) => { asked.push([u, pid]); return "AgEnD's folder is in use by vim. Close it, then try again"; },
    };
    const r = runTransactionUpdate({ home, target: { name: "@songsid/agend", version: "2.4.1" }, prefix, cliEntry: join(prefix, "cli.js"), manual: true,
      service: service ? { kind: "systemd", unit: UNIT, fragmentPath: unit } : null }, env);
    return { r, asked, home, prefix };
  }

  it("refused before an attempt is opened: the running fleet is never asked to hold or stop, every lock is released", () => {
    const { r, asked, home, prefix } = update(true);
    expect(r).toEqual({ ran: false, reason: "AgEnD's folder is in use by vim. Close it, then try again", refused: true });
    expect(phase2Words(r, "2.4.1").lines).toEqual(["  ✗ Not updated: AgEnD's folder is in use by vim. Close it, then try again. Nothing was changed."]);
    expect(asked).toEqual([[UNIT, process.pid]]);
    expect(readCurrent(home).state).toBe("none");
    for (const lock of [join(home, ".update.lock"), join(home, ".service.lock"), join(prefix, ".agend-install.lock")]) expect(existsSync(lock), lock).toBe(false);
  });

  it("a fleet no service runs isn't asked about", () => {
    const asked: unknown[] = [];
    // The stand-in install is no whole one, so it stops at the attempt's opening, past where the check would be.
    expect(() => update(false, asked)).toThrow("the opening identity is malformed");
    expect(asked).toEqual([]);
  });
});
