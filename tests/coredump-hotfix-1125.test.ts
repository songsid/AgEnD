/**
 * #1113 hotfix (beta.2 /update stuck): systemd 249 silently ignores
 * CoredumpFilter= in a unit file, so #1122's loaded-value gate refused every
 * `agend restart`, `/update` reported "fleet restart failed", and the fleet kept
 * running the previous version — which a second `/update` then called "already
 * up to date". (a) the gate is gone; (b) the fleet sets its own coredump_filter,
 * inherited by everything it starts; (c) `agend update` restarts a fleet that
 * predates the installed package.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { coredumpFilterLaunchPrefix, disableCoredumpMemory, limitFleetCoreDumps } from "../src/coredump-filter.js";
import { processStartMs, runningFleetPredatesInstall } from "../src/update-check.js";
import { renderSystemdUnit } from "../src/service-installer.js";
import { finish, newAttemptId, openAttempt } from "../src/update-journal.js";
import { beginUpdateProgress, readUpdateProgress, setUpdateProgressStage } from "../src/update-marker.js";
import { webUpdateTarget } from "../src/web-update.js";
import { fakeBusctl } from "./support/fake-busctl.js";

/**
 * The installed `agend` (#1449: the update proves the service runs it on the verified Node by its shebang): a node
 * script that reports `version`, keeps the unit as it is (`install`), and runs this build for everything else.
 */
/**
 * A global install of THIS build at `version`, as npm lays it out (#1450: `agend restart` checks that the loaded service
 * starts the code that is running, so the installed package must really be the code that runs — not a stub that
 * forwards to another file).
 */
function installedCopy(globalPkg: string, version: string): void {
  mkdirSync(globalPkg, { recursive: true });
  for (const dir of ["dist", "templates", "launcher"]) spawnSync("cp", ["-r", join(process.cwd(), dir), join(globalPkg, dir)]);
  const manifest = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8"));
  // bin: the sh launcher. No runtime pins (#1450): the copy shares node_modules (with the bundled runtime package) but
  // has no receipt of its own, and these tests are about the restart, not the runtime — so it runs on this Node.
  writeFileSync(join(globalPkg, "package.json"), JSON.stringify({ ...manifest, version, optionalDependencies: undefined }));
  symlinkSync(join(process.cwd(), "node_modules"), join(globalPkg, "node_modules"));
}

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "agend-1125-")); dirs.push(d); return d; };
const linux = process.platform === "linux" && existsSync("/proc/self/coredump_filter");
const cli = join(process.cwd(), "dist", "cli.js");
const builtFilter = join(process.cwd(), "dist", "coredump-filter.js");

describe("(b) the fleet sets its own coredump_filter", () => {
  it("writes 0, reports already/kept/unsupported/failed honestly", () => {
    const path = join(tmp(), "coredump_filter");
    writeFileSync(path, "00000033\n");
    expect(disableCoredumpMemory(path, "linux", {})).toBe("set");
    expect(readFileSync(path, "utf8")).toBe("0");
    expect(disableCoredumpMemory(path, "linux", {})).toBe("already");
    writeFileSync(path, "00000033\n");
    expect(disableCoredumpMemory(path, "linux", { AGEND_KEEP_COREDUMP_FILTER: "1" })).toBe("kept");
    expect(readFileSync(path, "utf8")).toBe("00000033\n");
    expect(disableCoredumpMemory(path, "darwin", {})).toBe("unsupported");
    expect(disableCoredumpMemory(join(tmp(), "missing"), "linux", {})).toBe("unsupported");
    // A file that ignores the write (as a kernel refusing it would).
    const stuck = join(tmp(), "stuck");
    writeFileSync(stuck, "00000033\n");
    chmodSync(stuck, 0o444);
    expect(disableCoredumpMemory(stuck, "linux", {})).toBe("failed");
    // A write that is accepted but does not take: verified by reading it back.
    expect(disableCoredumpMemory("/dev/null", "linux", {})).toBe("failed");
  });

  it.skipIf(!linux || !existsSync(builtFilter))("is inherited by a child process AND by a pane of a tmux server it starts (real /proc, real tmux)", () => {
    const dir = tmp();
    const paneOut = join(dir, "pane");
    const socket = `agend-1125-${process.pid}`;
    const script = `
      import { disableCoredumpMemory } from ${JSON.stringify(builtFilter)};
      import { execFileSync, spawnSync } from "node:child_process";
      const outcome = disableCoredumpMemory();
      const child = execFileSync("cat", ["/proc/self/coredump_filter"], { encoding: "utf8" }).trim();
      spawnSync("tmux", ["-L", ${JSON.stringify(socket)}, "new-session", "-d", "-s", "x",
        "sh -c 'cat /proc/self/coredump_filter > ${paneOut}; sleep 1'"]);
      console.log(JSON.stringify({ outcome, child }));
    `;
    try {
      const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", env: { ...process.env, AGEND_KEEP_COREDUMP_FILTER: "" } });
      expect(r.status, r.stderr).toBe(0);
      const got = JSON.parse(r.stdout.trim().split("\n").pop()!);
      expect(["set", "already"]).toContain(got.outcome);
      expect(got.child).toBe("00000000");
      for (let i = 0; i < 50 && !existsSync(paneOut); i++) spawnSync("sleep", ["0.1"]);
      expect(readFileSync(paneOut, "utf8").trim()).toBe("00000000");
    } finally {
      spawnSync("tmux", ["-L", socket, "kill-server"]);
    }
  });
});

