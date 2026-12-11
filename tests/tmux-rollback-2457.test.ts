/**
 * M-2457 PR C §7: `agend rollback <2.3.x>`. Each step must succeed before the next: stop the fleet (and see it gone),
 * close AgEnD's own tmux server with its recorded client and confirm it (pid gone, socket refusing, every pane process
 * exited), write rollback.json, and only then install the older version and start it. A failed or unknown close stops
 * before npm runs. Isolation: temp dirs, fake probes and steps (nothing is stopped, installed or started).
 */
import { noNpmReason } from "../src/update-dispatch.js";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type RollbackDeps, rollback } from "../src/tmux-rollback.js";
import { type ServerProbes, sha256File, writeServerRecord } from "../src/tmux-server.js";

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

function world(o: { record?: boolean; alive?: boolean; serverExits?: boolean; panesExit?: boolean; stopOk?: boolean; gone?: boolean; installOk?: boolean } = {}) {
  const home = mkdtempSync(join(tmpdir(), "agend-rollback-")); roots.push(home);
  const bin = join(home, "tmux", "3.8-aaaaaaaaaaaa", "bin", "tmux");
  mkdirSync(join(home, "tmux", "3.8-aaaaaaaaaaaa", "bin"), { recursive: true });
  writeFileSync(bin, "#!/bin/sh\n"); chmodSync(bin, 0o755);
  if (o.record !== false) writeServerRecord(home, { socket: "agend", binary: bin, version: "3.8", sha256: sha256File(bin), serverPid: 4242, serverStart: 1_800_000_000 });
  const steps: string[] = [];
  let ended = false;
  const panes = new Set([5001, 5002]);
  const probes: ServerProbes = {
    async accepts() { return (o.alive ?? true) && !(ended && o.serverExits !== false); },
    async run(b, args) {
      steps.push(`tmux ${args.slice(2).join(" ")}`);
      if (args.includes("list-panes")) return "5001\n5002\n";
      if (args.includes("kill-server")) { ended = true; if (o.panesExit !== false) panes.clear(); return ""; }
      return "3.8 4242 1800000000";
    },
    async proc(pid) {
      if (pid === 4242) return ended && o.serverExits !== false ? null : { start: null, exe: null };
      return panes.has(pid) ? { start: null, exe: null } : null;
    },
    kill(pid, sig) { steps.push(`kill ${sig} ${pid}`); },
    async sleep() { /* instant */ },
    now: (() => { let t = 0; return () => (t += 100); })(),
  };
  const deps: RollbackDeps = {
    agendHome: home, from: "2.4.0", to: "2.3.4", socket: "agend", probes,
    async stopFleet() { steps.push("stop"); return { ok: o.stopOk ?? true, detail: "agend stop exited 1" }; },
    async fleetGone() { steps.push("gone?"); return o.gone ?? true; },
    async install(v) { steps.push(`npm ${v}`); return { ok: o.installOk ?? true, detail: "npm exited 1" }; },
    async startService() { steps.push("start"); return { ok: true, detail: "" }; },
    out: () => {},
  };
  return { home, deps, steps };
}

