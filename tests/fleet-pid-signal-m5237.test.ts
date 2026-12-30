/**
 * M-5237: no command signals the number in fleet.pid before it is proven to be a fleet. Each path is run against real
 * processes this test starts: a stand-in fleet (its command line is a fleet's), and a stranger whose pid the file holds
 * (what a crash or a reboot leaves behind). `agend stop` itself is never run here: it would reach this host's service.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { notifyFleetReload, quickstartReload, realFleetSignalIo, reloadFleetByPid, signalPublishedFleet, stopFleetBeforeService, stopFleetByPid,
  stopServiceFleetByPid, unprovenFleetText, type FleetSignalIo } from "../src/fleet-pid-signal.js";
import { acquireFleetLock, releaseFleetLock } from "../src/fleet-lock.js";
import { FLEET_STOP_TIMEOUT_MS } from "../src/fleet-stop-budget.js";
import { getLocale, setLocale } from "../src/locale.js";

let dir: string, pidPath: string, lines: string[], children: ChildProcess[], sent: Array<[number, string]>, io: FleetSignalIo;
const locale = getLocale();
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "m5237-")); pidPath = join(dir, "fleet.pid"); lines = []; children = []; sent = [];
  io = { ...realFleetSignalIo, kill: (pid, signal) => { sent.push([pid, signal]); realFleetSignalIo.kill(pid, signal); },
    log: l => { lines.push(l); }, error: l => { lines.push(`! ${l}`); } };
  setLocale("en");
});
afterEach(() => {
  for (const c of children) if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true });
  setLocale(locale);
});

const running = (c: ChildProcess) => c.exitCode === null && c.signalCode === null;
/** A process of our own; `fleet` gives it a fleet's command line and handlers. A stranger has none: any signal ends it. */
async function start(fleet: boolean): Promise<ChildProcess> {
  const code = fleet ? "process.on('SIGHUP',()=>console.log('reloaded'));process.on('SIGTERM',()=>process.exit(0));" : "";
  const child = spawn(process.execPath, ["-e", `${code}setInterval(()=>{},1000);console.log('up')`, ...(fleet ? ["cli.js", "fleet", "start"] : [])],
    { stdio: ["ignore", "pipe", "ignore"] });
  children.push(child);
  await new Promise<void>(resolve => child.stdout!.once("data", () => resolve()));
  return child;
}
const publish = (pid: number | string) => writeFileSync(pidPath, String(pid));
/** Long enough for a signal to have ended a process that has no handler. */
const settle = () => new Promise(resolve => setTimeout(resolve, 150));
async function deadPid(): Promise<number> {
  const child = await start(false), gone = new Promise(resolve => child.once("exit", resolve));
  child.kill("SIGKILL"); await gone;
  return child.pid!;
}

const DONE = "  ✓ Fleet hot-reloaded.";
/** Every path that used to signal the raw number: how it is run, and what it says. */
const PATHS: Array<{ name: string; signal: "SIGTERM" | "SIGHUP"; run: () => unknown; ok: (pid: number) => string[]; stale: (pid: number) => string[]; none: string[]; codes?: [ok: number, stale: number, none: number] }> = [
  { name: "agend fleet stop", signal: "SIGTERM", run: () => stopFleetByPid(pidPath, io), ok: () => ["Fleet stopped"],
    stale: () => ["! Fleet is not running (removed an old PID file)"], none: ["! Fleet is not running (no PID file found)"], codes: [0, 1, 1] },
  { name: "agend stop, no service", signal: "SIGTERM", run: () => stopServiceFleetByPid(pidPath, false, io), ok: pid => [`Stopped fleet (PID ${pid})`],
    stale: () => ["Fleet not running."], none: ["No service installed and no running fleet found."], codes: [0, 0, 0] },
  { name: "agend stop, service manager unavailable", signal: "SIGTERM", run: () => stopServiceFleetByPid(pidPath, true, io),
    ok: pid => [`Stopped fleet via PID (${pid}). Service manager unavailable.`], stale: () => ["Fleet not running."], none: ["Service is not running or already stopped."], codes: [0, 0, 0] },
  { name: "agend reload", signal: "SIGHUP", run: () => reloadFleetByPid(pidPath, io), ok: pid => [`✓ Sent SIGHUP to fleet (PID ${pid}) — config will be reloaded`],
    stale: pid => [`! Fleet process not found (PID ${pid}). It may have crashed.`], none: ["! Fleet is not running. Start with: agend start"], codes: [0, 1, 1] },
  { name: "agend schedule …", signal: "SIGHUP", run: () => notifyFleetReload(pidPath, io), ok: () => ["Fleet manager notified to reload config."],
    stale: () => ["Fleet manager not running. Config will be loaded on next start."], none: ["Fleet manager not running. Config will be loaded on next start."] },
  { name: "quickstart", signal: "SIGHUP", run: () => quickstartReload(pidPath, DONE, io), ok: () => [DONE], stale: () => [], none: [] },
  { name: "a setup that starts the service", signal: "SIGTERM", run: () => stopFleetBeforeService(pidPath, io), ok: () => [], stale: () => [], none: [] },
];

