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

/** What AgEnD knows of the installed Antigravity CLI; the sign-in question is then answered by the fleet's own code, as on the Accounts page. */
function dashboard(row: object | null): (backend: string, profile: string | null) => boolean {
  const fm = Object.assign(Object.create(FleetManager.prototype), { dataDir: home, fleetConfig: { instances: {} }, signInIdentities: new Map(), backendAvailabilityRows: () => row ? [{ backend: "antigravity", state: "not_signed_in", version: null, ...row }] : [] });
  return (backend, profile) => fm.signInFromDashboard(backend, profile);
}

async function alert(backend: string, profile?: string, signInFromDashboard?: (backend: string, profile: string | null) => boolean): Promise<{ text: string; offer: ReturnType<typeof vi.fn> }> {
  setAuthCheckRunnerForTests(async () => ({ code: 1, output: "Not logged in. please sign in" }));
  const notifyInstanceTopic = vi.fn(), offer = vi.fn(async () => {});
  const ctx = {
    fleetConfig: { instances: { agent: { backend, ...(profile ? { backend_options: { [backend]: { credential_profile: profile } } } : {}) } }, defaults: {} },
    logger: { info() {}, warn() {}, error() {}, debug() {} }, eventLog: null, isPlannedRestart: () => false,
    notifyInstanceTopic, offerBackendLogin: offer, signInFromDashboard, webhookEmit: vi.fn(), clearCancelButton: vi.fn(), checkModelFailover() {},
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
  it.each([
    [undefined, { version: "1.5.0" }], ["work", { version: "1.5.3" }], [undefined, { structuredLogin: true }], ["work", { structuredLogin: true }],
  ])("Antigravity (profile %s, %j) has the button: its account on the dashboard, no `/login antigravity`, no chat button", async (profile, row) => {
    const { text, offer } = await alert("antigravity", profile, dashboard(row));
    expect(text).toContain("Press Connect or Reconnect on its account in Settings → AI accounts & keys on the dashboard");
    expect(text).not.toContain("/login antigravity");
    expect(text).not.toMatch(/on the (?:host|AgEnD computer)/);
    expect(offer).not.toHaveBeenCalled();
  });
  it.each([
    ["older", { version: "1.4.9" }], ["older, whatever its file says", { version: "1.4.9", structuredLogin: true }], ["unknown", {}], ["unknown, without the command", { structuredLogin: false }], ["not listed", null],
  ])("Antigravity %s: the button may not be there, so it also says what to do without it", async (_what, row) => {
    for (const profile of [undefined, "work"]) {
      const { text, offer } = await alert("antigravity", profile, dashboard(row));
      expect(text).toContain("If its account in Settings → AI accounts & keys on the dashboard has a Connect or Reconnect button, press it. If not, update agy to 1.5.0 or newer, or sign in on the AgEnD computer with `");
      expect(text).toContain("and wake the affected instance(s). `/login` does not work for antigravity.");
      if (profile) expect(text).toMatch(/with `[^`]*agy [^`]*--app_data_dir[^`]*work[^`]*` and wake/); else expect(text).toContain("with `agy` and wake");
      expect(text).not.toContain("/login antigravity");
      expect(offer).not.toHaveBeenCalled();
    }
  });
  it("Antigravity when the answer is missing or fails: the same careful line", async () => {
    for (const ask of [undefined, () => { throw Error("no rows"); }]) expect((await alert("antigravity", undefined, ask)).text).toContain("If not, update agy to 1.5.0 or newer");
  });
  it("Muse: says AgEnD has no sign-in for it and names Muse's own, no `/login`, no button", async () => {
    const { text, offer } = await alert("muse");
    expect(text).toContain("AgEnD has no sign-in for Muse: run `muse login` on the AgEnD computer, then wake the affected instance(s).");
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
