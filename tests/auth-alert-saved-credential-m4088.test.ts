/**
 * M-4088: an auth alert on a Claude profile that starts on a saved credential (a setup-token or API key) sends the person
 * to Replace credential in Settings, not to /login: such a profile launches on its saved credential whatever the CLI's
 * own login says, and /login is refused for it. A plain CLI login keeps the /login text and button. No token value is read.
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
import { setLocale } from "../src/locale.js";

let agendHome: string;
const savedHome = process.env.AGEND_HOME, savedConfigDir = process.env.CLAUDE_CONFIG_DIR;
beforeEach(() => { agendHome = mkdtempSync(join(tmpdir(), "agend-m4088-")); process.env.AGEND_HOME = agendHome; delete process.env.CLAUDE_CONFIG_DIR; });
afterEach(() => {
  setAuthCheckRunnerForTests(null); setLocale("en");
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
    fleetConfig: { instances: { agent: { backend: "claude-code", backend_options: { "claude-code": { credential_profile: "work" } } },
      coder: { backend: "codex", backend_options: { codex: { credential_profile: "work" } } } }, defaults: {} },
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

const alertText = (r: ReturnType<typeof rig>) => String(r.notifyInstanceTopic.mock.calls.at(-1)?.[1] ?? "");
describe("M-4088: the auth alert's remedy follows how the profile signs in", () => {
  it("a refused saved token (needs-replacement): Replace credential in Settings, no /login text, no sign-in button", async () => {
    save("work", "needs-replacement");
    const r = rig(); r.paneAuthText();
    await vi.waitFor(() => expect(r.notifyInstanceTopic).toHaveBeenCalled());
    const text = alertText(r);
    expect(text).toContain("Claude refused the saved credential this profile starts on.");
    expect(text).toContain("Replace credential");
    expect(text).toContain("Settings → AI accounts & keys → Accounts");
    expect(text).not.toMatch(/\/login|sign that profile in|one sign-in restores/);
    await settle();
    expect((r.lc as any).ctx.offerBackendLogin).not.toHaveBeenCalled();
  });
  it("the same alert in zh-TW uses the dashboard's own labels", async () => {
    setLocale("zh-TW"); save("work", "needs-replacement");
    const r = rig(); r.paneAuthText();
    await vi.waitFor(() => expect(r.notifyInstanceTopic).toHaveBeenCalled());
    expect(alertText(r)).toContain("Claude 拒絕了這個設定檔啟動時使用的儲存憑證。"); expect(alertText(r)).toContain("「AI 帳號與金鑰」→「帳號」按「替換憑證」");
    expect(alertText(r)).not.toContain("/login");
  });
  it("an MCP-death auth alert on a saved token says the same", async () => {
    save("work", "needs-replacement");
    const r = rig(); (r.lc as any).notifyAuthErrorOnce("agent", "Sign-in expired — the CLI cannot run its MCP server.");
    expect(alertText(r)).toContain("Replace credential");
    expect((r.lc as any).ctx.offerBackendLogin).not.toHaveBeenCalled();
  });
  it.each(["unverified", "verified", "unknown"] as const)("a %s saved credential that still reaches the alert (MCP login screen skips the probe) gets the same Settings remedy", async state => {
    save("work", state);
    const r = rig(); (r.lc as any).notifyAuthErrorOnce("agent", "Sign-in expired — the CLI cannot run its MCP server.");
    expect(alertText(r)).toContain("Replace credential");
    expect(alertText(r)).not.toContain("/login");
    expect((r.lc as any).ctx.offerBackendLogin).not.toHaveBeenCalled();
  });
  it("another backend on a profile of the same name is not told to replace Claude's saved credential", async () => {
    save("work", "needs-replacement");
    const r = rig(); r.lc.daemons.set("coder", new EventEmitter() as any);
    (r.lc as any).notifyAuthErrorOnce("coder", "Codex login expired.");
    expect(alertText(r)).toContain("codex");
    expect(alertText(r)).not.toContain("Replace credential");
    expect(alertText(r)).not.toContain("Claude refused");
  });
  it.each(["none", "removed", "subscription"] as const)("a plain CLI login expiry (%s) keeps the /login text and the profile's sign-in button", async state => {
    save("work", state);
    const r = rig(); r.paneAuthText();
    await vi.waitFor(() => expect(r.notifyInstanceTopic).toHaveBeenCalled());
    expect(alertText(r)).toContain("Use `/login claude-code work` to sign that profile in remotely.");
    expect(alertText(r)).not.toContain("Replace credential");
    await vi.waitFor(() => expect((r.lc as any).ctx.offerBackendLogin).toHaveBeenCalledWith("agent", "claude-code", "work"));
  });
});
