/**
 * M-4082: a Claude profile whose CLI login file is ended but that has a verified saved setup-token or API key (the
 * managed credential vault) starts on that credential — the launcher binds it — so the profile-switch guard, Settings
 * and New agent treat it as signed in, verified or not yet (only a run verifies it). A profile with neither, or with a
 * credential whose last request failed, a removed or a subscription record, is still refused. No token value is ever read back here.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { outboundHandlers, type OutboundContext } from "../src/outbound-handlers.js";
import { credentialProfileSignIn, credentialProfileStoreHome, signedOutCredentialProfile } from "../src/backend/credential-profile.js";
import { ClaudeCredentialVault } from "../src/claude-credential-vault.js";
import { managedClaudeUsable } from "../src/claude-credential-launch.js";
import { resolveCreateAccount } from "../src/create-host-account.js";
import { switchClassicRoomProfile, type SettingsApiContext } from "../src/settings-api.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const actor = { adapterId: "web", userId: "tester" };

/** A data dir whose claude-code profile "work" has an ENDED CLI login (as /logout leaves it) and, optionally, a vault record. */
function home(vault: "none" | "verified" | "unverified" | "unknown" | "needs-replacement" | "subscription" | "removed" = "none", kind: "setup-token" | "api-key" = "setup-token") {
  const dataDir = mkdtempSync(join(tmpdir(), "agend-m4082-")); dirs.push(dataDir);
  const store = credentialProfileStoreHome(dataDir, "claude-code", "work");
  mkdirSync(store, { recursive: true });
  writeFileSync(join(store, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "", refreshToken: "", expiresAt: 0 } }));
  if (vault !== "none") {
    const v = new ClaudeCredentialVault(dataDir);
    try {
      const m = v.write("work", 0, vault === "subscription" ? "subscription" : { kind, value: "sk-ant-oat01-" + "x".repeat(40) }, actor);
      if (vault === "verified" || vault === "needs-replacement" || vault === "unknown") {
        v.observeRequest("work", m.id, m.revision, kind, { at: 1, outcome: vault === "verified" ? "success" : vault === "unknown" ? "unknown" : "auth-error" });
      }
      if (vault === "removed") v.write("work", m.revision, null, actor);
    } finally { v.close(); }
  }
  return dataDir;
}

/** The vault's own state word for work (metadata only). */
function stateOf(dataDir: string) { const v = new ClaudeCredentialVault(dataDir); try { return v.metadata("work")?.state; } finally { v.close(); } }

describe("credentialProfileSignIn / signedOutCredentialProfile", () => {
  it("a saved setup-token or API key — verified, not yet verified, or of unknown outcome — signs the profile in even though the CLI login file is ended", () => {
    for (const [vault, kind] of [["verified", "setup-token"], ["verified", "api-key"], ["unverified", "setup-token"], ["unverified", "api-key"], ["unknown", "setup-token"]] as const) {
      const dataDir = home(vault, kind);
      expect(stateOf(dataDir), vault).toBe(vault === "unverified" ? "saved-unverified" : vault);
      expect(managedClaudeUsable(dataDir, "work")).toBe(true);
      expect(credentialProfileSignIn(dataDir, "claude-code", "work")).toEqual({ state: "logged-in" });
      expect(signedOutCredentialProfile(dataDir, "claude-code", "work")).toBeNull();
    }
  });
  it("no vault, a failed (needs-replacement), removed or subscription record: still signed out, with the login command", () => {
    for (const vault of ["none", "needs-replacement", "removed", "subscription"] as const) {
      const dataDir = home(vault);
      expect(credentialProfileSignIn(dataDir, "claude-code", "work"), vault).toMatchObject({ state: "signed-out", loginCommand: expect.stringContaining("claude") });
      expect(signedOutCredentialProfile(dataDir, "claude-code", "work"), vault).toMatchObject({ loginCommand: expect.any(String) });
    }
  });
  it("another profile's verified credential does not sign this one in", () => {
    const dataDir = home("verified");
    const other = credentialProfileStoreHome(dataDir, "claude-code", "other");
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "", refreshToken: "", expiresAt: 0 } }));
    expect(signedOutCredentialProfile(dataDir, "claude-code", "other")).not.toBeNull();
  });
  it("an unreadable vault is not a sign-in", () => {
    const dataDir = home("none");
    mkdirSync(join(dataDir, "credential-vault"), { recursive: true }); // a vault directory without its database: unavailable
    expect(managedClaudeUsable(dataDir, "work")).toBe(false);
    expect(signedOutCredentialProfile(dataDir, "claude-code", "work")).not.toBeNull();
  });
});

