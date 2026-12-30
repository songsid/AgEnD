import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { LoginController, LOGIN_TOKEN_RESEND_PREFIX, START_RATE_LIMIT, type LoginControllerDeps, type LoginChat } from "../src/login-controller.js";
import { LoginWindowLock } from "../src/login-window-lock.js";
import { extractLoginHint, LOGIN_FLOWS } from "../src/login-flows.js";
import { setLocale, t } from "../src/locale.js";
import type { WebTerminalEvents, WebTerminalResult, WebTerminalSpec } from "../src/web-terminal.js";

/**
 * Web-mode /login authorization surface (PR-B):
 *   admin re-checked inside start · one window fleet-wide, claimed before the
 *   first await · every start confirmed once (risk / kiro logout) · link to the
 *   chat without any secret · token ONLY via the private route · DM failure
 *   never falls back to the channel · undeliverable link/token cancels the
 *   session · resend only by the requester · secret-bearing send errors logged
 *   without their message · audit without secrets · rate limit · noShellEscape
 *   allowlist · shutdown cancels and waits.
 * Generic browser-terminal cases use Claude; Codex's device-only path has
 * separate assertions below and must never expose a terminal link/token.
 */
class FakeSession extends EventEmitter {
  state: "created" | "running" | "finished" = "created";
  token: string | null = "ABCDEFGHJKMNPQRSTVWX";
  cancelled: string[] = [];
  constructor(readonly spec: WebTerminalSpec, readonly events: WebTerminalEvents) { super(); }
  async start(): Promise<void> { this.state = "running"; }
  peekAccessToken(): string | null { return this.token; }
  async cancel(detail = "cancelled"): Promise<void> {
    this.cancelled.push(detail);
    await this.finish({ ok: false, reason: "cancel", detail });
  }
  async finish(result: WebTerminalResult): Promise<void> {
    this.state = "finished";
    this.token = null;
    this.emit("finished", result);
    await this.events.onDone(result);
  }
}
class FakeHttp {
  static failListen = false;
  closed = false;
  constructor(readonly session: FakeSession, readonly opts: { hostname?: string; bind?: string }) {}
  async listen(): Promise<{ port: number; url: string }> {
    if (FakeHttp.failListen) throw Object.assign(new Error("EADDRINUSE"), { code: "EADDRINUSE" });
    return { port: 40001, url: `http://${this.opts.hostname ?? "localhost"}:40001/t/${"ab".repeat(16)}/` };
  }
  async close(): Promise<void> { this.closed = true; }
}

const TOKEN = "ABCDEFGHJKMNPQRSTVWX";
const CONFIRMED = { skipAuthCheck: true } as const;

function adapterOf(type: "discord" | "telegram", opts: { noDirect?: boolean; directFails?: boolean | ((text: string) => Error); textFails?: boolean } = {}) {
  const a: Record<string, unknown> = {
    id: type, type,
    sendText: vi.fn(async () => { if (opts.textFails) throw new Error("channel gone"); return { messageId: "m1", chatId: "chat" }; }),
  };
  if (!opts.noDirect) {
    a.sendDirect = vi.fn(async (_u: string, text: string) => {
      if (typeof opts.directFails === "function") throw opts.directFails(text);
      if (opts.directFails) throw new Error("Cannot send messages to this user");
      return { messageId: "d1", chatId: "u1" };
    });
  }
  return a as unknown as LoginChat["adapter"] & { sendText: ReturnType<typeof vi.fn>; sendDirect?: ReturnType<typeof vi.fn> };
}

function make(over: Partial<LoginControllerDeps> & { config?: Record<string, unknown>; admin?: boolean; lock?: LoginWindowLock } = {}) {
  const sessions: FakeSession[] = [];
  const buttons: Array<Parameters<LoginControllerDeps["postButtons"]>[0]> = [];
  const events: Array<[string, Record<string, unknown> | undefined]> = [];
  const recover = vi.fn(async () => ({ woken: ["kiro-a"], restarted: ["kiro-b"], pending: [] as string[] }));
  const lock = over.lock ?? new LoginWindowLock();
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const { config: _c, admin: _a, lock: _l, ...rest } = over;
  const deps: LoginControllerDeps = {
    logger,
    fleetConfig: () => ({ defaults: {}, instances: {}, hostname: "fleet.example", ...(over.config ?? {}) }) as never,
    isFleetAdmin: () => over.admin !== false,
    eventLog: () => ({ insert: (_i: string, type: string, payload?: Record<string, unknown>) => { events.push([type, payload]); } }),
    recoverBackendInstances: recover,
    postButtons: async o => { buttons.push(o); },
    claimWindow: backend => lock.tryClaim("web", backend),
    releaseWindow: c => { lock.release(c); },
    isClaimCurrent: c => lock.isCurrent(c),
    windowBusyMessage: backend => lock.busyMessage(backend),
    windowHolder: backend => lock.holderFor(backend),
    checkAuth: async () => "invalid",
    createSession: (spec, ev) => { const s = new FakeSession(spec, ev); sessions.push(s); return s as never; },
    createHttp: (s, _l, o) => new FakeHttp(s as unknown as FakeSession, o) as never,
    ...rest,
  };
  return { controller: new LoginController(deps), sessions, buttons, events, recover, deps, lock, logger };
}

const NO_USER = Symbol("no-user");
const chat = (adapter: LoginChat["adapter"], userId: string | typeof NO_USER = "admin-1"): LoginChat =>
  ({ adapter, adapterId: adapter.type, chatId: "chat", threadId: "topic", userId: userId === NO_USER ? undefined : userId });

const allText = (m: { mock: { calls: unknown[][] } }) => m.mock.calls.map(c => JSON.stringify(c)).join("\n");

beforeEach(() => { FakeHttp.failListen = false; });
afterEach(() => setLocale("en"));

