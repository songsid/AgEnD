// M-5321: before an update stops a fleet systemd runs, a program outside the service that uses the home is named.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OUTSIDE_GRACE_MS, outsidePrograms, readCgroup, readSession, type OutsideDeps } from "../src/update-outside.js";
import type { Exempt } from "../src/update-writers.js";
import { setLocale } from "../src/locale.js";
import { writeServerRecord } from "../src/tmux-server.js";
import { readCurrent } from "../src/update-journal.js";
import { phase2Words, runTransactionUpdate, type Phase2Env } from "../src/update-phase2.js";

/** The install, proven, without a real one on disk. */
vi.mock("../src/update-host.js", async orig => ({ ...await orig<typeof import("../src/update-host.js")>(),
  liveHand: () => () => ({ ownership: { ok: true, value: { binLinks: {} } }, tuple: { state: "complete", tuple: { version: "2.4.0", integrity: null } } }) }));

const dirs: string[] = [];
afterEach(() => { setLocale("en"); vi.unstubAllEnvs(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

interface Proc { env?: string | null; cwd?: string; files?: string[]; name?: string; cgroup?: string | null; uid?: number; ppid?: number; agent?: string; agentHome?: string }
const UNIT = "com.agend.fleet.service", SERVICE = `/user.slice/user-1000.slice/user@1000.service/app.slice/${UNIT}`, SESSION = "/user.slice/user-1000.slice/session-3.scope";
const FLEET = 100, UPDATER = 10, START = { processStart: "s" };
const exempt: Exempt = { updater: { pid: UPDATER, start: START }, runner: null, helpers: [] };

/** A home and processes: each has the home in its environment and runs in a login session, unless given. */
function world(more: Record<number, Proc>, o: { platform?: NodeJS.Platform; boot?: string | null; onSleep?: (now: number, procs: Record<number, Proc>) => void } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "outside-"))); dirs.push(home);
  const procs: Record<number, Proc> = { [UPDATER]: {}, [FLEET]: { cgroup: `0::${SERVICE}\n` }, ...more };
  let now = 0;
  const p = (pid: number) => procs[pid];
  const d: OutsideDeps = {
    cgroupOf: pid => (p(pid)?.cgroup === undefined ? `0::${SESSION}\n` : p(pid)!.cgroup!), now: () => now, sleep: ms => { now += ms; o.onSleep?.(now, procs); },
    sessionOf: pid => (p(pid)?.agent === undefined ? null : { home: p(pid)!.agentHome ?? home, agent: p(pid)!.agent! }), bootId: () => o.boot ?? null,
    writers: {
      listPids: () => Object.keys(procs).map(Number), uidOf: pid => (p(pid) ? p(pid)!.uid ?? 1000 : "gone"),
      agendHomeOf: pid => { const q = p(pid); return !q ? "gone" : q.env === undefined ? home : q.env === "" ? undefined : q.env; },
      cwdOf: pid => p(pid)?.cwd?.replace("HOME", home) ?? "/tmp", filesOf: pid => (p(pid)?.files ?? []).map(f => f.replace("HOME", home)), ppidOf: pid => (p(pid) ? p(pid)!.ppid ?? 1 : "gone"),
      startOf: () => START, sleep: () => {}, sealed: () => false, nameOf: pid => p(pid)?.name ?? null,
      sameProcess: () => true, uid: 1000, platform: o.platform ?? "linux",
    },
  };
  return { home, now: () => now, ask: (unit = UNIT) => outsidePrograms(home, unit, FLEET, exempt, d)?.reason ?? null, both: () => outsidePrograms(home, UNIT, FLEET, exempt, d) };
}

