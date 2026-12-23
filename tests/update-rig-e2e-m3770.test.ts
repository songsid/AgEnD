// M-3770 slice 2.5, part 7 (design update-wiring-m3770.md §8, §10.7): the scratch end-to-end rig. `agend update`'s
// Phase 2 driver (runTransactionUpdate, the real hands, the real journal, locks and mailbox) runs against a scratch
// home and npm prefix, with STAND-IN fleets — real processes (tests/support/update-rig-fleet.ts) that take fleet.lock
// over by the handoff nonce exactly as claimFleetSingleton does and answer the control mailbox. Never `agend fleet
// start`, never the host's AGEND_HOME, no tmux, no service manager (a detached fleet). npm is a stand-in too.
// The gap the stand-ins leave (a real fleet's trial, its commit hands and hand-back) is the S-261 container run's.
import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, openSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { readFleetLockRecord } from "../src/fleet-lock.js";
import { readCurrent, readAttemptRecord } from "../src/update-journal.js";
import { realHostEnv, type HostEnv } from "../src/update-host.js";
import { runTransactionUpdate, type Phase2Env } from "../src/update-phase2.js";
import { selectUpdatePhase } from "../src/update-phase.js";

const REPO = join(import.meta.dirname, "..");
const STAND_IN = join(REPO, "tests", "support", "update-rig-fleet.ts");
const admission = createRequire(import.meta.url)("../launcher/install-admission.cjs") as { processStart(pid: number): string | null; startTicks(pid: number): string | null; bootId(): string | null; exists(pid: number): boolean };
const children: ChildProcess[] = [], dirs: string[] = [], everyPid: number[] = [];
/** Alive and not a zombie (a stand-in this test started is reaped only when the event loop runs). */
const standInAlive = (pid: number) => {
  try { process.kill(pid, 0); } catch { return false; }
  try { return !/^\d+ \(.*\) Z /s.test(readFileSync(`/proc/${pid}/stat`, "utf8")); } catch { return false; }
};
// Fable (part 7): every stand-in is killed by its recorded pid — after each test, pass or fail — and its scratch home
// and prefix removed by this test's own paths; at the end none may be alive (a detached one left behind would keep a
// lock file and its poll running on the host or a CI runner).
afterEach(async () => {
  for (const c of children.splice(0)) { if (c.pid) { try { process.kill(c.pid, "SIGKILL"); } catch { /* gone */ } } }
  const end = Date.now() + 5000;
  while (everyPid.some(standInAlive) && Date.now() < end) await new Promise(r => setTimeout(r, 50));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
afterAll(() => { expect(everyPid.filter(standInAlive)).toEqual([]); });
const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const until = (ok: () => boolean, ms = 15_000) => { const end = Date.now() + ms; while (!ok()) { if (Date.now() > end) throw new Error("rig: timed out"); sleepSync(50); } };

function installPackage(pkgDir: string, binDir: string, version: string) {
  rmSync(pkgDir, { recursive: true, force: true });
  mkdirSync(join(pkgDir, "dist"), { recursive: true }); mkdirSync(join(pkgDir, "launcher"), { recursive: true });
  writeFileSync(join(pkgDir, "package.json"), JSON.stringify({ name: "@songsid/agend", version, agend: { updateTx: 1 }, bin: { agend: "launcher/agend", "agend-agent": "launcher/agend-agent" } }));
  writeFileSync(join(pkgDir, "dist", "cli.js"), `// ${version}\n`);
  writeFileSync(join(pkgDir, "dist", "recover.cjs"), "// the recovery runner (a stand-in)\n");
  for (const name of ["agend", "agend-agent"]) {
    writeFileSync(join(pkgDir, "launcher", name), `#!/bin/sh\n# ${version}\n`); chmodSync(join(pkgDir, "launcher", name), 0o755);
    rmSync(join(binDir, name), { force: true }); symlinkSync(join(pkgDir, "launcher", name), join(binDir, name));
  }
}

function rig(o: { busy?: boolean; unhealthy?: boolean; trialExits?: boolean; held?: boolean } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "rig-"))); dirs.push(root);
  const home = join(root, "home"), prefix = join(root, "prefix"), binDir = join(prefix, "bin");
  const pkgDir = join(prefix, "lib", "node_modules", "@songsid", "agend");
  for (const d of [home, binDir, join(prefix, "lib", "node_modules", "@songsid")]) mkdirSync(d, { recursive: true });
  installPackage(pkgDir, binDir, "2.5.0");
  writeFileSync(join(home, "fleet.yaml"), "version: old\n");
  // The Node this install "runs on" (a detached fleet: the updater's own): a stand-in that runs alone, for the kit.
  const node = join(root, "node"); writeFileSync(node, "#!/bin/sh\nexit 0\n"); chmodSync(node, 0o755);
  const spawned: { label: string; argv: string[]; env: Record<string, string> }[] = [];
  const startFleet = (label: string, env: Record<string, string> = {}) => {
    const err = openSync(join(root, `${label}.stderr`), "a");
    const child = spawn(process.execPath, ["--import", "tsx", STAND_IN, home, label], { cwd: REPO, detached: true, stdio: ["ignore", err, err],
      env: { ...process.env, ...env, ...(label === "trial" && o.unhealthy ? { RIG_UNHEALTHY: "1" } : {}), ...(o.busy ? { RIG_BUSY: "1" } : {}), ...(label === "trial" && o.trialExits ? { RIG_TRIAL_EXIT: "1" } : {}), ...(label === "trial" && o.held ? { RIG_HELD: "1" } : {}) } });
    child.unref(); children.push(child); if (child.pid) everyPid.push(child.pid);
    return child;
  };
  const events = () => { try { return readFileSync(join(home, "rig-events.log"), "utf8").trim().split("\n").map(l => l.split(" ").filter((_, i) => i !== 1).join(" ")); } catch { return []; } };
  const host: HostEnv = { ...realHostEnv(), execPath: node,
    spawnDetached: (command, args, env) => {
      const label = spawned.length === 0 ? "trial" : "old-again";
      spawned.push({ label, argv: [command, ...args], env });
      return startFleet(label, env).pid ?? true;
    } };
  const processStart = admission.processStart(process.pid)!;
  const self = { pid: process.pid, start: { processStart } };
  const liveness = { processStart: admission.processStart, startTicks: admission.startTicks, bootId: admission.bootId, exists: admission.exists };
  const npmCalls: string[] = [];
  const env: Phase2Env = {
    host, liveness, self, hex8: () => "e7e7e7e7", date: () => new Date(),
    lockDeps: { ...liveness, startTicks: () => null, bootId: () => null, pid: process.pid, newToken: () => "f".repeat(32), now: () => new Date(), log: () => {} },
    installEnv: { run: (command, args, opts) => { npmCalls.push(`${command} ${args.join(" ")} token=${opts.env.AGEND_INSTALL_TOKEN ? "yes" : "no"}`); installPackage(pkgDir, binDir, "2.5.1"); return { status: 0 }; } },
    proveWritersGone: () => ({ ok: true }),
    waitHandedBack: done => { try { until(done, 15_000); return true; } catch { return false; } },
    proveMs: 3000, log: line => appendFileSync(join(root, "updater.log"), line + "\n"),
    progress: stage => appendFileSync(join(root, "updater.log"), `stage ${stage}\n`),
    beforeHold: () => appendFileSync(join(root, "updater.log"), `before the hold: ${events().filter(e => e.includes("barrier")).length} barrier events\n`),
  };
  const input = { home, target: { name: "@songsid/agend", version: "2.5.1" }, prefix, service: null, cliEntry: join(pkgDir, "dist", "cli.js"), manual: false };
  const version = () => (JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")) as { version: string }).version;
  return { root, home, prefix, pkgDir, node, spawned, startFleet, events, env, input, npmCalls, version };
}

