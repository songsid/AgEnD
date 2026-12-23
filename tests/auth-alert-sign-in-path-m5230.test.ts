/**
 * M-5230: the expired-sign-in alert names only a sign-in that works for that CLI. It told every CLI without a branch of its
 * own to use `/login <cli>`, which chat declines for Antigravity and does not know for Muse, and offered the button for it.
 */
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InstanceLifecycle, type LifecycleContext } from "../src/instance-lifecycle.js";
import { LOGIN_FLOWS, setAuthCheckRunnerForTests } from "../src/login-flows.js";
import { FleetManager } from "../src/fleet-manager.js";

let home: string;
const saved = process.env.AGEND_HOME;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), "agend-m5230-")); process.env.AGEND_HOME = home; });
afterEach(() => {
  setAuthCheckRunnerForTests(null);
  if (saved === undefined) delete process.env.AGEND_HOME; else process.env.AGEND_HOME = saved;
  rmSync(home, { recursive: true, force: true });
});

async function alert(backend: string, profile?: string): Promise<{ text: string; offer: ReturnType<typeof vi.fn> }> {
  setAuthCheckRunnerForTests(async () => ({ code: 1, output: "Not logged in. please sign in" }));
  const notifyInstanceTopic = vi.fn(), offer = vi.fn(async () => {});
  const ctx = {
    fleetConfig: { instances: { agent: { backend, ...(profile ? { backend_options: { [backend]: { credential_profile: profile } } } : {}) } }, defaults: {} },
    logger: { info() {}, warn() {}, error() {}, debug() {} }, eventLog: null, isPlannedRestart: () => false,
    notifyInstanceTopic, offerBackendLogin: offer, webhookEmit: vi.fn(), clearCancelButton: vi.fn(), checkModelFailover() {},
    restartSingleInstance: async () => {}, getInstanceDir: (n: string) => `/nonexistent/${n}`,
    credentialProfileOf: (FleetManager.prototype as any).credentialProfileOf,
  } as unknown as LifecycleContext;
  const lc = new InstanceLifecycle(ctx);
  const daemon = Object.assign(new EventEmitter(), { requestPauseWhenIdle: vi.fn(), clearSuspectedAuthFailure: vi.fn(() => true), confirmAuthFailure: vi.fn() });
  lc.attachIncidentHandlers("agent", daemon as any); lc.daemons.set("agent", daemon as any);
  daemon.emit("pty_error", { name: "agent", type: "auth_error", action: "pause", message: "authentication error" });
  await vi.waitFor(() => expect(notifyInstanceTopic).toHaveBeenCalled());
  await new Promise(done => setTimeout(done, 30));
  return { text: String(notifyInstanceTopic.mock.calls.at(-1)?.[1] ?? ""), offer };
}

describe("the expired-sign-in alert", () => {
  it.each([[undefined], ["work"]])("Antigravity (profile %s): its account on the dashboard, no `/login antigravity`, no button", async profile => {
    const { text, offer } = await alert("antigravity", profile);
    expect(text).toContain("Press Connect or Reconnect on its account in Settings → AI accounts & keys on the dashboard");
    expect(text).not.toContain("/login antigravity");
    expect(text).not.toMatch(/on the host/);
    expect(offer).not.toHaveBeenCalled();
  });
  it("Muse: says AgEnD has no sign-in for it and names Muse's own, no `/login`, no button", async () => {
    const { text, offer } = await alert("muse");
    expect(text).toContain("AgEnD has no sign-in for Muse: run `muse login` on the host, then wake the affected instance(s).");
    expect(text).not.toContain("/login");
    expect(offer).not.toHaveBeenCalled();
  });
  it("OpenCode keeps its own command", async () => {
    const { text, offer } = await alert("opencode");
    expect(text).toContain("Run `opencode auth login` in a terminal");
    expect(offer).not.toHaveBeenCalled();
  });
  it.each(["claude-code", "codex", "grok", "kiro-cli"])("%s keeps `/login` and its button", async backend => {
    expect(LOGIN_FLOWS[backend]!.remoteLogin).toBeUndefined();
    const { text, offer } = await alert(backend);
    expect(text).toContain(`Use \`/login ${backend}\` to re-login remotely.`);
    expect(offer).toHaveBeenCalledWith("agent", backend);
  });
});