describe("M-5321: programs outside the service", () => {
  it("what runs in the service, or in a cgroup under it, ends with it: not in the way, and no wait", () => {
    const w = world({ 101: { cgroup: `0::${SERVICE}\n` }, 102: { cgroup: `0::${SERVICE}/agent\n` }, 103: { env: "" }, 104: { uid: 0 } });
    expect(w.ask()).toBeNull();
    expect(w.now()).toBe(0);
  });

  it("a terminal, a program with a file open and one started with AGEND_HOME are each named in plain words", () => {
    const terminal = world({ 400: { name: "bash", env: "", cwd: "HOME/workspaces" } });
    expect(terminal.ask()).toBe(`AgEnD's folder is in use by a terminal open in ${terminal.home}/workspaces (bash, process 400). Go to another folder in it (for example, cd ~) or close it, then try again`);
    expect(terminal.now()).toBeGreaterThanOrEqual(OUTSIDE_GRACE_MS);
    const several = world({ 400: { name: "sqlite3", env: "", files: ["HOME/scheduler.db"] }, 401: { name: "node" }, 402: { env: "", cwd: "HOME" } });
    expect(several.ask()).toBe(`AgEnD's folder is in use by 3 programs: sqlite3 with ${several.home}/scheduler.db open (process 400); `
      + `node started with AGEND_HOME=${several.home} (process 401); a program running in ${several.home} (process 402). Close them, then try again`);
  });

  it("five are named and the rest counted; a control character in a name never reaches the terminal", () => {
    const w = world(Object.fromEntries([400, 401, 402, 403, 404, 405, 406].map(pid => [pid, { name: "no\x1bde" }])));
    expect(w.ask()).toMatch(/^AgEnD's folder is in use by 7 programs: (no\?de started with \S+ \(process 40[0-4]\); ){5}and 2 more\. Close them, then try again$/);
  });

  it("in zh-TW the person reads the same facts, and the reason for the record stays in English", () => {
    setLocale("zh-TW");
    const terminal = world({ 400: { name: "bash", env: "", cwd: "HOME/workspaces" } });
    expect(terminal.both()).toEqual({
      reason: `AgEnD's folder is in use by a terminal open in ${terminal.home}/workspaces (bash, process 400). Go to another folder in it (for example, cd ~) or close it, then try again`,
      said: `在 ${terminal.home}/workspaces 開啟的終端機（bash，PID 400）正在使用 AgEnD 的資料夾。請在該終端機切換到其他資料夾（例如 cd ~），或關閉它，然後再試一次。` });
    const several = world({ 400: { name: "vim", env: "", files: ["HOME/scheduler.db"] }, 401: { name: "node" }, 402: { env: "", cwd: "HOME" }, 403: { name: "less", env: "", cwd: "HOME" } });
    expect(several.both()!.said).toBe(`有 4 個程式正在使用 AgEnD 的資料夾：開啟了 ${several.home}/scheduler.db 的 vim（PID 400）、以 AGEND_HOME=${several.home} 啟動的 node（PID 401）、`
      + `在 ${several.home} 執行的某個程式（PID 402）、在 ${several.home} 執行的 less（PID 403）。請關閉它們，然後再試一次。`);
    expect(world({ 400: { name: "bash", env: "", cwd: "HOME" }, 401: { name: "vim" } }).both()!.said).toMatch(/。請關閉它們（終端機只要切換到其他資料夾即可），然後再試一次。$/);
    const many = world(Object.fromEntries([400, 401, 402, 403, 404, 405, 406].map(pid => [pid, { name: "no\x1bde" }]))).both()!;
    expect(many.said).toMatch(/^有 7 個程式正在使用 AgEnD 的資料夾：(以 AGEND_HOME=\S+ 啟動的 no\?de（PID 40[0-4]）、?){5}等，另有 2 個。請關閉它們，然後再試一次。$/);
    const one = world({ 400: { name: "vim" } });
    expect(one.both()!.said).toBe(`以 AGEND_HOME=${one.home} 啟動的 vim（PID 400）正在使用 AgEnD 的資料夾。請關閉它，然後再試一次。`);
  });

  it("a folder whose name only starts like the service's is outside it", () => {
    expect(world({ 400: { name: "vim", cgroup: `0::${SERVICE}2\n` } }).ask()).toContain("vim");
  });

  it("a terminal among several: going to another folder is enough there; one with only a file open is to be closed", () => {
    expect(world({ 400: { name: "bash", env: "", cwd: "HOME" }, 401: { name: "vim" } }).ask()).toMatch(/\. Close them \(in a terminal, going to another folder is enough\), then try again$/);
    expect(world({ 400: { name: "git" }, 401: { name: "vim" } }).ask()).toMatch(/\. Close them, then try again$/);
    expect(world({ 400: { name: "bash", env: "", files: ["HOME/a.db"] } }).ask()).toMatch(/\. Close it, then try again$/);
  });

  describe("AgEnD's own tmux server, kept from a fleet started by hand, is outside the service", () => {
    const SERVER = 200, kept = (more: Record<number, Proc> = {}) => {
      const w = world({ [SERVER]: { env: "", name: "tmux: server" }, 201: { ppid: SERVER, name: "bash" }, 202: { ppid: 201, name: "claude", cwd: "HOME/workspaces/a" }, 203: { ppid: SERVER, name: "codex" }, ...more });
      writeServerRecord(w.home, { socket: "agend", binary: "/x/tmux", version: "3.8", sha256: "0".repeat(64), serverPid: SERVER, serverStart: 5000 });
      return w;
    };

    it("neither it nor the agents under it are in the way: the fleet ends them, and the proof after the stop decides", () => {
      expect(kept().ask()).toBeNull();
      expect(kept({ [SERVER]: { name: "tmux: server" } }).ask()).toBeNull();
      expect(kept().now()).toBe(0);
    });

    it("another program is still named, and only that one", () => {
      expect(kept({ 400: { name: "vim" }, 401: { env: "", name: "tmux: server" }, 402: { ppid: 401, name: "less" } }).ask()).toMatch(/in use by 2 programs: vim .*process 400\); less .*process 402\)\./);
    });

    it("with no record, nothing is taken for AgEnD's own", () => {
      expect(world({ 200: { env: "" }, 202: { ppid: 200, name: "claude" } }).ask()).toContain("claude");
    });
  });

  describe("M-5365: a record of AgEnD's tmux server from before a reboot", () => {
    const [A, B] = ["a", "b"].map(c => `${c.repeat(8)}-0000-4000-8000-${c.repeat(12)}`);
    const recorded = (bootId: string | undefined, boot: string | null) => {
      const w = world({ 200: { name: "vim" }, 201: { ppid: 200, name: "less" } }, { boot });
      writeServerRecord(w.home, { socket: "agend", binary: "/x/tmux", version: "3.8", sha256: "0".repeat(64), serverPid: 200, serverStart: 5000, ...(bootId ? { bootId } : {}) });
      return w.ask();
    };

    it("is ignored: its number is another program's now, and that one and what it started are named", () => {
      expect(recorded(A, B)).toMatch(/in use by 2 programs: vim .*process 200\); less .*process 201\)\./);
    });

    it("from this boot, or where either boot isn't known, it counts as before", () => {
      for (const [was, is] of [[A, A], [undefined, B], [A, null], ["not a boot id", B]] as const) expect(recorded(was, is), `${was} ${is}`).toBeNull();
    });
  });

  describe("M-5365: a program an agent left running", () => {
    it("names the agent, and who can end it", () => {
      expect(world({ 400: { name: "node", agent: "dev-1" } }).ask()).toBe("AgEnD's folder is in use by node started from agent dev-1's session (process 400). Ask that agent to end it, or end it yourself, then try again");
      const file = world({ 400: { name: "sqlite3", env: "", files: ["HOME/scheduler.db"], agent: "dev-1" } });
      expect(file.ask()).toContain(`by sqlite3 with ${file.home}/scheduler.db open, started from agent dev-1's session (process 400). Ask that agent`);
    });

    it("a shell it left there isn't a terminal to leave", () => {
      const w = world({ 400: { name: "bash", env: "", cwd: "HOME", agent: "dev-1" } });
      expect(w.ask()).toBe(`AgEnD's folder is in use by a terminal open in ${w.home}, started from agent dev-1's session (bash, process 400). Ask that agent to end it, or end it yourself, then try again`);
    });

    it("among several, each says where it came from, and the way out covers both kinds", () => {
      const said = world({ 400: { name: "node", agent: "dev-1" }, 401: { name: "bash", env: "", cwd: "HOME" } }).ask();
      expect(said).toContain("node started from agent dev-1's session (process 400); a terminal open in ");
      expect(said).toMatch(/\. Close them \(in a terminal, going to another folder is enough; an agent can end what it started\), then try again$/);
      expect(world({ 400: { name: "node", agent: "dev-1" }, 401: { name: "vim" } }).ask()).toMatch(/\. Close them \(an agent can end what it started\), then try again$/);
    });

    it("in zh-TW the person reads the same, for each way a program can use the folder and both ways out", () => {
      setLocale("zh-TW");
      const one = world({ 400: { name: "node", agent: "dev-1" } }).both()!;
      expect(one.reason).toContain("node started from agent dev-1's session (process 400). Ask that agent to end it");
      expect(one.said).toBe("從 Agent dev-1 的工作階段啟動的 node（PID 400）正在使用 AgEnD 的資料夾。請要求該 Agent 結束它，或自行結束它，然後再試一次。");
      const w = world({ 400: { name: "bash", env: "", cwd: "HOME", agent: "dev-1" }, 401: { name: "node", env: "", cwd: "HOME", agent: "dev-1" }, 402: { name: "vim", env: "", files: ["HOME/a.db"], agent: "dev-1" } });
      const h = w.home, by = "從 Agent dev-1 的工作階段啟動、";
      expect(w.both()!.said).toBe(`有 3 個程式正在使用 AgEnD 的資料夾：${by}在 ${h} 開啟的終端機（bash，PID 400）、${by}在 ${h} 執行的 node（PID 401）、${by}開啟了 ${h}/a.db 的 vim（PID 402）。請關閉它們（Agent 啟動的程式可以由該 Agent 結束），然後再試一次。`);
      expect(world({ 400: { name: "node", agent: "dev-1" }, 401: { name: "bash", env: "", cwd: "HOME" } }).both()!.said).toMatch(/請關閉它們（終端機只要切換到其他資料夾即可，Agent 啟動的程式可以由該 Agent 結束），然後再試一次。$/);
    });

    it("not proven, not said: another home's agent, an empty name", () => {
      for (const p of [{ agent: "dev-1", agentHome: "/elsewhere" }, { agent: " " }]) expect(world({ 400: { name: "node", ...p } }).ask()).toMatch(/by node started with AGEND_HOME=\S+ \(process 400\)\. Close it, then try again$/);
    });

    it("a control character in the agent's name never reaches the terminal", () => {
      expect(world({ 400: { name: "node", agent: "de\x1bv" } }).ask()).toContain("agent de?v's session");
    });

    it.runIf(process.platform === "linux")("a real process's environment names its session, only with both the home and the agent in it", async () => {
      const read = async (env: Record<string, string>) => {
        const child = spawn(process.execPath, ["-e", "console.log('up'); setInterval(() => {}, 1000)"], { env, stdio: ["ignore", "pipe", "ignore"] });
        try { await once(child.stdout!, "data"); return readSession(child.pid!); } finally { child.kill("SIGKILL"); await once(child, "exit"); }
      };
      const both = { AGEND_HOME: "/h", AGEND_INSTANCE_NAME: "開發-1" };
      const [named, noAgent, noHome] = await Promise.all([read(both), read({ AGEND_HOME: "/h" }), read({ AGEND_INSTANCE_NAME: "dev-1" })]);
      expect([named, noAgent, noHome]).toEqual([{ home: "/h", agent: "開發-1" }, null, null]);
      expect(readSession(2 ** 30)).toBeNull();
    });
  });

  it("programs that come and go one after another: none was there the whole time", () => {
    const w = world({ 400: { name: "git" } }, { onSleep: (now, procs) => { for (const pid of Object.keys(procs)) if (Number(pid) >= 400) delete procs[Number(pid)]; procs[400 + now / 500] = { name: "git" }; } });
    expect(w.ask()).toBeNull();
    const late = world({ 400: { name: "vim" } }, { onSleep: (now, procs) => { if (now >= 4500) procs[401] = { name: "git" }; } });
    expect(late.ask()).toContain("in use by vim");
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
    let now = 0, holds = 0;
    const env: Phase2Env = {
      host: { run: (_, args) => (args.includes("MainPID") ? { status: 0, stdout: `${process.pid}\n` } : { status: 1, stdout: "" }), uid: () => 1000, sleep: ms => { now += ms; }, now: () => now,
        realpath: p => p, readFile: () => null, exists: live, kill: () => { throw new Error("nothing is ended"); }, spawnDetached: () => true, execPath: "/n/node", unlink: () => true },
      liveness: lockDeps, lockDeps, self: { pid: process.pid, start: START }, hex8: () => "a1b2c3d4", date: () => new Date(), installEnv: { run: () => { throw new Error("nothing is installed"); } },
      proveWritersGone: () => ({ ok: true }), waitHandedBack: () => true, log: () => {}, beforeHold: () => { holds++; },
      outsidePrograms: (u, pid) => { asked.push([u, pid]); return { reason: "AgEnD's folder is in use by vim. Close it, then try again", said: "vim 正在使用 AgEnD 的資料夾。請關閉它，然後再試一次。" }; },
    };
    const r = runTransactionUpdate({ home, target: { name: "@songsid/agend", version: "2.4.1" }, prefix, cliEntry: join(prefix, "cli.js"), manual: true,
      service: service ? { kind: "systemd", unit: UNIT, fragmentPath: unit } : null }, env);
    return { r, asked, home, prefix, holds };
  }

  it("refused before an attempt is opened: the running fleet is never asked to hold or stop, every lock is released", () => {
    const { r, asked, home, prefix, holds } = update(true);
    expect(r).toMatchObject({ ran: false, reason: "AgEnD's folder is in use by vim. Close it, then try again", refused: true });
    setLocale("zh-TW");
    const words = phase2Words(r, "2.4.1");
    expect(words.lines).toEqual(["  ✗ 沒有更新，版本維持不變。原因：vim 正在使用 AgEnD 的資料夾。請關閉它，然後再試一次。"]);
    expect(words.record, "the record stays in English").toBe("✗ Not updated: AgEnD's folder is in use by vim. Close it, then try again. Nothing was changed.");
    expect(asked).toEqual([[UNIT, process.pid]]);
    expect(holds).toBe(0);                                                                   // so "N agents are working" is never said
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
