import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FleetManager } from "../src/fleet-manager.js";
import { probeOfflineAuth } from "../src/backend-availability.js";
import { ClaudeCredentialVault } from "../src/claude-credential-vault.js";
import { credentialProfileStoreHome } from "../src/backend/credential-profile.js";

vi.mock("../src/usage/usage-api.js", async original => ({
  ...await original<typeof import("../src/usage/usage-api.js")>(), getUsageSnapshot: async () => ({ providers: [] }),
}));

let root: string, home: string, fm: any;
const token = "synthetic-test-only";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "agend-4441-"));
  home = join(root, ".claude");
  mkdirSync(home);
  vi.stubEnv("HOME", root);
  vi.stubEnv("CLAUDE_CONFIG_DIR", home);
  vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", undefined);
  vi.stubEnv("AGEND_HOME", root);
  writeFileSync(join(home, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "", refreshToken: "", expiresAt: 0 } }));
  fm = new FleetManager(root);
  fm.refreshSignInIdentities = () => {};
  fm.claudeInstallShown = fm.codexInstallShown = async () => null;
});
afterEach(() => {
  fm.signInKeepAlive?.stop();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});
async function account() {
  const auth = await probeOfflineAuth("claude-code");
  fm.backendAvailabilityRows = () => [{ backend: "claude-code", state: auth === "valid" ? "usable" : "not_signed_in", auth }];
  const view = await fm.accountsView(0);
  expect(JSON.stringify(view)).not.toContain(token);
  return view.clis.find((c: any) => c.backend === "claude-code").rows[0];
}
it.each(["settings", "environment"])("recognizes the default setup-token from %s despite a blank login", async source => {
  if (source === "environment") vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", token);
  else writeFileSync(join(home, "settings.json"), JSON.stringify({ env: { CLAUDE_CODE_OAUTH_TOKEN: token } }));
  const row = await account();
  expect(row).toMatchObject({ state: "usable", envSetupToken: true });
  expect(row.reconnect).toBeUndefined();
  expect(row.keepAlive).toBeUndefined();
  rmSync(join(home, ".credentials.json"));
  expect(await probeOfflineAuth("claude-code")).toBe("valid");
  expect(fm.keepAliveService().view("claude-code", "other")).toBeDefined();
});

it("ignores missing, malformed and empty settings and preserves an ended subscription", async () => {
  for (const raw of [undefined, "{", "{}", ...["", "   ", 7, null].map(value => JSON.stringify({ env: { CLAUDE_CODE_OAUTH_TOKEN: value } }))]) {
    if (raw !== undefined) writeFileSync(join(home, "settings.json"), raw);
    const row = await account();
    expect(row.reconnect).toBe(true);
    expect(row.envSetupToken).toBeUndefined();
    expect(row.keepAlive).toBeDefined();
  }
});

it("suspends a previously enabled keep-alive without taking a run or losing its preference", async () => {
  const service = fm.keepAliveService();
  fm.acquireKeepAliveRun = vi.fn(() => "in_use");
  expect(service.set("claude-code", null, true)).toEqual({ ok: true });
  vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", token);
  expect(service.set("claude-code", null, true).ok).toBe(false);
  await service.tick({ force: true });
  expect(fm.acquireKeepAliveRun).not.toHaveBeenCalled();
  expect(service.list()).toEqual([]);
  vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", undefined);
  expect(service.view("claude-code", null).enabled).toBe(true);
});

it("does not override a named profile or a managed default credential", async () => {
  vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", token);
  const named = credentialProfileStoreHome(root, "claude-code", "other");
  mkdirSync(named, { recursive: true });
  writeFileSync(join(named, ".credentials.json"), JSON.stringify({ claudeAiOauth: { expiresAt: 0 } }));
  expect(fm.claudeSignInEnded("claude-code", "other")).toBe(true);
  const vault = new ClaudeCredentialVault(root);
  try {
    vault.write(null, 0, { kind: "api-key", value: "synthetic-" + "x".repeat(48) }, { adapterId: "test", userId: "admin" });
  } finally { vault.close(); }
  const row = await account();
  expect(row.credential.kind).toBe("api-key");
  expect(row.envSetupToken).toBeUndefined();
});