describe("the browser terminal's Host allowlist comes from the fleet's own configuration", () => {
  it("hands the listener loopback, the fleet hostname and web.allowed_hosts — and no more", async () => {
    const createHttp: NonNullable<LoginControllerDeps["createHttp"]> = vi.fn((session, _logger, opts) =>
      new FakeHttp(session as unknown as FakeSession, opts) as never);
    const { controller } = make({ config: { hostname: "Fleet.Example", web: { allowed_hosts: ["proxy.example:8443", "10.0.0.5"] } }, createHttp });
    await controller.start("kiro-cli", chat(adapterOf("telegram")), CONFIRMED);

    expect(createHttp).toHaveBeenCalledTimes(1);
    const opts = (createHttp as unknown as { mock: { calls: Array<[unknown, unknown, { allowedHosts?: ReadonlySet<string> }]> } }).mock.calls[0]![2];
    expect([...(opts.allowedHosts ?? [])].sort()).toEqual(["10.0.0.5", "127.0.0.1", "[::1]", "fleet.example", "localhost", "proxy.example"].sort());
    await controller.cancel();
  });
});

describe("Codex device-auth presentation", () => {
  it.each(["discord", "telegram"] as const)("%s posts only the provider URL/code, without a browser listener or token", async type => {
    const createHttp: NonNullable<LoginControllerDeps["createHttp"]> = vi.fn((session, _logger, opts) =>
      new FakeHttp(session as unknown as FakeSession, opts) as never);
    const { controller, sessions, buttons, lock } = make({ config: { hostname: "localhost" }, createHttp });
    const adapter = adapterOf(type);
    const started = await controller.start("codex", chat(adapter), CONFIRMED);
    expect(controller.isActive()).toBe(true);
    expect(lock.isHeld).toBe(true);
    expect(sessions[0].spec.command).toBe("codex login --device-auth");
    const pane = "http://localhost:40475/t/session/\nhttps://127.0.0.1:1455/callback\n"
      + "https://auth.openai.com/codex/device\nABCD-1234\n";
    const hint = extractLoginHint(pane, sessions[0].spec.observe!);
    expect(hint).toEqual({ url: "https://auth.openai.com/codex/device", code: "ABCD-1234" });
    await sessions[0].events.onHint!(hint.url!, hint.code);
    const text = allText(adapter.sendText);
    expect(text).toContain("https://auth.openai.com/codex/device");
    expect(text).toContain("ABCD-1234");
    expect(text).not.toMatch(/localhost|127\.0\.0\.1|\/t\/|browser terminal|瀏覽器終端/);
    expect(text).not.toContain(TOKEN);
    expect(started).toBe(t("login.started", "codex"));
    if (type === "telegram") expect(text).toContain("<tg-spoiler>");
    expect(createHttp).not.toHaveBeenCalled();
    expect(adapter.sendDirect).not.toHaveBeenCalled();
    expect(buttons).toHaveLength(0);
    expect(await controller.resendToken("admin-1", undefined)).toBe(t("login.no_session"));
    expect(adapter.sendDirect).not.toHaveBeenCalled();
    expect(await controller.cancel()).toBe(t("login.cancelled", "codex"));
    expect(lock.isHeld).toBe(false);
  });

  it.each(["en", "zh-TW"] as const)("%s confirmation describes device auth and releases the claim", async locale => {
    setLocale(locale);
    const { controller, sessions, buttons, lock } = make();
    expect(await controller.start("codex", chat(adapterOf("discord")))).toBeNull();
    expect(buttons[0].message).toBe(t("login.device_confirm", "codex"));
    expect(buttons[0].message).not.toMatch(/browser terminal|瀏覽器終端|token/);
    expect(buttons[0].choices[0]).toEqual({ action: "go", label: t("login.device_confirm_go") });
    expect(sessions).toHaveLength(0);
    expect(lock.isHeld).toBe(false);
  });

  it("keeps admission, the fleet window, completion and backend recovery", async () => {
    const adapter = adapterOf("discord");
    const denied = make({ admin: false });
    expect(await denied.controller.start("codex", chat(adapter), CONFIRMED)).toBe(t("permission.denied"));
    expect(denied.sessions).toHaveLength(0);
    const { controller, sessions, recover, lock } = make();
    await controller.start("codex", chat(adapter), CONFIRMED);
    expect(await controller.start("grok", chat(adapter), CONFIRMED)).toBe(t("login.busy", "codex"));
    await sessions[0].finish({ ok: true, reason: "exit", exitCode: 0, detail: "clean exit" });
    expect(recover).toHaveBeenCalledWith("codex");
    expect(controller.isActive()).toBe(false);
    expect(lock.isHeld).toBe(false);
  });

  it("a shutdown while starting device auth cancels it without publishing a terminal", async () => {
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const { controller, lock } = make({ createSession: (spec, events) => {
      const session = new FakeSession(spec, events);
      session.start = async () => { await gate; };
      return session as never;
    } });
    const adapter = adapterOf("discord");
    const starting = controller.start("codex", chat(adapter), CONFIRMED);
    await controller.shutdown();
    release();
    expect(await starting).toBe(t("login.web_shutting_down"));
    expect(controller.isActive()).toBe(false);
    expect(lock.isHeld).toBe(false);
    expect(adapter.sendDirect).not.toHaveBeenCalled();
    expect(allText(adapter.sendText)).not.toMatch(/\/t\/|localhost/);
  });
});

