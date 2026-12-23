/** Real boot ordering and ephemeral HTTP, with every process/tmux/provider boundary inert. */
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request, type Server } from "node:http";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ children: [] as string[], notify: [] as string[], readyStates: [] as unknown[], readyProbe: null as null | (() => unknown) }));
vi.mock("node:child_process", async original => {
  const real = await original<typeof import("node:child_process")>();
  const refuse = (...args: unknown[]) => { calls.children.push(`${String(args[0])}\n${new Error().stack}`); throw Error("native children forbidden in startup tests"); };
  return { ...real, spawn: refuse, spawnSync: refuse, exec: refuse, execSync: refuse, execFile: refuse, execFileSync: refuse, fork: refuse };
});
vi.mock("../src/logger.js", async original => {
  const silent: any = { info() {}, debug() {}, warn() {}, error() {}, child: () => silent };
  return { ...await original<typeof import("../src/logger.js")>(), createLogger: () => silent };
});
vi.mock("../src/sd-notify.js", () => ({ sdNotify: (s: string) => { calls.notify.push(s); if (s === "READY=1") calls.readyStates.push(calls.readyProbe?.()); }, sdNotifyBlocking: vi.fn(), setSdNotifyWarn: vi.fn(), startSdWatchdog: () => setInterval(() => {}, 10_000) }));
vi.mock("../src/tmux-exec-helper.js", () => ({ tmuxExecHelper: { reopen() {}, start() {}, maintain() {}, async stop() {} } }));
// The fleet's tmux server boundary (M-2457 §6): inert too. The real module stays; its probes and its record never run.
vi.mock("../src/tmux-server.js", async original => ({
  ...await original<typeof import("../src/tmux-server.js")>(),
  reconcileServer: async () => null,
  recordServer: async () => ({ socket: "agend-test", binary: "", version: "", sha256: "0".repeat(64), serverPid: 1, serverStart: 1 }),
  readServerRecord: () => null,
  sha256File: () => "0".repeat(64),
}));
// startInstance now awaits resolveBackendBinary before lifecycle.start (#3029). The probe is a child; this suite forbids those.
vi.mock("../src/binary-probe.js", async original => {
  const real = await original<typeof import("../src/binary-probe.js")>();
  const inert = { answer: Promise.resolve<string | null>(null), kill() {}, exited: Promise.resolve() };
  return { ...real, spawnProbeCommand: () => inert, spawnWhich: () => inert, binaryProbe: new real.BinaryProbe(() => inert) };
});

const { FleetManager } = await import("../src/fleet-manager.js");
const { TmuxManager } = await import("../src/tmux-manager.js");
const { TmuxControlClient } = await import("../src/tmux-control.js");
const { FleetStartup } = await import("../src/fleet-startup.js");
const { WebSessionStore, tokenEpoch } = await import("../src/web-session.js");
const { loadOrCreateWebToken, WEB_SESSION_COOKIE } = await import("../src/web-auth.js");
const { fleetCookieName } = await import("../src/web-cookie-names.js");
const { AccessManager } = await import("../src/channel/access-manager.js");
const visitor = { adapterId: "telegram", userId: "synthetic-visitor" };
const { setUsageFetcherForTests } = await import("../src/usage/usage-api.js");

function deferred() { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r; }); return { promise, resolve }; }
const fleets: Array<{ fm: any; dir: string; release: () => void; boot: Promise<void> }> = [];
const savedSignals = new Map<NodeJS.Signals, Array<(...args: any[]) => void>>();
beforeEach(() => {
  for (const signal of ["SIGUSR1", "SIGUSR2"] as const) savedSignals.set(signal, process.listeners(signal));
});
afterEach(async () => {
  for (const f of fleets.splice(0)) {
    f.release(); await f.boot.catch(() => {});
    await f.fm.stopAll();
    f.fm.memoryPressure.stop(); f.fm.spawnGate.shutdown(); f.fm.stormWindow.shutdown();
    rmSync(f.dir, { recursive: true, force: true });
  }
  setUsageFetcherForTests(null);
  for (const [signal, previous] of savedSignals) {
    for (const listener of process.listeners(signal)) if (!previous.includes(listener)) process.removeListener(signal, listener);
  }
  savedSignals.clear();
  vi.restoreAllMocks(); vi.unstubAllEnvs();
  const unexpected = calls.children.splice(0); calls.notify.length = 0; calls.readyStates.length = 0; calls.readyProbe = null;
  expect(unexpected).toEqual([]);
});

async function get(fm: any, path: string, method = "GET", authorized = true, headers: Record<string, string> = {}) {
  const address = (fm.healthServer as Server).address();
  if (!address || typeof address === "string") throw Error("dashboard has not bound its socket");
  return new Promise<{ status: number; headers: Record<string, unknown>; body: any }>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: address.port, path, method,
      headers: { "Content-Type": "application/json", Origin: `http://127.0.0.1:${address.port}`,
        ...(authorized ? { "X-Agend-Token": fm.webToken } : {}), ...headers } }, res => {
      let text = "";
      res.setEncoding("utf8"); res.on("data", chunk => { text += chunk; });
      res.on("end", () => { let body: unknown; try { body = JSON.parse(text); } catch { body = text; } resolve({ status: res.statusCode!, headers: res.headers, body }); });
    });
    req.on("error", reject); req.end(method === "POST" ? "{}" : undefined);
  });
}