describe.each(PATHS)("M-5237: $name", ({ signal, run, ok, stale, none, codes }) => {
  it("the fleet: signalled once, as before", async () => {
    const fleet = await start(true); publish(fleet.pid!);
    const exited = new Promise(resolve => fleet.once("exit", resolve));
    const reloaded = signal === "SIGHUP" ? new Promise<string>(resolve => fleet.stdout!.once("data", d => resolve(String(d)))) : null;
    const code = await run();
    expect(sent).toEqual([[fleet.pid, signal]]);
    expect(lines).toEqual(ok(fleet.pid!));
    if (codes) expect(code).toBe(codes[0]);
    if (reloaded) { expect(await reloaded).toContain("reloaded"); expect(running(fleet)).toBe(true); }
    else await exited;
  });

  it("a reused pid: the stranger is never signalled and keeps running; the stale file is removed", async () => {
    const stranger = await start(false); publish(stranger.pid!);
    const code = await run();
    await settle();
    expect(sent).toEqual([]);
    expect(running(stranger)).toBe(true);
    expect(existsSync(pidPath)).toBe(false);
    expect(lines).toEqual(stale(stranger.pid!));
    if (codes) expect(code).toBe(codes[1]);
  });

  it("a pid that is gone: nothing signalled, the stale file removed; no file: said as before", async () => {
    const pid = await deadPid(); publish(pid);
    let code = await run();
    expect([sent, existsSync(pidPath), lines]).toEqual([[], false, stale(pid)]);
    if (codes) expect(code).toBe(codes[1]);
    lines.length = 0;
    code = await run();
    expect([sent, lines]).toEqual([[], none]);
    if (codes) expect(code).toBe(codes[2]);
  });

  it("not provable (no readable command line, another user's process, not a pid): nothing signalled, the file stays, and it says so", async () => {
    const fleet = await start(true), probes = io.probes;
    const eperm = () => { throw Object.assign(new Error("EPERM"), { code: "EPERM" }); };
    for (const [content, over] of [[fleet.pid!, { command: () => "" }], [fleet.pid!, { start: () => null }], [fleet.pid!, { kill0: eperm }], ["", {}], ["-1", {}], ["0", {}], ["1", {}], ["12x", {}],
      ["1", { readPidFile: eperm }]] as const) {
      publish(content); lines.length = 0;
      io.probes = { ...probes, ...over };
      let said: string[];
      try { const code = await run(); said = lines; if (codes) expect(code, String(content)).toBe(1); }
      catch (error) { said = [(error as Error).message]; }
      expect(said.map(l => l.replace(/^! /, "").trim()), String(content)).toEqual([unprovenFleetText(pidPath, content === fleet.pid ? fleet.pid! : null)]);
      expect(readFileSync(pidPath, "utf8"), String(content)).toBe(String(content));
    }
    expect(sent).toEqual([]);
    expect(running(fleet)).toBe(true);
  });
});

