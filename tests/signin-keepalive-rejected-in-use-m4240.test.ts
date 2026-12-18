/**
 * Codex keeps the login even when idle. Only Claude has a read-only early check.
 * Real FleetManager methods; inert: scratch AGEND_HOME, no daemon process, no CLI.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("../src/logger.js", async original => {
  const silent: Record<string, unknown> = new Proxy({}, { get: (_t, key) => (key === "child" ? () => silent : key === "level" ? "silent" : () => {}) });
  return { ...await original<typeof import("../src/logger.js")>(), createLogger: () => silent };
});
vi.mock("../src/daemon.js", async importOriginal => {
  const mod = await importOriginal<typeof import("../src/daemon.js")>();
  class LaunchlessDaemon extends mod.Daemon { override async start(): Promise<void> {} override async abortStartup(): Promise<void> {} }
  return { ...mod, Daemon: LaunchlessDaemon };
});
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const home = mkdtempSync(join(tmpdir(), "agend-ka-m4240-home-"));
process.env.AGEND_HOME = home;
const { FleetManager } = await import("../src/fleet-manager.js");
const { getUsageSnapshot, setUsageFetcherForTests, setUsageLastGoodFileForTests, usageProviderIdForBackend } = await import("../src/usage/usage-api.js");
const { SignInKeepAlive } = await import("../src/signin-keepalive.js");

let dir: string, fm: any;
const CODEX = usageProviderIdForBackend("codex")!, CLAUDE = usageProviderIdForBackend("claude-code")!;
const yaml = [
  "health_port: 0",
  "instances:",
  "  gpt:\n    working_directory: W\n    backend: codex",
  "  gptnew:\n    working_directory: W\n    backend: codex\n    backend_options:\n      codex:\n        credential_profile: new",
  "  cc:\n    working_directory: W\n    backend: claude-code\n    backend_options:\n      claude-code:\n        credential_profile: spare",
].join("\n") + "\n";

type Row = { id: string; status: "ok" | "error"; error?: string; errorI18n?: { key: string }; stale?: boolean; staleCause?: string };
const rejected = (id: string, key = "usage.error.codex_profile_token_rejected"): Row => ({ id, status: "error", error: "Token rejected.", errorI18n: { key } });
async function usage(...rows: Row[]) {
  setUsageFetcherForTests(async () => ({ fetchedAt: new Date().toISOString(), providers: rows.map(r => ({ name: r.id, metrics: [], ...r })) as never }));
  await getUsageSnapshot(true);
}
let codexVersion: string | null = "codex-cli 0.169.0";
const states = new Map<string, string>();
const running = (name: string, state = "idle") => { fm.daemons.set(name, { getConfigSnapshot: () => fm.fleetConfig.instances[name] }); states.set(name, state); };
const acquire = (backend: string, profile: string | null) => fm.acquireKeepAliveRun(backend, profile);
const admitted = (backend: string, profile: string | null) => { const h = acquire(backend, profile); if (typeof h === "object") { h.release(); return true; } return h; };

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "agend-ka-m4240-"));
  mkdirSync(join(dir, "w"));
  for (const [cli, p] of [["codex", "new"], ["claude-code", "spare"]]) mkdirSync(join(dir, "credential-profiles", cli!, p!), { recursive: true });
  await setUsageLastGoodFileForTests(join(dir, "usage-last-good.json"));
  fm = new FleetManager(dir);
  const q = () => {}; fm.logger = { info: q, warn: q, error: q, debug: q, trace: q, fatal: q, child: () => fm.logger };
  writeFileSync(join(dir, "fleet.yaml"), yaml.replaceAll("W", join(dir, "w")));
  fm.loadConfig(join(dir, "fleet.yaml"));
  fm.backendAvailabilityRows = () => [{ backend: "codex", version: codexVersion }, { backend: "claude-code", version: "2.1.400" }];
  fm.getInstanceExecutionState = (name: string) => states.get(name) ?? null;
});
afterEach(async () => {
  rmSync(join(dir, "classicBot.yaml"), { force: true });
  fm.credentialLeases.clear(); fm.daemons?.clear?.(); states.clear(); codexVersion = "codex-cli 0.169.0";
  (fm.loginWindow as any).owner = null;
  setUsageFetcherForTests(null);
});
afterAll(async () => { await setUsageLastGoodFileForTests(null); rmSync(dir, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); });

describe("Codex keeps its own sign-in throughout its lifetime", () => {
  it("an idle agent with a rejected reading still holds the default", async () => {
    running("gpt");
    await usage(rejected(CODEX, "usage.error.token_rejected"));
    expect(acquire("codex", null)).toBe("in_use");
  });
  it("a named agent holds its login even on expiry", async () => {
    running("gptnew");
    for (const row of [rejected(`${CODEX}:new`), rejected(`${CODEX}:new`, "usage.error.codex_profile_token_expired"),
      { id: `${CODEX}:new`, status: "ok" as const, stale: true, staleCause: "expired" }]) {
      await usage(row);
      expect(admitted("codex", "new"), JSON.stringify(row)).toBe("in_use");
    }
    await usage(rejected(CODEX));                                          // the default's row, not this sign-in's
    expect(admitted("codex", "new")).toBe("in_use");
  });
  it("a row that reads OK, or numbers kept for another cause: in_use", async () => {
    running("gpt");
    for (const row of [{ id: CODEX, status: "ok" as const }, { id: CODEX, status: "ok" as const, stale: true, staleCause: "transient" },
      { id: CODEX, status: "error" as const, error: "Could not reach chatgpt.com." }]) {
      await usage(row);
      expect(admitted("codex", null), JSON.stringify(row)).toBe("in_use");
    }
  });
  it("an agent that is not idle — working, a work lease, a delivery on its way, its queue busy — keeps it in_use", async () => {
    await usage(rejected(CODEX, "usage.error.token_rejected"));
    running("gpt", "working");
    expect(admitted("codex", null)).toBe("in_use");
    states.set("gpt", "idle");
    const lease = vi.spyOn(fm.lifecycle, "hasWorkLease").mockReturnValue(true);
    expect(admitted("codex", null)).toBe("in_use");
    lease.mockRestore();
    const outbox = fm.deliveryOutbox;
    fm.deliveryOutbox = { countForTarget: () => 1 };
    expect(admitted("codex", null)).toBe("in_use");
    fm.deliveryOutbox = outbox;
    fm.queueWorkers.set("gpt", { busy: true });
    expect(admitted("codex", null)).toBe("in_use");
    fm.queueWorkers.delete("gpt");
    expect(admitted("codex", null), "the control: idle again").toBe("in_use");
  });
  it("keeps the same admission rule across Codex versions", async () => {
    running("gpt");
    await usage(rejected(CODEX, "usage.error.token_rejected"));
    for (const v of ["0.100.0", "0.168.0", "0.169.0", "0.178.0", null, "not a version"]) { codexVersion = v; expect(admitted("codex", null), String(v)).toBe("in_use"); }
    codexVersion = "codex-cli 0.170.1";
    expect(admitted("codex", null)).toBe("in_use");
  });
  it("anything but idle running agents: a start under way, a ClassicBot room, an agent naming no account on a named sign-in", async () => {
    await usage(rejected(CODEX, "usage.error.token_rejected"), rejected(`${CODEX}:new`));
    const lease = await fm.admitCredentialUse("gpt", fm.fleetConfig.instances.gpt, "codex", () => {});   // starting, not published
    expect(admitted("codex", null)).toBe("in_use");
    lease.release();
    running("gpt");
    writeFileSync(join(dir, "classicBot.yaml"), "channels:\n  room1:\n    channelId: '1'\n    adapterId: telegram\n    instanceName: r\n    backend: codex\n");
    expect(admitted("codex", null)).toBe("in_use");
    rmSync(join(dir, "classicBot.yaml"));
    expect(admitted("codex", null), "the control").toBe("in_use");
    // An unleased running agent whose setting names no account may be on any: it holds a named sign-in.
    running("gptnew");
    expect(admitted("codex", "new")).toBe("in_use");
  });
  it("never Claude Code: an idle agent on a rejected Claude sign-in stays in_use", async () => {
    running("cc");
    await usage(rejected(`${CLAUDE}:spare`, "usage.error.token_rejected"));
    expect(admitted("claude-code", "spare")).toBe("in_use");
  });
});

describe("early read-only check", () => {
  it("checks only the refused Claude row, never Codex", async () => {
    fm.startSignInKeepAlive = (FleetManager.prototype as any).startSignInKeepAlive;
    const ka = fm.keepAliveService();
    const entries = [
      { backend: "codex", profile: null, enabled: true, record: { outcome: "in_use" } },
      { backend: "codex", profile: "new", enabled: true, record: { outcome: "refreshed" } },
      { backend: "codex", profile: "other", enabled: false, record: { outcome: "in_use" } },
      { backend: "claude-code", profile: "spare", enabled: true, record: { outcome: "in_use" } },
    ];
    vi.spyOn(ka, "list").mockReturnValue(entries);
    vi.spyOn(ka, "start").mockImplementation(() => {});
    const tick = vi.spyOn(ka, "tick").mockResolvedValue(undefined);
    fm.startSignInKeepAlive();
    await usage(rejected(CODEX, "usage.error.token_rejected"), rejected(`${CODEX}:new`), rejected(`${CODEX}:other`), rejected(`${CLAUDE}:spare`, "usage.error.token_rejected"));
    // Only Claude receives the read-only check.
    expect(tick.mock.calls).toEqual([[{ only: { backend: "claude-code", profile: "spare" } }]]);
    tick.mockClear();
    await usage({ id: CODEX, status: "ok" });
    expect(tick).not.toHaveBeenCalled();
    fm.stopKeepAliveUsageObserver?.(); fm.stopKeepAliveUsageObserver = null;
  });
});

describe("ordinary renewal", () => {
  it("a rejected reading cannot force a login that is not due", async () => {
    const DAY = 86_400_000, now = Date.now();
    const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const outcome = async (hold: Record<string, unknown>) => {
      const data = mkdtempSync(join(tmpdir(), "agend-ka-m4240-run-")), h = join(data, "credential-profiles", "codex", "work");
      mkdirSync(h, { recursive: true });
      writeFileSync(join(h, "auth.json"), JSON.stringify({ auth_mode: "chatgpt", last_refresh: new Date(now - DAY).toISOString(),
        tokens: { access_token: `${b64({ alg: "none" })}.${b64({ exp: Math.floor((now + 5 * DAY) / 1000) })}.sig`, refresh_token: "r".repeat(32) } }));
      const codexRefresh = vi.fn(async () => ({ answered: true, accountNull: true }));   // the server refused: sign in again
      const ka = new SignInKeepAlive({ dataDir: data, now: () => now, log: () => {}, homeOf: () => h, acquire: () => ({ release() {}, ...hold }) as never, changed: () => {},
        runners: { codexRefresh, claudeStatus: vi.fn(), claudeFallback: vi.fn(), antigravityModels: vi.fn() } as never });
      ka.set("codex", "work", true);
      await ka.tick({ force: true });
      rmSync(data, { recursive: true, force: true });
      return [ka.list()[0]!.record?.outcome, codexRefresh.mock.calls.length];
    };
    expect(await outcome({})).toEqual(["not_needed", 0]);
    expect(await outcome({ rejected: true })).toEqual(["not_needed", 0]);
  });
});

describe("M-4295: a final `uncertain` delivery is not one on its way", () => {
  // The outbox as countForTarget reads it: rows for this agent, counted when their state is in the list asked for.
  const outboxWith = (...rowStates: string[]) => ({ countForTarget: (_name: string, asked: readonly string[]) => rowStates.filter(s => asked.includes(s)).length });
  const ON_ITS_WAY = ["queued", "retry_wait", "delivering", "submission_started", "reconciliation_pending"];

  it("the account switch's idle check reads the same way", () => {
    const outbox = fm.deliveryOutbox;
    try {
      running("gpt");
      const idle = (fm.agentRuntimeChanges() as any).host.idle as (name: string) => boolean;
      fm.deliveryOutbox = outboxWith("uncertain", "uncertain");
      expect(idle("gpt")).toBe(true);
      for (const state of ON_ITS_WAY) {
        fm.deliveryOutbox = outboxWith("uncertain", state);
        expect(idle("gpt"), state).toBe(false);
      }
      fm.deliveryOutbox = outboxWith();
      states.set("gpt", "working");
      expect(idle("gpt"), "the control: a working agent is not idle").toBe(false);
    } finally { fm.deliveryOutbox = outbox; }
  });

});

describe("M-4296: the facts keep-alive's read-only look takes about an in-use Claude sign-in", () => {
  const look = () => fm.keepAliveInUseLook("claude-code", "spare");
  it("every agent idle: when the last went idle; one busy: null; a Codex sign-in: no look at all", () => {
    running("cc");
    fm.instanceStateCache.set("cc", { stateChangedAt: 1_000, receivedAt: 1_000 });
    expect(look()).toEqual({ users: ["cc"], idleSince: 1_000, signInLost: false, usageRejected: false });
    states.set("cc", "working");
    expect(look().idleSince).toBeNull();
    expect(fm.keepAliveInUseLook("codex", null)).toBeNull();
    fm.instanceStateCache.delete("cc");
  });
  it("an idle agent with no known time it went idle: not looked at", () => {
    running("cc");
    expect(look().idleSince).toBeNull();
  });
  it("its CLI recorded the sign-in ended (M-4293), and a refused usage read, are passed on", async () => {
    running("cc");
    fm.daemons.get("cc").claudeSignInLostIssue = () => ({ since: 1 });
    await usage(rejected(`${CLAUDE}:spare`, "usage.error.token_rejected"));
    expect(look()).toMatchObject({ signInLost: true, usageRejected: true });
    await usage({ id: `${CLAUDE}:spare`, status: "error", error: "expired", errorI18n: { key: "usage.error.token_expired" } });
    expect(look().usageRejected).toBe(false);                 // a lapsed access token is normal for an idle login
  });
  it("Needs you: the agent's own item gives way to keep-alive's one for the same sign-in", () => {
    fm.credentialLeases.set("cc", { key: fm.credentialKey("claude-code", "spare"), starting: false });
    const entries = [{ backend: "claude-code", profile: "spare", enabled: true, record: { outcome: "needs_sign_in", attentionSince: 5 } }];
    const prev = fm.signInKeepAlive;
    fm.signInKeepAlive = { list: () => entries };
    try {
      expect(fm.keepAliveAsksSignIn("cc")).toBe(true);
      entries[0]!.record.attentionSince = undefined as never;
      expect(fm.keepAliveAsksSignIn("cc")).toBe(false);
      entries[0]!.record = { outcome: "in_use" } as never;
      expect(fm.keepAliveAsksSignIn("cc")).toBe(false);
    } finally { fm.signInKeepAlive = prev; }
  });
});