async function heldBoot(holdListen = false, guests = false, fixedLink = false) {
  const dir = mkdtempSync(join(tmpdir(), "early-dashboard-2398-"));
  vi.stubEnv("AGEND_HOME", dir); vi.stubEnv("HOME", dir);
  const general = join(dir, "workspaces/general"), worker = join(dir, "workspaces/worker");
  mkdirSync(general, { recursive: true }); mkdirSync(worker, { recursive: true });
  const config = join(dir, "fleet.yaml");
  writeFileSync(config, `defaults:
  locale: en
  startup:
    concurrency: 2
    stagger_delay_ms: 0
web:
  preview: false${fixedLink ? `
  public_link:
    hostname: dashboard.example.com
    tunnel_token_env: AGEND_CLOUDFLARE_TUNNEL_TOKEN
    auto_open: true` : ""}
  guests:
    enabled: ${guests}
channel:
  type: telegram
  mode: topic
  bot_token_env: TEST_BOOT_TOKEN
  group_id: -123456
instances:
  general:
    working_directory: ${general}
    general_topic: true
    topic_id: 1
  worker:
    working_directory: ${worker}
    topic_id: 2
  paused:
    working_directory: ${dir}/workspaces/paused${fixedLink ? Array.from({ length: 86 }, (_, i) => `
  agent${i}:
    working_directory: ${dir}/workspaces/agent${i}
    topic_id: ${i + 10}`).join("") : ""}
`);
  // Mint on disk before constructing/booting the fleet: this is a returning cookie, not a new login during boot.
  const guestSession = guests ? new WebSessionStore({ dataDir: dir }).create({ tier: "guest", surface: "local",
    label: "synthetic visitor", tokenEpoch: tokenEpoch(loadOrCreateWebToken(dir)), owner: visitor }) : null;
  const fm: any = new FleetManager(dir);
  // #3526 runs discovery even without an adapter; this boot fixture keeps its worker inert too.
  vi.spyOn(fm, "startCliEnvProbeWorker").mockReturnValue({ promise: Promise.resolve(null), stopped: Promise.resolve(), terminate() {} });
  calls.readyProbe = () => ({ complete: fm.startupComplete, startup: fm.startupDashboard, names: [...fm.daemons.keys()] });
  vi.spyOn(TmuxManager, "ensureSession").mockResolvedValue(undefined);
  vi.spyOn(TmuxManager, "listWindows").mockResolvedValue([]);
  vi.spyOn(TmuxControlClient.prototype, "start").mockImplementation(() => {});
  vi.spyOn(TmuxControlClient.prototype, "stop").mockImplementation(() => {});
  vi.spyOn(fm.memoryPressure, "start").mockImplementation(() => {});
  vi.spyOn(fm.lifecycle, "primeAuthVerification").mockImplementation(() => {});
  vi.spyOn(fm.lifecycle, "isPaused").mockImplementation((...args: unknown[]) => args[0] === "paused");
  for (const name of ["startAvailabilityRefresh", "ensureGeneralInstructions", "syncRoleSkills", "startSearchIndex",
    "startDiscordUsagePresence", "requestDiscordUsagePresenceRefresh", "startStatuslineWatcher", "resolveTopicIcons",
    "refreshAllGuestRooms", "startNeedsYou", "announceToolPermissionsChange", "sendFleetStartCompletionFallback"]) {
    vi.spyOn(fm, name).mockImplementation(() => undefined);
  }
  const open = vi.fn(async () => "opened");
  if (fixedLink) {
    const { writePublicLinkOwner } = await import("../src/public-link-owner.js");
    writePublicLinkOwner(dir, { adapterId: "telegram", chatId: "-123456", threadId: "1", userId: "123" });
    vi.spyOn(fm, "hasFleetAdmins").mockReturnValue(true);
    vi.spyOn(fm, "isFleetAdmin").mockReturnValue(true);
    vi.spyOn(fm, "getPublicWebLink").mockReturnValue({ openUnattended: open });
    vi.spyOn(fm, "startSingleAdapter").mockImplementation(async () => {
      const adapter = { type: "telegram", stop: async () => {}, removeAllListeners() {} };
      fm.adapters.set("telegram", adapter);
      fm.worlds.set("telegram", { adapter, groupId: "-123456", stop: async () => {} });
    });
    vi.mocked(fm.lifecycle.isPaused).mockImplementation((name: unknown) =>
      name === "paused" || Number(String(name).replace(/^agent/, "")) >= 41);
  } else vi.spyOn(fm, "startSharedAdapter").mockResolvedValue(undefined);
  vi.spyOn(fm, "resolveKnowledgeWorkDir").mockImplementation((...args: unknown[]) => args[0]);
  vi.spyOn(fm, "connectIpcToInstance").mockResolvedValue(undefined);
  vi.spyOn(fm.topicCommands, "autoCreateTopics").mockResolvedValue(undefined);
  vi.spyOn(fm.topicArchiver, "startPoller").mockImplementation(() => {});
  vi.spyOn(fm.lifecycle, "stop").mockImplementation(async (...args: unknown[]) => { fm.daemons.delete(args[0]); });
  setUsageFetcherForTests(async () => ({ fetchedAt: new Date().toISOString(), providers: [] }));
  const listen = fm.startHealthServer.bind(fm);
  const bound = deferred(), listenRelease = deferred();
  vi.spyOn(fm, "startHealthServer").mockImplementation(async () => {
    await listen(0); bound.resolve(); if (holdListen) await listenRelease.promise;
  });
  const entered = deferred(), release = deferred(), workerEntered = deferred(), workerRelease = deferred();
  vi.spyOn(fm.lifecycle, "start").mockImplementation(async (...args: unknown[]) => {
    const name = args[0];
    if (name === "general") { entered.resolve(); await release.promise; }
    if (name === "worker") { workerEntered.resolve(); await workerRelease.promise; }
    fm.daemons.set(name, { getProcessStatus: () => "running", getInteractionSnapshot: () => null });
  });
  const boot = fm.startAll(config);
  const releaseAll = () => { release.resolve(); workerRelease.resolve(); listenRelease.resolve(); };
  fleets.push({ fm, dir, release: releaseAll, boot });
  await Promise.race([holdListen ? bound.promise : entered.promise, boot.then(() => { throw Error("boot did not reach the held startup boundary"); })]);
  return { fm, boot, open, guestSession, release: releaseAll, releaseGeneral: release.resolve, workerEntered: workerEntered.promise,
    releaseWorker: workerRelease.resolve, releaseListen: listenRelease.resolve, generalEntered: entered.promise };
}

function initializeVisitorWorld(fm: any, allowed = true) {
  fm.worlds.set(visitor.adapterId, { stop: async () => {}, adapter: { type: "telegram", stop: async () => {}, removeAllListeners() {} },
    accessManager: new AccessManager({ mode: "locked", allowed_users: allowed ? [visitor.userId] : [],
      max_pending_codes: 3, code_expiry_minutes: 5 }, join(fm.dataDir, "synthetic-access.json")) });
}