describe("M-3770 2.5 part 7: the scratch end-to-end rig (stand-in fleets, a detached fleet)", () => {
  it.each(["2.4.4", "2.5.1"])("#5285: recheck Linux assignments before installing %s over 2.5.0", version => {
    const r = rig();
    const old = r.startFleet("old");
    until(() => readFleetLockRecord(r.home)?.pid === old.pid);
    const assigned = "instances: {worker: {runtime: linux}}\n";
    // Simulate an assignment made after CLI preflight, while the old Fleet is draining.
    r.env.progress = stage => {
      if (stage === "stopping") writeFileSync(join(r.home, "fleet.yaml"), assigned);
    };
    const out = runTransactionUpdate({ ...r.input, target: { ...r.input.target, version } }, r.env);
    expect(r.events()).toContain("old stopped");
    if (version === "2.4.4") {
      expect(out).toMatchObject({ ran: true, result: { ok: false, outcome: "rolled-back", reason: expect.stringContaining("paired Linux") } });
      expect(r.npmCalls).toEqual([]);
      expect(r.version()).toBe("2.5.0");
      expect(readFileSync(join(r.home, "fleet.yaml"), "utf8")).toBe(assigned);
    } else {
      expect(out.ran && out.result.ok, JSON.stringify(out)).toBe(true);
      expect(r.npmCalls).toHaveLength(1);
      expect(r.version()).toBe(version);
    }
    expect(readCurrent(r.home).state).toBe("none");
  });

  it("success: barrier held, the old fleet stopped, snapshot, install, the trial taken over by its nonce and proven, committed; the trial is the fleet now", () => {
    const r = rig();
    const old = r.startFleet("old");
    until(() => readFleetLockRecord(r.home)?.pid === old.pid);
    const out = runTransactionUpdate(r.input, r.env);
    expect(out.ran && out.result.ok, JSON.stringify(out)).toBe(true);
    expect(r.version()).toBe("2.5.1");
    expect(readCurrent(r.home).state).toBe("none");
    const trialPid = readFleetLockRecord(r.home)!.pid;
    expect(trialPid).not.toBe(old.pid);
    // The trial started as the transaction proved it: the tuple's Node and entry, with the handoff.
    expect(r.spawned.map(s => [s.label, s.argv])).toEqual([["trial", [r.node, join(r.pkgDir, "dist", "cli.js"), "fleet", "start"]]]);
    expect(r.spawned[0]!.env.AGEND_UPDATE_HANDOFF).toMatch(/^[0-9a-f]{32}$/);
    // M-5321: "N agents are working" has its moment once, before the running fleet is asked anything.
    expect(readFileSync(join(r.root, "updater.log"), "utf8").match(/^(before the hold|stage stopping).*$/gm)).toEqual(["before the hold: 0 barrier events", "stage stopping"]);
    expect(r.events()).toEqual(expect.arrayContaining(["old barrier held", "old stopped", "trial prove healthy",
      "trial commit leaveTrial", "trial commit startAgents", "trial commit deliverInbox", "trial commit runDeferred"]));
    expect(r.npmCalls).toEqual(["npm exec --yes --package @songsid/agend@2.5.1 -- agend-install --install-only --target 2.5.1 token=yes"]);
    for (const lock of [".update.lock", ".service.lock"]) expect(existsSync(join(r.home, lock)), lock).toBe(false);
    expect(existsSync(join(r.prefix, ".agend-install.lock"))).toBe(false);
  });

  it("failure: the trial doesn't prove itself — rolled back: the previous package and home back, the old version restarted by its own nonce", () => {
    const r = rig({ unhealthy: true });
    const old = r.startFleet("old");
    until(() => readFleetLockRecord(r.home)?.pid === old.pid);
    const out = runTransactionUpdate(r.input, r.env);
    expect(out.ran && !out.result.ok && out.result.outcome, JSON.stringify(out)).toBe("rolled-back");
    expect(r.version()).toBe("2.5.0");
    expect(readFileSync(join(r.home, "fleet.yaml"), "utf8")).toBe("version: old\n");
    expect(readCurrent(r.home).state).toBe("none");
    expect(r.spawned.map(s => s.label)).toEqual(["trial", "old-again"]);
    until(() => r.events().some(e => e.startsWith("old-again up")));
    expect(readFleetLockRecord(r.home)?.role).toBe("fleet");
  });

  it("S-261 (the #5177 proof run): a message held while the trial ran is handed back to the previous version after the rollback — restart-old and hand-back journaled before rolled-back, the entry acknowledged", () => {
    const r = rig({ unhealthy: true, held: true });
    const old = r.startFleet("old");
    until(() => readFleetLockRecord(r.home)?.pid === old.pid);
    const out = runTransactionUpdate(r.input, r.env);
    expect(out.ran && !out.result.ok && out.result.outcome, JSON.stringify(out)).toBe("rolled-back");
    expect(r.events()).toEqual(expect.arrayContaining(["trial held RIG-HELD", "old-again hand-back admitted desk RIG-HELD"]));
    const id = (out.ran && out.result.attempt.id) as string;
    const steps = (out.ran ? out.result.attempt.history : []).filter(h => h.stage === "rolling-back").map(h => h.substep);
    expect(steps.indexOf("restart-old"), "journaled once the previous version is back").toBeGreaterThan(steps.indexOf("start-acknowledged"));
    expect(steps.indexOf("hand-back")).toBeGreaterThan(steps.indexOf("restart-old"));
    if (steps.includes("route-removed")) expect(steps.indexOf("route-removed")).toBeGreaterThan(steps.indexOf("hand-back"));
    expect(existsSync(join(r.home, ".update-journal", "attempts", id, "inbox", "000000000001-web.json.acked")), "the held entry acknowledged").toBe(true);
    expect(r.version()).toBe("2.5.0");
  });

  it("S-313: a trial that exits at once — rolled back without waiting out the 60 s takeover bound", () => {
    const r = rig({ trialExits: true });
    const old = r.startFleet("old");
    until(() => readFleetLockRecord(r.home)?.pid === old.pid);
    const started = performance.now();
    const out = runTransactionUpdate(r.input, r.env);
    const took = performance.now() - started;
    expect(out.ran && !out.result.ok && out.result.outcome, JSON.stringify(out)).toBe("rolled-back");
    expect(out.ran && !out.result.ok && out.result.reason).toMatch(/the trial generation exited before it took fleet\.lock over/);
    expect(took).toBeLessThan(45_000);                                // the takeover bound alone is 60 s
    expect(r.version()).toBe("2.5.0");
    expect(r.events()).toContain("trial trial exits at once");
    until(() => r.events().some(e => e.startsWith("old-again up")));
  }, 120_000);

  it("abandon: the old fleet is busy — nothing installed, the old fleet never stopped, the attempt closed abandoned", () => {
    const r = rig({ busy: true });
    const old = r.startFleet("old");
    until(() => readFleetLockRecord(r.home)?.pid === old.pid);
    const out = runTransactionUpdate(r.input, r.env);
    expect(out.ran && !out.result.ok && out.result.outcome, JSON.stringify(out)).toBe("abandoned");
    expect(r.version()).toBe("2.5.0");
    expect(r.npmCalls).toEqual([]);
    expect(readFleetLockRecord(r.home)?.pid).toBe(old.pid);
    expect(r.events()).not.toContain("old stopped");
    expect(readCurrent(r.home).state).toBe("none");
    const id = r.events().length ? out.ran && out.result.attempt.id : "";
    expect(id && readAttemptRecord(r.home, id)?.stage).toBe("abandoned");
  });

  it("M-5314: a manual update over the same busy fleet — held, installed and committed", () => {
    const r = rig({ busy: true });
    const old = r.startFleet("old");
    until(() => readFleetLockRecord(r.home)?.pid === old.pid);
    const out = runTransactionUpdate({ ...r.input, manual: true }, r.env);
    expect(out.ran && out.result.ok, JSON.stringify(out)).toBe(true);
    expect(r.version()).toBe("2.5.1");
    expect(r.events()).toEqual(expect.arrayContaining(["old barrier held (manual)", "old stopped", "trial commit deliverInbox"]));
    expect(readCurrent(r.home).state).toBe("none");
  });

  it("launchd-shaped (S-260's baseline): selection keeps today's updater; nothing of the transaction runs", () => {
    expect(selectUpdatePhase({ switchedOn: true, preflightClass: "self", runningTx: 1, targetTx: 1, service: "launchd", requestContext: "off", journal: "none" }))
      .toEqual({ phase: 1, why: "macOS service installs keep today's updater for now (S-260)" });
  });
});
