/**
 * M-4829: When the default Claude login uses an AgEnD-managed setup-token (or API key) in
 * `<dataDir>/credential-vault/claude.sqlite`, adding another CLI (e.g. Antigravity) in
 * Settings -> Accounts refreshes `BrowserBackendSignIns`. Previously both `checkAuth`
 * (clean-env `claude auth status`) and `checkClaudeAgentAuth` (ambient `claude auth status`)
 * missed the vault credential and returned "invalid", writing `pending: ["claude-code"]` into
 * `backend-signin-pending.json` and raising a false "Claude Code needs connecting" in Needs you.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FleetManager } from "../src/fleet-manager.js";
import { ClaudeCredentialVault } from "../src/claude-credential-vault.js";
import { readPendingBackendSignIns, writePendingBackendSignIns } from "../src/backend-signin-pending.js";
import { setAuthCheckRunnerForTests } from "../src/login-flows.js";
import { WebSessionStore, tokenEpoch } from "../src/web-session.js";

const actor = { adapterId: "web", userId: "tester" };
const fakeToken = "sk-ant-oat01-" + "m".repeat(40);
const rigs: Array<{ fm: any; dir: string }> = [];

afterEach(async () => {
  setAuthCheckRunnerForTests(null);
  for (const h of rigs.splice(0)) {
    await h.fm.browserBackendSignInsInstance?.close();
    await h.fm.stopNeedsYou();
    rmSync(h.dir, { recursive: true, force: true });
  }
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function createRig(initialPending: { selected: ("claude-code" | "antigravity")[]; pending: ("claude-code" | "antigravity")[] }) {
  const dir = mkdtempSync(join(tmpdir(), "agend-m4829-"));
  writePendingBackendSignIns(dir, { version: 1, ...initialPending });
  const fm = new FleetManager(dir) as any;
  fm.fleetConfig = { defaults: {}, instances: {} };
  const sessions = new WebSessionStore({});
  fm.webSessions = sessions;
  Object.defineProperty(fm, "webToken", { get: () => "scratch-token" });
  const owner = sessions.create({ tier: "admin", surface: "local", label: "Scratch browser", tokenEpoch: tokenEpoch("scratch-token") }).record;
  vi.spyOn(fm, "isCliInstalled").mockReturnValue(true);
  vi.spyOn(fm, "isCliInstalledOffLoop").mockResolvedValue(true);
  rigs.push({ fm, dir });
  return { fm, dir, owner };
}

function writeVault(
  dir: string,
  state: "saved-unverified" | "verified" | "unknown" | "needs-replacement" | "removed" | "subscription",
  kind: "setup-token" | "api-key" = "setup-token",
) {
  const vault = new ClaudeCredentialVault(dir);
  try {
    const meta = vault.write(null, 0, state === "subscription" ? "subscription" : { kind, value: fakeToken }, actor);
    if (state === "verified" || state === "unknown" || state === "needs-replacement") {
      vault.observeRequest(null, meta.id, meta.revision, kind, {
        at: 10,
        outcome: state === "verified" ? "success" : state === "unknown" ? "unknown" : "auth-error",
      });
    }
    if (state === "removed") vault.write(null, meta.revision, null, actor);
    return meta;
  } finally {
    vault.close();
  }
}

describe("M-4829: default Claude managed setup-token / API key satisfies sign-in checklist", () => {
  it.each([
    ["setup-token", "verified"],
    ["setup-token", "saved-unverified"],
    ["setup-token", "unknown"],
    ["api-key", "verified"],
  ] as const)(
    "adding Antigravity while default Claude uses a %s (%s) never marks claude-code pending",
    async (kind, state) => {
      const { fm, dir, owner } = createRig({ selected: ["claude-code"], pending: [] });
      writeVault(dir, state, kind);

      const probed: string[][] = [];
      setAuthCheckRunnerForTests(async argv => {
        probed.push(argv);
        // Host `~/.claude/.credentials.json` is signed out; Antigravity is signed in.
        if (argv[0] === "claude") return { code: 1, output: '{"loggedIn":false}' };
        return { code: 0, output: "ok" };
      });

      const view = await fm.browserBackendSignIns.add(owner, ["antigravity"]);
      expect(view.selected).toEqual(["claude-code", "antigravity"]);
      expect(view.pending).toEqual([]);
      expect(view.states["claude-code"]).toBe("valid");
      expect(view.states["antigravity"]).toBe("valid");
      expect(view.claudeAgentOnly).toBeUndefined();
      // Vault metadata decided Claude without spawning `claude auth status`.
      expect(probed.some(argv => argv[0] === "claude")).toBe(false);
      expect(readPendingBackendSignIns(dir)).toEqual({
        version: 1,
        selected: ["claude-code", "antigravity"],
        pending: [],
      });
      expect(fm.needsYouBackendSignIns()).toEqual([]);
    },
  );

  it("suppresses a stale persisted pending claude-code item in Needs you immediately and clears it on refresh", async () => {
    const { fm, dir, owner } = createRig({
      selected: ["claude-code", "antigravity"],
      pending: ["claude-code"],
    });
    writeVault(dir, "verified", "setup-token");

    // Even before any browser hits GET /ui/browser-backend-signins, Needs you hides the false item.
    expect(fm.needsYouBackendSignIns()).toEqual([]);

    setAuthCheckRunnerForTests(async argv => (argv[0] === "claude" ? { code: 1, output: '{"loggedIn":false}' } : { code: 0, output: "ok" }));
    const poke = vi.fn();
    fm.needsYou = { poke, stop: async () => {} };

    const view = await fm.browserBackendSignIns.refresh(owner);
    expect(view.pending).toEqual([]);
    expect(readPendingBackendSignIns(dir).pending).toEqual([]);
    expect(poke).toHaveBeenCalled();
  });

  it("keeps claude-code pending when the managed credential needs replacement, was removed, or the vault is unreadable (never falls back to suppressed subscription)", async () => {
    setAuthCheckRunnerForTests(async () => ({ code: 0, output: '{"loggedIn":true,"authMethod":"claude.ai"}' }));

    // 1. needs-replacement
    const r1 = createRig({ selected: ["claude-code"], pending: ["claude-code"] });
    writeVault(r1.dir, "needs-replacement");
    const v1 = await r1.fm.browserBackendSignIns.refresh(r1.owner);
    expect(v1.states["claude-code"]).toBe("invalid");
    expect(v1.pending).toEqual(["claude-code"]);
    expect(r1.fm.needsYouBackendSignIns().map((i: any) => i.backend)).toEqual(["claude-code"]);

    // 2. removed managed tombstone (kind: null)
    const r2 = createRig({ selected: ["claude-code"], pending: ["claude-code"] });
    writeVault(r2.dir, "removed");
    const v2 = await r2.fm.browserBackendSignIns.refresh(r2.owner);
    expect(v2.states["claude-code"]).toBe("invalid");
    expect(v2.pending).toEqual(["claude-code"]);
    expect(r2.fm.needsYouBackendSignIns().map((i: any) => i.backend)).toEqual(["claude-code"]);

    // 3. unreadable/corrupt vault fails closed (never falls back to suppressed subscription)
    const r3 = createRig({ selected: ["claude-code"], pending: ["claude-code"] });
    mkdirSync(join(r3.dir, "credential-vault"), { recursive: true, mode: 0o700 });
    writeFileSync(join(r3.dir, "credential-vault", "claude.sqlite"), "not-a-sqlite-db", { mode: 0o600 });
    const v3 = await r3.fm.browserBackendSignIns.refresh(r3.owner);
    expect(v3.states["claude-code"]).toBe("invalid");
    expect(v3.pending).toEqual(["claude-code"]);
  });

  it("changeClaudeCredential invalidates cached checklist state and pokes Needs you so a non-forced refresh clears pending", async () => {
    const { fm, dir, owner } = createRig({ selected: ["claude-code"], pending: ["claude-code"] });
    const first = writeVault(dir, "needs-replacement");
    setAuthCheckRunnerForTests(async () => ({ code: 1, output: '{"loggedIn":false}' }));
    const poke = vi.fn();
    fm.needsYou = { poke, stop: async () => {} };
    fm.usageAfterSignIn = () => {};
    fm.forgetSignInIdentities = () => {};

    const before = await fm.browserBackendSignIns.refresh(owner);
    expect(before.pending).toEqual(["claude-code"]);
    poke.mockClear();

    // Replace the broken token through FleetManager.changeClaudeCredential (real production path).
    await fm.changeClaudeCredential(
      null,
      first.revision,
      { kind: "setup-token", value: "sk-ant-oat01-" + "n".repeat(40) },
      actor,
      {},
      () => true,
    );
    expect(poke).toHaveBeenCalled();
    expect(fm.needsYouBackendSignIns()).toEqual([]);

    // Non-forced refresh re-scans because changeClaudeCredential invalidated the cached scan.
    const after = await fm.browserBackendSignIns.refresh(owner);
    expect(after.states["claude-code"]).toBe("valid");
    expect(after.pending).toEqual([]);
    expect(readPendingBackendSignIns(dir).pending).toEqual([]);
  });

  it("control (#5180): without a vault record, an ambient env setup-token still satisfies the checklist with claudeAgentOnly", async () => {
    vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", fakeToken);
    const { fm, dir, owner } = createRig({ selected: ["claude-code"], pending: ["claude-code"] });

    setAuthCheckRunnerForTests(async (_argv, _ms, env) => {
      const hasEnvToken = !!(env ?? process.env).CLAUDE_CODE_OAUTH_TOKEN;
      return { code: hasEnvToken ? 0 : 1, output: JSON.stringify({ loggedIn: hasEnvToken, authMethod: hasEnvToken ? "oauth_token" : "none" }) };
    });

    const view = await fm.browserBackendSignIns.refresh(owner);
    expect(view.states["claude-code"]).toBe("valid");
    expect(view.pending).toEqual([]);
    expect(view.claudeAgentOnly).toBe(true);
    expect(readPendingBackendSignIns(dir).pending).toEqual([]);
  });
});