describe("New agent and Settings go by the same answer", () => {
  it("New agent creates on the profile with a verified saved credential and refuses one without", () => {
    expect(resolveCreateAccount(home("unverified"), { credentialProfile: "work" }, "claude-code"))
      .toEqual({ ok: true, backendOptions: { "claude-code": { credential_profile: "work" } } });
    expect(resolveCreateAccount(home("none"), { credentialProfile: "work" }, "claude-code"))
      .toMatchObject({ ok: false, status: 409, code: "credential_profile_signed_out", profile: "work" });
  });
  it("Settings' room account switch does not call the profile signed out when it has a verified saved credential", async () => {
    const ctx = (dataDir: string) => ({ dataDir, fleetConfig: { defaults: {}, instances: {} } }) as unknown as SettingsApiContext;
    const signedIn = await switchClassicRoomProfile(ctx(home("verified")), "room", { "claude-code": { credential_profile: "work" } });
    expect(signedIn.ok === false ? signedIn.error : "").not.toMatch(/not signed in/);
    const signedOut = await switchClassicRoomProfile(ctx(home("none")), "room", { "claude-code": { credential_profile: "work" } });
    expect(signedOut).toMatchObject({ ok: false, error: expect.stringMatching(/not signed in/) });
  });
});

describe("update_instance_config's profile-switch guard", () => {
  async function switchTo(dataDir: string) {
    const instance: Record<string, unknown> = { working_directory: "/tmp/w", backend: "claude-code" };
    const saveFleetConfig = vi.fn();
    const ctx = {
      dataDir, fleetConfig: { defaults: {}, instances: { worker: instance } }, classicChannels: { getAll: () => [] }, saveFleetConfig,
      restartSingleInstance: vi.fn(async () => {}), lifecycle: { daemons: new Map(), isPaused: () => false },
      instanceIpcClients: new Map(), getInstanceStatus: () => "stopped", logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    } as unknown as OutboundContext;
    let result: unknown = null, error: string | undefined;
    await outboundHandlers.get("update_instance_config")!(ctx, { name: "worker", config: { backend_options: { "claude-code": { credential_profile: "work" } } } } as never,
      (r, e) => { result = r; error = e; }, {} as never);
    return { result, error, instance, saveFleetConfig };
  }
  it("passes for a profile with only a saved setup-token, verified or not yet (a freshly saved token is not a dead end)", async () => {
    for (const vault of ["verified", "unverified"] as const) {
      const s = await switchTo(home(vault));
      expect(s.error, vault).toBeUndefined();
      expect(s.result, vault).toMatchObject({ success: true });
      expect(s.instance.backend_options, vault).toEqual({ "claude-code": { credential_profile: "work" } });
      expect(s.saveFleetConfig, vault).toHaveBeenCalledOnce();
    }
  });
  it("still refuses a profile with neither a CLI login nor a usable saved credential, and rolls back", async () => {
    for (const vault of ["none", "needs-replacement", "removed", "subscription"] as const) {
      const s = await switchTo(home(vault));
      expect(s.error, vault).toContain('credential profile "work" has no claude-code login yet');
      expect(s.instance.backend_options, vault).toBeUndefined();
      expect(s.saveFleetConfig, vault).not.toHaveBeenCalled();
    }
  });
});
