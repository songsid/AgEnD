// S-252 step 2 (systemd rig, 3 of 3 commits): after `committed`, Phase 2 runs the NEW install's
// `agend install --no-activate` to refresh the unit — but it ran while this updater still held the service lock. That
// child is another process with no token for a closed attempt, so `agend install`'s service guard (admitServiceCommand)
// refused it, and every systemd Phase 2 update ended "the service definition couldn't be refreshed (exit 1)". The refresh
// needs only the home and prefix locks (the committed install can't change under it); the service lock goes first.
// Here the forward run is stubbed to commit, and the refresh's child goes through the real admission on the scratch home.
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/update-forward.js", async orig => ({
  ...(await orig<typeof import("../src/update-forward.js")>()),
  runUpdate: (_home: string, attempt: unknown) => ({ ok: true, attempt }),
}));
vi.mock("../src/update-host.js", async orig => {
  const real = await orig<typeof import("../src/update-host.js")>();
  return { ...real, liveHand: (i: { home: string; prefix: string; service: unknown }) => () => provenInstall(i) };
});

import { admitServiceCommand } from "../src/service-lock.js";
import { runTransactionUpdate, type Phase2Env } from "../src/update-phase2.js";
import type { HostEnv } from "../src/update-host.js";

const START = { processStart: "Thu Nov 27 18:00:00 2026" };
/** The refresh's `agend install`: a different process — one no real process can have (#4858). */
const CHILD_PID = 4_200_031;
function provenInstall(i: { home: string; prefix: string; service: unknown }) {
  const pkg = join(i.prefix, "lib", "node_modules", "@songsid", "agend");
  const binLinks = { agend: join(i.prefix, "bin", "agend"), "agend-agent": join(i.prefix, "bin", "agend-agent") };
  return {
    ownership: { ok: true as const, value: { uid: 1000, home: i.home, prefix: i.prefix, packagePath: pkg, binLinks, service: i.service } },
    tuple: { state: "complete" as const, tuple: { version: "2.5.0", integrity: null, bins: { agend: join(pkg, "launcher", "agend"), "agend-agent": join(pkg, "launcher", "agend-agent") },
      entry: join(pkg, "dist", "cli.js"), interpreter: "/n/node", execStart: ["/n/node", join(pkg, "dist", "cli.js"), "fleet", "start"] } },
  };
}

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function run() {
  const root = mkdtempSync(join(tmpdir(), "phase2-refresh-")); dirs.push(root);
  const home = join(root, "home"), prefix = join(root, "prefix");
  mkdirSync(home); mkdirSync(prefix);
  const live = (pid: number) => pid === process.pid || pid === CHILD_PID;
  const seen: { admitted: boolean; reason?: string; homeLock: boolean; prefixLock: boolean }[] = [];
  let fragment = "[Service]\nExecStart=old\n";
  const host: HostEnv = {
    run: (command, args) => {
      if (args[0] === "--version") return { status: 0, stdout: "2.5.1\n" };
      if (args.join(" ") === "install --no-activate") {
        // The child's own service guard, as `agend install` runs it: its pid, its environment (no token).
        const admitted = admitServiceCommand(home, "install", { pid: CHILD_PID, processStart: p => (live(p) ? START.processStart : null), exists: live,
          newToken: () => "c".repeat(32), now: () => new Date(), log: () => {} }, {});
        seen.push({ admitted: admitted.ok, ...(admitted.ok ? {} : { reason: admitted.reason }),
          homeLock: existsSync(join(home, ".update.lock")), prefixLock: existsSync(join(prefix, ".agend-install.lock")) });
        if (!admitted.ok) return { status: 1, stdout: "" };
        fragment = "[Service]\nExecStart=new\n";
        admitted.release();
        return { status: 0, stdout: "" };
      }
      if (command === "systemctl") return { status: 0, stdout: "no\n" };
      return { status: 1, stdout: "" };
    },
    uid: () => 1000, sleep: () => {}, now: () => 0, realpath: p => p, readFile: p => (p.endsWith(".service") ? fragment : null),
    exists: live, kill: () => true, spawnDetached: () => true, execPath: "/n/node", unlink: () => true,
  };
  const lockDeps = { pid: process.pid, processStart: (p: number) => (live(p) ? START.processStart : null), exists: live,
    newToken: () => "f".repeat(32), now: () => new Date(), log: () => {} };
  const env: Phase2Env = { host, liveness: lockDeps, lockDeps, self: { pid: process.pid, start: START }, hex8: () => "a1b2c3d4", date: () => new Date(),
    installEnv: { run: () => ({ status: 0 }) }, proveWritersGone: () => ({ ok: true }), waitHandedBack: () => true, log: () => {} };
  const service = { kind: "systemd" as const, unit: "com.agend.fleet.service", fragmentPath: join(root, "com.agend.fleet.service") };
  const out = runTransactionUpdate({ home, target: { name: "@songsid/agend", version: "2.5.1" }, prefix, service, cliEntry: join(prefix, "dist", "cli.js"), manual: true }, env);
  return { out, seen, home, prefix };
}

describe("S-252: the committed update's service refresh isn't refused by the updater's own service lock", () => {
  it("the refresh's `agend install --no-activate` is admitted by the service guard and refreshes the unit", () => {
    const { out, seen } = run();
    expect(out.ran && out.result.ok).toBe(true);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.reason).toBeUndefined();
    expect(seen[0]!.admitted).toBe(true);
    expect(out.ran && out.refresh).toEqual({ kind: "refreshed", reloaded: false, note: "the service definition was refreshed; it applies at the next restart" });
  });

  it("the refresh still runs under the home and prefix locks (the committed install can't change under it); every lock is released after", () => {
    const { seen, home, prefix } = run();
    expect(seen[0]).toMatchObject({ homeLock: true, prefixLock: true });
    for (const lock of [join(home, ".update.lock"), join(home, ".service.lock"), join(prefix, ".agend-install.lock")]) expect(existsSync(lock), lock).toBe(false);
  });
});
