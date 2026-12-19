/**
 * M-4835 (follows M-4829 / #5543): When `vault.observeRequest` flips the default (`profile === null`)
 * managed Claude credential verdict (`valid` <-> `invalid`), invalidate `browserBackendSignIns` and
 * poke Needs you so a failing token shows in the checklist / Needs you and recovery clears it
 * without waiting for a forced refresh.
 */
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FleetManager } from "../src/fleet-manager.js";
import { ClaudeCredentialVault } from "../src/claude-credential-vault.js";
import { readPendingBackendSignIns, writePendingBackendSignIns } from "../src/backend-signin-pending.js";
import { setAuthCheckRunnerForTests } from "../src/login-flows.js";
import { WebSessionStore, tokenEpoch } from "../src/web-session.js";

const actor = { adapterId: "web", userId: "tester" };
const fakeToken = "sk-ant-oat01-" + "r".repeat(40);
const rigs: Array<{ fm: any; dir: string }> = [];

afterEach(async () => {
  setAuthCheckRunnerForTests(null);
  for (const h of rigs.splice(0)) {
    await h.fm.browserBackendSignInsInstance?.close();
    await h.fm.stopNeedsYou();
    rmSync(h.dir, { recursive: true, force: true });
  }
  vi.restoreAllMocks();
});

function createRig(selected: ("claude-code" | "antigravity")[] = ["claude-code"]) {
  const dir = mkdtempSync(join(tmpdir(), "agend-m4835-"));
  writePendingBackendSignIns(dir, { version: 1, selected, pending: [] });
  const fm = new FleetManager(dir) as any;
  fm.fleetConfig = { defaults: {}, instances: {} };
  const sessions = new WebSessionStore({});
  fm.webSessions = sessions;
  Object.defineProperty(fm, "webToken", { get: () => "scratch-token" });
  const sessionOwner = sessions.create({ tier: "admin", surface: "local", label: "Scratch browser", tokenEpoch: tokenEpoch("scratch-token") }).record;
  vi.spyOn(fm, "isCliInstalled").mockReturnValue(true);
  vi.spyOn(fm, "isCliInstalledOffLoop").mockResolvedValue(true);
  const poke = vi.fn();
  fm.needsYou = { poke, stop: async () => {} };

  const interactionOwner = { bootId: "boot-m4835", spawnGeneration: 1, launchAttempt: 1, launchFenceEpoch: 0 };
  const daemon = Object.assign(new EventEmitter(), {
    getInteractionSnapshot: () => ({ owner: interactionOwner }),
    getWorkingStateObservation: () => ({ owner: interactionOwner, state: "idle" }),
  });
  fm.daemons.set("agent", daemon);
  fm.listenForWorkingState("agent", daemon);

  rigs.push({ fm, dir });
  return { fm, dir, sessionOwner, daemon, interactionOwner, poke };
}

function saveToken(dir: string, profile: string | null) {
  const vault = new ClaudeCredentialVault(dir);
  try {
    return vault.write(profile, 0, { kind: "setup-token", value: fakeToken }, actor);
  } finally {
    vault.close();
  }
}

describe("M-4835: observeRequest refreshes sign-in checklist and Needs you when default Claude verdict flips", () => {
  it("valid -> auth-error shows claude-code in Needs you and checklist on non-forced refresh; recovery clears both", async () => {
    const { fm, dir, sessionOwner, daemon, interactionOwner, poke } = createRig(["claude-code"]);
    const meta = saveToken(dir, null);
    const binding = { home: dir, profile: null, id: meta.id, revision: meta.revision, kind: "setup-token" as const };
    setAuthCheckRunnerForTests(async () => ({ code: 1, output: '{"loggedIn":false}' }));

    // Initial scan: saved-unverified -> valid, pending empty, cached (refreshed = true).
    const initial = await fm.browserBackendSignIns.refresh(sessionOwner);
    expect(initial.states["claude-code"]).toBe("valid");
    expect(initial.pending).toEqual([]);
    expect(fm.needsYouBackendSignIns()).toEqual([]);
    poke.mockClear();

    // Non-verdict-changing transition (saved-unverified -> verified, still "valid"): does not needlessly poke Needs you.
    daemon.emit("claude_credential_request", { binding, record: { at: 100, outcome: "success" }, owner: interactionOwner });
    expect(poke).not.toHaveBeenCalled();

    // Verdict flips valid -> invalid (auth-error -> needs-replacement): invalidates checklist and pokes Needs you.
    daemon.emit("claude_credential_request", { binding, record: { at: 200, outcome: "auth-error" }, owner: interactionOwner });
    expect(poke).toHaveBeenCalledTimes(1);
    expect(fm.needsYouBackendSignIns().map((item: any) => item.backend)).toEqual(["claude-code"]);

    // Non-forced refresh re-scans (proving invalidate() ran) and persists pending: ["claude-code"].
    const afterError = await fm.browserBackendSignIns.refresh(sessionOwner);
    expect(afterError.states["claude-code"]).toBe("invalid");
    expect(afterError.pending).toEqual(["claude-code"]);
    expect(readPendingBackendSignIns(dir).pending).toEqual(["claude-code"]);
    poke.mockClear();

    // Recovery flips invalid -> valid (needs-replacement -> verified): invalidates checklist and pokes Needs you.
    daemon.emit("claude_credential_request", { binding, record: { at: 300, outcome: "success" }, owner: interactionOwner });
    expect(poke).toHaveBeenCalledTimes(1);
    expect(fm.needsYouBackendSignIns()).toEqual([]);

    // Non-forced refresh re-scans and clears pending on disk.
    const afterRecovery = await fm.browserBackendSignIns.refresh(sessionOwner);
    expect(afterRecovery.states["claude-code"]).toBe("valid");
    expect(afterRecovery.pending).toEqual([]);
    expect(readPendingBackendSignIns(dir).pending).toEqual([]);
  });

  it("ignores named-profile observeRequest transitions and respects dismissed claude-code in Needs you", async () => {
    // 1. Named profile ("work") auth-error does not affect default checklist or poke Needs you.
    const r1 = createRig(["claude-code"]);
    saveToken(r1.dir, null);
    const workMeta = saveToken(r1.dir, "work");
    setAuthCheckRunnerForTests(async () => ({ code: 1, output: '{"loggedIn":false}' }));

    await r1.fm.browserBackendSignIns.refresh(r1.sessionOwner);
    r1.poke.mockClear();

    r1.daemon.emit("claude_credential_request", {
      binding: { home: r1.dir, profile: "work", id: workMeta.id, revision: workMeta.revision, kind: "setup-token" as const },
      record: { at: 100, outcome: "auth-error" },
      owner: r1.interactionOwner,
    });
    expect(r1.poke).not.toHaveBeenCalled();
    expect(r1.fm.needsYouBackendSignIns()).toEqual([]);
    expect((await r1.fm.browserBackendSignIns.refresh(r1.sessionOwner)).pending).toEqual([]);

    // 2. Dismissed claude-code (not in selected) is not re-added to Needs you on auth-error.
    const r2 = createRig([]);
    const defMeta = saveToken(r2.dir, null);
    r2.daemon.emit("claude_credential_request", {
      binding: { home: r2.dir, profile: null, id: defMeta.id, revision: defMeta.revision, kind: "setup-token" as const },
      record: { at: 100, outcome: "auth-error" },
      owner: r2.interactionOwner,
    });
    expect(r2.fm.needsYouBackendSignIns()).toEqual([]);
  });
});
