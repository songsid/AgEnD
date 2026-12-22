/**
 * M-4946: Antigravity 1.6.1 quota-limit menu, composer foreign-draft guard, and AI account limit pause.
 * - Real captured agy 1.6.1 Quota limit reached menu (Rules 4 & 11): detected structurally, closed with Escape (never
 *   Enter / Upgrade / AI credits), pauses only this instance (reason: "quota" → Needs you "AI account limit") without
 *   overwriting other pools (e.g. Gemini) on the same profile in Usage.
 * - Idle composer & foreign-draft guard (DoD #2 & Rule 12): idleComposerReady fails closed on the quota menu or any
 *   unknown overlay below the composer; clearRestoredInputDraft holds delivery with foreign-draft if the composer
 *   contains text AgEnD did not type (e.g. prefilled "/upgrade" or a user draft) — zero paste, zero Enter.
 */
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AntigravityBackend,
  agyDraftShows,
  agyInputDraft,
  agyQuotaLimitDialogActive,
  agyQuotaLimitReset,
  readAgyInputBox,
} from "../src/backend/antigravity.js";
import { Daemon } from "../src/daemon.js";
import { InstanceLifecycle, type IncidentEventSource, type LifecycleContext } from "../src/instance-lifecycle.js";
import { clearProviderRateLimitsForTests, getProviderRateLimit } from "../src/usage/provider-alerts.js";

const RULE = "─".repeat(120);
const QUOTA_MENU_PANE = readFileSync(join(process.cwd(), "tests/fixtures/agy-1.6.1-quota-limit-menu.pane.txt"), "utf8");
const QUOTA_MENU_ADD_CREDITS = QUOTA_MENU_PANE
  .replace("  Use AI credits\n  Use existing AI credits when plan quota runs out", "  Add AI credits\n  Purchase top-up credits in your browser");
const CLOSED_QUOTA_PANE = QUOTA_MENU_PANE.slice(0, QUOTA_MENU_PANE.indexOf("Antigravity CLI  quota limit reached")) + "Context 30% used\n";
const IDLE_EMPTY_PANE = `  Done.\n\n${RULE}\n>\n${RULE}\nContext 30% used\n`;
const PREFILLED_UPGRADE_PANE = `  Done.\n\n${RULE}\n> /upgrade\n${RULE}\nContext 30% used\n`;
const UNKNOWN_OVERLAY_PANE = `  Done.\n\n${RULE}\n>\n${RULE}\nNew unexpected CLI modal\n> Confirm paid action\n  Cancel\n`;

const dirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

beforeEach(() => clearProviderRateLimitsForTests());
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("M-4946: agy 1.6.1 Quota limit reached menu detector & dialogs", () => {
  const backend = new AntigravityBackend("/tmp");

  it("matches the real agy 1.6.1 quota-limit menu (both Use AI credits and Add AI credits variants)", () => {
    expect(agyQuotaLimitDialogActive(QUOTA_MENU_PANE)).toBe(true);
    expect(agyQuotaLimitDialogActive(QUOTA_MENU_ADD_CREDITS)).toBe(true);
    expect(agyQuotaLimitReset(QUOTA_MENU_PANE)).toEqual({ at: "Dec 28 at 1:07 AM" });
  });

  it("rejects closed pane, quoted menu inside code fence, and stale menu above a live composer", () => {
    expect(agyQuotaLimitDialogActive(CLOSED_QUOTA_PANE)).toBe(false);
    expect(agyQuotaLimitDialogActive(IDLE_EMPTY_PANE)).toBe(false);
    const fenced = "```\n" + QUOTA_MENU_PANE.slice(QUOTA_MENU_PANE.indexOf("Quota limit reached"));
    expect(agyQuotaLimitDialogActive(fenced)).toBe(false);
    const aboveComposer = QUOTA_MENU_PANE + `\n${RULE}\n>\n${RULE}\nContext 30% used\n`;
    expect(agyQuotaLimitDialogActive(aboveComposer)).toBe(false);
  });

  it("runtime dialog sends Escape only (never Enter), blocks delivery, and pauses with accountCap: false", () => {
    const dialog = backend.getRuntimeDialogs().find(d => d.autoResolutionKey === "antigravity-quota-limit");
    expect(dialog).toBeDefined();
    expect(dialog!.keys).toEqual(["Escape"]);
    expect(dialog!.blocksDelivery).toBe(true);
    expect(dialog!.inputBlocked).toBe(true);
    expect(dialog!.verifyAfterKeys).toBe(true);
    expect(dialog!.answeredByAgend).toBe(true);
    expect(dialog!.isActive!(QUOTA_MENU_PANE)).toBe(true);
    expect(dialog!.dismissIncident?.type).toBe("quota");
    expect(dialog!.dismissIncident?.action).toBe("pause");
    expect(dialog!.dismissIncident?.accountCap).toBe(false);
    const notice = typeof dialog!.dismissIncident?.notice === "function"
      ? dialog!.dismissIncident.notice(QUOTA_MENU_PANE)
      : dialog!.dismissIncident?.notice;
    expect(notice).toContain("Antigravity");
    expect(notice).toContain("Dec 28 at 1:07 AM");
  });

  it("startup dialog holds the quota-limit menu without sending keys", () => {
    const dialog = backend.getStartupDialogs().find(d => d.autoResolutionKey === "antigravity-quota-limit");
    expect(dialog).toBeDefined();
    expect(dialog!.holdOnly).toBe(true);
    expect(dialog!.keys).toEqual([]);
    expect(dialog!.blocksDelivery).toBe(true);
    expect(dialog!.isActive!(QUOTA_MENU_PANE)).toBe(true);
  });
});