describe("M-5237: the proof holds at the moment of the signal", () => {
  const FLEET = "node cli.js fleet start";
  const probes = (o: { starts?: string[]; files?: string[] } = {}) => {
    let s = 0, f = 0;
    const starts = o.starts ?? ["100"], files = o.files ?? ["4242"];
    return { readPidFile: () => files[Math.min(f++, files.length - 1)]!, kill0: () => {}, exited: () => false, start: () => starts[Math.min(s++, starts.length - 1)]!, command: () => FLEET };
  };
  const fake = (p: ReturnType<typeof probes>, kill: FleetSignalIo["kill"] = (pid, sig) => { sent.push([pid, sig]); }) => ({ ...io, probes: p, kill, unlink: (path: string) => { lines.push(`unlink ${path}`); } });

  it("control: the same process twice is signalled", () => {
    expect(signalPublishedFleet(pidPath, "SIGTERM", fake(probes()))).toMatchObject({ state: "signalled", pid: 4242 });
    expect(sent).toEqual([[4242, "SIGTERM"]]);
  });

  it("the pid is reused by another fleet between the two looks: not signalled, its file kept", () => {
    expect(signalPublishedFleet(pidPath, "SIGTERM", fake(probes({ starts: ["100", "200"] })))).toEqual({ state: "unproven", pid: 4242 });
    expect([sent, lines]).toEqual([[], []]);
  });

  it("another fleet publishes itself meanwhile: not signalled, its file kept", () => {
    expect(signalPublishedFleet(pidPath, "SIGTERM", fake(probes({ files: ["4242", "4242", "5151"] })))).toEqual({ state: "unproven", pid: 4242 });
    expect([sent, lines]).toEqual([[], []]);
  });

  it("gone at the signal itself (ESRCH) is stale; refused (EPERM) proves nothing, and the file stays", () => {
    const failing = (code: string) => () => { throw Object.assign(new Error(code), { code }); };
    expect(signalPublishedFleet(pidPath, "SIGHUP", fake(probes(), failing("EPERM")))).toEqual({ state: "unproven", pid: 4242 });
    expect(lines).toEqual([]);
    expect(signalPublishedFleet(pidPath, "SIGHUP", fake(probes(), failing("ESRCH")))).toEqual({ state: "stale", pid: 4242 });
    expect(lines).toEqual([`unlink ${pidPath}`]);
  });
});

