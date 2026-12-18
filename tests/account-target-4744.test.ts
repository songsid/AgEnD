import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { removeScratchDirSync } from "./helpers/fleet-scratch-dir.js";
import { loadFleetConfig } from "../src/config.js";
import { normalizeSettingsInstancePatch } from "../src/settings-instance-patch.js";
import { credentialProfileLaunch, instanceCredentialProfile } from "../src/backend/credential-profile.js";
import { InstanceLifecycle, type LifecycleContext } from "../src/instance-lifecycle.js";
import * as usage from "../src/usage/providers.js";
import * as credentials from "../src/claude-credential-launch.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "agend-target-"));
  vi.stubEnv("AGEND_HOME", root);
  vi.stubEnv("HOME", root);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  removeScratchDirSync(root);
});

for (const backend of ["antigravity", "codex", "claude-code"]) {
  it.each([["default", null], [null, "work"], ["other", "other"]] as const)(
    backend + " saves %s with a named Fleet default and launches on %s",
    (choice, expected) => {
      const options = (credential_profile: string | null) => ({ backend_options: { [backend]: { credential_profile } } });
      const saved = normalizeSettingsInstancePatch({ backend, working_directory: root, ...options("old") }, options(choice));
      expect(saved.backend_options?.[backend]?.credential_profile).toBe(choice ?? undefined);
      const path = join(root, "fleet.yaml");
      writeFileSync(path, JSON.stringify({ defaults: options("work"), instances: { desk: saved } }));
      const config = loadFleetConfig(path);
      const profile = instanceCredentialProfile(config.instances.desk, undefined, backend);
      expect(profile).toBe(expected);
      const launch = credentialProfileLaunch(root, backend, profile ?? "default");
      if (!expected) { expect(launch).toBeNull(); return; }
      const home = join(root, "credential-profiles", backend, expected);
      if (backend === "antigravity") {
        expect(launch?.args[0]).toBe("--app_data_dir");
        expect(resolve(root, ".gemini", launch!.args[1]!)).toBe(home);
      } else {
        expect(launch?.args).toEqual([]);
        expect(launch?.env[backend === "codex" ? "CODEX_HOME" : "CLAUDE_CONFIG_DIR"]).toBe(home);
      }
    });
}

const percent = (used: number) => ({ status: "ok" as const,
  metrics: [{ type: "percent" as const, label: "Weekly", used, windowMs: 604800000 }] });

function incident(backend: string, windowsVerifier?: () => Promise<"available">) {
  const ctx = {
    fleetConfig: { instances: windowsVerifier ? { remote: { backend, runtime: "windows" } } : {}, defaults: {} },
    verifyClaudeQuota: windowsVerifier, verifyCodexQuota: windowsVerifier,
    logger: { info() {}, warn() {}, debug() {}, error() {} },
    isPlannedRestart: () => false, notifyInstanceTopic: vi.fn(), webhookEmit: vi.fn(),
    clearCancelButton: vi.fn(), checkModelFailover() {}, getInstanceDir: (n: string) => join(root, n),
    credentialProfileOf: () => "edited-after-launch",
  } as unknown as LifecycleContext;
  const lifecycle = new InstanceLifecycle(ctx);
  return (name: string, profile: string | null | undefined) => {
    const daemon = Object.assign(new EventEmitter(), { requestPauseWhenIdle: vi.fn() });
    lifecycle.attachIncidentHandlers(name, daemon as never, profile === undefined ? undefined : { backend, profile });
    daemon.emit("pty_error", { name, type: "quota", action: "pause", message: "Quota reached" });
    return daemon.requestPauseWhenIdle;
  };
}

for (const backend of ["codex", "claude-code"]) {
  it(backend + " keeps a Windows quota pause without consulting the host login", async () => {
    const verifyHost = vi.fn(async () => "available" as const);
    // A Windows runner without the native pane adapter reaches the ordinary quota gate.
    const pause = incident(backend, verifyHost)("remote", null);
    await vi.waitFor(() => expect(pause).toHaveBeenCalledWith({ reason: "quota" }));
    expect(verifyHost).not.toHaveBeenCalled();
  });
  it(backend + " shares probes only within a launch account and preserves named alerts", async () => {
    const provider = vi.spyOn(usage, backend === "codex" ? "fetchCodexUsage" : "fetchClaudeUsage")
      .mockImplementation(async (home?: string) => home ? percent(100) : percent(10));
    const alert = incident(backend);
    const shared = alert("shared", null), a = alert("one", "A"), alsoA = alert("two", "A"), b = alert("three", "B");
    await vi.waitFor(() => expect(b).toHaveBeenCalled());
    expect(a).toHaveBeenCalled();
    expect(alsoA).toHaveBeenCalled();
    expect(shared).not.toHaveBeenCalled();
    expect(provider.mock.calls.map(c => c[0])).toEqual([undefined, ...["A", "B"].map(n => join(root, "credential-profiles", backend, n))]);
    if (backend === "claude-code") expect(provider).toHaveBeenCalledWith(expect.any(String), { profile: "B" });
  });
  it(backend + " keeps the CLI evidence when its own account has no report", async () => {
    const provider = vi.spyOn(usage, backend === "codex" ? "fetchCodexUsage" : "fetchClaudeUsage")
      .mockResolvedValue({ status: "ok", metrics: [] });
    const pause = incident(backend)("empty", "A");
    await vi.waitFor(() => expect(pause).toHaveBeenCalled());
    expect(provider).toHaveBeenCalledTimes(1);
  });
}
it("a managed Claude API key never borrows the separate usage login", async () => {
  vi.spyOn(credentials, "claudeSubscriptionSuppressed").mockReturnValue(true);
  const provider = vi.spyOn(usage, "fetchClaudeUsage").mockResolvedValue(percent(5));
  const pause = incident("claude-code")("api", "A");
  await vi.waitFor(() => expect(pause).toHaveBeenCalled());
  expect(provider).not.toHaveBeenCalled();
});
it("an unbound agent never borrows the shared account", async () => {
  const provider = vi.spyOn(usage, "fetchClaudeUsage").mockResolvedValue(percent(5));
  const pause = incident("claude-code")("missing", undefined);
  await vi.waitFor(() => expect(pause).toHaveBeenCalled());
  expect(provider).not.toHaveBeenCalled();
});
