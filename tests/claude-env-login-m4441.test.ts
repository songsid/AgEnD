import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FleetManager } from "../src/fleet-manager.js";
import { writeEntries } from "../src/signin-keepalive.js";
import { availabilitySignature, probeOfflineAuth } from "../src/backend-availability.js";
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
async function account(profile: string | null = null) {
  const auth = await probeOfflineAuth("claude-code");
  fm.backendAvailabilityRows = () => [{ backend: "claude-code", state: auth === "valid" ? "usable" : "not_signed_in", auth }];
  const view = await fm.accountsView(0);
  expect(JSON.stringify(view)).not.toContain(token);
  return view.clis.find((c: any) => c.backend === "claude-code").rows.find((row: any) => row.profile === profile);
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
  expect(row.usageSubscription).toBe("ended");
  expect(fm.keepAliveService().view("claude-code", null)).toBeUndefined();
  expect((await account()).usageSubscription).toBe("missing");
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

it("keeps a default settings token out of named profiles and never overrides a vault binding", async () => {
  writeFileSync(join(home, "settings.json"), JSON.stringify({ env: { CLAUDE_CODE_OAUTH_TOKEN: token } }));
  const named = credentialProfileStoreHome(root, "claude-code", "other");
  mkdirSync(named, { recursive: true });
  writeFileSync(join(named, ".credentials.json"), JSON.stringify({ claudeAiOauth: { expiresAt: 0 } }));
  expect(fm.claudeSignInEnded("claude-code", "other")).toBe(true);
  const other = await account("other");
  expect(other.reconnect).toBe(true);
  expect(other.envSetupToken).toBeUndefined();
  expect(other.keepAlive).toBeDefined();
  const vault = new ClaudeCredentialVault(root);
  try {
    vault.write(null, 0, { kind: "api-key", value: "synthetic-" + "x".repeat(48) }, { adapterId: "test", userId: "admin" });
  } finally { vault.close(); }
  const row = await account();
  expect(row.credential.kind).toBe("api-key");
  expect(row.envSetupToken).toBeUndefined();
});

it("honors a vault-selected subscription even with a token in the host environment", async () => {
  vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", token);
  const vault = new ClaudeCredentialVault(root);
  try {
    vault.write(null, 0, "subscription", { adapterId: "test", userId: "admin" });
  } finally { vault.close(); }
  const row = await account();
  expect(row.credential.source).toBe("subscription");
  expect(row.envSetupToken).toBeUndefined();
  expect(row.reconnect).toBe(true);
  expect(row.keepAlive).toBeDefined();
});

it("hides an earlier keep-alive reminder only while the external token is configured", () => {
  writeEntries(root, [{ backend: "claude-code", profile: null, enabled: true,
    record: { outcome: "needs_sign_in", attentionSince: 1, lastAt: 1 } }]);
  const service = fm.keepAliveService();
  expect(service.attention()).toMatchObject([{ profile: null, kind: "needs_sign_in" }]);
  vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", token);
  expect(service.attention()).toEqual([]);
  vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", undefined);
  expect(service.attention()).toHaveLength(1);
});

it("suppresses the old Team subscription's end warning on Accounts and Needs you", async () => {
  const now = Date.now();
  writeFileSync(join(home, ".credentials.json"), JSON.stringify({ claudeAiOauth: {
    accessToken: "a".repeat(40), refreshToken: "r".repeat(40), subscriptionType: "team",
    expiresAt: now + 3_600_000, refreshTokenExpiresAt: now + 86_400_000,
  } }));
  expect((await account()).loginEnds).toBeDefined();
  vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", token);
  expect((await account()).loginEnds).toBeUndefined();
  expect(fm.loginEndsAttention([])).toEqual([]);
});

it("refreshes the offline probe signature when user settings appear without including the token", async () => {
  const signature = () => availabilitySignature("claude-code", join(root, "claude"));
  const before = await signature();
  writeFileSync(join(home, "settings.json"), JSON.stringify({ env: { CLAUDE_CODE_OAUTH_TOKEN: token } }));
  const after = await signature();
  expect(after).not.toBe(before);
  expect(after).not.toContain(token);
});

it.each(["process", "settings"])("shows the named agent token from %s separately from the usage subscription", async source => {
  const named = credentialProfileStoreHome(root, "claude-code", "other");
  mkdirSync(named, { recursive: true });
  if (source === "process") vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", token);
  else writeFileSync(join(named, "settings.json"), JSON.stringify({ env: { CLAUDE_CODE_OAUTH_TOKEN: token } }));
  const file = join(named, ".credentials.json");
  writeFileSync(file, JSON.stringify({ claudeAiOauth: { expiresAt: 0, accessToken: "", refreshToken: "" } }));
  const row = await account("other");
  expect(row).toMatchObject({ state: "usable", envSetupToken: true, usageSubscription: "ended" });
  expect(row.reconnect).toBeUndefined();
  expect(row.keepAlive).toBeUndefined();
  expect(fm.keepAliveService().view("claude-code", "other")).toBeUndefined();
  writeFileSync(file, JSON.stringify({ claudeAiOauth: { accessToken: "stored-test", refreshToken: "renew-test", expiresAt: Date.now() + 60_000 } }));
  expect(await account("other")).toMatchObject({ state: "usable", envSetupToken: true, usageSubscription: "connected" });
  if (source === "settings") expect((await account()).reconnect).toBe(true);
});

it.skipIf(process.platform === "win32")("the actual subscription check child sees the profile directory but no process token", async () => {
  const { registerExecutableFixture } = await import("./support/process-guard.js");
  const cli = join(root, "claude");
  writeFileSync(cli, `#!/bin/sh
if [ "\${CLAUDE_CODE_OAUTH_TOKEN+x}" = x ]; then
  echo '{"loggedIn":true,"authMethod":"oauth_token"}'
else
  echo '{"loggedIn":false}'
fi
printf '%s' "$CLAUDE_CONFIG_DIR" > "$HOME/observed"
`, { mode: 0o755 });
  registerExecutableFixture(cli);
  vi.stubEnv("PATH", root);
  vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", token);
  const { readFileSync } = await import("node:fs");
  expect(await fm.browserBackendSignIns.deps.checkAuth("claude-code")).toBe("invalid");
  expect(readFileSync(join(root, "observed"), "utf8")).toBe(home);
  expect(await fm.profileSignIns.deps.checkAuth("claude-code", "other")).toBe("invalid");
  expect(readFileSync(join(root, "observed"), "utf8")).toBe(credentialProfileStoreHome(root, "claude-code", "other"));
  expect(process.env.CLAUDE_CODE_OAUTH_TOKEN).toBe(token);
});

it("masks settings only in the selected profile's subscription status check", async () => {
  const { setAuthCheckRunnerForTests } = await import("../src/login-flows.js");
  const named = credentialProfileStoreHome(root, "claude-code", "other");
  mkdirSync(named, { recursive: true });
  writeFileSync(join(named, "settings.json"), JSON.stringify({ env: { CLAUDE_CODE_OAUTH_TOKEN: token } }));
  const run = vi.fn(async () => ({ code: 1, output: "" }));
  setAuthCheckRunnerForTests(run);
  try {
    await fm.browserBackendSignIns.deps.checkAuth("claude-code");
    await fm.profileSignIns.deps.checkAuth("claude-code", "other");
    expect(run).toHaveBeenNthCalledWith(1, ["claude", "auth", "status"], expect.any(Number), expect.any(Object));
    expect(run).toHaveBeenNthCalledWith(2, ["claude", "--settings", '{"env":{"CLAUDE_CODE_OAUTH_TOKEN":""}}', "auth", "status"],
      expect.any(Number), expect.objectContaining({ CLAUDE_CONFIG_DIR: named }));
  } finally { setAuthCheckRunnerForTests(null); }
});

it.each(["oauth_token", "api_key"])("a working %s satisfies the checklist but cannot complete usage sign-in", async method => {
  const { setAuthCheckRunnerForTests } = await import("../src/login-flows.js");
  const { readPendingBackendSignIns, writePendingBackendSignIns } = await import("../src/backend-signin-pending.js");
  const key = method === "oauth_token" ? "CLAUDE_CODE_OAUTH_TOKEN" : "ANTHROPIC_API_KEY";
  vi.stubEnv(key, token);
  writePendingBackendSignIns(root, { version: 1, selected: ["claude-code"], pending: ["claude-code"] });
  const c = fm.browserBackendSignIns, owner = {};
  const start = vi.fn();
  c.deps.current = () => true;
  c.deps.installed = async () => ["claude-code"];
  c.deps.changed = () => {};
  c.deps.transport = () => ({ start, capture: async () => "", status: async () => ({ alive: true }), close: async () => {} });
  setAuthCheckRunnerForTests(async (_argv, _ms, env) => {
    const loggedIn = !!(env ?? process.env)[key];
    return { code: loggedIn ? 0 : 1, output: JSON.stringify({ loggedIn, authMethod: method }) };
  });
  try {
    expect(await c.refresh(owner)).toMatchObject({ ready: true, pending: [], states: { "claude-code": "valid" }, claudeAgentOnly: true });
    await c.begin(owner, "claude-code");
    expect(start).toHaveBeenCalledOnce();
    expect((await c.refresh(owner, true)).pending).toEqual([]);
    await c.cancel(owner);
    expect(readPendingBackendSignIns(root).pending).toEqual([]);
    vi.stubEnv(key, undefined);
    expect((await c.refresh(owner, true)).pending).toEqual(["claude-code"]);
  } finally { setAuthCheckRunnerForTests(null); await c.close(); }
});

it.each([null, "other"])("a completed Claude login recovers only subscription agents on profile %s", async profile => {
  const dir = profile ? credentialProfileStoreHome(root, "claude-code", profile) : home;
  mkdirSync(dir, { recursive: true });
  fm.browserSignInOwnerCurrent = () => true;
  fm.modelsAfterSignIn = fm.keepAliveAfterSignIn = fm.usageAfterSignIn = () => {};
  Object.defineProperty(fm, "backendAvailability", { value: { refresh: async () => {} } });
  const recover = fm.recoverBackendInstances = vi.fn(async () => {});
  const service = profile ? fm.profileSignIns : fm.browserBackendSignIns;
  const done = () => service.deps.changed({ backend: "claude-code", profile, phase: "done" }, {}, true);
  const settings = join(dir, "settings.json");
  writeFileSync(settings, JSON.stringify({ env: { CLAUDE_CODE_OAUTH_TOKEN: token } }));
  done();
  expect(recover).not.toHaveBeenCalled();
  rmSync(settings);
  done();
  expect(recover).toHaveBeenCalledExactlyOnceWith("claude-code", undefined, profile);
  await service.close();
});