describe("M-4946: idle composer readiness & foreign-draft protection (DoD #2 & Rule 12)", () => {
  const backend = new AntigravityBackend("/tmp");

  it("idleComposerReady passes on empty composer, fails closed on quota menu and unknown bottom overlays", () => {
    expect(backend.idleComposerReady(IDLE_EMPTY_PANE)).toBe(true);
    expect(backend.idleComposerReady(CLOSED_QUOTA_PANE)).toBe(true);
    expect(readAgyInputBox(QUOTA_MENU_PANE)).toBeNull();
    expect(backend.idleComposerReady(QUOTA_MENU_PANE)).toBe(false);
    expect(readAgyInputBox(UNKNOWN_OVERLAY_PANE)).toBeNull();
    expect(backend.idleComposerReady(UNKNOWN_OVERLAY_PANE)).toBe(false);
  });

  it("agyInputDraft distinguishes empty box, prefilled /upgrade, and agyDraftShows exact ownership", () => {
    expect(agyInputDraft(IDLE_EMPTY_PANE)).toEqual({ rows: [], width: 120 });
    const draft = agyInputDraft(PREFILLED_UPGRADE_PANE);
    expect(draft).toEqual({ rows: ["/upgrade"], width: 120 });
    expect(agyDraftShows(draft!, "hello from AgEnD")).toBe(false);
    expect(agyDraftShows(draft!, "/upgrade")).toBe(true);
    expect(agyInputDraft(QUOTA_MENU_PANE)).toBeNull();
  });

  it("Daemon.clearRestoredInputDraft refuses foreign /upgrade in composer without pasting or pressing Enter", async () => {
    const dir = tempDir("agend-m4946-foreign-");
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const daemon = new Daemon("agy-m4946", {
      working_directory: dir,
      backend: "antigravity",
      restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 },
      context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 },
      log_level: "silent",
    } as any, dir, false, backend, undefined, { child: () => logger } as any) as any;

    const sendKeySequence = vi.fn(async () => true);
    const sendSpecialKey = vi.fn(async () => true);
    const pasteBuffer = vi.fn(async () => true);
    daemon.tmux = {
      capturePane: vi.fn(async () => PREFILLED_UPGRADE_PANE),
      sendKeySequence,
      sendSpecialKey,
      pasteBuffer,
    };

    const result = await daemon.clearRestoredInputDraft(false, () => true);
    expect(result).toBe("foreign-draft");
    expect(sendKeySequence).not.toHaveBeenCalled();
    expect(sendSpecialKey).not.toHaveBeenCalled();
    expect(pasteBuffer).not.toHaveBeenCalled();
  });

  it("Daemon.clearRestoredInputDraft rejects real agy 1.6.1 > /upgrade + slash dropdown as foreign-draft (0 keys) and fails closed on quota menu TOCTOU", async () => {
    const SLASH_DROPDOWN_PANE = readFileSync(join(import.meta.dirname, "fixtures/agy-1.6.1-slash-upgrade-dropdown.pane.txt"), "utf8");

    expect(backend.idleComposerReady(SLASH_DROPDOWN_PANE)).toBe(false);
    expect(agyInputDraft(SLASH_DROPDOWN_PANE)).toEqual({ rows: ["/upgrade"], width: 120 });

    const makeDaemon = (name: string, pane: string) => {
      const dir = tempDir(`agend-m4946-${name}-`);
      const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
      const d = new Daemon(`agy-m4946-${name}`, {
        working_directory: dir,
        backend: "antigravity",
        restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 },
        context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 },
        log_level: "silent",
      } as any, dir, false, backend, undefined, { child: () => logger } as any) as any;
      const sendKeySequence = vi.fn(async () => true);
      const sendSpecialKey = vi.fn(async () => true);
      const pasteBuffer = vi.fn(async () => true);
      d.tmux = { capturePane: vi.fn(async () => pane), sendKeySequence, sendSpecialKey, pasteBuffer };
      return { d, sendKeySequence, sendSpecialKey, pasteBuffer };
    };

    // 1. Real agy 1.6.1 capture with "> /upgrade" + slash autocomplete dropdown -> foreign-draft, 0 keys.
    const slash = makeDaemon("slash-dropdown", SLASH_DROPDOWN_PANE);
    expect(await slash.d.clearRestoredInputDraft(false, () => true)).toBe("foreign-draft");
    expect(slash.sendKeySequence).not.toHaveBeenCalled();
    expect(slash.sendSpecialKey).not.toHaveBeenCalled();
    expect(slash.pasteBuffer).not.toHaveBeenCalled();

    // 2. Even if the composer text above the dropdown matched a remembered paste, never send clear keys into an active overlay.
    const slashOwned = makeDaemon("slash-dropdown-owned", SLASH_DROPDOWN_PANE);
    slashOwned.d.rememberPaste("/upgrade", slashOwned.d.spawnGeneration);
    expect(await slashOwned.d.clearRestoredInputDraft(false, () => true)).toBe("unreadable");
    expect(slashOwned.sendKeySequence).not.toHaveBeenCalled();

    // 3. Quota limit menu TOCTOU under write lock (empty composer above menu) -> unreadable, 0 keys.
    const quotaToctou = makeDaemon("quota-menu-toctou", QUOTA_MENU_PANE);
    expect(agyInputDraft(QUOTA_MENU_PANE)).toBeNull();
    expect(await quotaToctou.d.clearRestoredInputDraft(false, () => true)).toBe("unreadable");
    expect(quotaToctou.sendKeySequence).not.toHaveBeenCalled();
    expect(quotaToctou.sendSpecialKey).not.toHaveBeenCalled();
    expect(quotaToctou.pasteBuffer).not.toHaveBeenCalled();
  });

  it("Daemon.clearRestoredInputDraft clears a provably AgEnD-owned restored paste", async () => {
    const dir = tempDir("agend-m4946-owned-");
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const daemon = new Daemon("agy-m4946-owned", {
      working_directory: dir,
      backend: "antigravity",
      restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 },
      context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 },
      log_level: "silent",
    } as any, dir, false, backend, undefined, { child: () => logger } as any) as any;

    const ownPaste = "[agend-delivery-id:11111111-1111-4111-8111-111111111111]";
    daemon.rememberPaste(ownPaste, daemon.spawnGeneration);
    let pane = `  Done.\n\n${RULE}\n> ${ownPaste}\n${RULE}\nContext 30% used\n`;
    const sendKeySequence = vi.fn(async () => {
      pane = IDLE_EMPTY_PANE;
      return true;
    });
    daemon.tmux = {
      capturePane: vi.fn(async () => pane),
      sendKeySequence,
    };

    const result = await daemon.clearRestoredInputDraft(false, () => true);
    expect(result).toBe("clear");
    expect(sendKeySequence).toHaveBeenCalledWith(["C-u", "C-k", "BSpace", "DC"]);
  });
});