describe("(b) every AgEnD CLI launch sets its own filter — even in a tmux server the fleet did not start (#1125 review)", () => {
  it("the prefix applies on Linux only and honours the opt-out", () => {
    expect(coredumpFilterLaunchPrefix("linux", {})).toBe("echo 0 2>/dev/null >/proc/self/coredump_filter; ");
    expect(coredumpFilterLaunchPrefix("linux", { AGEND_KEEP_COREDUMP_FILTER: "1" })).toBe("");
    expect(coredumpFilterLaunchPrefix("darwin", {})).toBe("");
  });

  it.skipIf(!existsSync(cli))("the daemon puts it in front of every launch command (built daemon.js)", () => {
    const daemon = readFileSync(join(process.cwd(), "dist", "daemon.js"), "utf8");
    expect(daemon).toMatch(/const cmd = coredumpFilterLaunchPrefix\(\) \+ agentPriorityLaunchPrefix\(this\.config\.cpu_priority\) \+ `\$\{envPrefix\} ` \+ this\.backend\.buildCommand\(launchConfig\);/);
  });

  // A server that already existed with the default (0x33) filter — the
  // default socket may hold the user's own session, which AgEnD reuses and
  // never kills. Real tmux, private socket; dash and bash as default-shell.
  it.skipIf(!linux)("a new pane of an EXISTING 0x33 server gets 0 with the prefix, 0x33 without (real tmux)", () => {
    const dir = tmp();
    const sock = join(dir, "sock");
    const tm = (...args: string[]) => spawnSync("tmux", ["-S", sock, ...args], { encoding: "utf8" });
    // Start the server from a shell whose filter is the kernel default.
    spawnSync("sh", ["-c", `echo 0x33 > /proc/self/coredump_filter; exec tmux -S '${sock}' new-session -d -s user 'sleep 60'`]);
    try {
      for (const shell of ["/bin/dash", "/bin/bash"].filter(existsSync)) {
        tm("set-option", "-g", "default-shell", shell);
        const withPrefix = join(dir, `with-${shell.split("/").pop()}`);
        const without = join(dir, `without-${shell.split("/").pop()}`);
        tm("new-window", "-d", `${coredumpFilterLaunchPrefix("linux", {})}cat /proc/self/coredump_filter > ${withPrefix}; sleep 1`);
        tm("new-window", "-d", `cat /proc/self/coredump_filter > ${without}; sleep 1`);
        const written = (f: string) => existsSync(f) && readFileSync(f, "utf8").trim() !== "";
        for (let i = 0; i < 50 && !(written(withPrefix) && written(without)); i++) spawnSync("sleep", ["0.1"]);
        expect(readFileSync(without, "utf8").trim(), `${shell}: the server's own filter`).toBe("00000033");
        expect(readFileSync(withPrefix, "utf8").trim(), `${shell}: the launch prefix`).toBe("00000000");
      }
    } finally {
      tm("kill-server");
    }
  });
});

