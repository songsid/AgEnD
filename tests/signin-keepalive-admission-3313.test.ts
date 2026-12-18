/**
 * #3313 review (P1 reciprocal admission, P2 launched account, P2 no classicBot.yaml) — Keep sign-in alive and agent starts
 * exclude each other on the same sign-in, on the real FleetManager methods and the real InstanceLifecycle start:
 * - a keep-alive run holding a sign-in makes a start on it wait (before its CLI reads it); another sign-in starts at once;
 * - an agent starting (or running) on a sign-in makes a keep-alive run "in_use" — judged by the account it LAUNCHED on,
 *   never re-resolved against today's defaults;
 * - no classicBot.yaml is no rooms (renewal allowed); an empty one too; an unreadable one holds every sign-in.
 * Inert: scratch AGEND_HOME, no daemon process, the Daemon's launch replaced.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("../src/logger.js", async original => {
  const silent: Record<string, unknown> = new Proxy({}, { get: (_t, key) => (key === "child" ? () => silent : key === "level" ? "silent" : () => {}) });
  return { ...await original<typeof import("../src/logger.js")>(), createLogger: () => silent };
});
const order: string[] = [];
let failStart = false, cliEnded: boolean | "throws" = true;
const ownCleanups: string[] = [], readOnlyChecks: string[] = [];
vi.mock("../src/daemon.js", async importOriginal => {
  const mod = await importOriginal<typeof import("../src/daemon.js")>();
  class LaunchlessDaemon extends mod.Daemon {
    override async start(): Promise<void> { order.push("daemon.start"); if (failStart) throw new Error("launch failed"); }
    override async abortStartup(): Promise<void> {}
    override async startupCliEnded(): Promise<boolean> { ownCleanups.push("kill+confirm"); if (cliEnded === "throws") throw new Error("tmux could not list"); return cliEnded; }
    override async startupIncarnationEnded(): Promise<boolean> { readOnlyChecks.push("list"); return false; }
  }
  return { ...mod, Daemon: LaunchlessDaemon };
});
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, symlinkSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const home = mkdtempSync(join(tmpdir(), "agend-ka-adm-home-"));
process.env.AGEND_HOME = home;
process.env.CODEX_HOME = home;
const { FleetManager } = await import("../src/fleet-manager.js");
const { InstanceLifecycle } = await import("../src/instance-lifecycle.js");

let dir: string, fm: any;
const yaml = (defaultsProfile: string | null) => [
  "health_port: 0",
  ...(defaultsProfile ? ["defaults:", "  backend_options:", "    codex:", `      credential_profile: ${defaultsProfile}`] : []),
  "instances:",
  `  gpt:\n    working_directory: ${join(dir, "w")}\n    backend: codex`,
  `  cc:\n    working_directory: ${join(dir, "w")}\n    backend: claude-code\n    backend_options:\n      claude-code:\n        credential_profile: spare`,
].join("\n") + "\n";
function load(defaultsProfile: string | null = null) { writeFileSync(join(dir, "fleet.yaml"), yaml(defaultsProfile)); fm.loadConfig(join(dir, "fleet.yaml")); }

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "agend-ka-adm-"));
  mkdirSync(join(dir, "w"));
  for (const p of ["new", "spare"]) mkdirSync(join(dir, "credential-profiles", p === "new" ? "codex" : "claude-code", p), { recursive: true });
  fm = new FleetManager(dir);
  const q = () => {}; fm.logger = { info: q, warn: q, error: q, debug: q, trace: q, fatal: q, child: () => fm.logger };
  load();
});
afterEach(() => { rmSync(join(dir, "classicBot.yaml"), { force: true }); fm.credentialLeases.clear(); fm.daemons?.clear?.(); load(); });
afterAll(() => { rmSync(dir, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); });

const acquire = (backend: string, profile: string | null) => fm.acquireKeepAliveRun(backend, profile);
const startOn = (name: string) => fm.admitCredentialUse(name, fm.fleetConfig.instances[name], fm.fleetConfig.instances[name].backend, () => {});

describe("reciprocal admission (P1)", () => {
  it("a keep-alive run on a sign-in makes a start on it wait; a start on another sign-in goes at once", async () => {
    const hold = acquire("codex", null);
    expect(typeof hold).toBe("object");
    let admitted = false;
    const waiting = startOn("gpt").then((h: any) => { admitted = true; return h; });
    const other = await startOn("cc");                                     // claude-code / spare: not held
    expect(other).not.toBeNull();
    await new Promise(r => setTimeout(r, 20));
    expect(admitted).toBe(false);
    hold.release();
    const lease = await waiting;
    expect(admitted).toBe(true);
    lease.release(); other.release();
  });
  it("a start on a sign-in (not yet running) makes a keep-alive run in_use; released (the start failed) → it may run", async () => {
    const lease = await startOn("gpt");
    expect(acquire("codex", null)).toBe("in_use");
    const other = acquire("codex", "new");                                 // another sign-in of the same CLI
    expect(typeof other).toBe("object"); other.release();
    lease.release();
    const h = acquire("codex", null);
    expect(typeof h).toBe("object"); h.release();
  });
  it("a published start holds while its daemon lives; gone → dropped", async () => {
    const lease = await startOn("gpt");
    lease.published();
    fm.daemons.set("gpt", { getConfigSnapshot: () => fm.fleetConfig.instances.gpt });
    expect(acquire("codex", null)).toBe("in_use");
    fm.daemons.delete("gpt");
    const h = acquire("codex", null);
    expect(typeof h).toBe("object"); h.release();
    expect(fm.credentialLeases.has("gpt")).toBe(false);
  });
});

describe("#3313 review r2: admission names what the start will launch", () => {
  it("the config's account changed to a named one while it waited for the shared renewal: it then waits for THAT renewal, and the lease names it", async () => {
    const shared = acquire("codex", null);
    const cfg = fm.fleetConfig.instances.gpt;
    let lease: any = null;
    const waiting = fm.admitCredentialUse("gpt", cfg, "codex", () => {}).then((h: any) => { lease = h; });
    // A save refreshes the instance object in place (fleet-manager saveFleetConfig): its options now name "new".
    Object.assign(cfg, { backend_options: { codex: { credential_profile: "new" } } });
    shared.release();
    (fm.loginWindow as any).owner = null;
    const renewNew = acquire("codex", "new");
    expect(typeof renewNew).toBe("object");
    await new Promise(r => setTimeout(r, 20));
    expect(lease).toBeNull();                                               // still waiting: "new" is being renewed
    renewNew.release();
    await waiting;
    expect(fm.credentialLeases.get("gpt").key).toBe("codex\0new");
    expect(lease.current(cfg)).toBe(true);
    lease.release();
  });
  it("an older config object keeps its own account: today's named default is never applied to it", async () => {
    load("new");
    const older = { ...fm.fleetConfig.instances.gpt, backend_options: {} };   // loaded before the default named an account
    const lease = await fm.admitCredentialUse("gpt", older, "codex", () => {});
    expect(fm.credentialLeases.get("gpt").key).toBe("codex\0");
    expect(acquire("codex", null)).toBe("in_use");
    lease.release();
  });
  it("a failed start's unknown end keeps the sign-in in use (even across a retry of the same agent) until it is seen ended", async () => {
    const lease = await startOn("gpt");
    let gone = false;
    lease.unknownEnd(async () => gone);
    expect(acquire("codex", null)).toBe("in_use");
    const retry = await startOn("gpt"); retry.release();                     // a retry and its failure do not clear it
    expect(acquire("codex", null)).toBe("in_use");
    gone = true;
    await vi.waitFor(() => { const h = acquire("codex", null); expect(typeof h).toBe("object"); h.release(); });
  });
});

describe("the account a running agent LAUNCHED on (P2)", () => {
  it("launched on the default sign-in, then the fleet default changed to a named account: the default stays in use, the named one is free", async () => {
    const lease = await startOn("gpt");                                    // defaults: no profile → the default sign-in
    lease.published();
    fm.daemons.set("gpt", { getConfigSnapshot: () => fm.fleetConfig.instances.gpt });
    load("new");                                                           // today's default now names "new"
    expect(acquire("codex", null)).toBe("in_use");
    const h = acquire("codex", "new");
    expect(typeof h).toBe("object"); h.release();
  });
});

describe("ClassicBot rooms (P2)", () => {
  it("no classicBot.yaml: no rooms — an idle sign-in may be renewed; an empty file too", () => {
    for (const write of [() => {}, () => writeFileSync(join(dir, "classicBot.yaml"), "")]) {
      write();
      const a = acquire("codex", null);
      expect(typeof a).toBe("object"); a.release();
      const b = acquire("claude-code", "spare");
      expect(typeof b).toBe("object"); b.release();
    }
  });
  it("an unreadable classicBot.yaml holds every sign-in; a room bound to one holds that one", () => {
    writeFileSync(join(dir, "classicBot.yaml"), "channels: [not, a, map]\n");
    expect(acquire("codex", null)).toBe("in_use");
    writeFileSync(join(dir, "classicBot.yaml"), "channels:\n  room1:\n    channelId: '1'\n    adapterId: telegram\n    instanceName: r\n    backend: codex\n");
    expect(acquire("codex", null)).toBe("in_use");
    const h = acquire("claude-code", "spare");
    expect(typeof h).toBe("object"); h.release();
  });
});

describe("the real InstanceLifecycle start waits for the hold before its CLI starts (P1)", () => {
  function lifecycle(admit: (...a: unknown[]) => Promise<unknown>) {
    const root = mkdtempSync(join(tmpdir(), "agend-ka-lc-"));
    const logger: any = { info() {}, warn() {}, error() {}, debug() {}, child() { return logger; } };
    const base: Record<string, unknown> = {
      fleetConfig: { instances: { worker: { backend: "codex" } }, defaults: { backend: "codex" } }, logger, eventLog: null, deliveryOutbox: null, controlClient: null,
      dataDir: root, getInstanceDir: (n: string) => join(root, "instances", n), isPlannedRestart: () => false, notifyInstanceTopic: () => true,
      webhookEmit: () => {}, clearCancelButton: () => {}, instanceIpcClients: new Map(), credentialProfileOf: () => null, admitCredentialUse: admit,
    };
    const ctx = new Proxy(base, { get: (t, k) => (k in t ? t[k as string] : () => Promise.resolve(undefined)) });
    return { lc: new InstanceLifecycle(ctx as never), root };
  }
  it("held: no daemon start until admitted; published once registered", async () => {
    order.length = 0; failStart = false;
    let admit!: (v: unknown) => void;
    const calls: string[] = [];
    const hold = { reserveProcess: vi.fn(), published: () => calls.push(`published:${lc.daemons.has("worker")}`), release: () => calls.push("release"), current: () => true, unknownEnd: () => calls.push("unknownEnd") };
    let asked = false;
    const { lc, root } = lifecycle(() => { asked = true; return new Promise(r => { admit = r; }); });
    const started = lc.start("worker", { working_directory: join(root, "w"), backend: "codex" } as never, false);
    await vi.waitFor(() => expect(asked).toBe(true));
    await new Promise(r => setTimeout(r, 30));
    expect(order).toEqual([]);
    admit(hold);
    await started;
    expect(order).toEqual(["daemon.start"]);
    expect(calls).toEqual(["published:true"]);
    expect(lc.daemons.get("worker")).toHaveProperty("reserveCodexProcess", hold.reserveProcess);
  });
  let recheck: (() => Promise<boolean>) | null = null;
  const failing = async (ended: boolean | "throws") => {
    order.length = 0; failStart = true; cliEnded = ended;
    const calls: string[] = [];
    const { lc, root } = lifecycle(async () => ({ published: () => calls.push("published"), release: () => calls.push("release"), current: () => true, unknownEnd: (r: () => Promise<boolean>) => { recheck = r; calls.push("unknownEnd"); } }));
    await expect(lc.start("worker", { working_directory: join(root, "w"), backend: "codex" } as never, false)).rejects.toThrow();
    failStart = false; cliEnded = true;
    return calls;
  };
  it("a start that fails after admission, its CLI positively gone: the hold is released (never published)", async () => {
    expect(await failing(true)).toEqual(["release"]);
  });
  it("#3313 review r2: a failed start whose CLI was not proven gone keeps the sign-in held (unknownEnd), never released", async () => {
    expect(await failing(false)).toEqual(["unknownEnd"]);
    expect(await failing("throws")).toEqual(["unknownEnd"]);
  });
  it("#3313 review r3: its own cleanup (kill + confirm) runs once, in the failed start; every later re-check is the read-only one", async () => {
    ownCleanups.length = 0; readOnlyChecks.length = 0; recheck = null;
    await failing(false);
    expect(ownCleanups).toEqual(["kill+confirm"]);
    expect(await recheck!()).toBe(false);
    await recheck!();
    expect(ownCleanups).toEqual(["kill+confirm"]);                         // never killed again
    expect(readOnlyChecks).toEqual(["list", "list"]);
  });
  it("#3313 review r2: a config whose account changed while it waited asks again (the Daemon clones what was admitted)", async () => {
    order.length = 0;
    const calls: string[] = [];
    let n = 0;
    const { lc, root } = lifecycle(async () => { n++; return { published: () => calls.push(`published#${n}`), release: () => calls.push(`release#${n}`), current: () => n >= 2, unknownEnd: () => {} }; });
    await lc.start("worker", { working_directory: join(root, "w"), backend: "codex" } as never, false);
    expect(calls).toEqual(["release#1", "published#2"]);
    expect(order).toEqual(["daemon.start"]);
  });
});

describe("Codex process generations", () => {
  it("guards both admission and a later spawn during another manager's renewal", async () => {
    const { SignInKeepAlive, CODEX_REFRESH_AFTER_MS } = await import("../src/signin-keepalive.js");
    const { codexLocation, reserveCodexProcess } = await import("../src/codex-holders.js");
    const now = Date.UTC(2026, 11, 1);
    const location = codexLocation(home);
    writeFileSync(location, JSON.stringify({ last_refresh: new Date(now - CODEX_REFRESH_AFTER_MS).toISOString(),
      tokens: { access_token: "fixture", refresh_token: "fixture" } }));
    const old = await startOn("gpt");
    old.published();
    let finish!: () => void;
    const pause = new Promise<void>(resolve => { finish = resolve; });
    const refresh = vi.fn(async () => { await pause; return { answered: false, accountNull: false }; });
    const other = new FleetManager(dir) as any;
    const ka = new SignInKeepAlive({
      dataDir: dir, now: () => now, log() {}, changed() {}, homeOf: () => home,
      acquire: () => other.acquireKeepAliveRun("codex", null),
      runners: { codexRefresh: refresh, claudeStatus: vi.fn(), claudeFallback: vi.fn(), antigravityModels: vi.fn() },
    });
    ka.set("codex", null, true);
    const run = ka.tick({ force: true });
    try {
      await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
      const receipts = join(dir, "codex-holders");
      expect(readdirSync(receipts).map(file => JSON.parse(readFileSync(join(receipts, file), "utf8"))))
        .toMatchObject([{ keeper: true, location }]);
      await expect(startOn("gpt")).rejects.toThrow("renewal has not exited");
      expect(() => old.reserveProcess()).toThrow("renewal has not exited");
      const second = codexLocation(join(dir, "credential-profiles", "codex", "new"));
      expect(() => reserveCodexProcess(dir, second, true)).toThrow("already in use");
    } finally { finish(); await run; old.release(); }
    const hold = acquire("codex", null);
    try { expect(() => old.reserveProcess()).toThrow("renewal has not exited"); }
    finally { hold.release(); }
    const free = await startOn("gpt");
    free.release();
  });

  it("keeps a start through a same-name replacement and tracks a published alias by location", async () => {
    const alias = join(dir, "credential-profiles", "codex", "alias");
    symlinkSync(home, alias, "junction");
    load("alias");
    const original = await startOn("gpt");
    try {
      load("new");
      const replacement = await startOn("gpt");
      replacement.release();
      expect(fm.keepAliveUsers("codex", null)).toBe("other");
    } finally { original.release(); }
    load("alias");
    const published = await startOn("gpt");
    try {
      published.published();
      fm.daemons.set("gpt", {});
      expect(fm.keepAliveUsers("codex", null)).toEqual(["gpt"]);
    } finally { published.release(); rmSync(alias); }
  });

  it("treats a corrupt receipt as held", async () => {
    const { codexLocation, codexProcessHeld } = await import("../src/codex-holders.js");
    const receipts = join(dir, "codex-holders");
    mkdirSync(receipts, { recursive: true });
    const file = join(receipts, "invalid.json");
    writeFileSync(file, "{");
    try { expect(codexProcessHeld(dir, codexLocation(home))).toBe(true); }
    finally { rmSync(file); }
  });

  it("keeps both old holders through a failed switch, agent replacement and Fleet restart", async () => {
    const { spawn } = await import("node:child_process");
    const { once } = await import("node:events");
    const { SignInKeepAlive, CODEX_REFRESH_AFTER_MS } = await import("../src/signin-keepalive.js");
    const now = Date.UTC(2026, 11, 1);
    const auth = join(home, "auth.json");
    const writeLogin = (at: number) => writeFileSync(auth, JSON.stringify({
      last_refresh: new Date(at).toISOString(), tokens: { access_token: "synthetic", refresh_token: "single-use" },
    }));
    writeLogin(now - CODEX_REFRESH_AFTER_MS);
    const children = [1, 2].map(() => spawn(process.execPath, ["-e", "process.stdin.resume()"], { detached: true, stdio: "pipe" }));
    const exits = children.map(c => once(c, "exit"));
    try {
      for (const child of children) {
        const generation = await startOn("gpt");
        const receipt = generation.reserveProcess();
        expect(acquire("codex", null)).toBe("in_use");
        receipt.started(child.pid);
        generation.published();
      }
      fm.daemons.clear();
      load("new");
      const next = await startOn("gpt");
      next.release();
      const restarted = new FleetManager(dir) as any;
      const attempt = () => restarted.acquireKeepAliveRun("codex", null);
      const exchange = vi.fn(async (_dir: string, _signal: AbortSignal, send?: () => void) => {
        send?.();
        writeLogin(now);
        return { answered: true, accountNull: false };
      });
      const keeper = new SignInKeepAlive({
        dataDir: dir, now: () => now, log() {}, changed() {}, homeOf: () => home, acquire: attempt,
        runners: { codexRefresh: exchange, claudeStatus: vi.fn(), claudeFallback: vi.fn(), antigravityModels: vi.fn() },
      });
      keeper.set("codex", null, true);
      await keeper.tick({ force: true });
      expect(exchange).not.toHaveBeenCalled();
      expect(attempt()).toBe("in_use");
      const independent = restarted.acquireKeepAliveRun("codex", "new");
      expect(typeof independent).toBe("object");
      independent.release();
      children[1]!.stdin!.end();
      await exits[1];
      await keeper.tick({ force: true });
      expect(exchange).not.toHaveBeenCalled();
      expect(attempt()).toBe("in_use");
      children[0]!.stdin!.end();
      await exits[0];
      await keeper.tick();
      expect(keeper.list()[0]?.record?.outcome).toBe("refreshed");
      await keeper.tick({ force: true });
      expect(exchange).toHaveBeenCalledOnce();
      const free = attempt();
      expect(typeof free).toBe("object");
      free.release();
    } finally {
      for (const child of children) child.stdin?.end();
      await Promise.all(exits);
    }
  });
  it("an unconfirmed pane stays held under an alias and cannot be cleared by the next generation", async () => {
    const { reserveCodexProcess, codexLocation, codexProcessHeld } = await import("../src/codex-holders.js");
    const alias = join(dir, "alias");
    symlinkSync(join(dir, "w"), alias, "junction");
    const old = reserveCodexProcess(dir, codexLocation(alias));
    old.started(null);
    expect(() => reserveCodexProcess(dir, codexLocation(join(dir, "w")), true)).toThrow();
    const current = reserveCodexProcess(dir, codexLocation(join(dir, "w")));
    current.exited();
    expect(codexProcessHeld(dir, codexLocation(join(dir, "w")))).toBe(true);
    old.exited();
    const keeper = reserveCodexProcess(dir, codexLocation(alias), true);
    expect(() => reserveCodexProcess(dir, codexLocation(join(dir, "w")))).toThrow();
    keeper.exited();
    expect(codexProcessHeld(dir, codexLocation(alias))).toBe(false);
  });
});