describe("M-4946: quota error pattern, single-emit dedup, and per-instance pause without overwriting Gemini Usage", () => {
  const backend = new AntigravityBackend("/tmp");

  it("matches the anchored ⚠ plan quota limit line with action: pause and accountCap: false, ignoring chat prose", () => {
    const patterns = backend.getErrorPatterns();
    const warnLine = "⚠ You've reached your Google AI Ultra quota limit. Resets Dec 28 at 1:07 AM.";
    const hit = patterns.find(p => p.pattern.test(warnLine));
    expect(hit).toBeDefined();
    expect(hit!.type).toBe("quota");
    expect(hit!.action).toBe("pause");
    expect(hit!.accountCap).toBe(false);
    const match = warnLine.match(hit!.pattern)!;
    expect(hit!.formatMessage!(match)).toBe("You've reached your Google AI Ultra quota limit. Resets Dec 28 at 1:07 AM.");
    expect(hit!.notice!(match)).toContain("Dec 28 at 1:07 AM");

    // All four binary variants in agy 1.6.1 (with/without plan name, with/without reset time).
    for (const line of [
      " ⚠ You've reached your Google AI Ultra quota limit. Resets Dec 28 at 1:07 AM.",
      " ⚠ You've reached your Google AI Ultra quota limit.",
      " ⚠ You've reached your quota limit. Resets Dec 28 at 1:07 AM.",
      " ⚠ You've reached your quota limit.",
    ]) {
      expect(`${line}\n`.match(hit!.pattern), line).not.toBeNull();
    }

    // Quoted chat prose without the warning glyph must NOT match.
    expect(patterns.some(p => p.pattern.test("  You've reached your Google AI Ultra quota limit."))).toBe(false);
    expect(patterns.some(p => p.pattern.test("> You've reached your Google AI Ultra quota limit."))).toBe(false);
  });

  it("emitDismissIncident emits pause once and rebases quota error counts so the line above the closed menu does not double-fire", () => {
    const dir = tempDir("agend-m4946-dedup-");
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const daemon = new Daemon("agy-m4946-dedup", {
      working_directory: dir,
      backend: "antigravity",
      restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 },
      context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 },
      log_level: "silent",
    } as any, dir, false, backend, undefined, { child: () => logger } as any) as any;

    const events: Array<{ type: string; action: string; accountCap?: boolean; notice?: string }> = [];
    daemon.on("pty_error", (e: any) => events.push({ type: e.type, action: e.action, accountCap: e.accountCap, notice: e.notice }));

    const dialog = backend.getRuntimeDialogs().find(d => d.autoResolutionKey === "antigravity-quota-limit")!;
    const patterns = backend.getErrorPatterns();
    daemon.emitDismissIncident(dialog, QUOTA_MENU_PANE, CLOSED_QUOTA_PANE, patterns);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "quota", action: "pause", accountCap: false });
    expect(events[0]!.notice).toContain("Dec 28 at 1:07 AM");

    // Subsequent error scan on CLOSED_QUOTA_PANE (which still holds the ⚠ line above the closed menu) must NOT emit a second event.
    daemon.evaluateErrorPatterns(CLOSED_QUOTA_PANE, patterns, backend.getReadyPattern(), Date.now() + 600_000, backend.getBusyPattern());
    expect(events).toHaveLength(1);
  });

  it("InstanceLifecycle pauses the instance on accountCap: false without overwriting antigravity:han Usage row; account-wide cap still sets overlay", async () => {
    const dir = tempDir("agend-m4946-lifecycle-");
    const requestPauseWhenIdle = vi.fn();
    const notifyIncident = vi.fn();
    const daemon = Object.assign(new EventEmitter(), {
      requestPauseWhenIdle,
      usesNativePane: () => false,
    }) as unknown as IncidentEventSource & EventEmitter;
    const ctx = {
      fleetConfig: {
        instances: {
          "agy-opus": {
            working_directory: dir,
            backend: "antigravity",
            credential_profile: "Han",
          },
        },
        defaults: {},
      },
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      eventLog: null,
      isPlannedRestart: () => false,
      notifyInstanceTopic: notifyIncident,
      webhookEmit: vi.fn(),
      clearCancelButton: vi.fn(),
      checkModelFailover: vi.fn(),
      restartSingleInstance: async () => {},
      getInstanceDir: (n: string) => join(dir, n),
    } as unknown as LifecycleContext;
    const lifecycle = new InstanceLifecycle(ctx);
    lifecycle.attachIncidentHandlers("agy-opus", daemon, { backend: "antigravity", profile: "Han" });

    // 1. Per-pool plan quota limit (accountCap: false): pauses ONLY this instance, does NOT set account-wide Usage overlay.
    daemon.emit("pty_error", {
      name: "agy-opus",
      type: "quota",
      action: "pause",
      accountCap: false,
      message: "Antigravity quota limit reached — paused",
      notice: "⚠️ Antigravity quota limit reached — paused",
    });
    await new Promise(r => setTimeout(r, 20));
    expect(requestPauseWhenIdle).toHaveBeenCalledWith({ reason: "quota" });
    expect(getProviderRateLimit("antigravity:han")).toBeNull();
    expect(getProviderRateLimit("antigravity")).toBeNull();

    // 2. Hidden account-wide cap (accountCap omitted): STILL sets the Usage overlay as before.
    daemon.emit("pty_error", {
      name: "agy-opus",
      type: "quota",
      action: "notify",
      message: "Individual quota reached. Resets in 10h.",
    });
    await new Promise(r => setTimeout(r, 20));
    expect(getProviderRateLimit("antigravity:han")?.message).toBe("Individual quota reached. Resets in 10h.");
  });
});