describe("authorization gate", () => {
  it("re-checks admin inside start(): a non-admin (or missing user id) is denied and audited, no session is created", async () => {
    const { controller, sessions, events } = make({ admin: false });
    expect(await controller.start("claude-code", chat(adapterOf("discord")), CONFIRMED)).toBe(t("permission.denied"));
    const { controller: c2, sessions: s2 } = make();
    expect(await c2.start("claude-code", chat(adapterOf("discord"), NO_USER), CONFIRMED)).toBe(t("permission.denied"));
    expect(sessions).toHaveLength(0);
    expect(s2).toHaveLength(0);
    expect(events.some(e => e[0] === "login_web_denied")).toBe(true);
  });

  it("web_terminal.enabled: false refuses with guidance; unknown backend is unsupported", async () => {
    const { controller, sessions } = make({ config: { web_terminal: { enabled: false } } });
    expect(await controller.start("claude-code", chat(adapterOf("discord")), CONFIRMED)).toBe(t("login.web_disabled"));
    expect(await controller.start("nonesuch", chat(adapterOf("discord")), CONFIRMED)).toBe(t("login.no_remote_flow", "nonesuch"));
    expect(sessions).toHaveLength(0);
  });

  it("#2981 §8.2: only OpenCode gets the API-key sentence; muse (no flow) gets the generic host-login line", async () => {
    const { controller, sessions } = make();
    for (const locale of ["en", "zh-TW"] as const) {
      setLocale(locale);
      const muse = await controller.start("muse", chat(adapterOf("telegram")), CONFIRMED);
      expect(muse).toBe(t("login.no_remote_flow", "muse"));
      expect(muse).not.toMatch(/opencode/i);
      expect(await controller.start("opencode", chat(adapterOf("telegram")), CONFIRMED)).toBe(t("login.unsupported", "opencode"));
    }
    expect(sessions).toHaveLength(0);
  });

  it("noShellEscape allowlist: a flow without the reviewed flag never gets a terminal", async () => {
    (LOGIN_FLOWS as Record<string, unknown>)["testonly"] = { backend: "testonly", command: "true", successPattern: /x/, timeoutMs: 1000 };
    try {
      const { controller, sessions, events } = make();
      expect(await controller.start("testonly", chat(adapterOf("discord")), CONFIRMED)).toBe(t("login.web_flow_not_allowed", "testonly"));
      expect(sessions).toHaveLength(0);
      expect(events.some(e => e[0] === "login_web_flow_not_allowed")).toBe(true);
    } finally {
      delete (LOGIN_FLOWS as Record<string, unknown>)["testonly"];
    }
    for (const b of ["codex", "grok", "kiro-cli", "claude-code"]) expect(LOGIN_FLOWS[b].noShellEscape).toBe(true);
  });

  it("Antigravity: remote login is declared UNSUPPORTED — a clear reason, no session, no allowlist, no relay fallback", async () => {
    expect(LOGIN_FLOWS.antigravity.noShellEscape).toBeUndefined();
    expect(LOGIN_FLOWS.antigravity.remoteLogin).toBe("unsupported");
    const { controller, sessions, buttons, events } = make();
    const expected = t("login.remote_unsupported_agent_cli", "antigravity", "agy");
    expect(expected).toContain("Sign in to antigravity on the AgEnD computer");
    expect(await controller.start("agy", chat(adapterOf("discord")), CONFIRMED)).toBe(expected);
    expect(await controller.start("antigravity", chat(adapterOf("discord")))).toBe(expected);   // unconfirmed path too: no buttons
    expect(sessions).toHaveLength(0);
    expect(buttons).toHaveLength(0);
    expect(events.some(e => e[0] === "login_web_declined_unsupported")).toBe(true);
    for (const b of ["codex", "grok", "kiro-cli", "claude-code"]) expect(LOGIN_FLOWS[b].remoteLogin).toBeUndefined();
  });

  it("rate limit: a requester gets at most 3 starts per 5 minutes; the window slides", async () => {
    let now = 1_000_000;
    const { controller, sessions } = make({ now: () => now });
    for (let i = 0; i < START_RATE_LIMIT; i++) {
      expect(await controller.start("claude-code", chat(adapterOf("discord")), CONFIRMED)).toBe(t("login.web_started", "claude-code"));
      await sessions[i].finish({ ok: false, reason: "cancel", detail: "cancelled" });
    }
    expect(await controller.start("claude-code", chat(adapterOf("discord")), CONFIRMED)).toBe(t("login.web_rate_limited", "3", "5"));
    expect(sessions).toHaveLength(START_RATE_LIMIT);
    now += 5 * 60_000 + 1;
    expect(await controller.start("claude-code", chat(adapterOf("discord")), CONFIRMED)).toBe(t("login.web_started", "claude-code"));
  });

  it("one window per backend, one terminal session per controller: an active web login, or a held relay/install claim, blocks a second start on its backend", async () => {
    const { controller, sessions, lock } = make();
    expect(await controller.start("claude-code", chat(adapterOf("discord")), CONFIRMED)).toBe(t("login.web_started", "claude-code"));
    expect(controller.isActive()).toBe(true);
    // The controller keeps one terminal session at a time: another backend waits, and the answer names the one that runs.
    expect(await controller.start("grok", chat(adapterOf("discord")), CONFIRMED)).toBe(t("login.busy", "claude-code"));
    expect(sessions).toHaveLength(1);
    const lock2 = new LoginWindowLock();
    lock2.tryClaim("install", "claude-code");
    const { controller: c2, sessions: s2 } = make({ lock: lock2 });
    expect(await c2.start("claude-code", chat(adapterOf("discord")), CONFIRMED)).toBe(t("install.busy"));
    expect(s2).toHaveLength(0);
    expect(lock.isHeld).toBe(true);
  });

  it("AGEND-203: a sign-in held on ANOTHER backend (the dashboard's Claude Code one) does not block this backend's start", async () => {
    const { controller, sessions, lock } = make();
    const claude = lock.tryClaim("web", "claude-code");                             // e.g. an unfinished structured sign-in
    expect(await controller.start("grok", chat(adapterOf("discord")), CONFIRMED)).toBe(t("login.started", "grok"));
    expect(sessions).toHaveLength(1);
    expect(lock.heldFor("claude-code")).toBe(claude);
    expect(lock.heldFor("grok")).not.toBeNull();
    // …but the same backend is held, and a dashboard asker is told which sign-in to end — in words that need no chat command.
    const busy: string[] = [];
    const sink = { isAdmin: () => true, confirm: () => {}, hint: () => {}, terminal: () => {}, ended: () => {}, busy: (b: string) => { busy.push(b); } };
    const { controller: c2, lock: l2 } = make();
    l2.tryClaim("web", "claude-code");
    const web = { ...chat(adapterOf("discord"), "web:abc"), web: sink };
    expect(await c2.start("claude-code", web, CONFIRMED)).toBe(t("login.busy_web", "claude-code"));
    expect(busy).toEqual(["claude-code"]);
    expect(t("login.busy_web", "claude-code")).not.toContain("/login");
    setLocale("zh-TW");
    expect(t("login.busy_web", "claude-code")).toContain("claude-code"); expect(t("login.busy_web", "claude-code")).not.toContain("/login");
  });

  it("AGEND-203: while this controller runs one backend's terminal login, another backend's dashboard start is told whose it is (and can end it)", async () => {
    const { controller } = make();
    expect(await controller.start("claude-code", chat(adapterOf("discord")), CONFIRMED)).toBe(t("login.web_started", "claude-code"));
    const busy: string[] = [];
    const sink = { isAdmin: () => true, confirm: () => {}, hint: () => {}, terminal: () => {}, ended: () => {}, busy: (b: string) => { busy.push(b); } };
    expect(await controller.start("grok", { ...chat(adapterOf("discord"), "web:abc"), web: sink }, CONFIRMED)).toBe(t("login.busy_web", "claude-code"));
    expect(busy).toEqual(["claude-code"]);
    expect(controller.pendingBackend).toBe("claude-code");
  });

  it("B1: two concurrent starts whose pre-checks resolve together — exactly one session; the other sees busy", async () => {
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    // The confirmed path has no awaits before claiming; exercise the unconfirmed path (pre-check await) racing a confirmed one.
    const { controller, sessions, buttons, lock } = make({ checkAuth: async () => { await gate; return "invalid"; } });
    const a = controller.start("claude-code", chat(adapterOf("discord")));            // parks in pre-check, window claimed
    const b = controller.start("claude-code", chat(adapterOf("discord")), CONFIRMED);   // must NOT get the backend's window meanwhile
    expect(await b).toBe(t("login.busy", "claude-code"));
    // Another backend's confirmed start is not held up by a mere pre-check, and two confirmed starts cannot both pass.
    const c = controller.start("grok", chat(adapterOf("discord")), CONFIRMED);
    const d = controller.start("codex", chat(adapterOf("discord")), CONFIRMED);
    expect(await d).toBe(t("login.busy", "grok"));
    expect(await c).toBe(t("login.started", "grok"));
    release();
    expect(await a).toBeNull();                                                 // buttons posted, window released
    expect(buttons).toHaveLength(1);
    expect(sessions).toHaveLength(1);
    expect(lock.heldFor("claude-code")).toBeNull();
    expect(lock.heldFor("grok")).not.toBeNull();
  });
});

