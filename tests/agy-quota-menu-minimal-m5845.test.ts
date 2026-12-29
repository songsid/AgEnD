/**
 * M-5845 (from M-5844 agy 1.6.5 audit): Antigravity quota/credit recovery menus when "Switch model" is hidden
 * (single selectable model family) and the account has no upgrade link or AI credits — leaving either "Learn more"
 * + "Not now", or "Not now" alone.
 *
 * Composed fixtures (accepted as an exception; replace when a real frame appears):
 * - tests/fixtures/agy-1.6.5-composed-quota-menu-learn-more-only.pane.txt
 * - tests/fixtures/agy-1.6.5-composed-quota-menu-not-now-only.pane.txt
 * Both are composed from the real captured agy 1.6.1 frame (tests/fixtures/agy-1.6.1-quota-limit-menu.pane.txt)
 * plus exact option/title/subtitle strings verified in the agy 1.6.5 binary (sha256 effda636…).
 *
 * Per decision e836a515 (Rules 4, 11, 12):
 * - Only menus whose option rows and subtitles are ALL known are auto-dismissed with Escape (never Enter or any paid
 *   option), pausing this instance with reason "quota" (Needs you "AI account limit") without overwriting Usage pools.
 * - Any unknown option (above Not now, below Not now, or beside a known option) is held under Rule 12 with ZERO keys
 *   pressed (Escape included) while idleComposerReady fails closed.
 */
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AntigravityBackend,
  agyQuotaLimitDialogActive,
  agyQuotaLimitReset,
  readAgyInputBox,
} from "../src/backend/antigravity.js";
import type { RuntimeDialog } from "../src/backend/types.js";
import { Daemon } from "../src/daemon.js";
import { InstanceLifecycle, type IncidentEventSource, type LifecycleContext } from "../src/instance-lifecycle.js";
import { clearProviderRateLimitsForTests, getProviderRateLimit } from "../src/usage/provider-alerts.js";

const RULE = "─".repeat(120);
// Composed fixtures: real agy 1.6.1 frame plus agy 1.6.5 binary strings; replace when a real frame appears.
const LEARN_MORE_PANE = readFileSync(join(process.cwd(), "tests/fixtures/agy-1.6.5-composed-quota-menu-learn-more-only.pane.txt"), "utf8");
const NOT_NOW_ONLY_PANE = readFileSync(join(process.cwd(), "tests/fixtures/agy-1.6.5-composed-quota-menu-not-now-only.pane.txt"), "utf8");
const CLOSED_MINIMAL_PANE = NOT_NOW_ONLY_PANE.slice(0, NOT_NOW_ONLY_PANE.indexOf("Antigravity CLI  quota limit reached")) + "Context 30% used\n";

const matches = (d: RuntimeDialog, pane: string) => (d.isActive ? d.isActive(pane) : d.pattern.test(pane));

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

