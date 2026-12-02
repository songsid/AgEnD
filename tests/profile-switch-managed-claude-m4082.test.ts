/**
 * M-4082: a Claude profile whose CLI login file is ended but that has a verified saved setup-token or API key (the
 * managed credential vault) starts on that credential — the launcher binds it — so the profile-switch guard, Settings
 * and New agent treat it as signed in. A profile with neither, or with only an unverified / failed / subscription
 * record, is still refused. No token value is ever read back here.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { outboundHandlers, type OutboundContext } from "../src/outbound-handlers.js";
import { credentialProfileSignIn, credentialProfileStoreHome, signedOutCredentialProfile } from "../src/backend/credential-profile.js";
import { ClaudeCredentialVault } from "../src/claude-credential-vault.js";
import { managedClaudeVerified } from "../src/claude-credential-launch.js";
import { resolveCreateAccount } from "../src/create-host-account.js";
import { switchClassicRoomProfile, type SettingsApiContext } from "../src/settings-api.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const actor = { adapterId: "web", userId: "tester" };

/** A data dir whose claude-code profile "han2" has an ENDED CLI login (as /logout leaves it) and, optionally, a vault record. */
function home(vault: "none" | "verified" | "unverified" | "needs-replacement" | "subscription" | "removed" = "none", kind: "setup-token" | "api-key" = "setup-token") {
  const dataDir = mkdtempSync(join(tmpdir(), "agend-m4082-")); dirs.push(dataDir);
  const store = credentialProfileStoreHome(dataDir, "claude-code", "han2");
  mkdirSync(store, { recursive: true });
  writeFileSync(join(store, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "", refreshToken: "", expiresAt: 0 } }));
  if (vault !== "none") {
    const v = new ClaudeCredentialVault(dataDir);
    try {
      const m = v.write("han2", 0, vault === "subscription" ? "subscription" : { kind, value: "sk-ant-oat01-" + "x".repeat(40) }, actor);
      if (vault === "verified" || vault === "needs-replacement") {
        v.observeRequest("han2", m.id, m.revision, kind, { at: 1, outcome: vault === "verified" ? "success" : "auth-error" });
      }
      if (vault === "removed") v.write("han2", m.revision, null, actor);
    } finally { v.close(); }
  }
  return dataDir;
}

describe("credentialProfileSignIn / signedOutCredentialProfile", () => {
  it("a verified saved setup-token or API key signs the profile in even though the CLI login file is ended", () => {
    for (const kind of ["setup-token", "api-key"] as const) {
      const dataDir = home("verified", kind);
      expect(managedClaudeVerified(dataDir, "han2")).toBe(true);
      expect(credentialProfileSignIn(dataDir, "claude-code", "han2")).toEqual({ state: "logged-in" });
      expect(signedOutCredentialProfile(dataDir, "claude-code", "han2")).toBeNull();
    }
  });
  it("no vault, an unverified, failed, removed or subscription record: still signed out, with the login command", () => {
    for (const vault of ["none", "unverified", "needs-replacement", "removed", "subscription"] as const) {
      const dataDir = home(vault);
      expect(credentialProfileSignIn(dataDir, "claude-code", "han2"), vault).toMatchObject({ state: "signed-out", loginCommand: expect.stringContaining("claude") });
      expect(signedOutCredentialProfile(dataDir, "claude-code", "han2"), vault).toMatchObject({ loginCommand: expect.any(String) });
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
    expect(managedClaudeVerified(dataDir, "han2")).toBe(false);
    expect(signedOutCredentialProfile(dataDir, "claude-code", "han2")).not.toBeNull();
  });
});

describe("New agent and Settings go by the same answer", () => {
  it("New agent creates on the profile with a verified saved credential and refuses one without", () => {
    expect(resolveCreateAccount(home("verified"), { credentialProfile: "han2" }, "claude-code"))
      .toEqual({ ok: true, backendOptions: { "claude-code": { credential_profile: "han2" } } });
    expect(resolveCreateAccount(home("none"), { credentialProfile: "han2" }, "claude-code"))
      .toMatchObject({ ok: false, status: 409, code: "credential_profile_signed_out", profile: "han2" });
  });
  it("Settings' room account switch does not call the profile signed out when it has a verified saved credential", async () => {
    const ctx = (dataDir: string) => ({ dataDir, fleetConfig: { defaults: {}, instances: {} } }) as unknown as SettingsApiContext;
    const signedIn = await switchClassicRoomProfile(ctx(home("verified")), "room", { "claude-code": { credential_profile: "han2" } });
    expect(signedIn.ok === false ? signedIn.error : "").not.toMatch(/not signed in/);
    const signedOut = await switchClassicRoomProfile(ctx(home("none")), "room", { "claude-code": { credential_profile: "han2" } });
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
    await outboundHandlers.get("update_instance_config")!(ctx, { name: "worker", config: { backend_options: { "claude-code": { credential_profile: "han2" } } } } as never,
      (r, e) => { result = r; error = e; }, {} as never);
    return { result, error, instance, saveFleetConfig };
  }
  it("passes for a profile with only a verified saved setup-token", async () => {
    const s = await switchTo(home("verified"));
    expect(s.error).toBeUndefined();
    expect(s.result).toMatchObject({ success: true });
    expect(s.instance.backend_options).toEqual({ "claude-code": { credential_profile: "han2" } });
    expect(s.saveFleetConfig).toHaveBeenCalledOnce();
  });
  it("still refuses a profile with neither a CLI login nor a verified saved credential, and rolls back", async () => {
    for (const vault of ["none", "unverified", "needs-replacement"] as const) {
      const s = await switchTo(home(vault));
      expect(s.error, vault).toContain('credential profile "han2" has no claude-code login yet');
      expect(s.instance.backend_options, vault).toBeUndefined();
      expect(s.saveFleetConfig, vault).not.toHaveBeenCalled();
    }
  });
});
