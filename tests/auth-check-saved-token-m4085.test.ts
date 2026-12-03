/**
 * M-4085: a Claude login that starts on a saved setup-token or API key is judged by that credential, not by the CLI's own
 * login file (ended on purpose on such a profile). Auth-looking pane text on a token agent no longer pauses or alerts it
 * while the token is verified, not yet verified, or of unknown outcome; a token whose last request was refused
 * (needs-replacement) still reports invalid. No token value is read here.
 */
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InstanceLifecycle, type LifecycleContext } from "../src/instance-lifecycle.js";
import { setAuthCheckRunnerForTests } from "../src/login-flows.js";
import { FleetManager } from "../src/fleet-manager.js";
import { ClaudeCredentialVault } from "../src/claude-credential-vault.js";
import { managedClaudeAuthVerdict } from "../src/claude-credential-launch.js";

let agendHome: string;
const savedHome = process.env.AGEND_HOME, savedConfigDir = process.env.CLAUDE_CONFIG_DIR;
beforeEach(() => { agendHome = mkdtempSync(join(tmpdir(), "agend-m4085-")); process.env.AGEND_HOME = agendHome; delete process.env.CLAUDE_CONFIG_DIR; });
afterEach(() => {
  setAuthCheckRunnerForTests(null);
  if (savedHome === undefined) delete process.env.AGEND_HOME; else process.env.AGEND_HOME = savedHome;
  if (savedConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = savedConfigDir;
  rmSync(agendHome, { recursive: true, force: true });
});
const actor = { adapterId: "web", userId: "tester" };
type Saved = "none" | "unverified" | "verified" | "unknown" | "needs-replacement" | "removed" | "subscription";
/** The vault record of `profile` (null: the default login), in the named state. */
function save(profile: string | null, state: Saved) {
  if (state === "none") return;
  const v = new ClaudeCredentialVault(agendHome);
  try {
    const m = v.write(profile, 0, state === "subscription" ? "subscription" : { kind: "setup-token", value: "sk-ant-oat01-" + "y".repeat(40) }, actor);
    if (state === "verified" || state === "unknown" || state === "needs-replacement")
      v.observeRequest(profile, m.id, m.revision, "setup-token", { at: 1, outcome: state === "verified" ? "success" : state === "unknown" ? "unknown" : "auth-error" });
    if (state === "removed") v.write(profile, m.revision, null, actor);
  } finally { v.close(); }
}
/** One claude-code agent on profile work; the CLI's own login probe always says signed out (as on a real setup-token profile). */
function rig() {
  const probes: unknown[] = [];
  setAuthCheckRunnerForTests(async (_argv, _ms, env) => { probes.push(env); return { code: 0, output: '{"loggedIn": false}' }; });
  const notifyInstanceTopic = vi.fn();
  const ctx = {
    fleetConfig: { instances: { agent: { backend: "claude-code", backend_options: { "claude-code": { credential_profile: "work" } } } }, defaults: {} },
    logger: { info() {}, warn() {}, error() {}, debug() {} }, eventLog: null, isPlannedRestart: () => false,
    notifyInstanceTopic, offerBackendLogin: vi.fn(async () => {}), webhookEmit: vi.fn(), clearCancelButton: vi.fn(), checkModelFailover() {},
    restartSingleInstance: async () => {}, getInstanceDir: (n: string) => `/nonexistent/${n}`,
    credentialProfileOf: (FleetManager.prototype as any).credentialProfileOf,
  } as unknown as LifecycleContext;
  const lc = new InstanceLifecycle(ctx);
  const daemon = Object.assign(new EventEmitter(), { requestPauseWhenIdle: vi.fn(), clearSuspectedAuthFailure: vi.fn(() => true), confirmAuthFailure: vi.fn() });
  lc.attachIncidentHandlers("agent", daemon as any); lc.daemons.set("agent", daemon as any);
  // The pane matched "Login expired | Not logged in | Please run /login" (the real pattern's pty_error).
  const paneAuthText = () => daemon.emit("pty_error", { name: "agent", type: "auth_error", action: "pause", message: "Claude login expired — needs re-login (/login)" });
  return { lc, daemon, probes, notifyInstanceTopic, paneAuthText };
}
const settle = () => new Promise(res => setTimeout(res, 30));

describe("M-4085: the auth check on a saved-token Claude profile answers from the vault", () => {
  it.each(["unverified", "verified", "unknown"] as const)("a %s saved token: pane auth text neither pauses nor alerts, and the CLI login is not asked", async state => {
    save("work", state);
    const r = rig(); r.paneAuthText(); await settle();
    expect(r.daemon.clearSuspectedAuthFailure).toHaveBeenCalled();
    expect(r.daemon.requestPauseWhenIdle).not.toHaveBeenCalled();
    expect(r.daemon.confirmAuthFailure).not.toHaveBeenCalled();
    expect(r.notifyInstanceTopic).not.toHaveBeenCalled();
    expect(r.probes).toEqual([]);
  });
  it("a token whose last request was refused (needs-replacement) is still an auth failure: alert and pause", async () => {
    save("work", "needs-replacement");
    const r = rig(); r.paneAuthText();
    await vi.waitFor(() => expect(r.notifyInstanceTopic).toHaveBeenCalled());
    await vi.waitFor(() => expect(r.daemon.requestPauseWhenIdle).toHaveBeenCalled());
    expect(r.daemon.confirmAuthFailure).toHaveBeenCalled();
    expect(r.probes).toEqual([]);
    expect(await r.lc.verifyBackendAuth("claude-code", "work")).toBe("invalid");
  });
  it.each(["none", "removed", "subscription"] as const)("no saved token (%s): the CLI login is asked as before (here: ended → alert and pause)", async state => {
    save("work", state);
    const r = rig(); r.paneAuthText();
    await vi.waitFor(() => expect(r.daemon.requestPauseWhenIdle).toHaveBeenCalled());
    expect(r.probes).toHaveLength(1);
  });
  it("the vault is read each time, not cached: a token refused after a valid answer turns invalid", async () => {
    save("work", "verified");
    const r = rig();
    expect(await r.lc.verifyBackendAuth("claude-code", "work")).toBe("valid");
    const v = new ClaudeCredentialVault(agendHome);
    try { const m = v.metadata("work")!; v.observeRequest("work", m.id, m.revision, "setup-token", { at: 2, outcome: "auth-error" }); } finally { v.close(); }
    expect(await r.lc.verifyBackendAuth("claude-code", "work")).toBe("invalid");
  });
  it("the default login (no profile) follows its own saved token too; other backends are untouched", async () => {
    save(null, "unverified");
    const r = rig();
    expect(await r.lc.verifyBackendAuth("claude-code", null)).toBe("valid");
    expect(managedClaudeAuthVerdict(agendHome, "work")).toBeNull();
    expect(r.probes).toHaveLength(0);
    await r.lc.verifyBackendAuth("codex", null);
    expect(r.probes, "codex still asks its own CLI").toHaveLength(1);
  });
});