describe("M-5845: agy quota/credit recovery menus without Switch model or Upgrade", () => {
  const backend = new AntigravityBackend("/tmp");

  it("recognises composed Learn more + Not now and sole Not now fixtures (with and without reset time)", () => {
    expect(agyQuotaLimitDialogActive(LEARN_MORE_PANE)).toBe(true);
    expect(agyQuotaLimitDialogActive(NOT_NOW_ONLY_PANE)).toBe(true);
    expect(agyQuotaLimitReset(LEARN_MORE_PANE)).toEqual({ at: "Dec 28 at 1:07 AM" });
    expect(agyQuotaLimitReset(NOT_NOW_ONLY_PANE)).toEqual({ at: "Dec 28 at 1:07 AM" });

    // Sole Not now without a reset timestamp in the menu.
    const noReset = NOT_NOW_ONLY_PANE.replace("  Wait until quota resets Dec 28 at 1:07 AM\n", "");
    expect(agyQuotaLimitDialogActive(noReset)).toBe(true);
    expect(agyQuotaLimitReset(noReset)).toEqual({ at: "Dec 28 at 1:07 AM" }); // from ⚠ line above

    // Minimal 3-row menu with no ⚠ line and no reset timestamp.
    const bare = [
      "Quota limit reached  (Google Workspace)",
      "> Not now",
      "Keyboard: ↑/↓ Navigate  enter Select  esc Close",
    ].join("\n");
    expect(agyQuotaLimitDialogActive(bare)).toBe(true);
    expect(agyQuotaLimitReset(bare)).toBeUndefined();
  });

  it("recognises known Out of AI credits, Upgrade to keep going, and credit-balance subtitle variants", () => {
    const outOfCredits = [
      RULE,
      ">",
      RULE,
      "Out of AI credits  (Google Workspace)",
      "",
      "> Learn more",
      "  Not now",
      "",
      "Keyboard: ↑/↓ Navigate  enter Select  esc Close",
      "Context 30% used",
    ].join("\n");
    expect(agyQuotaLimitDialogActive(outOfCredits)).toBe(true);
    expect(agyQuotaLimitDialogActive(outOfCredits.replace("> Learn more\n  Not now", "> Not now"))).toBe(true);

    const upgradeToKeepGoing = [
      RULE,
      ">",
      RULE,
      "Upgrade to keep going",
      "",
      "> Upgrade your plan",
      "  Subscribe to a paid consumer plan to unlock access",
      "  Not now",
      "",
      "Keyboard: ↑/↓ Navigate  enter Select  esc Close",
    ].join("\n");
    expect(agyQuotaLimitDialogActive(upgradeToKeepGoing)).toBe(true);

    const withCreditBalance = [
      RULE,
      ">",
      RULE,
      "Quota limit reached  (Google AI Ultra)",
      "",
      "> Use AI credits",
      "  You have 500 AI credits available",
      "  Not now",
      "  Wait until quota resets Dec 28 at 1:07 AM",
      "",
      "Keyboard: ↑/↓ Navigate  enter Select  esc Close",
    ].join("\n");
    expect(agyQuotaLimitDialogActive(withCreditBalance)).toBe(true);

    const dialog = backend.getRuntimeDialogs().find(d => d.autoResolutionKey === "antigravity-quota-limit")!;
    expect(dialog.pattern.test(outOfCredits)).toBe(true);
    expect(dialog.pattern.test(upgradeToKeepGoing)).toBe(true);
  });

  it.each([
    ["Learn more + Not now", LEARN_MORE_PANE],
    ["Not now only", NOT_NOW_ONLY_PANE],
  ])("%s: runtime dialog sends Escape only (never Enter), startup holds, composer fails closed", (_label, pane) => {
    const runtime = backend.getRuntimeDialogs().find(d => d.autoResolutionKey === "antigravity-quota-limit")!;
    expect(runtime.pattern.test(pane)).toBe(true);
    expect(runtime.isActive!(pane)).toBe(true);
    expect(runtime.keys).toEqual(["Escape"]);
    expect(runtime.blocksDelivery).toBe(true);
    expect(runtime.inputBlocked).toBe(true);
    expect(runtime.verifyAfterKeys).toBe(true);
    expect(runtime.answeredByAgend).toBe(true);
    expect(runtime.dismissIncident).toMatchObject({ type: "quota", action: "pause", accountCap: false });

    const startup = backend.getStartupDialogs().find(d => d.autoResolutionKey === "antigravity-quota-limit")!;
    expect(startup.holdOnly).toBe(true);
    expect(startup.keys).toEqual([]);
    expect(startup.isActive!(pane)).toBe(true);

    expect(readAgyInputBox(pane)).toBeNull();
    expect(backend.idleComposerReady(pane)).toBe(false);
  });

  it("Rule 12 hold (Fable probes): unknown options above, below, or beside known options press ZERO keys (Escape included) and keep composer blocked", () => {
    const prefix = `${RULE}\n>\n${RULE}\nAntigravity CLI  quota limit reached\nQuota limit reached  (Google Workspace)\n\n`;
    const suffix = `\nKeyboard: ↑/↓ Navigate  enter Select  esc Close\n\nContext 30% used\n`;

    const probes: Array<[string, string]> = [
      // Fable probe 1: two unknown options above Not now.
      ["two unknown options above Not now", `${prefix}> Enable auto-billing\n  Contact sales\n  Not now\n  Wait until quota resets Dec 28 at 1:07 AM\n${suffix}`],
      // Fable probe 2: one unknown option below Not now (unselected, selected, or after reset subtitle).
      ["one unknown option below Not now (unselected)", `${prefix}> Not now\n  Enable auto-billing\n${suffix}`],
      ["one unknown option below Not now (cursor on unknown)", `${prefix}  Not now\n> Enable auto-billing\n${suffix}`],
      ["one unknown option after Not now reset subtitle", `${prefix}> Not now\n  Wait until quota resets Dec 28 at 1:07 AM\n  Enable auto-billing\n${suffix}`],
      // One unknown option alone above Not now (including an unrecognized server link label).
      ["one unknown option above Not now", `${prefix}> View plan details\n  Not now\n  Wait until quota resets Dec 28 at 1:07 AM\n${suffix}`],
      // Unknown option or unrecognized line beside a known option.
      ["unknown option beside Learn more", `${prefix}> Learn more\n  Enable auto-billing\n  Not now\n${suffix}`],
      ["unknown option beside Upgrade your plan", `${prefix}> Upgrade your plan\n  Higher rate limits and faster quota refreshes\n  Enable auto-billing\n  Not now\n${suffix}`],
      // Known option misplaced after Not now, duplicate Not now, or mismatched subtitle.
      ["known option after Not now", `${prefix}> Not now\n  Learn more\n${suffix}`],
      ["duplicate Not now", `${prefix}> Not now\n  Not now\n${suffix}`],
      ["mismatched subtitle under Upgrade your plan", `${prefix}> Upgrade your plan\n  Wait until quota resets Dec 28 at 1:07 AM\n  Not now\n${suffix}`],
    ];

    for (const [label, pane] of probes) {
      expect(agyQuotaLimitDialogActive(pane), label).toBe(false);
      // No runtime or startup dialog may send ANY key (including Escape).
      const runtimeHits = backend.getRuntimeDialogs().filter(d => matches(d, pane));
      const startupHits = backend.getStartupDialogs().filter(d => matches(d, pane));
      expect(runtimeHits.filter(d => d.keys.length > 0), `${label}: runtime keys`).toEqual([]);
      expect(startupHits.filter(d => d.keys.length > 0), `${label}: startup keys`).toEqual([]);
      // Composer stays fail-closed so delivery is held rather than pasting into the unrecognized menu.
      expect(readAgyInputBox(pane), `${label}: input box`).toBeNull();
      expect(backend.idleComposerReady(pane), `${label}: idleComposerReady`).toBe(false);
    }
  });

  it("rejects closed, cursorless, doubled-cursor, reply-indented, fenced, stale-above-composer, and unrelated-title panes", () => {
    expect(agyQuotaLimitDialogActive(CLOSED_MINIMAL_PANE)).toBe(false);

    // Cursorless prose.
    expect(agyQuotaLimitDialogActive(NOT_NOW_ONLY_PANE.replace("> Not now", "  Not now"))).toBe(false);
    expect(agyQuotaLimitDialogActive(LEARN_MORE_PANE.replace("> Learn more", "  Learn more"))).toBe(false);

    // Doubled cursor.
    expect(agyQuotaLimitDialogActive(LEARN_MORE_PANE.replace("  Not now", "> Not now"))).toBe(false);

    // 2-space indented agent reply quoting the menu.
    const replyIndented = [
      "  Quota limit reached  (Google Workspace)",
      "  > Not now",
      "    Wait until quota resets Dec 28 at 1:07 AM",
      "  Keyboard: ↑/↓ Navigate  enter Select  esc Close",
    ].join("\n");
    expect(agyQuotaLimitDialogActive(replyIndented)).toBe(false);

    // Inside an open markdown code fence.
    const fenced = "```\n" + NOT_NOW_ONLY_PANE.slice(NOT_NOW_ONLY_PANE.indexOf("Quota limit reached"));
    expect(agyQuotaLimitDialogActive(fenced)).toBe(false);

    // Stale menu above a live composer.
    expect(agyQuotaLimitDialogActive(NOT_NOW_ONLY_PANE + `\n${RULE}\n>\n${RULE}\nContext 30% used\n`)).toBe(false);

    // Unrelated modal title with > Not now and the same legend.
    const unrelatedTitle = NOT_NOW_ONLY_PANE.replace("Quota limit reached  (Google Workspace)", "Confirm destructive action");
    expect(agyQuotaLimitDialogActive(unrelatedTitle)).toBe(false);
  });

  it("Escape dismissal emits one quota pause (Needs you AI account limit) and preserves other Usage pools", async () => {
    const dir = tempDir("agend-m5845-lifecycle-");
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const daemon = new Daemon("agy-m5845", {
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
    daemon.emitDismissIncident(dialog, NOT_NOW_ONLY_PANE, CLOSED_MINIMAL_PANE, patterns);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "quota", action: "pause", accountCap: false });
    expect(events[0]!.notice).toContain("Antigravity");
    expect(events[0]!.notice).toContain("Dec 28 at 1:07 AM");

    // Rebased count prevents the ⚠ line above the closed menu from firing a duplicate pause.
    daemon.evaluateErrorPatterns(CLOSED_MINIMAL_PANE, patterns, backend.getReadyPattern(), Date.now() + 600_000, backend.getBusyPattern());
    expect(events).toHaveLength(1);

    // InstanceLifecycle pauses with reason "quota" (Needs you "AI account limit") without setting account-wide Usage cap.
    const requestPauseWhenIdle = vi.fn();
    const notifyInstanceTopic = vi.fn();
    const fakeDaemon = Object.assign(new EventEmitter(), {
      requestPauseWhenIdle,
      usesNativePane: () => false,
    }) as unknown as IncidentEventSource & EventEmitter;
    const lifecycle = new InstanceLifecycle({
      fleetConfig: {
        instances: {
          "agy-ws": { working_directory: dir, backend: "antigravity", credential_profile: "Workspace" },
        },
        defaults: {},
      },
      logger,
      eventLog: null,
      isPlannedRestart: () => false,
      notifyInstanceTopic,
      webhookEmit: vi.fn(),
      clearCancelButton: vi.fn(),
      checkModelFailover: vi.fn(),
      restartSingleInstance: async () => {},
      getInstanceDir: (n: string) => join(dir, n),
    } as unknown as LifecycleContext);
    lifecycle.attachIncidentHandlers("agy-ws", fakeDaemon, { backend: "antigravity", profile: "Workspace" });

    fakeDaemon.emit("pty_error", { name: "agy-ws", ...events[0]!, message: dialog.dismissIncident!.message });
    await new Promise(r => setTimeout(r, 20));
    expect(requestPauseWhenIdle).toHaveBeenCalledWith({ reason: "quota" });
    expect(notifyInstanceTopic).toHaveBeenCalledWith("agy-ws", expect.stringContaining("Dec 28 at 1:07 AM"));
    expect(getProviderRateLimit("antigravity:workspace")).toBeNull();
    expect(getProviderRateLimit("antigravity")).toBeNull();
  });
});
