/**
 * M-5059 (the user, 12-22: "只修 Default"): the Default row's usage sign-in renews as a named profile's does. The usage
 * panel's Default row (`claude`, no profile) maps to its current `@default-…` target, so ↻ / Renew is offered while the
 * grant is due; an ended grant still asks to sign in, and Default without a usage sign-in stays as it is (#5643: optional).
 * Scratch AGEND_HOME, synthetic vault values; no CLI runs.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FleetManager } from "../src/fleet-manager.js";
import { ClaudeCredentialVault } from "../src/claude-credential-vault.js";
import { defaultUsageTarget } from "../src/usage/default-usage-target.js";
import { structuredSignInUsageEnvironment } from "../src/structured-signin-transport.js";
import type { ProviderUsage } from "../src/usage/providers.js";

const dirs: string[] = [], vaults: ClaudeCredentialVault[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const v of vaults.splice(0)) v.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const NOW = Date.now(), H = 3_600_000, D = 24 * H;
const actor = { adapterId: "host", userId: "operator" }, value = "synthetic-" + "x".repeat(48);

function login(dir: string, o: { expiresAt: number; endsAt?: number }) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ".credentials.json"), JSON.stringify({ claudeAiOauth: {
    accessToken: "synthetic-access", refreshToken: "synthetic-refresh", expiresAt: o.expiresAt,
    refreshTokenExpiresAt: o.endsAt ?? NOW + 20 * D, subscriptionType: "team" } }), { mode: 0o600 });
}

function rig(withUsageSignin: boolean) {
  const home = mkdtempSync(join(tmpdir(), "m5059-")); dirs.push(home);
  vi.stubEnv("HOME", home); vi.stubEnv("AGEND_HOME", home); vi.stubEnv("CLAUDE_CONFIG_DIR", join(home, "claude"));
  writeFileSync(join(home, "fleet.yaml"), "defaults: {}\ninstances: {}\n");
  const vault = new ClaudeCredentialVault(home); vaults.push(vault);
  vault.write(null, 0, { kind: "setup-token", value }, actor);
  const target = defaultUsageTarget(home)!;
  const dir = withUsageSignin ? structuredSignInUsageEnvironment(home, "claude-code", target).CLAUDE_CONFIG_DIR! : null;
  const fm = Object.create(FleetManager.prototype) as any;
  fm.dataDir = home;
  fm.claudeCredentialMetadata = (profile: string | null) => vault.metadata(profile);
  return { home, vault, target, dir, fm };
}
const defaultRow = (): ProviderUsage => ({ id: "claude", name: "Claude", status: "ok", metrics: [] });

describe.skipIf(process.platform === "darwin")("M-5059: the Default row's usage sign-in renews like a named one", () => {
  it("a due Default grant offers Renew (canRenewUsageSignin), not a new sign-in", () => {
    const { fm, target, dir } = rig(true);
    login(dir!, { expiresAt: NOW - H });
    expect(fm.usageSigninTargetOf(defaultRow())).toBe(target);
    expect(fm.usageRefreshAction(defaultRow())).toBe("renew");
    const shown = fm.usagePanelRow(defaultRow());
    expect(shown.canRenewUsageSignin).toBe(true);
    expect(shown.needsUsageSignin).toBeUndefined();
  });

  it("a current Default grant just reads", () => {
    const { fm, dir } = rig(true);
    login(dir!, { expiresAt: NOW + 6 * H });
    expect(fm.usageRefreshAction(defaultRow())).toBe("read");
    expect(fm.usagePanelRow(defaultRow())).toEqual(defaultRow());
  });

  it("an ended Default grant still asks to sign in again", () => {
    const { fm, dir } = rig(true);
    login(dir!, { expiresAt: NOW - H, endsAt: NOW - 1 });
    expect(fm.usageRefreshAction(defaultRow())).toBe("ended");
    const shown = fm.usagePanelRow(defaultRow());
    expect(shown.needsUsageSignin).toBe(true);
    expect(shown.canRenewUsageSignin).toBeUndefined();
  });

  it("Default without a usage sign-in stays as it is: no Renew and no sign-in prompt (#5643: optional)", () => {
    const { fm } = rig(false);
    expect(fm.usageRefreshAction(defaultRow())).toBe("read");
    expect(fm.usagePanelRow(defaultRow())).toEqual(defaultRow());
  });

  it("a row that is neither Default nor its own profile's never maps to a usage sign-in", () => {
    const { fm } = rig(true);
    expect(fm.usageSigninTargetOf({ ...defaultRow(), id: "codex" })).toBeNull();
    expect(fm.usageSigninTargetOf({ ...defaultRow(), id: "claude:other", profile: "work" })).toBeNull();
    expect(fm.usageSigninTargetOf({ ...defaultRow(), id: "claude:work", profile: "work" })).toBe("work");
  });
});