describe("agend rollback", () => {
  it("in order: stop, see it gone, close through the recorded client (confirmed), write rollback.json, then npm, then start", async () => {
    const w = world();
    expect(await rollback(w.deps)).toEqual({ ok: true });
    expect(w.steps).toEqual(["stop", "gone?", "tmux list-panes -a -F #{pane_pid}", "tmux display-message -p #{version} #{pid} #{start_time}", "tmux kill-server", "npm 2.3.4", "start"]);
    expect(JSON.parse(readFileSync(join(w.home, "rollback.json"), "utf8"))).toMatchObject({ from: "2.4.0", to: "2.3.4" });
  });

  it.each<[string, Parameters<typeof world>[0], RegExp]>([
    ["no record and no provable pid", { record: false }, /can't be verified: no record of the server AgEnD started/],
    ["a surviving recorded process with a missing socket", { alive: false }, /the tmux server it recorded last time \(process \d+\) can't be reached/],
    ["a server that does not exit", { serverExits: false }, /did not exit after kill-server/],
    ["agent processes still running after the server went", { panesExit: false }, /agent processes 5001, 5002 from AgEnD's tmux are still running/],
  ])("a failed or unknown close stops before npm: %s", async (_why, o, msg) => {
    const w = world(o);
    const r = await rollback(w.deps);
    expect(r).toMatchObject({ ok: false, stage: "close" });
    expect((r as { message: string }).message).toMatch(msg);
    expect((r as { message: string }).message).toMatch(/Still on 2\.4\.0/);
    expect(w.steps.some(s => s.startsWith("npm") || s === "start")).toBe(false);
    expect(existsSync(join(w.home, "rollback.json"))).toBe(false);
  });

  it("M-2897: no npm that manages this install — refused BEFORE the fleet is stopped, with the plain reason; nothing else happens", async () => {
    const w = world();
    const r = await rollback({ ...w.deps, async npm() { w.steps.push("npm?"); return { ok: false, reason: noNpmReason("/home/u/.npm-global") }; } });
    expect(r).toMatchObject({ ok: false, stage: "npm" });
    expect((r as { message: string }).message).toBe(`Rollback not started: ${noNpmReason("/home/u/.npm-global")}`);
    expect(w.steps).toEqual(["npm?"]);                                                     // no stop, no tmux, no install, no start
    expect(existsSync(join(w.home, "rollback.json"))).toBe(false);
  });
  it("M-2897: the npm is found first, then the usual order", async () => {
    const w = world();
    expect(await rollback({ ...w.deps, async npm() { w.steps.push("npm?"); return { ok: true }; } })).toEqual({ ok: true });
    expect(w.steps[0]).toBe("npm?");
    expect(w.steps.slice(1, 3)).toEqual(["stop", "gone?"]);
  });
  it("M-2897: the CLI hands rollback the managing-npm resolver, and puts that npm first on PATH for the install and the start", () => {
    const cli = readFileSync(join(import.meta.dirname, "..", "src", "cli.ts"), "utf8");
    const action = cli.slice(cli.indexOf('.command("rollback")'), cli.indexOf("\nprogram\n", cli.indexOf('.command("rollback")')));
    expect(action).toMatch(/const \{ npmForUpdate \} = await import\("\.\/update-dispatch\.js"\);/);
    expect(action).toMatch(/async npm\(\) \{ const r = await npmForUpdate\(\); if \(!r\.ok\) return r; if \(r\.path !== null\) process\.env\.PATH = r\.path; return \{ ok: true \}; \}/);
  });

  it("a fleet that does not stop (or stays running): nothing else happens", async () => {
    for (const o of [{ stopOk: false }, { gone: false }]) {
      const w = world(o);
      expect(await rollback(w.deps)).toMatchObject({ ok: false, stage: "stop" });
      expect(w.steps.filter(s => s.startsWith("tmux") || s.startsWith("npm"))).toEqual([]);
    }
  });

  it("continues rollback without signalling the new holder of a recycled server PID", async () => {
    const w = world({ alive: false });
    w.deps.probes!.proc = async () => ({ start: 1_800_000_060, exe: null });
    expect(await rollback(w.deps)).toEqual({ ok: true });
    expect(w.steps).toEqual(["stop", "gone?", "npm 2.3.4", "start"]);
  });

  it("no private server running (a systemd stop ended it): straight on to npm", async () => {
    const w = world({ alive: false });
    w.deps.probes!.proc = async () => null;
    expect(await rollback(w.deps)).toEqual({ ok: true });
    expect(w.steps).toEqual(["stop", "gone?", "npm 2.3.4", "start"]);
  });

  it("npm fails: still on this version with the fleet stopped, and says how to bring it back", async () => {
    const w = world({ installOk: false });
    expect(await rollback(w.deps)).toEqual({ ok: false, stage: "install", message: "npm could not install 2.3.4 (npm exited 1). Still on 2.4.0 with the fleet stopped; agend start brings it back." });
    expect(w.steps.includes("start")).toBe(false);
  });

  it("refuses what is not a version, before stopping anything", async () => {
    const w = world();
    expect(await rollback({ ...w.deps, to: "latest; rm -rf /" })).toMatchObject({ ok: false });
    expect(w.steps).toEqual([]);
  });
});

describe("agend rollback is on (C-4): listed in the help, and gated like every fleet control", () => {
  it("is listed, and a fleet agent's run without --yes is refused before anything stops or installs", async () => {
    const { execFile } = await import("node:child_process");
    const home = mkdtempSync(join(tmpdir(), "agend-rollback-cli-")); roots.push(home);
    const bin = join(home, "bin"); mkdirSync(bin);
    for (const tool of ["npm", "systemctl", "launchctl", "sudo"]) {
      writeFileSync(join(bin, tool), `#!/bin/sh\necho "${tool} $*" >> "${join(home, "calls")}"\nexit 1\n`); chmodSync(join(bin, tool), 0o755);
    }
    const run = (args: string[], env: NodeJS.ProcessEnv = {}) => new Promise<{ code: number | null; out: string; err: string }>(resolve => execFile(process.execPath,
      ["--import", "tsx", join(process.cwd(), "src", "cli.ts"), ...args],
      { env: { HOME: home, AGEND_HOME: join(home, "agend"), PATH: `${bin}:/usr/bin:/bin`, TZ: "UTC", ...env }, timeout: 60_000 },
      (e, out, err) => resolve({ code: e ? (typeof e.code === "number" ? e.code : null) : 0, out: String(out), err: String(err) })));
    // Not hidden any more (the dark release hid it).
    expect((await run(["--help"])).out).toMatch(/^\s+rollback \[options\] <version>/m);
    // The gate still applies: from a fleet agent without --yes it refuses, and nothing else runs.
    const refused = await run(["rollback", "2.3.4"], { AGEND_INSTANCE_NAME: "agend-worker" });
    expect(refused.code).toBe(1);
    expect(refused.err).toContain('Refusing `agend rollback`: it was started from the fleet agent session "agend-worker"');
    expect(existsSync(join(home, "calls"))).toBe(false);
  });
});