describe("confirmation and kiro logout-first", () => {
  it("an unconfirmed start posts the risk confirmation and starts nothing; the window is released", async () => {
    const { controller, sessions, buttons, lock } = make();
    expect(await controller.start("claude-code", chat(adapterOf("discord")))).toBeNull();
    expect(sessions).toHaveLength(0);
    expect(buttons).toHaveLength(1);
    expect(buttons[0].prefix).toBe("login-confirm:");
    expect(buttons[0].message).toContain("no shell");
    expect(buttons[0].choices.map(c => c.action)).toEqual(["go", "cancel"]);
    expect(lock.isHeld).toBe(false);
  });

  it("kiro with a live token: the confirmation names the logout and the button carries go-relogin", async () => {
    const { controller, buttons } = make({ checkAuth: async () => "valid" });
    expect(await controller.start("kiro", chat(adapterOf("discord")))).toBeNull();
    expect(buttons[0].message).toContain("kiro-cli logout");
    expect(buttons[0].choices.map(c => c.action)).toEqual(["go-relogin", "cancel"]);
  });

  it("confirmed with tokenPresent prepends `kiro-cli logout;`; without it the plain command; codex never has a pre-command", async () => {
    const a = make(); await a.controller.start("kiro", chat(adapterOf("discord")), { skipAuthCheck: true, tokenPresent: true });
    expect(a.sessions[0].spec.command).toBe("kiro-cli logout; kiro-cli login");
    const b = make(); await b.controller.start("kiro", chat(adapterOf("discord")), CONFIRMED);
    expect(b.sessions[0].spec.command).toBe("kiro-cli login");
    const c = make(); await c.controller.start("codex", chat(adapterOf("discord")), { skipAuthCheck: true, tokenPresent: true });
    expect(c.sessions[0].spec.command).toBe("codex login --device-auth");     // headless needs device-auth (host-localhost callback otherwise)
    expect(LOGIN_FLOWS.grok.command).toBe("grok login");                       // plain grok login already prints a device code
    expect(LOGIN_FLOWS["claude-code"].command).toBe("claude auth login");      // paste-code fallback works headless
  });

  it("the spec carries the flow's observation patterns and failure mapping; TTL comes from config, clamped to the engine cap", async () => {
    const a = make(); await a.controller.start("kiro", chat(adapterOf("discord")), CONFIRMED);
    expect(a.sessions[0].spec.observe?.failures?.map(f => f.suggest)).toEqual(["relogin", "check-args"]);
    expect(a.sessions[0].spec.observe?.successPattern).toBeInstanceOf(RegExp);
    expect(a.sessions[0].spec.ttlMs).toBe(10 * 60_000);
    expect(a.sessions[0].spec.requester).toEqual({ adapterId: "discord", userId: "admin-1", chatId: "chat", threadId: "topic" });
    const b = make({ config: { web_terminal: { ttl_minutes: 50 } } }); await b.controller.start("claude-code", chat(adapterOf("discord")), CONFIRMED);
    expect(b.sessions[0].spec.ttlMs).toBe(20 * 60_000);
  });
});