describe("(b) the fleet start-up step", () => {
  it("logs the outcome; only a failed write is an error", () => {
    const run = (outcome: ReturnType<typeof disableCoredumpMemory>) => {
      const info: string[] = []; const error: string[] = [];
      limitFleetCoreDumps({ info: m => info.push(m), error: m => error.push(m) }, () => outcome);
      return { info, error };
    };
    expect(run("set").info).toEqual([expect.stringContaining("coredump_filter=0")]);
    expect(run("already").info).toHaveLength(1);
    expect(run("failed").error).toEqual([expect.stringContaining("#1113")]);
    expect(run("kept")).toEqual({ info: [], error: [] });
    expect(run("unsupported")).toEqual({ info: [], error: [] });
  });

  // Starting a real fleet is off the table (it joins whatever tmux server it
  // reaches and cleans it up), so the wiring is checked in the BUILT CLI: the
  // singleton claim every fleet start goes through calls the step after taking
  // the lock and before returning — i.e. before FleetManager spawns anything.
  it.skipIf(!existsSync(cli))("every fleet start goes through it: the built CLI calls it inside claimFleetSingleton, after the lock", () => {
    const text = readFileSync(cli, "utf8");
    const body = /function claimFleetSingleton\(\) \{([\s\S]*?)\n\}/.exec(text)?.[1] ?? "";
    expect(body).toMatch(/setProcessFleetLock\(acquireFleetLock[\s\S]*limitFleetCoreDumps\([\s\S]*return true;/);
    // The one in-process fleet entry point (fleet start) claims first. #2356 removed the other one, the in-process
    // takeover of `fleet restart --reload`: every full restart is `agend restart` now.
    expect(text.match(/if \(!claimFleetSingleton\(\)\)\s*return;\s*const \{ FleetManager \}/g)?.length).toBe(1);
  });
});

describe("(c) a fleet that predates the installed package", () => {
  it("is detected from its start time; unknown is never a restart", () => {
    const installed = Date.parse("2026-10-03T04:27:39Z");
    const started = (ms: number | null) => () => ms;
    const fleet = () => true;
    expect(runningFleetPredatesInstall({ pid: 42, installedAtMs: installed, processStartMs: started(installed - 60_000), isFleetProcess: fleet })).toBe(true);
    expect(runningFleetPredatesInstall({ pid: 42, installedAtMs: installed, processStartMs: started(installed + 60_000), isFleetProcess: fleet })).toBe(false);
    // Within the margin: a fleet restarted right as the package landed.
    expect(runningFleetPredatesInstall({ pid: 42, installedAtMs: installed, processStartMs: started(installed - 1_000), isFleetProcess: fleet })).toBe(false);
    expect(runningFleetPredatesInstall({ pid: null, installedAtMs: installed, processStartMs: started(0), isFleetProcess: fleet })).toBe(false);
    expect(runningFleetPredatesInstall({ pid: 42, installedAtMs: installed, processStartMs: started(null), isFleetProcess: fleet })).toBe(false);
    expect(runningFleetPredatesInstall({ pid: 42, installedAtMs: Number.NaN, processStartMs: started(0), isFleetProcess: fleet })).toBe(false);
    // Not confirmed to be a fleet (recycled/unrelated pid, unreadable command line): never.
    expect(runningFleetPredatesInstall({ pid: 42, installedAtMs: installed, processStartMs: started(installed - 60_000), isFleetProcess: () => false })).toBe(false);
  });

  it("reads a real process start time; a missing pid is null", () => {
    const self = processStartMs(process.pid);
    expect(self).not.toBeNull();
    expect(self!).toBeLessThanOrEqual(Date.now() + 1_000);
    expect(self!).toBeGreaterThan(Date.now() - 24 * 3_600_000);
    expect(processStartMs(2 ** 22 + 12345)).toBeNull();
  });
});

/**
 * A live process whose command line is `argv0` (`exec -a`), double-forked so
 * it is NOT this test's child: a fleet under systemd is nobody's child here,
 * and a signalled child of ours would linger as a zombie that still "exists".
 */
function startOrphan(argv0: string, script?: string): number {
  const body = script === undefined ? "sleep 300" : `bash -c ${JSON.stringify(script)}`;
  const r = spawnSync("bash", ["-c", `(exec -a ${JSON.stringify(argv0)} ${body} </dev/null >/dev/null 2>&1 &) ; sleep 0.2; pgrep -n -f ${JSON.stringify(`^${argv0}`)}`], { encoding: "utf8" });
  const pid = Number.parseInt(r.stdout.trim(), 10);
  if (!Number.isInteger(pid)) throw new Error(`could not start ${argv0}: ${r.stderr}`);
  return pid;
}

describe("`agend update` when the package is already current (built CLI copy, stubbed npm + systemctl)", () => {
  /** A live process whose command line reads like a fleet (`exec -a`), or not. */
  function liveProcess(argv0: string): { pid: number; stop(): void } {
    const pid = startOrphan(argv0);
    return { pid, stop: () => { try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } } };
  }

  /**
   * Runs `agend update --beta` from a fresh COPY of dist/: its cli.js mtime is
   * "now", so a process started before the copy predates the install.
   */
  function update(fleetPid: number | null, opts: { installedVersion?: string; pidFile?: (path: string) => void; keep?: (home: string) => void } = {}) {
    const home = tmp();
    try {
      const agendHome = join(home, ".agend");
      mkdirSync(agendHome, { recursive: true });
      if (fleetPid !== null) writeFileSync(join(agendHome, "fleet.pid"), `${fleetPid}\n`);
      opts.pidFile?.(join(agendHome, "fleet.pid"));
      if (fleetPid !== null) spawnSync("sleep", ["2.5"]); // age comparison only for a real candidate PID
      const pkg = join(home, "pkg");
      mkdirSync(pkg);
      spawnSync("cp", ["-r", join(process.cwd(), "dist"), join(pkg, "dist")]);
      spawnSync("cp", ["-r", join(process.cwd(), "templates"), join(pkg, "templates")]);
      // Runtime root admission shares this shipped helper with the installer (#2435).
      spawnSync("cp", ["-r", join(process.cwd(), "launcher"), join(pkg, "launcher")]);
      // No runtime pins, as in installedCopy (#1450).
      writeFileSync(join(pkg, "package.json"), JSON.stringify({ ...JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")), optionalDependencies: undefined }));
      symlinkSync(join(process.cwd(), "node_modules"), join(pkg, "node_modules"));
      const unitDir = join(home, ".config", "systemd", "user");
      mkdirSync(unitDir, { recursive: true });
      writeFileSync(join(unitDir, "com.agend.fleet.service"), renderSystemdUnit({
        // as `agend install` writes it for the installed package: its global bin (#1449: a restart is refused unless the
        // service starts the verified install)
        label: "com.agend.fleet", execPath: join(home, "bin", "agend"), workingDirectory: agendHome,
        logPath: join(agendHome, "daemon.log"), path: `${join(home, "bin")}:/usr/bin:/bin`,
      }));
      const bin = join(home, "bin");
      mkdirSync(bin);
      const log = join(home, "calls.log");
      writeFileSync(log, "");
      const version = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")).version;
      // The global package npm reports as installed: before restarting a fleet that predates it, the update verifies
      // it (#1449 review: version, bin on PATH, a database opens on its node).
      const globalPkg = join(home, "lib", "node_modules", "@songsid", "agend");
      // The installed `agend`: this build — its `install --no-activate` refreshes the unit, its `restart` is the real one.
      installedCopy(globalPkg, opts.installedVersion ?? version);
      symlinkSync(join(globalPkg, "launcher", "agend"), join(bin, "agend"));   // npm's bin link
      writeFileSync(join(bin, "npm"), `#!/bin/sh\necho "npm $*" >> '${log}'\ncase "$*" in view*) echo '${version}';; "root -g") echo '${join(home, "lib", "node_modules")}';; "prefix -g") echo '${home}';; esac\nexit 0\n`);
      // systemd 249 as observed: CoredumpFilter stays 0x33 whatever the unit file says.
      writeFileSync(join(bin, "systemctl"), `#!/bin/sh
echo "systemctl $*" >> '${log}'
case "$*" in *is-active*) echo active;; esac
case "$*" in *"show -p KillMode --value"*) echo mixed;; esac
case "$*" in *"show -p TimeoutStopUSec --value"*) echo 5min;; esac
case "$*" in *"show -p CoredumpFilter --value"*) echo 0x33;; esac
exit 0
`);
      symlinkSync(process.execPath, join(bin, "node"));
      writeFileSync(join(bin, "busctl"), fakeBusctl(log, join(home, ".config", "systemd", "user", "com.agend.fleet.service")));
      chmodSync(join(bin, "busctl"), 0o755);
      chmodSync(join(bin, "npm"), 0o755);
      chmodSync(join(bin, "systemctl"), 0o755);
      const r = spawnSync(process.execPath, [join(pkg, "dist", "cli.js"), "update", "--beta"], {
        env: { ...process.env, AGEND_ALLOW_TEST_FLEET_CONTROL: "1", AGEND_INSTANCE_NAME: "", HOME: home, AGEND_HOME: agendHome, PATH: `${bin}:${process.env.PATH}` },
        encoding: "utf8", timeout: 60_000,
      });
      const calls = readFileSync(log, "utf8").trim().split("\n").filter(Boolean);
      opts.keep?.(home);
      return { r, calls, fixtureHome: home, out: `${r.stdout}\n${r.stderr}`, restarted: calls.some(c => /^systemctl --user restart com\.agend\.fleet/.test(c)) };
    } finally {
      // The synchronous child and all reads are finished. Do not accumulate two
      // copied builds per table row in the shared ten-second afterEach hook.
      rmSync(home, { recursive: true, force: true });
    }
  }

  it.skipIf(!existsSync(cli) || !linux)("a PID-file-only stand-in is refused before the CoredumpFilter check (#2823)", () => {
    const fleet = liveProcess("node /opt/agend/bin/agend fleet start");
    try {
      const { r, out, calls, restarted } = update(fleet.pid);
      expect(restarted, `${out}\n${calls.join("\n")}`).toBe(false);
      expect(r.status).toBe(1);
      expect(out).toContain("fleet ownership could not be verified");
      expect(calls.some(c => c.startsWith("npm install"))).toBe(false); // nothing to install
    } finally { fleet.stop(); }
  });

  it.skipIf(!existsSync(cli) || !linux)("never restarts for an old process that is NOT a fleet: recycled or unrelated pid in a stale fleet.pid (#1125 review)", () => {
    const stranger = liveProcess("node /home/u/some-other-tool.js serve");
    try {
      const { r, out, restarted } = update(stranger.pid);
      expect(restarted, out).toBe(false);
      // #2823: a live unproven PID beside an installed unit holds before the old stale-fleet heuristic.
      expect(r.stdout).not.toContain("Already up to date");
      expect(r.stderr).toContain("fleet ownership could not be verified");
      expect(r.status).toBe(1);
      expect(r.stdout).not.toContain("the running fleet started before it was");
    } finally { stranger.stop(); }
    // pid 1 (init) predates everything and is alive — still not a fleet.
    expect(update(1).restarted).toBe(false);
  });

  // Prism #5177 (S-261): an open or unresolved attempt refuses `agend update` before the same-version branch, which would
  // otherwise restart the fleet or point at `agend start` under the attempt's fence.
  it.skipIf(!existsSync(cli) || !linux)("an open or manual-recovery update journal: refused before the already-installed branch — nothing started, restarted or installed", () => {
    for (const stage of ["open", "manual"] as const) {
      let after = "";
      const journal = (path: string) => {
        const home = dirname(path), id = newAttemptId(new Date("2026-12-12T08:00:00Z"), "abababab");
        const r = openAttempt(home, { id, kind: "update", updater: { pid: 4_200_011, start: { processStart: "x" } }, from: { name: "@songsid/agend", version: "2.5.0", integrity: null },
          to: { name: "@songsid/agend", version: "2.5.1", integrity: null }, extra: { fleets: [] } });
        if (!r.ok) throw new Error(r.reason);
        if (stage === "manual") finish(home, r.attempt, { kind: "manual-recovery", reason: "rig" });
      };
      let record = "";
      const withRecord = (path: string) => {
        journal(path);
        // Another updater's in-progress record (its own receipt, its own pid): Prism #5177 round 2 — never rewritten here.
        const home = dirname(path), at = Date.now() - 3_000;
        if (!beginUpdateProgress(home, webUpdateTarget(at), at) || !setUpdateProgressStage(home, "starting")) throw new Error("record not written");
        if (readUpdateProgress(home)?.progress.stage !== "starting") throw new Error("record not readable");
        record = readFileSync(join(home, "update-in-progress.json"), "utf8");
        recordPath = join(home, "update-in-progress.json");
      };
      let recordPath = "";
      const { r, out, calls, restarted } = update(null, { pidFile: path => { withRecord(path); }, keep: (home: string) => { after = readFileSync(join(home, ".agend", "update-in-progress.json"), "utf8"); } });
      expect(recordPath, stage).not.toBe("");
      expect(after, `${stage}: the other updater's record is byte for byte as it was`).toBe(record);
      expect(restarted, `${stage}\n${out}`).toBe(false);
      expect(calls.some(c => /^systemctl --user (start|restart)/.test(c) || c.startsWith("npm install")), `${stage}\n${out}`).toBe(false);
      expect(r.stderr, `${stage}\n${out}`).toMatch(stage === "open" ? /Not updated: an update is already in progress \(\d{8}T\d{6}Z-abababab, opened\)/ : /Not updated: update attempt \d{8}T\d{6}Z-abababab, manual-recovery needs manual recovery\. Run `agend update --resolve`\./);
      expect(r.stderr, `${stage}\n${out}`).not.toContain("the fleet is not running");
      expect(r.status, `${stage}\n${out}`).toBe(1);
    }
  }, 60_000);

  // #1829 ⑥: the target installed, no fleet running → never "Already up to date": verified, then the exact next step.
  it.skipIf(!existsSync(cli) || !linux)("no fleet.pid, or a pid that is gone → 'installed but not running — run: agend start', exit 1, nothing started", () => {
    const gone = liveProcess("node /opt/agend/bin/agend fleet start");
    gone.stop();
    spawnSync("sleep", ["0.2"]);
    for (const pid of [null, gone.pid]) {
      const { r, out, calls, restarted } = update(pid);
      expect(restarted, out).toBe(false);
      expect(calls.some(c => /^systemctl --user (start|restart)/.test(c)), out).toBe(false);
      expect(r.stdout, out).not.toContain("Already up to date");
      expect(r.stderr, out).toContain("is installed but the fleet is not running — run: agend start");
      expect(r.status, out).toBe(1);
    }
  }, 30_000);

  // #2823: an unreadable/unparseable claim beside a unit holds; it proves neither stopped nor safely managed.
  it.skipIf(!existsSync(cli) || !linux)("a fleet.pid that is a directory, empty, malformed or unreadable → not 'not running'", () => {
    const writers: Array<[string, (path: string) => void]> = [
      ["directory", path => mkdirSync(path)],
      ["empty", path => writeFileSync(path, "")],
      ["malformed", path => writeFileSync(path, "not-a-pid\n")],
      ["beyond process.kill's range", path => writeFileSync(path, "2147483648\n")],
    ];
    if (process.getuid?.() !== 0) writers.push(["unreadable", path => { writeFileSync(path, `${process.pid}\n`); chmodSync(path, 0o000); }]);
    for (const [label, pidFile] of writers) {
      const { r, out, restarted, fixtureHome } = update(null, { pidFile });
      expect(existsSync(fixtureHome), `${label}: fixture cleanup completed before the next row`).toBe(false);
      expect(restarted, `${label}\n${out}`).toBe(false);
      expect(r.stderr, `${label}\n${out}`).not.toContain("the fleet is not running");
      expect(r.stdout, `${label}\n${out}`).not.toContain("Already up to date");
      expect(r.stderr, `${label}\n${out}`).toContain("fleet ownership could not be verified");
    }
  }, 60_000);

  it.skipIf(!existsSync(cli) || !linux)("no fleet running and the installed package does not verify → the reinstall message, not 'run: agend start'", () => {
    const { r, out, restarted } = update(null, { installedVersion: "0.0.1" });
    expect(restarted, out).toBe(false);
    expect(r.stderr, out).toContain("Reinstall a working version");
    expect(r.stderr, out).not.toContain("run: agend start");
    expect(r.stdout, out).not.toContain("Already up to date");
    expect(r.status, out).toBe(1);
  });

  it.skipIf(!existsSync(cli))("leaves a fleet that is already running the installed code alone; no fleet → nothing", () => {
    expect(update(process.pid).restarted).toBe(false); // the test runner: not a fleet, and newer anyway
    expect(update(null).restarted).toBe(false);
    expect(update(2 ** 22 + 4321).restarted).toBe(false); // a pid that does not exist
  }, 60_000);   // three built-CLI runs; the two with no fleet also verify the install (#1829)
});

describe("detached `agend restart` signals only a confirmed fleet (built CLI; the self-spawn is recorded, no fleet starts)", () => {
  function detachedRestart(argv0: string | null, script?: string) {
    const home = tmp();
    const agendHome = join(home, ".agend");
    mkdirSync(agendHome, { recursive: true });
    const proc = argv0 === null ? null : { pid: startOrphan(argv0, script) };
    if (proc) writeFileSync(join(agendHome, "fleet.pid"), `${proc.pid}\n`);
    const bin = join(home, "bin");
    mkdirSync(bin);
    const log = join(home, "calls.log");
    writeFileSync(log, "");
    // The detached branch starts `<node> dist/cli.js fleet start` (#1450 C5): the test process guard records it in
    // AGEND_TEST_SELF_SPAWN_LOG and runs nothing — never a real fleet here.
    writeFileSync(join(bin, "systemctl"), `#!/bin/sh\nexit 1\n`);
    chmodSync(join(bin, "systemctl"), 0o755);
    // A detached restart must run on the Node this package selects (restart guard, #1450 C6). Once the checkout pins
    // and verified its bundled runtime (npm ci), that is not this test's Node — AGEND_NODE names it as the selection.
    // Real inert orphan ownership/signals, accelerated monotonic budget: the five-minute
    // grace is modelled in ~10s, without changing production or waiting five minutes.
    const clock = join(home, "monotonic-clock.mjs");
    writeFileSync(clock, `const now = performance.now.bind(performance); Object.defineProperty(performance, "now", { value: () => now() * 30 });`);
    const r = spawnSync(process.execPath, ["--import", `file://${clock}`, cli, "restart"], {
      env: { ...process.env, AGEND_ALLOW_TEST_FLEET_CONTROL: "1", AGEND_INSTANCE_NAME: "", HOME: home, AGEND_HOME: agendHome, PATH: `${bin}:${process.env.PATH}`, AGEND_TEST_SELF_SPAWN_LOG: log, AGEND_NODE: process.execPath },
      encoding: "utf8", timeout: 60_000,
    });
    spawnSync("sleep", ["0.5"]);
    let alive = false;
    if (proc) { try { process.kill(proc.pid!, 0); alive = true; } catch { alive = false; } }
    if (proc) { try { process.kill(proc.pid!, "SIGKILL"); } catch { /* gone */ } }
    return { r, alive, calls: readFileSync(log, "utf8"), pidFileLeft: existsSync(join(agendHome, "fleet.pid")) };
  }

  it.skipIf(!existsSync(cli) || !linux || process.env.AGEND_SYSTEMD_UNIT_PRESENT === "1")("an unrelated process named by a stale fleet.pid is never signalled", () => {
    const res = detachedRestart("node /home/u/some-other-tool.js serve");
    expect(res.alive, `${res.r.stdout}${res.r.stderr}`).toBe(true);
    expect(res.calls).not.toContain("agend fleet start");
    expect(res.pidFileLeft).toBe(false); // treated as a stale pid file
  });

  it.skipIf(!existsSync(cli) || !linux || process.env.AGEND_SYSTEMD_UNIT_PRESENT === "1")("a confirmed detached fleet is stopped and started again", () => {
    const res = detachedRestart("node /opt/agend/bin/agend fleet start");
    expect(res.alive, `${res.r.stdout}${res.r.stderr}`).toBe(false);
    expect(res.calls).toContain("agend fleet start");
  });

  // The accelerated clock models the five-minute SIGTERM grace in ~10 real seconds.
  it.skipIf(!existsSync(cli) || !linux || process.env.AGEND_SYSTEMD_UNIT_PRESENT === "1")("a fleet that ignores SIGTERM is SIGKILLed", () => {
    const res = detachedRestart("node /opt/agend/bin/agend fleet start", "trap '' TERM; while :; do sleep 0.1; done");
    expect(res.alive, `${res.r.stdout}${res.r.stderr}`).toBe(false);
    expect(res.calls).toContain("agend fleet start");
  }, 60_000);

  it.skipIf(!existsSync(cli) || !linux || process.env.AGEND_SYSTEMD_UNIT_PRESENT === "1")("the pid is re-confirmed before SIGKILL: one that stopped being the fleet is left alone", () => {
    // On SIGTERM the same pid becomes an unrelated process — a pid reused
    // during the grace period, without the race.
    const res = detachedRestart("node /opt/agend/bin/agend fleet start", "trap 'exec -a reused-by-another-tool sleep 300' TERM; while :; do sleep 0.1; done");
    expect(res.alive, `${res.r.stdout}${res.r.stderr}`).toBe(true);
  }, 60_000);
});

/**
 * Opt-in (`AGEND_SYSTEMD_E2E=1`, a user systemd): the template loaded as a REAL
 * unit file by the user manager — the one check that tells a directive systemd
 * applies from one it silently ignores (systemd 249 ignores CoredumpFilter= in
 * a unit file; stubs, `systemd-analyze verify` and transient `systemd-run -p`
 * all said otherwise). Every directive `agend restart` gates on must load from
 * the file; the dump size must come from the fleet's own coredump_filter.
 * Throwaway unit in the user unit dir under a unique name, removed after; never
 * a shared service.d.
 */
describe.skipIf(process.env.AGEND_SYSTEMD_E2E !== "1" || !linux || !existsSync(builtFilter))("real user unit file (opt-in)", () => {
  /** Directives whose LOADED value `agend restart` refuses to restart without. */
  const GATED = { KillMode: "mixed" } as const;

  it("gated directives load from the unit file, and the fleet's own filter reaches its children", () => {
    const dir = tmp();
    const name = `agend-1125-e2e-${process.pid}`;
    const unitPath = join(process.env.HOME!, ".config", "systemd", "user", `${name}.service`);
    const childOut = join(dir, "child-filter");
    const launcher = join(dir, "launcher.mjs");
    writeFileSync(launcher, `
      import { disableCoredumpMemory } from ${JSON.stringify(builtFilter)};
      import { execFileSync } from "node:child_process";
      import { writeFileSync } from "node:fs";
      disableCoredumpMemory();
      writeFileSync(${JSON.stringify(childOut)}, execFileSync("cat", ["/proc/self/coredump_filter"], { encoding: "utf8" }));
      setInterval(() => {}, 1000);
    `);
    const exec = join(dir, "agend");
    writeFileSync(exec, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(launcher)}\n`);
    chmodSync(exec, 0o755);
    writeFileSync(unitPath, renderSystemdUnit({ label: name, execPath: exec, workingDirectory: dir, logPath: join(dir, "log"), path: "/usr/bin:/bin" }));
    const sc = (...args: string[]) => spawnSync("systemctl", ["--user", ...args], { encoding: "utf8" });
    try {
      expect(sc("daemon-reload").status).toBe(0);
      for (const [key, value] of Object.entries(GATED)) {
        expect(sc("show", "-p", key, "--value", name).stdout.trim(), `${key} must load from a unit file to be gated on`).toBe(value);
      }
      sc("start", "--no-block", name);
      for (let i = 0; i < 100 && !existsSync(childOut); i++) spawnSync("sleep", ["0.1"]);
      expect(readFileSync(childOut, "utf8").trim()).toBe("00000000");
    } finally {
      sc("stop", name);
      rmSync(unitPath, { force: true });
      sc("daemon-reload");
      sc("reset-failed", name);
    }
  }, 60_000);
});

/** #2823: a PID-file-only synthetic owner now refuses before the legacy upgrade branch.
 * Real managed/outside success (including systemd249's ignored CoredumpFilter) is covered by
 * smoke-2823-service-owner.mjs; this fixture preserves the no-install/no-service-mutation fence.
 */
describe("upgrade path: the restart runs through the newly installed binary (built CLI, stubbed npm/agend/systemctl)", () => {
  it.skipIf(!existsSync(cli))("an unproven PID claim cannot authorize install or restart beside a unit (#2823)", () => {
    const home = tmp();
    const agendHome = join(home, ".agend");
    mkdirSync(agendHome, { recursive: true });
    const unitDir = join(home, ".config", "systemd", "user");
    mkdirSync(unitDir, { recursive: true });
    writeFileSync(join(unitDir, "com.agend.fleet.service"), renderSystemdUnit({
      // as `agend install` writes it for the installed package: its global bin (#1449: a restart is refused unless the
      // service starts the verified install)
      label: "com.agend.fleet", execPath: join(home, "bin", "agend"), workingDirectory: agendHome,
      logPath: join(agendHome, "daemon.log"), path: `${join(home, "bin")}:/usr/bin:/bin`,
    }));
    const bin = join(home, "bin");
    mkdirSync(bin);
    const log = join(home, "calls.log");
    writeFileSync(log, "");
    // npm: a newer version is published; install is a no-op that "lands" it.
    // #2264: \`npm exec … agend-install\` runs the REAL installer from this checkout, with this stub as its npm.
    writeFileSync(join(bin, "npm"), `#!/bin/sh\necho "npm $*" >> '${log}'\ncase "$*" in "exec --yes --package "*) exec node '${join(process.cwd(), "launcher", "agend-install.cjs")}' "$7" --spec "$4";; "view "*" bin --json") echo '{"agend":"launcher/agend","agend-install":"launcher/agend-install.cjs"}';; view*) echo '99.0.0-beta.3';; "config get prefix") echo '${home}';; "root -g") echo '${join(home, "lib", "node_modules")}';; "prefix -g") echo '${home}';; esac\nexit 0\n`);
    // `agend` on PATH = the freshly installed binary: this build, inside a global package npm "installed" (#1446: the
    // updater checks it reports the target version and that the package opens a database on its node).
    const globalPkg = join(home, "lib", "node_modules", "@songsid", "agend");
    installedCopy(globalPkg, "99.0.0-beta.3");
    symlinkSync(join(globalPkg, "launcher", "agend"), join(bin, "agend"));   // npm's bin link
    writeFileSync(join(bin, "systemctl"), `#!/bin/sh
echo "systemctl $*" >> '${log}'
case "$*" in *is-active*) echo active;; esac
case "$*" in *"show -p KillMode --value"*) echo mixed;; esac
case "$*" in *"show -p TimeoutStopUSec --value"*) echo 5min;; esac
case "$*" in *"show -p CoredumpFilter --value"*) echo 0x33;; esac
exit 0
`);
    symlinkSync(process.execPath, join(bin, "node"));
    writeFileSync(join(bin, "busctl"), fakeBusctl(log, join(home, ".config", "systemd", "user", "com.agend.fleet.service")));
    chmodSync(join(bin, "busctl"), 0o755);
    for (const f of ["npm", "systemctl"]) chmodSync(join(bin, f), 0o755);
    // A test-runner PID claim is deliberately unproven; #2823 must refuse before installation.
    mkdirSync(agendHome, { recursive: true });
    writeFileSync(join(agendHome, "fleet.pid"), String(process.pid));
    const unitBefore = readFileSync(join(unitDir, "com.agend.fleet.service"), "utf8");
    const r = spawnSync(process.execPath, [cli, "update", "--beta"], {
      env: { ...process.env, AGEND_ALLOW_TEST_FLEET_CONTROL: "1", AGEND_INSTANCE_NAME: "", HOME: home, AGEND_HOME: agendHome, PATH: `${bin}:${process.env.PATH}` },
      encoding: "utf8", timeout: 120_000,
    });
    const calls = readFileSync(log, "utf8").trim().split("\n").filter(Boolean);
    const out = `${r.stdout}\n${r.stderr}\n${calls.join("\n")}`;
    // #2823 refuses the unproven test-runner PID before any package or service mutation.
    expect(calls.some(c => c.startsWith("npm install")), out).toBe(false);
    expect(calls.some(c => c.startsWith("systemctl --user restart")), out).toBe(false);
    expect(readFileSync(join(unitDir, "com.agend.fleet.service"), "utf8")).toBe(unitBefore);
    expect(r.status, out).toBe(1);
    expect(out).toContain("fleet ownership could not be verified");
  });
});
