/**
 * M-4314: four agents paused for sign-in on one Claude profile were moved to another (connected) login by General. They
 * kept "Paused: AI account not connected" — nothing wakes a sign-in pause — and their Needs you item opened Connect for
 * the login they had moved to, not the one it was raised for. A sign-in pause now records its login; once the agent uses
 * another, the pause becomes an ordinary one (its item clears, the next message wakes it). The Connect dialog names the
 * account unmistakably and says when it is already connected.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PAUSED_LOGIN_FILE, clearPausedMarker, readPausedAt, readPausedLogin, readPauseReason, writePausedLogin, writePausedMarker,
} from "../src/pause-marker.js";
import { FleetManager } from "../src/fleet-manager.js";
import { outboundHandlers, type OutboundContext } from "../src/outbound-handlers.js";
import { fire } from "./helpers/mini-dom.js";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "agend-4314-")); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

describe("the pause marker records the login a sign-in pause is for", () => {
  it("written beside the marker; kept when a sign-in pause is rewritten; dropped by any other reason and by clearing", () => {
    const dir = tmp();
    writePausedMarker(dir, 1000, "auth");
    writePausedLogin(dir, { backend: "claude-code", profile: "teamlogin" });
    expect(readPausedLogin(dir)).toEqual({ backend: "claude-code", profile: "teamlogin" });
    writePausedMarker(dir, 1000, "auth");   // a restore after a failed start
    expect(readPausedLogin(dir)).toEqual({ backend: "claude-code", profile: "teamlogin" });
    writePausedMarker(dir, 1000, "idle");
    expect(readPausedLogin(dir)).toBeNull();
    writePausedMarker(dir, 1000, "stale_auth");
    writePausedLogin(dir, { backend: "codex", profile: null });
    expect(readPausedLogin(dir)).toEqual({ backend: "codex", profile: null });
    clearPausedMarker(dir);
    expect(existsSync(join(dir, PAUSED_LOGIN_FILE))).toBe(false);
  });
  it("a damaged record reads as none", () => {
    const dir = tmp();
    for (const bad of ["", "{", "{\"backend\":1}", "{\"backend\":\"claude-code\",\"profile\":7}", "null"]) {
      writeFileSync(join(dir, PAUSED_LOGIN_FILE), bad);
      expect(readPausedLogin(dir), bad).toBeNull();
    }
  });
});

describe("liftSignInPauseAfterLoginChange", () => {
  function manager(opts: { paused?: boolean; reason?: "auth" | "stale_auth" | "idle" | "quota"; was?: { backend: string; profile: string | null } | null; now: { backend: string; profile: string | null } }) {
    const dir = tmp();
    if (opts.paused !== false) writePausedMarker(dir, 4242, opts.reason ?? "auth");
    if (opts.was) writePausedLogin(dir, opts.was);
    const attention = vi.fn(), kick = vi.fn(), events: unknown[][] = [];
    const self: any = {
      lifecycle: { isPaused: () => opts.paused !== false },
      getInstanceDir: () => dir,
      backendNameForInstance: () => opts.now.backend,
      credentialProfileOf: () => opts.now.profile,
      logger: { info: vi.fn(), warn: vi.fn() },
      eventLog: { insert: (...a: unknown[]) => events.push(a) },
      onAttentionChanged: attention,
      wakeCoordinator: { kick },
    };
    const lift = (force?: boolean) => (FleetManager.prototype as any).liftSignInPauseAfterLoginChange.call(self, "w", force ? { force } : {});
    return { dir, lift, attention, kick, events, self };
  }

  it("moved to another login: the sign-in pause becomes an ordinary one, its time kept, its record gone, Needs you and the waker told", () => {
    const m = manager({ was: { backend: "claude-code", profile: "teamlogin" }, now: { backend: "claude-code", profile: null } });
    expect(m.lift()).toBe(true);
    expect(readPauseReason(m.dir)).toBe("idle");
    expect(readPausedAt(m.dir)).toBe(4242);
    expect(readPausedLogin(m.dir)).toBeNull();
    expect(m.attention).toHaveBeenCalledWith("w");
    expect(m.kick).toHaveBeenCalled();
    expect(m.events).toEqual([["w", "instance_pause_lifted", { reason: "auth", from_backend: "claude-code", from_profile: "teamlogin", to_backend: "claude-code", to_profile: null }]]);
    expect(m.lift()).toBe(false);   // once
  });
  it("another backend counts as another login; codex's stale_auth too", () => {
    const m = manager({ reason: "stale_auth", was: { backend: "codex", profile: null }, now: { backend: "claude-code", profile: null } });
    expect(m.lift()).toBe(true);
    expect(readPauseReason(m.dir)).toBe("idle");
  });
  it("still on the login it was paused for: it stays a sign-in pause", () => {
    for (const login of [{ backend: "claude-code", profile: "teamlogin" }, { backend: "claude-code", profile: null }]) {
      const m = manager({ was: login, now: login });
      expect(m.lift()).toBe(false);
      expect(readPauseReason(m.dir)).toBe("auth");
      expect(m.attention).not.toHaveBeenCalled();
    }
  });
  it("no record (paused before this version): only a caller that just changed the login lifts it", () => {
    const m = manager({ was: null, now: { backend: "claude-code", profile: null } });
    expect(m.lift()).toBe(false);
    expect(readPauseReason(m.dir)).toBe("auth");
    expect(m.lift(true)).toBe(true);
    expect(readPauseReason(m.dir)).toBe("idle");
    expect(m.events[0]).toEqual(["w", "instance_pause_lifted", { reason: "auth", to_backend: "claude-code", to_profile: null }]);
  });
  it("other pauses and running agents are left alone, even when forced", () => {
    for (const reason of ["idle", "quota"] as const) {
      const m = manager({ reason, was: null, now: { backend: "claude-code", profile: null } });
      expect(m.lift(true)).toBe(false);
      expect(readPauseReason(m.dir)).toBe(reason);
    }
    const running = manager({ paused: false, was: null, now: { backend: "claude-code", profile: null } });
    expect(running.lift(true)).toBe(false);
  });
  it("M-5487: the same login, signed in again: lifted when the caller says so, and only a sign-in pause", () => {
    const login = { backend: "claude-code", profile: null }, m = manager({ was: login, now: login }), again = () => (FleetManager.prototype as any).liftSignInPauseAfterLoginChange.call(m.self, "w", { signedInAgain: true });
    expect(m.lift(true)).toBe(false); expect(again()).toBe(true); expect(again()).toBe(false);   // now an ordinary pause
  });
  it("never throws: a failure is logged and nothing is lifted", () => {
    const m = manager({ was: { backend: "claude-code", profile: "teamlogin" }, now: { backend: "claude-code", profile: null } });
    m.self.getInstanceDir = () => { throw new Error("boom"); };
    expect(m.lift()).toBe(false);
    expect(m.self.logger.warn).toHaveBeenCalled();
  });
});

describe("the Needs you list and the waker check a sign-in pause against the agent's login", () => {
  const source = readFileSync(join(process.cwd(), "src/fleet-manager.ts"), "utf8");
  it("both read the pause reason only after the lift", () => {
    expect(source).toMatch(/this\.liftSignInPauseAfterLoginChange\(name\);\n\s*const reason = readPauseReason\(dir\);[\s\S]{0,128}cached = \{ reason,/);
    expect(source).toMatch(/pauseReason: target => \{ this\.liftSignInPauseAfterLoginChange\(target\); return readPauseReason\(/);
  });
  it("a paused agent lists no 'sign-in lost' item: that record is its quit CLI's, on the login it had (container acceptance: it showed after the lift)", () => {
    expect(source).toMatch(/const signInLost = pauseReason \? null : daemon\?\.claudeSignInLostIssue\?\.\(\) \?\? null;/);
  });
  it("the lifecycle records the launch login on a sign-in pause, and every clear-and-restore keeps it", () => {
    const lifecycle = readFileSync(join(process.cwd(), "src/instance-lifecycle.ts"), "utf8");
    expect(lifecycle).toMatch(/daemon\.on\("auto_paused"[\s\S]{0,400}isSignInPause\(data\.reason\)[\s\S]{0,120}writePausedLogin\(this\.ctx\.getInstanceDir\(name\), \{\s*\.\.\.launchBinding,\s*\.\.\.\(data\.reason === "stale_auth" && daemon\.staleAuthIssue\?\.\(\)\?\.reconnect/);
    expect(lifecycle.match(/if \(pausedLogin && isSignInPause\(reason\)\) writePausedLogin\(instanceDir, pausedLogin\);/g)).toHaveLength(2);
    expect(source).toMatch(/if \(pausedLogin && isSignInPause\(reason\)\) writePausedLogin\(instanceDir, pausedLogin\);/);
  });
});

describe("update_instance_config on a sign-in-paused agent", () => {
  let dir: string;
  beforeEach(() => { dir = tmp(); });
  function context(status: "paused" | "stopped") {
    const instance: Record<string, unknown> = { working_directory: "/tmp/w", backend: "claude-code", backend_options: { "claude-code": { credential_profile: "teamlogin" } } };
    const lift = vi.fn(() => true);
    const restartSingleInstance = vi.fn(async () => {});
    const ctx = {
      dataDir: dir,
      fleetConfig: { defaults: {}, instances: { worker: instance } },
      classicChannels: { getAll: () => [] },
      saveFleetConfig: vi.fn(),
      restartSingleInstance,
      liftSignInPauseAfterLoginChange: lift,
      lifecycle: { daemons: new Map(), isPaused: () => status === "paused" },
      instanceIpcClients: new Map(),
      getInstanceStatus: () => status,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    } as unknown as OutboundContext;
    return { ctx, instance, lift, restartSingleInstance };
  }
  async function call(ctx: OutboundContext, args: unknown): Promise<Record<string, unknown>> {
    let result: unknown = null, error: string | undefined;
    await outboundHandlers.get("update_instance_config")!(ctx, args as never, (r, e) => { result = r; error = e; }, {} as never);
    await new Promise(r => setTimeout(r, 20));
    if (error) throw new Error(error);
    return result as Record<string, unknown>;
  }
  const toDefault = { name: "worker", config: { backend_options: { "claude-code": { credential_profile: null } } } };

  it("moving it to the default login lifts the sign-in pause at once and says so; it is not started", async () => {
    const { ctx, instance, lift, restartSingleInstance } = context("paused");
    const result = await call(ctx, toDefault);
    expect((instance.backend_options as any)?.["claude-code"]?.credential_profile).toBeUndefined();
    expect(lift).toHaveBeenCalledWith("worker", { force: true });
    expect(restartSingleInstance).not.toHaveBeenCalled();
    expect(result).toMatchObject({ success: true, restarted: false, sign_in_pause_lifted: true });
    expect(String(result.note)).toContain("ordinary pause");
  });
  it("a stopped agent, or a change that is not a login change, does not touch a pause", async () => {
    const stopped = context("stopped");
    expect(await call(stopped.ctx, toDefault)).not.toHaveProperty("sign_in_pause_lifted");
    expect(stopped.lift).not.toHaveBeenCalled();
    const unrelated = context("paused");
    await call(unrelated.ctx, { name: "worker", config: { description: "x" } });
    expect(unrelated.lift).not.toHaveBeenCalled();
  });
  it("a pause that was not for sign-in keeps the old note", async () => {
    const { ctx, lift } = context("paused");
    lift.mockReturnValue(false);
    const result = await call(ctx, toDefault);
    expect(result).not.toHaveProperty("sign_in_pause_lifted");
    expect(String(result.note)).toContain("apply when it next starts");
  });
});

describe("the Connect dialog names its account and says when it is already connected", () => {
  let p: AppPage, C: any, i18n: any;
  let row: Record<string, unknown> | null = null;
  beforeAll(async () => { p = page({ url: "http://127.0.0.1:19281/settings/accounts" }); C = await import("/ui/js/claude-credentials.js"); i18n = await import("/assets/app-i18n.js"); });
  afterAll(() => { p.restore(); delete (globalThis as any).fetch; });
  beforeEach(async () => {
    await p.unmount(); row = null;
    (globalThis as any).fetch = async (url: string) => ({ ok: true, status: 200, json: async () => String(url).startsWith("/ui/accounts")
      ? { clis: [{ backend: "claude-code", rows: row ? [row] : [] }] }
      : { credential: null, consumers: { users: [], revision: "r" } } });
  });
  afterEach(async () => { await p.unmount(); });
  const mount = async (profile?: string) => { await p.mount(h(C.ClaudeCredentialsDialog, { ...(profile ? { profile } : {}), initial: "subscription", onClose: () => {} })); await settle(12); };
  const text = () => p.root.textContent.replace(/\s+/g, " ");

  it.each(["en", "zh-TW"])("starts subscription sign-in without replacing the agent token (%s)", async language => {
    i18n.setLang(language, { store: false });
    const start = vi.fn();
    const request = vi.spyOn(globalThis, "fetch");
    try {
      row = { scope: { kind: "host" }, profile: null, state: "usable", envSetupToken: true };
      await p.mount(h(C.ClaudeCredentialsDialog, { initial: "subscription", onClose: () => {}, continueSubscription: start }));
      await settle(12);
      expect(text()).toContain(language === "en" ? "Your agents keep using the setup-token" : "Agent 會繼續使用 setup-token");
      expect(p.root.querySelector(".credential-connected")).toBeNull();
      const button = p.root.querySelector(".btn-primary");
      expect(button.disabled).toBe(false);
      fire(button, "click");
      await settle(12);
      expect(start).toHaveBeenCalledOnce();
      expect(request.mock.calls.every(([, options]) => !options?.method || options.method === "GET")).toBe(true);
    } finally { request.mockRestore(); }
  });

  it.each([
    ["en", "Account: Default connection (the AgEnD computer’s shared Claude login)", "Account: “teamlogin”", "This account is already connected as t***@example.com. Connect it again only to replace its sign-in.", "This account is already connected. Connect it again only to replace its sign-in."],
    ["zh-TW", "帳號: 預設連接（AgEnD 電腦共用的 Claude 登入）", "帳號: 「teamlogin」", "這個帳號已經以 t***@example.com 連接。只有要更換它的登入時，才需要重新連接。", "這個帳號已經連接。只有要更換它的登入時，才需要重新連接。"],
  ])("%s", async (language, defaultLine, namedLine, connectedAs, connected) => {
    i18n.setLang(language, { store: false });
    row = { scope: { kind: "host" }, profile: null, state: "usable", identity: { maskedEmail: "t***@example.com" } };
    await mount();
    expect(text()).toContain(defaultLine);
    expect(text()).toContain(connectedAs);
    // The note comes before any way to connect again is offered.
    expect(text().indexOf(connectedAs)).toBeLessThan(text().indexOf(language === "en" ? "Connection method" : "連接方式"));
    await p.unmount();
    row = { scope: { kind: "host" }, profile: "teamlogin", state: "usable" };
    await mount("teamlogin");
    expect(text()).toContain(namedLine);
    expect(text()).toContain(connected);
  });
  it("no note when the account is not connected, needs reconnecting, or cannot be read", async () => {
    i18n.setLang("en", { store: false });
    for (const r of [{ state: "not_signed_in" }, { state: "usable", reconnect: true }, null]) {
      row = r ? { scope: { kind: "host" }, profile: "teamlogin", ...r } : null;
      await mount("teamlogin");
      expect(text(), JSON.stringify(r)).not.toContain("already connected");
      expect(text()).toContain("Account: “teamlogin”");
      await p.unmount();
    }
  });
  it("connectedAccount reads only a usable host row", () => {
    expect(C.connectedAccount(null)).toBeNull();
    expect(C.connectedAccount({ state: "usable" })).toEqual({ identity: null });
    // Through the shared identity reader: an address that does not fit the contract is not shown; a plan is.
    expect(C.connectedAccount({ state: "usable", identity: { maskedEmail: "not an address" } })).toEqual({ identity: null });
    expect(C.connectedAccount({ state: "usable", identity: { maskedEmail: "t***@example.com", plan: "team" } })).toEqual({ identity: "t***@example.com · Team" });
    // An API key names no account: the dialog says "already connected", never "connected as No account email (API key)".
    expect(C.connectedAccount({ state: "usable", identity: { apiKey: true } })).toEqual({ identity: null });
    expect(C.connectedAccount({ state: "unknown" })).toBeNull();
  });
});

describe("(a) a setup-token sign-in whose save is refused says so, and names who blocked it", () => {
  const secret = ["sk", "ant", "oat01"].join("-") + "-" + "x".repeat(60);
  afterEach(() => { vi.useRealTimers(); });
  async function signInThenRefuse(refusal: Error) {
    vi.useFakeTimers();
    const { ClaudeSetupTokens } = await import("../src/claude-setup-token.js");
    const { LoginWindowLock } = await import("../src/login-window-lock.js");
    let alive = true, value: string | null = null;
    const owner = { handle: "fixture-session", actor: { adapterId: "host", userId: "operator" }, current: () => true };
    const lock = new LoginWindowLock();
    const transport = { start: vi.fn(async () => {}), capture: vi.fn(async () => alive ? "https://claude.ai/oauth/authorize?code=true\nPaste code here if prompted >" : ""),
      status: vi.fn(async () => ({ alive, exitCode: 0 })), write: vi.fn(async () => {}), close: vi.fn(async () => {}), takeToken: vi.fn(() => { const v = value; value = null; return v; }) };
    const commit = vi.fn(async () => { throw refusal; });
    const controller = new ClaudeSetupTokens({ lock, metadata: () => ({ revision: 1 }) as any, transport: () => transport as any, commit });
    const view = await controller.operation(owner as any, { operation: "start", profile: null, revision: 1 });
    alive = false; value = secret;
    await vi.advanceTimersByTimeAsync(500);
    const after = await controller.operation(owner as any, { operation: "read", id: view.login.id });
    expect(commit).toHaveBeenCalledOnce();
    expect(JSON.stringify(after)).not.toContain(secret);
    return after;
  }
  it("in-use, with the agent the change could not quiet", async () => {
    const { ClaudeCredentialError } = await import("../src/claude-credential-vault.js");
    const after = await signInThenRefuse(new ClaudeCredentialError("in-use", "team-worker"));
    expect(after.login.phase).toBe("failed");
    expect(after.saveRefused).toEqual({ code: "in-use", agent: "team-worker" });
    expect(after.credential).toBeUndefined();
  });
  it("conflict (no agent); a session change is not reported as a refusal; a non-credential error neither", async () => {
    const { ClaudeCredentialError } = await import("../src/claude-credential-vault.js");
    expect((await signInThenRefuse(new ClaudeCredentialError("conflict"))).saveRefused).toEqual({ code: "conflict" });
    expect((await signInThenRefuse(new ClaudeCredentialError("session-changed"))).saveRefused).toBeUndefined();
    expect((await signInThenRefuse(new Error("boom"))).saveRefused).toBeUndefined();
  });
  it("changeIdleClaudeCredential names the consumer that refused to quiesce, and nothing is committed", async () => {
    const { changeIdleClaudeCredential } = await import("../src/claude-credential-change.js");
    const commit = vi.fn();
    const consumer = (name: string, ok: boolean) => ({ name, quiesce: async () => ok, stop: async () => {}, current: () => true, recover: async () => {} });
    const refused = await changeIdleClaudeCredential({ consumers: [consumer("a", true), consumer("b", false)], assertCurrent: () => {}, commit, releaseStarts: () => {}, restart: true }).catch(e => e);
    expect(refused).toMatchObject({ code: "in-use", agent: "b" });
    expect(commit).not.toHaveBeenCalled();
  });
  it("the dialog's text for each refusal (EN and zh)", async () => {
    const i18n = await import("/assets/app-i18n.js");
    const T = await import("/ui/js/claude-setup-token.js");
    i18n.setLang("en", { store: false });
    expect(T.saveRefusalText(null)).toBeNull();
    expect(T.saveRefusalText({ code: "in-use", agent: "team-worker" })).toBe("You signed in, but the token was not saved: team-worker uses this account and is busy. The account's connection is unchanged. Wait for it to finish or stop it, then try again.");
    expect(T.saveRefusalText({ code: "in-use" })).toBe("You signed in, but the token was not saved: an agent that uses this account is busy. The account's connection is unchanged. Wait for it to finish or stop it, then try again.");
    expect(T.saveRefusalText({ code: "conflict" })).toBe("You signed in, but the token was not saved: this account's settings changed while you were signing in. The account's connection is unchanged. Try again.");
    expect(T.saveRefusalText({ code: "unavailable" })).toBe("You signed in, but the token was not saved. The account's connection is unchanged. Try again, or paste a token below.");
    i18n.setLang("zh-TW", { store: false });
    expect(T.saveRefusalText({ code: "in-use", agent: "team-worker" })).toBe("你已登入，但權杖沒有儲存：使用這個帳號的 team-worker 正在工作。帳號原本的連接保持不變。請等它完成或先停止它，再試一次。");
    expect(T.saveRefusalText({ code: "conflict" })).toBe("你已登入，但權杖沒有儲存：你登入期間這個帳號的設定有了變更。帳號原本的連接保持不變。請再試一次。");
    i18n.setLang("en", { store: false });
  });
});
