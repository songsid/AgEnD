/**
 * M-4298: the dashboard's sign-in window signs a setup-token profile's usage-only Claude login into its own dir
 * (credential-profiles/claude-code-usage/<profile>) — never the agents' dir, which is not even prepared; success restarts
 * no agent, and the profile's agents and keep-alive are never held by it. The harness is login-profile-1699's.
 */
import { EventEmitter } from "node:events";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LoginController, type LoginChat, type LoginControllerDeps } from "../src/login-controller.js";
import { LoginWindowLock } from "../src/login-window-lock.js";
import type { WebTerminalEvents, WebTerminalResult, WebTerminalSpec } from "../src/web-terminal.js";
import { credentialProfileHome } from "../src/backend/credential-profile.js";

let root: string, agendHome: string, home: string;
const saved = { AGEND_HOME: process.env.AGEND_HOME, HOME: process.env.HOME, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR };
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "agend-login-4298-"));
  agendHome = join(root, "agend"); home = join(root, "home");
  mkdirSync(agendHome, { recursive: true }); mkdirSync(join(home, ".claude"), { recursive: true });
  process.env.AGEND_HOME = agendHome; process.env.HOME = home; delete process.env.CLAUDE_CONFIG_DIR;
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  rmSync(root, { recursive: true, force: true });
});
const profileHome = (p: string) => credentialProfileHome(agendHome, "claude-code", p);

class FakeSession extends EventEmitter {
  state: "created" | "running" | "finished" = "created";
  constructor(readonly spec: WebTerminalSpec, readonly events: WebTerminalEvents) { super(); }
  async start(): Promise<void> { this.state = "running"; }
  peekAccessToken(): string | null { return "ABCDEFGHJKMNPQRSTVWX"; }
  async cancel(detail = "cancelled"): Promise<void> { await this.finish({ ok: false, reason: "cancel", detail }); }
  async finish(result: WebTerminalResult): Promise<void> { this.state = "finished"; this.emit("finished", result); await this.events.onDone(result); }
}
class FakeHttp {
  constructor(readonly session: FakeSession) {}
  async listen() { return { port: 40001, url: `http://localhost:40001/t/${"ab".repeat(16)}/` }; }
  async close() {}
}
function adapter() {
  return { id: "telegram", type: "telegram", sendText: vi.fn(async () => ({ messageId: "m1", chatId: "chat" })),
    sendDirect: vi.fn(async () => ({ messageId: "d1", chatId: "u1" })) } as unknown as LoginChat["adapter"] & { sendText: ReturnType<typeof vi.fn> };
}
function make() {
  const sessions: FakeSession[] = [];
  const buttons: Array<Parameters<LoginControllerDeps["postButtons"]>[0]> = [];
  const checks: Array<Record<string, string> | undefined> = [];
  const recover = vi.fn(async (..._a: unknown[]) => ({ woken: [] as string[], restarted: [] as string[], pending: [] as string[] }));
  const lock = new LoginWindowLock();
  const deps: LoginControllerDeps = {
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    fleetConfig: () => ({ defaults: {}, instances: {}, hostname: "localhost" }) as never,
    isFleetAdmin: () => true,
    eventLog: () => null,
    recoverBackendInstances: recover as never,
    postButtons: async o => { buttons.push(o); },
    claimWindow: b => lock.tryClaim("web", b), releaseWindow: c => { lock.release(c); },
    isClaimCurrent: c => lock.isCurrent(c), windowBusyMessage: () => lock.busyMessage(),
    checkAuth: async (_check, env) => { checks.push(env); return "invalid"; },
    createSession: (spec, ev) => { const s = new FakeSession(spec, ev); sessions.push(s); return s as never; },
    createHttp: s => new FakeHttp(s as unknown as FakeSession) as never,
  };
  return { controller: new LoginController(deps), sessions, buttons, checks, recover, lock };
}
const chat = (a = adapter()): LoginChat => ({ adapter: a, adapterId: "telegram", chatId: "chat", threadId: "topic", userId: "admin-1" });
const webChat = () => ({ ...chat(), web: { isAdmin: () => true, confirm: vi.fn(), hint: () => {}, terminal: () => {}, ended: () => {}, busy: () => {} } }) as unknown as LoginChat;
const usageHome = (p: string) => join(agendHome, "credential-profiles", "claude-code-usage", p);

describe("M-4298: the usage sign-in in the sign-in window", () => {
  it("its own dir: pre-check and command carry only that dir; the runner's dir is not prepared", async () => {
    const r = make();
    expect(await r.controller.start("claude-code", webChat(), { profile: "work", usage: true })).toBeNull();
    expect(r.checks).toEqual([{ CLAUDE_CONFIG_DIR: usageHome("work") }]);
    expect(lstatSync(usageHome("work")).mode & 0o777).toBe(0o700);
    expect(existsSync(profileHome("work")), "the agents' dir is not made or prepared").toBe(false);
    await r.controller.start("claude-code", webChat(), { skipAuthCheck: true, profile: "work", usage: true });
    expect(r.sessions[0]!.spec.command).toBe(`CLAUDE_CONFIG_DIR='${usageHome("work")}' claude auth login`);
  });
  it("success restarts no agent; the profile is not 'signing in' (its agents and keep-alive are not held)", async () => {
    const r = make();
    await r.controller.start("claude-code", webChat(), { skipAuthCheck: true, profile: "work", usage: true });
    expect(r.controller.signingIn("claude-code", "work")).toBe(false);
    expect(r.controller.signingIn("claude-code", null)).toBe(false);
    expect(await r.controller.cancelAccount("claude-code", "work")).toBe(false);
    await r.sessions[0]!.finish({ ok: true } as WebTerminalResult);
    expect(r.recover).not.toHaveBeenCalled();
  });
  it("refused: another backend, no profile, or from chat", async () => {
    const r = make();
    for (const [backend, opts, c] of [["codex", { profile: "work", usage: true }, webChat()], ["claude-code", { usage: true }, webChat()], ["claude-code", { profile: "work", usage: true }, chat()]] as const) {
      expect(await r.controller.start(backend, c, opts as never)).toContain("usage sign-in");
    }
    expect(r.sessions).toEqual([]); expect(r.buttons).toEqual([]); expect(r.checks).toEqual([]);
    expect(existsSync(join(agendHome, "credential-profiles"))).toBe(false);
  });
});