describe("M-5237: the commands use it", () => {
  const read = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");
  const command = (from: string, to: string) => { const s = read("cli.ts"), i = s.indexOf(from); expect(i, from).toBeGreaterThan(0); return s.slice(i, s.indexOf(to, i)); };

  it("each site calls the proven signal", () => {
    expect(command("function signalFleetReload()", "\n}")).toContain('notifyFleetReload(join(DATA_DIR, "fleet.pid"))');
    expect(command('.description("Stop fleet or specific instance")', '.command("restart")')).toContain('stopFleetByPid(join(DATA_DIR, "fleet.pid"))');
    expect(command('.command("reload")', '.command("install")')).toContain('reloadFleetByPid(join(DATA_DIR, "fleet.pid"))');
    expect(read("cli.ts").match(/stopServiceFleetByPid\(join\(DATA_DIR, "fleet\.pid"\), (?:true|false)\)/g)).toHaveLength(2);
    expect(read("quickstart.ts").match(/quickstartReload\(join\(DATA_DIR, "fleet\.pid"\)/g)).toHaveLength(2);
    expect(read("service-installer.ts")).toContain("stopFleetBeforeService(pidPath)");
  });

  it("no raw signal is left in the files that read fleet.pid: only restart's own proven one", () => {
    const raw = ["cli.ts", "quickstart.ts", "setup-wizard.ts", "service-installer.ts"].flatMap(f => read(f).split("\n")
      .filter(l => /process\.kill\(/.test(l) && !/process\.kill\([^;]*, 0\)/.test(l)).map(l => `${f}: ${/process\.kill\([^)]*\)/.exec(l)![0]}`));
    expect(raw).toEqual(["cli.ts: process.kill(oldPid, signal)"]);
  });
});

describe("M-5958: agend stop without a service waits for exit and lock release", () => {
  it("waits for a delayed-exit fleet to release fleet.lock and removes fleet.pid before returning 0", async () => {
    const lockPath = join(dir, "fleet.lock");
    const child = spawn(
      process.execPath,
      [
        "-e",
        [
          "const fs = require('node:fs');",
          `const lockPath = ${JSON.stringify(lockPath)};`,
          "const rec = JSON.stringify({ pid: process.pid, nonce: 'n1', createdAt: new Date().toISOString(), role: 'fleet' }) + '\\n';",
          "fs.writeFileSync(lockPath, rec, { mode: 0o600 });",
          "process.on('SIGTERM', () => {",
          "  setTimeout(() => { try { fs.unlinkSync(lockPath); } catch {} process.exit(0); }, 450);",
          "});",
          "setInterval(() => {}, 1000);",
          "console.log('ready');",
        ].join(" "),
        "cli.js",
        "fleet",
        "start",
      ],
      { stdio: ["ignore", "pipe", "ignore"] },
    );
    children.push(child);
    await new Promise<void>(resolve => child.stdout!.once("data", () => resolve()));
    publish(child.pid!);
    expect(existsSync(lockPath)).toBe(true);

    const code = await stopServiceFleetByPid(pidPath, false, io);
    expect(code).toBe(0);
    expect(lines).toEqual([`Stopped fleet (PID ${child.pid})`]);
    expect(existsSync(pidPath)).toBe(false);
    expect(existsSync(lockPath)).toBe(false);
    // An immediate subsequent start acquires fleet.lock without colliding.
    const next = acquireFleetLock(dir);
    expect(releaseFleetLock(next)).toBe(true);
  });

  it("honors the 5-minute outer stop budget (e.g. a 66s multi-batch shutdown) and returns 1 without claiming Stopped on timeout", async () => {
    const FLEET = "node cli.js fleet start";
    const makeFake = (exitAtMs: number | null) => {
      let now = 0;
      const unlinked: string[] = [];
      const fakeIo: FleetSignalIo = {
        ...io,
        now: () => now,
        sleep: async ms => { now += ms; },
        kill: (pid, sig) => { sent.push([pid, sig]); },
        unlink: p => { unlinked.push(p); },
        probes: {
          readPidFile: () => "4242",
          kill0: () => { if (exitAtMs !== null && now >= exitAtMs) throw Object.assign(new Error("ESRCH"), { code: "ESRCH" }); },
          exited: () => false,
          start: () => "100",
          command: () => FLEET,
        },
      };
      return { fakeIo, getNow: () => now, unlinked };
    };

    // 66s graceful stop succeeds inside FLEET_STOP_TIMEOUT_MS (300s)
    const slow = makeFake(66_000);
    expect(await stopServiceFleetByPid(pidPath, false, slow.fakeIo)).toBe(0);
    expect(slow.getNow()).toBe(66_000);
    expect(slow.unlinked).toEqual([pidPath]);
    expect(lines).toEqual(["Stopped fleet (PID 4242)"]);

    // Never exits -> times out at FLEET_STOP_TIMEOUT_MS, keeps fleet.pid, prints error, exits 1
    lines.length = 0;
    const stuck = makeFake(null);
    expect(await stopServiceFleetByPid(pidPath, true, stuck.fakeIo)).toBe(1);
    expect(stuck.getNow()).toBe(FLEET_STOP_TIMEOUT_MS);
    expect(stuck.unlinked).toEqual([]);
    expect(lines).toEqual(["! Fleet (PID 4242) is still running after 300 seconds. Run the same command again to keep waiting."]);

    // Running it again after timeout re-signals and waits until exit, then clears fleet.pid and exits 0
    lines.length = 0;
    const retry = makeFake(1_000);
    expect(await stopServiceFleetByPid(pidPath, false, retry.fakeIo)).toBe(0);
    expect(retry.getNow()).toBe(1_000);
    expect(retry.unlinked).toEqual([pidPath]);
    expect(lines).toEqual(["Stopped fleet (PID 4242)"]);

    // Same exit-1 contract for stopFleetByPid
    lines.length = 0;
    const stuckFleetStop = makeFake(null);
    expect(await stopFleetByPid(pidPath, stuckFleetStop.fakeIo)).toBe(1);
    expect(stuckFleetStop.getNow()).toBe(FLEET_STOP_TIMEOUT_MS);
    expect(stuckFleetStop.unlinked).toEqual([]);
    expect(lines).toEqual(["! Fleet (PID 4242) is still running after 300 seconds. Run the same command again to keep waiting."]);
  });
});