describe("two messages: link to the chat, token only privately", () => {
  it("Discord: the chat gets the URL without the token; the token goes through sendDirect without the URL; both audited without secrets", async () => {
    const adapter = adapterOf("discord");
    const { controller, events } = make({ config: { hostname: "fleet.example" } });
    await controller.start("claude-code", chat(adapter), CONFIRMED);
    const chatMsgs = adapter.sendText.mock.calls.map(c => String(c[1]));
    expect(chatMsgs).toHaveLength(1);
    expect(chatMsgs[0]).toContain("http://fleet.example:40001/t/");
    expect(chatMsgs[0]).not.toContain(TOKEN);
    expect(adapter.sendText.mock.calls[0][2]).toMatchObject({ threadId: "topic", disablePreview: true });
    expect(adapter.sendDirect!).toHaveBeenCalledTimes(1);
    const [toUser, dmText] = adapter.sendDirect!.mock.calls[0];
    expect(toUser).toBe("admin-1");
    expect(String(dmText)).toContain(TOKEN);
    expect(String(dmText)).not.toContain("http://");
    const audit = JSON.stringify(events);
    expect(audit).toContain("login_web_link_sent");
    expect(audit).toContain("login_web_token_sent");
    expect(audit).not.toContain(TOKEN);
    expect(audit).not.toContain("40001/t/");
  });

  it("Telegram: the private token message is HTML with a spoiler; the chat link suppresses previews", async () => {
    const adapter = adapterOf("telegram");
    const { controller } = make();
    await controller.start("claude-code", chat(adapter), CONFIRMED);
    const [, dmText, dmOpts] = adapter.sendDirect!.mock.calls[0];
    expect(String(dmText)).toContain(`<tg-spoiler>${TOKEN}</tg-spoiler>`);
    expect(dmOpts).toMatchObject({ format: "html" });
    expect(adapter.sendText.mock.calls[0][2]).toMatchObject({ disablePreview: true });
  });

  it("DM failure: the token NEVER reaches the channel; a resend button is offered; resend works only for the requester while unredeemed", async () => {
    const adapter = adapterOf("discord", { directFails: true });
    const { controller, buttons, events, sessions } = make();
    expect(await controller.start("claude-code", chat(adapter), CONFIRMED)).toBe(t("login.web_started", "claude-code"));
    for (const call of adapter.sendText.mock.calls) expect(String(call[1])).not.toContain(TOKEN);
    expect(buttons.map(b => b.prefix)).toEqual([LOGIN_TOKEN_RESEND_PREFIX]);
    expect(buttons[0].choices[0].action).toBe("resend");
    expect(JSON.stringify(events)).toContain("login_web_token_dm_failed");

    expect(await controller.resendToken("someone-else", buttons[0]!.resendClaim)).toBe(t("permission.denied"));
    expect(JSON.stringify(events)).toContain("login_web_token_resend_denied");
    adapter.sendDirect!.mockImplementation(async () => ({ messageId: "d2", chatId: "u1" }));   // DMs enabled meanwhile
    expect(await controller.resendToken("admin-1", buttons[0]!.resendClaim)).toBe(t("login.web_token_resent"));
    expect(buttons).toHaveLength(1);                                                            // resend never re-posts a button
    sessions[0].token = null;
    expect(await controller.resendToken("admin-1", buttons[0]!.resendClaim)).toBe(t("login.web_token_already_used"));
    for (const call of adapter.sendText.mock.calls) expect(String(call[1])).not.toContain(TOKEN);
  });

  it("a stale Resend card cannot deliver or abort a later login for the same requester", async () => {
    const adapter = adapterOf("discord", { directFails: true });
    const { controller, sessions, buttons, lock } = make();
    await controller.start("claude-code", chat(adapter), CONFIRMED);
    const first = buttons[0]!.resendClaim;
    expect(first).toBe(lock.heldFor("claude-code"));
    await controller.cancel();
    await controller.start("claude-code", chat(adapter), CONFIRMED);
    const second = buttons[1]!.resendClaim;
    expect(second).toBe(lock.heldFor("claude-code"));
    expect(second).not.toBe(first);
    adapter.sendDirect!.mockClear();
    expect(await controller.resendToken("admin-1", first)).toBe(t("buttons.stale_notice"));
    expect(adapter.sendDirect).not.toHaveBeenCalled();
    expect(sessions[1]!.cancelled).toEqual([]);
    expect(controller.isActive()).toBe(true);
    adapter.sendDirect!.mockResolvedValue({ messageId: "sent", chatId: "u1" });
    expect(await controller.resendToken("admin-1", second)).toBe(t("login.web_token_resent"));
    expect(adapter.sendDirect).toHaveBeenCalledOnce();
    await controller.cancel();
  });

  it("an adapter without sendDirect behaves like a DM failure (button, no token in channel)", async () => {
    const adapter = adapterOf("discord", { noDirect: true });
    const { controller, buttons } = make();
    await controller.start("claude-code", chat(adapter), CONFIRMED);
    expect(buttons.map(b => b.prefix)).toEqual([LOGIN_TOKEN_RESEND_PREFIX]);
    for (const call of adapter.sendText.mock.calls) expect(String(call[1])).not.toContain(TOKEN);
  });

  it("B2/B3: a provider error that echoes the payload in message, name, code or a nested code never reaches the logger or the event log", async () => {
    const poison = (text: string) => {
      const e = new Error(`provider rejected payload ${text}`) as Error & { code?: unknown };
      e.name = text;                                                  // attacker-controlled name
      e.code = { body: text, nested: { again: text } };               // arbitrary code object
      return e;
    };
    const adapter = adapterOf("discord", { directFails: poison });
    const { controller, logger, events } = make();
    await controller.start("claude-code", chat(adapter), CONFIRMED);
    const logged = allText(logger.warn) + allText(logger.info) + allText(logger.error) + allText(logger.debug) + JSON.stringify(events);
    expect(logged).not.toContain(TOKEN);
    expect(logged).toContain("web terminal token DM failed");
    // Only an EXACT known errno string survives: the bare token, and an
    // errno-LOOKING token (starts with E), are both dropped (round 3 B2).
    for (const code of [TOKEN, `E${TOKEN.slice(1)}`, "E_" + TOKEN, "ENOTREAL"]) {
      const a = adapterOf("discord", { directFails: () => Object.assign(new Error("x"), { code }) });
      const { controller: c, logger: l, events: e } = make();
      await c.start("claude-code", chat(a), CONFIRMED);
      const out = allText(l.warn) + allText(l.info) + JSON.stringify(e);
      expect(out).not.toContain(TOKEN);
      expect(out).not.toContain(TOKEN.slice(1));
      expect(out).not.toContain("ENOTREAL");
    }
    const adapter3 = adapterOf("discord", { directFails: () => Object.assign(new Error("x"), { code: "EPIPE" }) });
    const { controller: c3, logger: l3 } = make();
    await c3.start("claude-code", chat(adapter3), CONFIRMED);
    expect(allText(l3.warn)).toContain("EPIPE");                     // exact known errno stays useful
    const adapter4 = adapterOf("discord", { directFails: () => Object.assign(new Error("x"), { code: 429 }) });
    const { controller: c4, logger: l4 } = make();
    await c4.start("claude-code", chat(adapter4), CONFIRMED);
    expect(allText(l4.warn)).toContain("429");
  });

  it("M1 (round 3): a shutdown landing during link delivery aborts — no token is DM'd, no 'started' is announced", async () => {
    const { lock } = make();
    let controllerRef!: LoginController;
    const adapter = adapterOf("discord");
    adapter.sendText.mockImplementation(async () => { lock.close(); await controllerRef.shutdown(); return { messageId: "m1", chatId: "chat" }; });
    const { controller, sessions } = make({ lock });
    controllerRef = controller;
    const text = await controller.start("claude-code", chat(adapter), CONFIRMED);
    expect(text).toBe(t("login.web_shutting_down"));
    expect(adapter.sendDirect!).not.toHaveBeenCalled();
    expect(sessions[0].state).toBe("finished");
    expect(controller.isActive()).toBe(false);
    expect(lock.isHeld).toBe(false);
  });

  it("B3 (round 4): a shutdown AND reopen landing during link delivery cannot resurrect the old start — generation is monotonic", async () => {
    const { lock } = make();
    let controllerRef!: LoginController;
    const adapter = adapterOf("discord");
    adapter.sendText.mockImplementation(async () => {
      lock.close(); await controllerRef.shutdown();               // stopAll…
      lock.reopen(); controllerRef.reopen();                       // …then startAll, all while the old sendLink is in flight
      return { messageId: "m1", chatId: "chat" };
    });
    const { controller, sessions } = make({ lock });
    controllerRef = controller;
    const text = await controller.start("claude-code", chat(adapter), CONFIRMED);
    expect(text).toBe(t("login.web_shutting_down"));
    expect(adapter.sendDirect!).not.toHaveBeenCalled();
    expect(sessions[0].state).toBe("finished");
    expect(controller.isActive()).toBe(false);
    expect(lock.isHeld).toBe(false);
    // the NEW generation works normally
    adapter.sendText.mockImplementation(async () => ({ messageId: "m2", chatId: "chat" }));
    expect(await controller.start("claude-code", chat(adapter), CONFIRMED)).toBe(t("login.web_started", "claude-code"));
  });

  it("B3 (round 4): a shutdown+reopen while the confirmation is being posted is detected as stale even though stopping is false again", async () => {
    const { lock } = make();
    let controllerRef!: LoginController;
    const { controller, events } = make({ lock, postButtons: async () => {
      lock.close(); await controllerRef.shutdown(); lock.reopen(); controllerRef.reopen();
    } });
    controllerRef = controller;
    expect(await controller.start("claude-code", chat(adapterOf("discord")))).toBeNull();
    expect(events.some(e => e[0] === "login_web_stale_confirmation")).toBe(true);
  });

  it("M1 (round 3): a shutdown landing while the confirmation is being posted returns shutting-down and audits the stale prompt", async () => {
    const { lock } = make();
    let controllerRef!: LoginController;
    const { controller, events } = make({ lock, postButtons: async () => { lock.close(); await controllerRef.shutdown(); } });
    controllerRef = controller;
    expect(await controller.start("claude-code", chat(adapterOf("discord")))).toBeNull();
    expect(events.some(e => e[0] === "login_web_stale_confirmation")).toBe(true);
    expect(await controller.start("claude-code", chat(adapterOf("discord")), CONFIRMED)).toBe(t("login.web_shutting_down"));
    controller.reopen(); lock.reopen();
    expect(await controller.start("claude-code", chat(adapterOf("discord")), CONFIRMED)).toBe(t("login.web_started", "claude-code"));
  });

  it("M1 (round 2): a failed resend closes the session instead of leaving a token-less window holding the lock", async () => {
    const adapter = adapterOf("discord", { directFails: true });
    const { controller, sessions, lock, buttons } = make();
    await controller.start("claude-code", chat(adapter), CONFIRMED);       // DM failed → resend button
    const text = await controller.resendToken("admin-1", buttons[0]!.resendClaim);            // DMs still off
    expect(text).toBe(t("login.web_token_resend_failed", "claude-code"));
    expect(sessions[0].cancelled).toEqual(["token resend failed"]);
    expect(controller.isActive()).toBe(false);
    expect(lock.isHeld).toBe(false);
    for (const call of adapter.sendText.mock.calls) expect(String(call[1])).not.toContain(TOKEN);
  });

  it("B1 (round 2): a throwing session factory releases the claim — the next start can claim", async () => {
    let boom = true;
    const { controller, lock } = make({ createSession: (spec, ev) => { if (boom) throw new Error("factory exploded"); return new FakeSession(spec, ev) as never; } });
    await expect(controller.start("claude-code", chat(adapterOf("discord")), CONFIRMED)).rejects.toThrow(/factory exploded/);
    expect(lock.isHeld).toBe(false);
    expect(controller.isActive()).toBe(false);
    boom = false;
    expect(await controller.start("claude-code", chat(adapterOf("discord")), CONFIRMED)).toBe(t("login.web_started", "claude-code"));
  });

  it("B2 (round 2): shutdown while a start is parked in its pre-check — no buttons, no session, nothing held", async () => {
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const { controller, lock, buttons, sessions } = make({ checkAuth: async () => { await gate; return "invalid"; } });
    const pending = controller.start("claude-code", chat(adapterOf("discord")));      // claim held, awaiting the probe
    expect(lock.isHeld).toBe(true);
    lock.close();                                                              // FleetManager.shutdownLoginWindows does this first
    await controller.shutdown();
    release();
    expect(await pending).toBe(t("login.web_shutting_down"));
    expect(buttons).toHaveLength(0);
    expect(sessions).toHaveLength(0);
    expect(lock.isHeld).toBe(false);
    // and no new window can be claimed while closed
    expect(await controller.start("claude-code", chat(adapterOf("discord")), CONFIRMED)).toBe(t("login.web_shutting_down"));
    lock.reopen(); controller.reopen();                                        // what startAll does on an in-process restart
    expect(await controller.start("claude-code", chat(adapterOf("discord")), CONFIRMED)).toBe(t("login.web_started", "claude-code"));
  });

  it("B2 (round 2): shutdown between session.start and listen aborts quietly instead of publishing a window", async () => {
    const made: FakeSession[] = [];
    const { controller, lock } = make({
      createSession: (spec, ev) => {
        const s = new FakeSession(spec, ev);
        s.start = async () => { s.state = "running"; lock.close(); };   // the fleet begins stopping mid-start
        made.push(s);
        return s as never;
      },
    });
    const adapter = adapterOf("discord");
    expect(await controller.start("claude-code", chat(adapter), CONFIRMED)).toBe(t("login.web_shutting_down"));
    expect(made[0].cancelled).toEqual(["fleet shutdown"]);
    expect(adapter.sendText).not.toHaveBeenCalled();
    expect(adapter.sendDirect!).not.toHaveBeenCalled();
    expect(controller.isActive()).toBe(false);
  });

  it("B2: a hint delivery error carrying the device code is logged without its message", async () => {
    const adapter = adapterOf("telegram");
    const { controller, sessions, logger } = make();
    await controller.start("codex", chat(adapter), CONFIRMED);              // a device flow: the one that relays (#2981)
    adapter.sendText.mockImplementation(async (_c: string, text: string) => { throw new Error(`rejected: ${text}`); });
    await sessions[0].events.onHint!("https://auth.example/device?user_code=ZZZZ-9999", "ZZZZ-9999");
    expect(allText(logger.warn)).not.toContain("ZZZZ-9999");
    expect(allText(logger.warn)).toContain("Failed to deliver login URL");
  });

  it("M1: an undeliverable link cancels the session — no token is sent, one failure report, window released", async () => {
    const adapter = adapterOf("discord", { textFails: true });
    const { controller, sessions, lock } = make();
    const text = await controller.start("claude-code", chat(adapter), CONFIRMED);
    expect(text).toBe(t("login.failed", "claude-code", t("login.web_link_failed")));
    expect(sessions[0].cancelled).toEqual(["link delivery failed"]);
    expect(adapter.sendDirect!).not.toHaveBeenCalled();
    expect(controller.isActive()).toBe(false);
    expect(lock.isHeld).toBe(false);
    // onDone stayed silent: the only chat attempt was the (failed) link itself
    expect(adapter.sendText).toHaveBeenCalledTimes(1);
  });

  it("M1: DM failure AND resend-button failure cancels the session with an explicit report; the token never entered the channel", async () => {
    const adapter = adapterOf("discord", { directFails: true });
    const { controller, sessions, lock } = make({ postButtons: async () => { throw new Error("buttons unavailable"); } });
    const text = await controller.start("claude-code", chat(adapter), CONFIRMED);
    expect(text).toBe(t("login.failed", "claude-code", t("login.web_token_failed")));
    expect(sessions[0].cancelled).toEqual(["token delivery failed"]);
    for (const call of adapter.sendText.mock.calls) expect(String(call[1])).not.toContain(TOKEN);
    expect(controller.isActive()).toBe(false);
    expect(lock.isHeld).toBe(false);
  });
});