/** Execute only the real restart stop stage; orphan/tmux/start effects remain outside this boundary. */
function restartStopStage(fm: any, instanceNames: string[]): Promise<void> {
  const source = readFileSync(join(process.cwd(), "src/fleet-manager.ts"), "utf8");
  const ast = ts.createSourceFile("fleet-manager.ts", source, ts.ScriptTarget.ES2022, true);
  let method: ts.MethodDeclaration | undefined;
  const visit = (node: ts.Node): void => {
    if (ts.isMethodDeclaration(node) && node.name.getText(ast) === "restartInstances") method = node;
    ts.forEachChild(node, visit);
  };
  visit(ast);
  const statements = method!.body!.statements;
  const begin = statements.findIndex(st => st.getText(ast) === "this.instanceIpcClients.clear();");
  const end = statements.findIndex((st, i) => i > begin && ts.isTryStatement(st));
  expect(begin).toBeGreaterThan(0); expect(end).toBeGreaterThan(begin + 1);
  const body = statements.slice(begin + 1, end).map(st => st.getText(ast)).join("\n");
  const script = ts.transpileModule(`(async function(){ ${body} }).call(fm)`,
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  return runInNewContext(script, { fm, instanceNames, ended: () => false });
}

describe("dashboard before agents (#2398)", () => {
  it("renews a real gate memory wait before General finishes and cleans up a failed startup (#2461)", async () => {
    const { fm, boot, release } = await heldBoot();
    const MiB = 1024 * 1024;
    vi.spyOn(fm.memoryPressure, "read").mockReturnValue({ totalBytes: 16_000 * MiB,
      availableBytes: 10 * MiB, availableKind: "available", swapTotalBytes: 0, swapFreeBytes: 0 });
    const physical = vi.fn(async () => {});
    const queued = fm.spawnGate.run({ instanceName: "queued", workingDirectory: "/synthetic-queued", reason: "startup" }, physical).catch(() => {});
    try {
      expect(calls.notify.some(state => state.startsWith("EXTEND_TIMEOUT_USEC=900000000\n"))).toBe(true);
      expect(calls.notify).not.toContain("READY=1");
      expect(physical).not.toHaveBeenCalled();
      expect(fm.watchdogTimer).not.toBeNull();
    } finally {
      fm.spawnGate.shutdown(); release(); await queued; await boot.catch(() => {});
    }
    expect(fm.startupMemoryDeadline).toBeNull();
    expect(fm.watchdogTimer).toBeNull();
    expect(calls.notify).not.toContain("READY=1");
  });

  it("a late old startup neither declares READY nor retires the replacement's lease (#2461)", async () => {
    const { fm, boot, release } = await heldBoot();
    const next = deferred();
    vi.spyOn(fm, "startAllWithinDeadline").mockImplementation(async () => { await next.promise; fm.startupComplete = true; });
    const replacement = fm.startAll(fm.configPath);
    const owner = fm.startupMemoryDeadline;
    release(); await boot;
    expect(calls.notify).not.toContain("READY=1");
    expect(fm.startupMemoryDeadline).toBe(owner);
    next.resolve(); await replacement;
    expect(fm.startupMemoryDeadline).toBeNull();
  });

  it.each(["normal", "critical", "transition"].flatMap(mode => ["shutdown", "restart"].map(path => ({ mode, path }))))("bounds shared $path stop batches: $mode (#2461)", async ({ mode, path }) => {
    const { fm, boot, release } = await heldBoot(); release(); await boot;
    const barrier = deferred(), firstBatch = deferred(); let active = 0, peak = 0, stopped = 0, laterPeak = 0, later = false;
    let level = mode === "critical" ? "critical" : "normal";
    const firstLimit = level === "critical" ? 5 : 15;
    fm.daemons.clear();
    for (let i = 0; i < 40; i++) fm.daemons.set(`stop-${i}`, { stop: async () => {
      peak = Math.max(peak, ++active); if (later) laterPeak = Math.max(laterPeak, active);
      if (active === firstLimit) firstBatch.resolve();
      await barrier.promise; active--; stopped++;
    } });
    vi.spyOn(fm.memoryPressure, "snapshot").mockImplementation(() => ({ level, memory: null,
      sampledAt: null, recovering: false, samples: 0, trend: null }));
    vi.spyOn(fm, "stopInstance").mockImplementation(async (name: unknown) => {
      await fm.daemons.get(name).stop(); fm.daemons.delete(name);
    });
    const stopping = path === "shutdown" ? fm.stopAll() : restartStopStage(fm, [...fm.daemons.keys()]);
    await firstBatch.promise;
    try { expect(active).toBe(firstLimit); }
    finally { if (mode === "transition") level = "critical"; later = true; barrier.resolve(); await stopping; }
    expect(peak).toBe(firstLimit); expect(stopped).toBe(40);
    expect(laterPeak).toBe(mode === "normal" ? 15 : 5);
  });

  it("resamples Linux memory after awaited shutdown cleanup without restarting the sampler (#2461)", async () => {
    const { fm, boot, release } = await heldBoot(); release(); await boot;
    let available = 8_000, active = 0, peak = 0;
    const MiB = 1024 * 1024;
    vi.spyOn(fm.memoryPressure, "read").mockImplementation(() => ({ totalBytes: 16_000 * MiB,
      availableBytes: available * MiB, availableKind: "available", swapTotalBytes: 0, swapFreeBytes: 0 }));
    fm.memoryPressure.sample();
    const cleanup = deferred(), entered = deferred(), stops = deferred(), first = deferred();
    vi.spyOn(fm, "shutdownLoginWindows").mockImplementation(async () => { entered.resolve(); await cleanup.promise; });
    fm.daemons.clear();
    for (let i = 0; i < 40; i++) fm.daemons.set(`stop-${i}`, { stop: async () => {
      peak = Math.max(peak, ++active); if (active === 5) first.resolve(); await stops.promise; active--;
    } });
    const stopping = fm.stopAll(); await entered.promise; available = 10; cleanup.resolve(); await first.promise;
    try { expect(active).toBe(5); expect(fm.memoryPressure.timer).toBeNull(); }
    finally { stops.resolve(); await stopping; }
    expect(peak).toBe(5);
  });

  it.each([true, false])("uses stopped-Darwin safe batching without reviving a probe: shutdown=%s", async shuttingDown => {
    const { fm, boot, release } = await heldBoot(); release(); await boot;
    Object.defineProperty(fm.memoryPressure, "platform", { value: "darwin" });
    fm.shuttingDown = shuttingDown;
    vi.spyOn(fm.memoryPressure, "snapshot").mockReturnValue({ level: "normal" });
    const sample = vi.spyOn(fm.memoryPressure, "sample").mockImplementation(() => { throw Error("no new native probes to size stop batches"); });
    let active = 0, peak = 0;
    await expect(fm.stopInstancesInBatches(Array.from({ length: 40 }, (_, i) => i), async () => {
      peak = Math.max(peak, ++active); await Promise.resolve(); active--;
    })).resolves.toBeUndefined();
    expect(peak).toBe(shuttingDown ? 5 : 15); expect(sample).not.toHaveBeenCalled();
  });

  it("waits for listener admission before entering the first instance", async () => {
    const { fm, boot, release, releaseListen, generalEntered } = await heldBoot(true);
    expect(fm.healthServer.listening).toBe(true);
    expect(fm.lifecycle.start).not.toHaveBeenCalled();
    expect(calls.notify).not.toContain("READY=1");
    expect((await get(fm, "/ui/poll")).body.status.instances[0].startup_phase).toBe("queued");
    releaseListen(); await generalEntered;
    expect(fm.lifecycle.start).toHaveBeenCalledOnce();
    release(); await boot;
  });

  it("binds before the held General, serves early reads, and keeps READY last", async () => {
    const { fm, boot, releaseGeneral, workerEntered, releaseWorker } = await heldBoot();
    expect(fm.watchdogTimer).not.toBeNull(); // A held first General must not postpone liveness monitoring (#2461).
    expect(fm.healthServer, "listener must exist before General startup").not.toBeNull();
    expect(fm.healthServer.listening).toBe(true);
    expect(calls.notify).not.toContain("READY=1");
    const poll = await get(fm, "/ui/poll");
    expect(poll.status).toBe(200);
    expect(poll.body.status.startup).toEqual({ phase: "starting", ready: 0, total: 2, failed: 0 });
    expect(poll.body.status.instances.map((i: any) => [i.name, i.startup_phase])).toEqual([["general", "starting"], ["worker", "queued"], ["paused", undefined]]);
    expect(poll.body.needs).toEqual([]);
    expect((await get(fm, "/ui")).status).toBe(200);
    expect((await get(fm, "/api/settings/fleet")).status).toBe(200);
    expect((await get(fm, "/ui/needs")).status).toBe(200);
    expect((await get(fm, "/ui/tasks/board")).status).toBe(200);
    expect((await get(fm, "/api/ai-usage")).status).toBe(200);
    const health = await get(fm, "/health", "GET", false);
    expect(health.status).toBe(503);
    expect(health.body.problems).toContain("startup has not completed");
    releaseGeneral(); await workerEntered;
    expect((await get(fm, "/ui/poll")).body.status.startup).toEqual({ phase: "starting", ready: 1, total: 2, failed: 0 });
    expect(calls.notify).not.toContain("READY=1");
    releaseWorker(); await boot;
    expect(calls.notify.filter(s => s === "READY=1")).toEqual(["READY=1"]);
    expect(calls.readyStates).toEqual([{ complete: true, startup: null, names: ["general", "worker"] }]);
    expect((await get(fm, "/ui/poll")).body.status.startup).toBeNull();
    expect((await get(fm, "/ui/poll")).body.status.instances.every((i: any) => (i.status === "running" || i.status === "paused") && i.startup_phase === undefined)).toBe(true);
  });

  it("refuses early mutations with a retry hint, without bypassing authentication", async () => {
    const { fm, boot, release } = await heldBoot();
    const deliver = vi.spyOn(fm, "deliverToInstance").mockResolvedValue(undefined);
    const start = vi.spyOn(fm, "restartSingleInstance").mockResolvedValue(undefined);
    for (const path of ["/ui/send", "/api/settings/apply", "/api/instance/worker/start", "/restart/worker", "/ui/tasks", "/agent"]) {
      const res = await get(fm, path, "POST");
      expect(res.status, path).toBe(503);
      expect(res.body.code, path).toBe("fleet_starting");
      expect(res.body.error, path).toContain("still starting");
      expect(res.headers["retry-after"], path).toBe("2");
    }
    expect(deliver).not.toHaveBeenCalled(); expect(start).not.toHaveBeenCalled();
    expect((await get(fm, "/ui/send", "POST", false)).status).toBe(401);
    expect((await get(fm, "/auth/session")).status).toBe(401); // this endpoint requires a browser cookie
    expect((await get(fm, "/auth/login", "POST")).status).toBe(400); // normal code validation, not a boot refusal
    release(); await boot;
    // It reaches normal validation after boot; no blanket startup refusal survives.
    expect((await get(fm, "/ui/send", "POST")).status).toBe(400);
  });

  it("retains a persisted guest cookie while its startup world is missing, then admits the same cookie", async () => {
    const { fm, guestSession } = await heldBoot(false, true);
    const saved = guestSession!;
    const cookie = { Cookie: `${fleetCookieName(WEB_SESSION_COOKIE, fm.webToken)}=${saved.sessionId}` };
    expect(fm.worlds.size).toBe(0);
    const pending = await get(fm, "/ui/poll", "GET", false, cookie);
    expect(pending.status).toBe(503);
    expect(pending.body).toEqual({ error: "guest_scope_pending" });
    expect(pending.headers["retry-after"]).toBe("5");
    expect(fm.webSessions.authenticate(saved.sessionId, tokenEpoch(fm.webToken), { touch: false })).not.toBeNull();
    expect(new WebSessionStore({ dataDir: fm.dataDir }).authenticate(saved.sessionId, tokenEpoch(fm.webToken), { touch: false })).not.toBeNull();
    initializeVisitorWorld(fm);
    const admitted = await get(fm, "/ui/poll", "GET", false, cookie);
    expect(admitted.status).toBe(200);
    expect(admitted.body.status.instances.map((i: any) => i.name)).toContain("worker");
    expect(admitted.body.status.startup).toBeUndefined(); // no global counts granted to guests
    expect(fm.webSessions.authenticate(saved.sessionId, tokenEpoch(fm.webToken), { touch: false })).not.toBeNull();
  });

  it.each(["disabled", "revoked", "unconfigured", "denied", "narrowed"])("startup does not rescue genuinely %s guest access", async reason => {
    const { fm, guestSession } = await heldBoot(false, true);
    const saved = guestSession!;
    const cookie = { Cookie: `${fleetCookieName(WEB_SESSION_COOKIE, fm.webToken)}=${saved.sessionId}` };
    if (reason === "disabled") fm.fleetConfig.web.guests.enabled = false;
    if (reason === "revoked") fm.webSessions.revokeByHandle(saved.record.handle);
    if (reason === "unconfigured") fm.fleetConfig.channel.id = "replacement";
    if (reason === "denied") initializeVisitorWorld(fm, false);
    if (reason === "narrowed") {
      initializeVisitorWorld(fm);
      fm.fleetConfig.web.guests.narrow = { [`${visitor.adapterId}:${visitor.userId}`]: [] };
    }
    expect((await get(fm, "/ui/poll", "GET", false, cookie)).status).toBe(401);
    expect(fm.webSessions.authenticate(saved.sessionId, tokenEpoch(fm.webToken), { touch: false })).toBeNull();
  });

  it("an old boot cannot finish the replacement boot's progress", async () => {
    const dir = mkdtempSync(join(tmpdir(), "startup-owner-2398-"));
    try {
      const fm: any = new FleetManager(dir), held = deferred();
      const old = new FleetStartup(["worker"]), replacement = new FleetStartup(["worker"]);
      fm.startupDashboard = old;
      vi.spyOn(fm, "publishStartupStatus").mockImplementation(() => {});
      const starting = fm.trackStartupInstance("worker", () => held.promise);
      fm.startupDashboard = replacement;
      held.resolve(); await starting;
      expect(replacement.snapshot()).toEqual({ phase: "starting", ready: 0, total: 1, failed: 0 });
      expect(fm.publishStartupStatus).toHaveBeenCalledTimes(1);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

it("requests the fixed link once while General and the remaining 89-instance boot are held", async () => {
  const h = await heldBoot(true, false, true);
  expect(h.open).not.toHaveBeenCalled();
  h.releaseListen();
  await h.generalEntered;
  expect(Object.keys(h.fm.fleetConfig.instances)).toHaveLength(89);
  expect(h.fm.startupDashboard.snapshot().total).toBe(43);
  expect((await get(h.fm, "/ui")).status).toBe(200);
  expect(h.open).toHaveBeenCalledTimes(1);
  expect(calls.notify).not.toContain("READY=1");
  h.releaseGeneral();
  await h.workerEntered;
  expect(h.open).toHaveBeenCalledTimes(1);
  h.releaseWorker();
  await h.boot;
  expect(h.open).toHaveBeenCalledTimes(1);
  expect(calls.notify).toContain("READY=1");
});

/** M-5238: a stop that begins while the fleet still starts ends that start: nothing after it says the fleet is ready. */
describe("a stop that begins during startup (M-5238)", () => {
  /** What a start that went on after the stop would have done. */
  const watch = (fm: any) => {
    return { finish: vi.spyOn(fm, "finishStartup") };
  };
  const ended = (fm: any, w: ReturnType<typeof watch>) => ({
    ready: calls.notify.includes("READY=1"), finished: w.finish.mock.calls.length, complete: fm.startupComplete, stopping: fm.shuttingDown,
    said: vi.mocked(fm.sendFleetStartCompletionFallback).mock.calls.length, updateCheck: fm.updateCheckTimer ?? null,
  });
  const NOTHING = { ready: false, finished: 0, complete: false, stopping: true, said: 0, updateCheck: null };

  it("while the last owners (local Windows panes) are prepared: the preparation fails for the stop, and the start ends there", async () => {
    const { fm, boot, release } = await heldBoot();
    const w = watch(fm), preparing = deferred(), stopped = deferred(), publish = vi.fn();
    vi.spyOn(fm, "restoreDurablePrompts").mockImplementation(async () => {
      fm.requestContextModes = { current: () => true, publish }; fm.requestContextBoot = { publication: { heldUnpublished: () => true } };
    });
    // As captureRequestContextRuntimeSet and the owner factory do: an owner gone with the stop throws.
    vi.spyOn(fm, "prepareRequestContextFutureOwners").mockImplementation(async () => {
      preparing.resolve(); await stopped.promise;
      if (fm.shuttingDown) throw Error("Request owner factory unavailable");
    });
    release(); await preparing.promise;
    fm.requestContextBoot = undefined; fm.requestContextModes = undefined;   // the stop's own work needs none of the fakes
    const stop = fm.stopAll(); stopped.resolve();
    await Promise.all([boot, stop]);
    const after = ended(fm, w);
    expect({ ready: after.ready, finished: after.finished, complete: after.complete, stopping: after.stopping })
      .toEqual({ ready: false, finished: 0, complete: false, stopping: true });
    expect(publish).not.toHaveBeenCalled();
    expect(fm.requestContextCutoverErrors ?? [], "a stop is no failed boot").toEqual([]);
  });

  it("while the agents start: no ready line in the chat, no topics, no later timers, no READY", async () => {
    const { fm, boot, releaseGeneral, workerEntered, releaseWorker } = await heldBoot();
    const w = watch(fm), quota = vi.spyOn(fm, "startQuotaBackgroundReads");
    releaseGeneral(); await workerEntered;
    const stop = fm.stopAll(); releaseWorker();
    await Promise.all([boot, stop]);
    expect(ended(fm, w)).toEqual(NOTHING);
    expect(quota, "no timer the stop has already cleared").not.toHaveBeenCalled();
    expect(fm.topicCommands.autoCreateTopics).not.toHaveBeenCalled();
    expect(fm.topicArchiver.startPoller).not.toHaveBeenCalled();
  });

  it("while General starts: no chat connection is opened after the stop, no other agent starts, no failure is announced", async () => {
    for (const fails of [false, true]) {
      const { fm, boot, releaseGeneral } = await heldBoot();
      const w = watch(fm), retry = vi.spyOn(fm, "scheduleStartupRetry"), start = vi.mocked(fm.lifecycle.start);
      if (fails) vi.spyOn(fm.daemons, "has").mockImplementationOnce(() => { throw Error("start ended by the stop"); });
      const stop = fm.stopAll(); releaseGeneral();
      await Promise.all([boot, stop]);
      expect(ended(fm, w)).toEqual(NOTHING);
      expect(fm.startSharedAdapter).not.toHaveBeenCalled();
      expect(start.mock.calls.map((c: unknown[]) => c[0])).toEqual(["general"]);
      expect(retry).not.toHaveBeenCalled();
    }
  });

  it("while the final message is delivered: no second one, no public link opened, no READY", async () => {
    const { fm, boot, release } = await heldBoot();
    const w = watch(fm), finishing = deferred(), told = deferred(), link = vi.spyOn(fm, "startPublicLinkAutoOpen"), outside = vi.spyOn(fm, "openOutsideLink");
    const { RestartProgress } = await import("../src/restart-progress.js");
    vi.spyOn(RestartProgress.prototype, "finish").mockImplementation(async () => { finishing.resolve(); await told.promise; return false; });
    vi.spyOn(fm, "outsideOn").mockReturnValue(true);
    release(); await finishing.promise; link.mockClear();
    const stop = fm.stopAll(); told.resolve();
    await Promise.all([boot, stop]);
    expect(ended(fm, w)).toEqual(NOTHING);
    expect(link).not.toHaveBeenCalled(); expect(outside).not.toHaveBeenCalled();
  });

  it("the progress message of an ended start is edited no more, even one still being posted", async () => {
    const { RestartProgress } = await import("../src/restart-progress.js");
    const log: any = { info() {}, warn() {}, debug() {}, error() {} };
    const posting = deferred(), edits: string[] = [];
    const adapter: any = { sendText: async () => { await posting.promise; return { messageId: "1" }; }, editMessage: async (_c: string, _m: string, text: string) => { edits.push(text); } };
    vi.useFakeTimers();
    try {
      const progress = new RestartProgress(10, Date.now(), log);
      const posted = progress.start({ adapter, chatId: "c" });
      for (let i = 0; i < 6; i++) progress.markReady();
      progress.abandon(); posting.resolve();
      expect(await posted).toBe(true);
      expect(vi.getTimerCount(), "no edit timer is left").toBe(0);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(edits).toEqual([]);
    } finally { vi.useRealTimers(); }
  });

  // Each wait ends the start itself: what comes right after it is not reached.
  for (const [what, hold, next] of [
    ["the chat connections open", (fm: any, wait: () => Promise<void>) => vi.mocked(fm.startSharedAdapter).mockImplementation(wait), (fm: any) => fm.startDiscordUsagePresence],
    ["topics are made", (fm: any, wait: () => Promise<void>) => vi.mocked(fm.topicCommands.autoCreateTopics).mockImplementation(wait), (fm: any) => fm.resolveTopicIcons],
    ["topic icons are read", (fm: any, wait: () => Promise<void>) => vi.mocked(fm.resolveTopicIcons).mockImplementation(wait), (fm: any) => fm.topicArchiver.startPoller],
  ] as const) it(`while ${what}: the same`, async () => {
    const { fm, boot, release } = await heldBoot();
    const w = watch(fm), waiting = deferred(), done = deferred();
    hold(fm, async () => { waiting.resolve(); await done.promise; });
    release(); await waiting.promise;
    // The agents are up too before the stop, so that this wait is the only one left.
    await vi.waitFor(() => expect(fm.daemons.has("worker")).toBe(true));
    const stop = fm.stopAll(); done.resolve();
    await Promise.all([boot, stop]);
    expect(ended(fm, w)).toEqual(NOTHING);
    expect(next(fm)).not.toHaveBeenCalled();
  });

  it("while the progress message is posted: the ready line is not written", async () => {
    const { fm, boot, release } = await heldBoot();
    const { RestartProgress } = await import("../src/restart-progress.js");
    const w = watch(fm), posting = deferred(), posted = deferred(), finish = vi.spyOn(RestartProgress.prototype, "finish");
    vi.spyOn(RestartProgress.prototype, "start").mockImplementation(async () => { posting.resolve(); await posted.promise; return true; });
    release(); await posting.promise;
    await vi.waitFor(() => expect(fm.topicArchiver.startPoller).toHaveBeenCalled());
    const stop = fm.stopAll(); posted.resolve();
    await Promise.all([boot, stop]);
    expect(ended(fm, w)).toEqual(NOTHING);
    expect(finish).not.toHaveBeenCalled();
  });

  it("while the chat connections open, with a progress message to post: none is posted, and no ClassicBot report", async () => {
    const { fm, boot, release } = await heldBoot();
    const { RestartProgress } = await import("../src/restart-progress.js");
    const w = watch(fm), opening = deferred(), opened = deferred(), report = vi.spyOn(fm, "reportClassicUnrecoverableIds");
    const start = vi.spyOn(RestartProgress.prototype, "start"), resume = vi.spyOn(RestartProgress.prototype, "resume");
    vi.mocked(fm.startSharedAdapter).mockImplementation(async () => { opening.resolve(); await opened.promise; });
    release(); await opening.promise;
    await vi.waitFor(() => expect(fm.daemons.has("worker")).toBe(true));
    const stop = fm.stopAll(); opened.resolve();
    await Promise.all([boot, stop]);
    expect(ended(fm, w)).toEqual(NOTHING);
    expect(start).not.toHaveBeenCalled(); expect(resume).not.toHaveBeenCalled(); expect(report).not.toHaveBeenCalled();
  });

  it("a chat start-up that failed meanwhile is no unhandled rejection: the ended start awaits it no more", async () => {
    const { fm, boot, releaseGeneral, workerEntered, releaseWorker } = await heldBoot();
    const w = watch(fm), unhandled: unknown[] = [], onUnhandled = (err: unknown) => { unhandled.push(err); };
    const others = process.listeners("unhandledRejection");
    process.removeAllListeners("unhandledRejection"); process.on("unhandledRejection", onUnhandled);
    try {
      vi.spyOn(fm, "reregisterClassicChannels").mockImplementation(() => { throw Error("rooms unreadable"); });
      releaseGeneral(); await workerEntered;
      const stop = fm.stopAll(); releaseWorker();
      await Promise.all([boot, stop]);
      await new Promise(done => setTimeout(done, 20));
    } finally {
      process.removeListener("unhandledRejection", onUnhandled);
      for (const listener of others) process.on("unhandledRejection", listener as (...args: any[]) => void);
    }
    expect(fm.reregisterClassicChannels).toHaveBeenCalled();
    expect(unhandled).toEqual([]);
    expect(ended(fm, w)).toEqual(NOTHING);
  });

  it("right as the ready line is being made: it is not written", async () => {
    const { fm, boot, release } = await heldBoot();
    const { RestartProgress } = await import("../src/restart-progress.js");
    const w = watch(fm), finish = vi.spyOn(RestartProgress.prototype, "finish"), abandon = vi.spyOn(RestartProgress.prototype, "abandon");
    const names = fm.configuredStartupInstanceNames.bind(fm);
    let stop: Promise<void> | undefined;
    vi.spyOn(fm, "configuredStartupInstanceNames").mockImplementation((...args: unknown[]) => {
      // The stop lands in the one yield between the names and the line (Prism's replay).
      if (vi.mocked(fm.topicArchiver.startPoller).mock.calls.length) queueMicrotask(() => { stop ??= fm.stopAll(); });
      return names(...args);
    });
    release(); await boot;
    expect(stop, "the stop did land there").toBeDefined(); await stop;
    expect(ended(fm, w)).toEqual(NOTHING);
    expect(finish).not.toHaveBeenCalled(); expect(abandon).toHaveBeenCalled();
  });

  // The last steps, for both ways a start ends: a stop, and a newer start that took over (it says ready itself, later).
  for (const how of ["a stop", "a newer start"] as const) for (const at of ["the ready line is made", "the final message is delivered", "the fallback line is delivered"] as const)
    it(`${how} as ${at}: nothing later is said, armed or opened for the old start`, async () => {
      const { fm, boot, release } = await heldBoot();
      const { RestartProgress } = await import("../src/restart-progress.js");
      const w = watch(fm), next = deferred(), link = vi.spyOn(fm, "startPublicLinkAutoOpen"), cleanup = vi.spyOn(fm, "armCleanupWatch").mockImplementation(() => {});
      vi.spyOn(fm, "updateCleanupAtCompletion").mockReturnValue({ watch: {} });
      let other: Promise<void> | undefined;
      const now = () => {
        if (other) return;
        link.mockClear();
        if (how === "a stop") { other = fm.stopAll(); return; }
        vi.spyOn(fm, "startAllWithinDeadline").mockImplementation(async () => { await next.promise; fm.startupComplete = true; });
        other = fm.startAll(fm.configPath);
      };
      const finish = vi.spyOn(RestartProgress.prototype, "finish").mockImplementation(async () => { if (at === "the final message is delivered") now(); return false; });
      vi.mocked(fm.sendFleetStartCompletionFallback).mockImplementation(async () => { if (at === "the fallback line is delivered") now(); return true; });
      const names = fm.configuredStartupInstanceNames.bind(fm);
      vi.spyOn(fm, "configuredStartupInstanceNames").mockImplementation((...args: unknown[]) => {
        if (at === "the ready line is made" && vi.mocked(fm.topicArchiver.startPoller).mock.calls.length) queueMicrotask(now);
        return names(...args);
      });
      release(); await boot;
      const reached = ["the ready line is made", "the final message is delivered", "the fallback line is delivered"].indexOf(at);
      expect(other, "it did land there").toBeDefined();
      expect([finish.mock.calls.length, cleanup.mock.calls.length, vi.mocked(fm.sendFleetStartCompletionFallback).mock.calls.length, link.mock.calls.length])
        .toEqual([reached >= 1 ? 1 : 0, reached === 2 ? 1 : 0, reached === 2 ? 1 : 0, 0]);
      expect([calls.notify.includes("READY=1"), w.finish.mock.calls.length, fm.startupComplete]).toEqual([false, 0, false]);
      next.resolve(); await other;
    });

  for (const how of ["a stop", "a newer start"] as const) it(`${how} ends the old start's progress message at once, while that start still waits`, async () => {
    const { fm, boot, releaseGeneral, workerEntered, releaseWorker } = await heldBoot();
    releaseGeneral(); await workerEntered;
    const { RestartProgress } = await import("../src/restart-progress.js");
    const edits: string[] = [], log: any = { info() {}, warn() {}, debug() {}, error() {} };
    const progress: any = new RestartProgress(10, Date.now(), log);
    await progress.start({ adapter: { sendText: async () => ({ messageId: "1" }), editMessage: async (_c: string, _m: string, text: string) => { edits.push(text); } }, chatId: "c" });
    expect(progress.updateTimer, "it would edit every 30 seconds").not.toBeNull();
    fm.startupProgress = progress;
    const next = deferred();
    if (how === "a newer start") vi.spyOn(fm, "startAllWithinDeadline").mockImplementation(async () => { await next.promise; });
    const other = how === "a stop" ? fm.stopAll() : fm.startAll(fm.configPath);
    expect(progress.updateTimer).toBeNull();
    for (let i = 0; i < 6; i++) progress.markReady();                  // agents that come up after it
    await new Promise(done => setTimeout(done, 20));
    expect(edits).toEqual([]);
    releaseWorker(); await boot; next.resolve(); await other;
  });

  it("a newer start: the agents still waiting in the old start's queue are not started by it (M-5273)", async () => {
    const { fm, boot, releaseGeneral } = await heldBoot(false, false, true);
    const go = deferred(), next = deferred(), queued: unknown[] = [];
    vi.mocked(fm.lifecycle.start).mockImplementation(async (...args: unknown[]) => { queued.push(args[0]); await go.promise; });
    releaseGeneral();
    await vi.waitFor(() => expect(queued).toHaveLength(2));            // two at a time; 40 more are waiting
    vi.spyOn(fm, "startAllWithinDeadline").mockImplementation(async () => { await next.promise; });
    const other = fm.startAll(fm.configPath);
    go.resolve(); await boot;
    expect(queued).toHaveLength(2);
    next.resolve(); await other;
  });

  for (const how of ["a stop", "a newer start"] as const) it(`${how} at the end of a web-only fleet's start: its link from outside is not opened`, async () => {
    const { fm, boot, release } = await heldBoot();
    const w = watch(fm), next = deferred(), outside = vi.spyOn(fm, "openOutsideLink").mockImplementation(() => {});
    vi.spyOn(fm, "outsideOn").mockReturnValue(true);
    delete fm.fleetConfig.channel; delete fm.fleetConfig.channels;    // no chat connection: the other way to the end
    let other: Promise<void> | undefined;
    const done = vi.spyOn(fm, "announceWebRestartDone").mockImplementation(async () => {
      if (how === "a newer start") vi.spyOn(fm, "startAllWithinDeadline").mockImplementation(async () => { await next.promise; });
      other = how === "a stop" ? fm.stopAll() : fm.startAll(fm.configPath);
      return false;
    });
    release(); await boot;
    expect(done).toHaveBeenCalledOnce();
    expect(outside).not.toHaveBeenCalled();
    expect([calls.notify.includes("READY=1"), w.finish.mock.calls.length, fm.startupComplete]).toEqual([false, 0, false]);
    next.resolve(); await other;
  });

  /** A chat that refuses until it recovers, or holds its calls, or isn't connected; every write that got through. */
  const chat = () => {
    const c = { up: false, connected: true, asked: () => {}, held: null as null | { fail: (err: Error) => void }, hold: false, written: [] as string[], adapter: null as any };
    const write = async (text: string) => {
      if (c.hold) { c.hold = false; await new Promise((_done, fail) => { c.held = { fail }; }); }
      if (!c.up) throw Error("fetch failed");
      c.written.push(text); return { messageId: "9" };
    };
    c.adapter = { type: "telegram", getHealthSnapshot: () => { c.asked(); return { isReady: c.connected }; }, sendText: async (_c: string, text: string) => write(text),
      editMessage: async (_c: string, _m: string, text: string) => { await write(text); } };
    return c;
  };
  const SUMMARY = { running: 10, total: 10, version: "9.9", pausedNames: [] };
  const quiet: any = { info() {}, warn() {}, debug() {}, error() {} };
  const throttled = () => Object.assign(Error("Too Many Requests"), { error_code: 429, parameters: { retry_after: 60 } });

  // The final line, at each point where it isn't written yet: `before` leads there, `after` is what the chat does next.
  for (const [when, before, after] of [
    ["owed to the background retry (Fable's replay)", { ms: 60_000 }, () => {}],
    ["waiting for the chat to connect", { connected: false, ms: 5_000 }, () => {}],
    ["with the provider, which then throttles it", { hold: true, ms: 1_000 }, (c: ReturnType<typeof chat>) => c.held!.fail(throttled())],
    ["with the provider, which refuses it only after the deadline", { hold: true, ms: 1_000 }, (c: ReturnType<typeof chat>) => { setTimeout(() => c.held!.fail(Error("refused late")), 40_000); }],
  ] as const) it(`a final line ${when} is dropped with its start: the chat recovers, and no ready line comes`, async () => {
    const { RestartProgress } = await import("../src/restart-progress.js");
    for (const end of [true, false]) {
      vi.useFakeTimers();
      try {
        const c = chat(); c.up = true;
        const progress = new RestartProgress(10, Date.now(), quiet);
        await progress.start({ adapter: c.adapter, chatId: "c" });
        c.written.length = 0; c.up = false;
        if ("connected" in before) c.connected = before.connected;
        if ("hold" in before) c.hold = before.hold;
        const finishing = progress.finish(SUMMARY as any);
        await vi.advanceTimersByTimeAsync(before.ms);
        if (end) progress.abandon();
        c.up = true; c.connected = true; after(c);
        await vi.advanceTimersByTimeAsync(45_000);
        if (end) expect([progress.terminalDeferred, vi.getTimerCount()], "nothing is left to retry").toEqual([false, 0]);
        await vi.advanceTimersByTimeAsync(31 * 60_000);
        expect(await finishing).toBe(true);
        expect([progress.terminalDeferred, c.written.length], end ? "ended" : "the control: it does come").toEqual([false, end ? 0 : 1]);
      } finally { vi.useRealTimers(); }
    }
  });

  it("a final line stops waiting for the chat within a second of its start's end", async () => {
    const { RestartProgress } = await import("../src/restart-progress.js");
    vi.useFakeTimers();
    try {
      const c = chat(); c.connected = false;
      const progress = new RestartProgress(0, Date.now(), quiet), done = vi.fn();
      void progress.postCompletion({ adapter: c.adapter, chatId: "c" }, "READY").then(done);
      await vi.advanceTimersByTimeAsync(5_000);
      progress.abandon();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(done).toHaveBeenCalledWith(true);
    } finally { vi.useRealTimers(); }
  });

  // The last moment: the chat was found ready, and the call is made one step later (Prism's replays).
  for (const what of ["edit", "post", "retry's edit", "retry's post"] as const) it(`the final ${what} is not sent when its start ends right before the call`, async () => {
    const { RestartProgress } = await import("../src/restart-progress.js");
    for (const end of [true, false]) {
      vi.useFakeTimers();
      try {
        const c = chat(), retry = what.startsWith("retry"); c.up = true;
        const progress: any = new RestartProgress(10, Date.now(), quiet), target = { adapter: c.adapter, chatId: "c" };
        if (what.endsWith("edit")) await progress.start(target);
        c.written.length = 0; c.up = !retry;
        const finishing = what.endsWith("edit") ? progress.finish(SUMMARY) : progress.postCompletion(target, "READY");
        if (retry) {
          await vi.advanceTimersByTimeAsync(1_000);
          expect(progress.terminalDeferred).toBe(true);
          c.up = true;
          if (end) c.asked = () => progress.abandon();                 // the retry has just asked whether the chat is ready
          await vi.advanceTimersByTimeAsync(20_000);
        } else {
          if (what === "post") await Promise.resolve();                // past the first readiness check, to the one before the post
          if (end) progress.abandon();
        }
        await vi.advanceTimersByTimeAsync(31 * 60_000);
        expect(await finishing).toBe(true);
        expect([c.written.length, progress.landedText !== null, progress.terminalDeferred], end ? "ended" : "the control").toEqual([end ? 0 : 1, !end, false]);
      } finally { vi.useRealTimers(); }
    }
  });

  for (const how of ["a stop", "a newer start"] as const) it(`${how} drops what the last start still owes: its message, its own ready post, and the cleanup watch`, async () => {
    const { fm, boot, release } = await heldBoot(); release(); await boot;
    vi.mocked(fm.sendFleetStartCompletionFallback).mockRestore();
    const c = chat(), next = deferred();
    vi.spyOn(fm, "getPrimaryAdapterId").mockReturnValue("telegram"); vi.spyOn(fm, "readyProgressAdapter").mockImplementation(() => c.adapter);
    expect(await fm.sendFleetStartCompletionFallback("c", "Fleet ready")).toBe(true);
    const { RestartProgress } = await import("../src/restart-progress.js");
    const message = fm.startupProgress = new RestartProgress(10, Date.now(), quiet), post = fm.startupReadyPost;
    expect(await message.postCompletion({ adapter: c.adapter, chatId: "c" }, "Update complete")).toBe(true);
    expect([message.terminalDeferred, post.terminalDeferred]).toEqual([true, true]);
    fm.updateCleanupWatch = { receipt: {}, summary: SUMMARY }; fm.updateProgressTimer = setInterval(() => {}, 60_000);
    if (how === "a newer start") vi.spyOn(fm, "startAllWithinDeadline").mockImplementation(async () => { await next.promise; });
    const other = how === "a stop" ? fm.stopAll() : fm.startAll(fm.configPath);
    expect([message.terminalDeferred, post.terminalDeferred, fm.updateProgressTimer]).toEqual([false, false, null]);
    if (how === "a newer start") expect(fm.updateCleanupWatch).toBeNull();
    next.resolve(); await other;
  });

  it("an update's ready line is not posted during a stop", async () => {
    const { fm, boot, release } = await heldBoot(); release(); await boot;
    vi.mocked(fm.sendFleetStartCompletionFallback).mockClear();
    const fleet = fm.fleetConfig;
    await fm.announceUpdateCommitted(fleet, true);
    expect(fm.sendFleetStartCompletionFallback).toHaveBeenCalledOnce();
    const stop = fm.stopAll(); await fm.announceUpdateCommitted(fleet, true); await stop;
    expect(fm.sendFleetStartCompletionFallback).toHaveBeenCalledOnce();
  });

  it("a web-started restart's done notice is not recorded for an ended start", async () => {
    const { fm, boot, release } = await heldBoot(); release(); await boot;
    const notice = vi.spyOn(fm, "recordWebNotice").mockReturnValue(true);
    const pending = { progress: { operation: "full-restart", target: { surface: "web" } } };
    expect(await fm.announceWebRestartDone(pending, () => true)).toBe(false);
    expect(notice).not.toHaveBeenCalled();
    expect(await fm.announceWebRestartDone(pending, () => false)).toBe(true);
  });

  it("while the panes answer that they are ready: nothing is published, and no READY", async () => {
    const { fm, boot, release } = await heldBoot();
    const w = watch(fm), preparing = deferred(), prepared = deferred(), publish = vi.fn();
    vi.spyOn(fm, "restoreDurablePrompts").mockImplementation(async () => {
      fm.requestContextModes = { current: () => true, publish }; fm.requestContextBoot = { publication: { heldUnpublished: () => true } };
    });
    vi.spyOn(fm, "prepareRequestContextFutureOwners").mockResolvedValue(undefined);
    const prove = vi.fn(() => ({ current: () => true }));
    vi.spyOn(fm, "captureRequestContextRuntimeSet").mockReturnValue({ prepare: async () => { preparing.resolve(); await prepared.promise; }, prove });
    release(); await preparing.promise;
    fm.requestContextBoot = undefined;
    const stop = fm.stopAll(); fm.requestContextModes = { current: () => true, publish }; prepared.resolve();
    await boot; fm.requestContextModes = undefined; await stop;
    const after = ended(fm, w);
    expect([after.ready, after.finished, after.complete]).toEqual([false, 0, false]);
    expect(prove).not.toHaveBeenCalled(); expect(publish).not.toHaveBeenCalled();
  });

  it("while the ended buttons are restored: no update check is armed and no restart signal is taken", async () => {
    const { fm, boot, release } = await heldBoot();
    const w = watch(fm), restoring = deferred(), restored = deferred();
    vi.spyOn(fm, "restoreDurablePrompts").mockImplementation(async () => { restoring.resolve(); await restored.promise; });
    release(); await restoring.promise;
    const signals = () => ["SIGUSR1", "SIGUSR2"].map(s => process.listenerCount(s as NodeJS.Signals)), before = signals();
    const stop = fm.stopAll(); restored.resolve();
    await Promise.all([boot, stop]);
    expect(ended(fm, w)).toEqual({ ...NOTHING, said: 1 });   // the ready line was said before the stop
    expect(signals()).toEqual(before);
  });
});