describe("session outcome", () => {
  it("a device flow (codex): the URL + code observed in the pane is relayed as a spoiler-style hint to the chat", async () => {
    const adapter = adapterOf("telegram");
    const { controller, sessions } = make();
    await controller.start("codex", chat(adapter), CONFIRMED);
    await sessions[0].events.onHint!("https://auth.example/device?user_code=ABCD-1234", "ABCD-1234");
    const hint = String(adapter.sendText.mock.calls.at(-1)![1]);
    expect(hint).toContain("<tg-spoiler>");
    expect(hint).toContain("ABCD-1234");
  });

  // #2981 (the user, hmsg-b2832097): a terminal login shows the provider's URL and code in the AgEnD terminal it opens;
  // the chat gets the terminal link only — never a second link and code for the same sign-in.
  it.each([["claude-code", "discord"], ["claude-code", "telegram"], ["kiro", "telegram"]])("#2981: a terminal login (%s, %s): the provider's URL and code stay out of the chat", async (backend, platform) => {
    const adapter = adapterOf(platform as "discord" | "telegram");
    const { controller, sessions, events } = make();
    await controller.start(backend, chat(adapter), CONFIRMED);
    const before = adapter.sendText.mock.calls.length;
    await sessions[0].events.onHint!("https://claude.ai/oauth/authorize?code=true&client_id=x", "ABCD-1234");
    const after = adapter.sendText.mock.calls.slice(before).map((c: unknown[]) => String(c[1])).join("\n");
    expect(after).not.toContain("claude.ai/oauth");
    expect(after).not.toContain("ABCD-1234");
    expect(adapter.sendText.mock.calls.length).toBe(before);
    expect(events).toContainEqual(["login_web_hint_not_relayed", expect.objectContaining({ reason: "terminal_shows_it", hadCode: true })]);
    await controller.cancel();
  });

  // M-3249: chat names the reloaded agents as people see them (the fleet's display name), as #4051's dialog does.
  it("success → the outcome line names the agents by display name (deps.agentLabel)", async () => {
    const adapter = adapterOf("discord");
    const { controller, sessions } = make({ agentLabel: (n: string) => (n === "kiro-a" ? "Weaver" : n) });
    await controller.start("claude-code", chat(adapter), CONFIRMED);
    await sessions[0].finish({ ok: true, reason: "exit", exitCode: 0, detail: "clean exit" });
    const texts = adapter.sendText.mock.calls.map((c: unknown[]) => String(c[1]));
    expect(texts.at(-1)).toBe(t("login.recovered", "Weaver, kiro-b"));
  });

  it("success → instances recovered and reported; the slot and window are released", async () => {
    const adapter = adapterOf("discord");
    const { controller, sessions, recover, lock } = make();
    await controller.start("claude-code", chat(adapter), CONFIRMED);
    await sessions[0].finish({ ok: true, reason: "exit", exitCode: 0, detail: "clean exit" });
    expect(recover).toHaveBeenCalledWith("claude-code");
    // Two messages, in this order. The login result must not wait for the
    // recovery: it used to be built only after recoverBackendInstances
    // returned, so a slow restart left the user with nothing to read at all.
    const texts = adapter.sendText.mock.calls.map((c: unknown[]) => String(c[1]));
    expect(texts.at(-2)).toBe(t("login.completed", "claude-code"));
    expect(texts.at(-1)).toBe(t("login.recovered", "kiro-a, kiro-b"));
    expect(controller.isActive()).toBe(false);
    expect(lock.isHeld).toBe(false);
    expect(await controller.start("claude-code", chat(adapter), CONFIRMED)).toBe(t("login.web_started", "claude-code"));
  });

  it("failure carries the mapped message and suggestion; cleanupFailed adds the operator warning", async () => {
    const adapter = adapterOf("discord");
    const { controller, sessions } = make();
    await controller.start("kiro", chat(adapter), CONFIRMED);
    await sessions[0].finish({ ok: false, reason: "exit", exitCode: 1, detail: "kiro-cli still holds a token — use Re-login (it logs out first)", suggest: "relogin", cleanupFailed: true });
    const text = String(adapter.sendText.mock.calls.at(-1)![1]);
    expect(text).toContain("still holds a token");
    expect(text).toContain(t("login.web_suggest_relogin"));
    expect(text).toContain("AgEnD could not confirm that the dedicated sign-in process closed. Check it on the AgEnD computer.");
  });

  it("/login cancel routes to the session and does not double-announce", async () => {
    const adapter = adapterOf("discord");
    const { controller, sessions } = make();
    await controller.start("claude-code", chat(adapter), CONFIRMED);
    const before = adapter.sendText.mock.calls.length;
    expect(await controller.cancel()).toBe(t("login.cancelled", "claude-code"));
    expect(sessions[0].cancelled).toEqual(["cancelled"]);
    expect(adapter.sendText.mock.calls.length).toBe(before);
    expect(await controller.cancel()).toBe(t("login.no_session"));
  });

  it("listener failure at startup releases slot and window, cancels the session, reports ONCE, and never sent a token", async () => {
    FakeHttp.failListen = true;
    const adapter = adapterOf("discord");
    const { controller, sessions, lock } = make();
    const text = await controller.start("claude-code", chat(adapter), CONFIRMED);
    expect(text).toContain("EADDRINUSE");
    expect(controller.isActive()).toBe(false);
    expect(lock.isHeld).toBe(false);
    expect(sessions[0].cancelled).toEqual(["startup failed"]);
    expect(adapter.sendDirect!).not.toHaveBeenCalled();
    expect(adapter.sendText).not.toHaveBeenCalled();                    // onDone was silenced: no second report
  });

  it("B1: a late failure of an older entry never clears a newer owner (identity-guarded release)", async () => {
    const adapter = adapterOf("discord");
    const { controller, sessions, lock } = make();
    await controller.start("claude-code", chat(adapter), CONFIRMED);
    const first = sessions[0];
    await first.finish({ ok: false, reason: "ttl", detail: "time limit reached" });
    await controller.start("grok", chat(adapter), CONFIRMED);
    expect(controller.activeBackend).toBe("grok");
    await first.events.onDone({ ok: false, reason: "error", detail: "stale duplicate callback" });   // stale event from the old session
    expect(controller.activeBackend).toBe("grok");
    expect(lock.isHeld).toBe(true);
  });

  it("B3: shutdown cancels the active session quietly, closes the listener, and releases the window", async () => {
    const adapter = adapterOf("discord");
    const { controller, sessions, lock } = make();
    await controller.start("claude-code", chat(adapter), CONFIRMED);
    const before = adapter.sendText.mock.calls.length;
    await controller.shutdown();
    expect(sessions[0].cancelled).toEqual(["fleet shutdown"]);
    expect(controller.isActive()).toBe(false);
    expect(lock.isHeld).toBe(false);
    expect(adapter.sendText.mock.calls.length).toBe(before);           // no chat noise during shutdown
    await controller.shutdown();                                        // idempotent
  });

  it("B1 (round 6): shutdown() waits for the whole teardown — a 60 s cancel is still awaited, ownership is not released early", async () => {
    vi.useFakeTimers();
    try {
      let releaseCancel!: () => void;
      const gate = new Promise<void>(r => { releaseCancel = r; });
      const { controller, lock } = make({
        createSession: (spec, ev) => {
          const s = new FakeSession(spec, ev);
          s.cancel = async (detail = "cancelled") => { s.cancelled.push(detail); await gate; await s.finish({ ok: false, reason: "cancel", detail }); };
          return s as never;
        },
      });
      await controller.start("claude-code", chat(adapterOf("discord")), CONFIRMED);
      let settled = false;
      const shutting = controller.shutdown().then(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(settled).toBe(false);
      expect(controller.isActive()).toBe(true);                        // ownership kept while cleanup is in flight
      expect(lock.isHeld).toBe(true);
      releaseCancel();
      await shutting;
      expect(controller.isActive()).toBe(false);
      expect(lock.isHeld).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("engine audits are forwarded to the event log under the login_web_ prefix", async () => {
    const { controller, sessions, events } = make();
    await controller.start("claude-code", chat(adapterOf("discord")), CONFIRMED);
    sessions[0].events.onAudit!("web_terminal_opened", { sid: "x", ip: "127.0.0.1" });
    expect(events.some(e => e[0] === "login_web_opened")).toBe(true);
  });

  it("zh-TW strings exist for every new key", async () => {
    setLocale("zh-TW");
    for (const key of ["login.web_started", "login.web_link", "login.web_token", "login.web_token_dm_failed", "login.web_resend",
      "login.web_token_resent", "login.web_token_already_used", "login.web_disabled", "login.web_cleanup_failed",
      "login.web_suggest_relogin", "login.web_suggest_check_args", "login.still_valid_precommand",
      "login.web_confirm", "login.web_confirm_go", "login.web_confirm_failed", "login.web_rate_limited", "login.web_flow_not_allowed",
      "login.web_link_failed", "login.web_token_failed", "login.web_token_resend_failed", "login.web_shutting_down",
      "login.remote_unsupported_agent_cli", "login.device_confirm", "login.device_confirm_go"]) {
      expect(t(key as never, "a", "b", "c", "d")).not.toBe(key);
    }
  });
});
