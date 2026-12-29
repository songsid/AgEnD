/**
 * M-5845 (from M-5844 agy 1.6.5 audit): Antigravity quota/credit recovery menus when "Switch model" is hidden
 * (single selectable model family) and the account has no upgrade link or AI credits — leaving either "Learn more"
 * (or a server-supplied informational link label) + "Not now", or "Not now" alone.
 *
 * Fixtures are built directly on the real captured agy-1.6.1-quota-limit-menu.pane.txt frame using the exact
 * option/title strings verified in the agy 1.6.5 binary (sha256 effda636…).
 *
 * Per decision e836a515 (Rules 4, 11, 12): Escape closes the menu without selecting any paid/link option, pauses only
 * this instance with reason "quota" (Needs you "AI account limit") without overwriting other pools on the profile, and
 * unrecognized or quoted panes remain rejected.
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
import { Daemon } from "../src/daemon.js";
import { InstanceLifecycle, type IncidentEventSource, type LifecycleContext } from "../src/instance-lifecycle.js";
import { clearProviderRateLimitsForTests, getProviderRateLimit } from "../src/usage/provider-alerts.js";

const RULE = "─".repeat(120);
const LEARN_MORE_PANE = readFileSync(join(process.cwd(), "tests/fixtures/agy-1.6.5-quota-menu-learn-more-only.pane.txt"), "utf8");
const NOT_NOW_ONLY_PANE = readFileSync(join(process.cwd(), "tests/fixtures/agy-1.6.5-quota-menu-not-now-only.pane.txt"), "utf8");
const CLOSED_MINIMAL_PANE = NOT_NOW_ONLY_PANE.slice(0, NOT_NOW_ONLY_PANE.indexOf("Antigravity CLI  quota limit reached")) + "Context 30% used\n";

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

  it("recognises Learn more + Not now and sole Not now fixtures (with and without reset time)", () => {
    expect(agyQuotaLimitDialogActive(LEARN_MORE_PANE)).toBe(true);
    expect(agyQuotaLimitDialogActive(NOT_NOW_ONLY_PANE)).toBe(true);
    expect(agyQuotaLimitReset(LEARN_MORE_PANE)).toEqual({ at: "Dec 28 at 1:07 AM" });
    expect(agyQuotaLimitReset(NOT_NOW_ONLY_PANE)).toEqual({ at: "Dec 28 at 1:07 AM" });

    // Sole Not now without a reset timestamp.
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

  it("recognises server-supplied informational link label and Out of AI credits / Upgrade to keep going titles", () => {
    const customLabel = LEARN_MORE_PANE.replace("> Learn more", "> View plan details");
    expect(agyQuotaLimitDialogActive(customLabel)).toBe(true);

    const outOfCredits = [
      RULE,
      ">",
      RULE,
      "Out of AI credits  (Google Workspace)",
      "",
      "> Learn more",
      "  Organization prepaid AI credits are empty",
      "  Not now",
      "",
      "Keyboard: ↑/↓ Navigate  enter Select  esc Close",
      "Context 30% used",
    ].join("\n");
    expect(agyQuotaLimitDialogActive(outOfCredits)).toBe(true);
    expect(agyQuotaLimitDialogActive(outOfCredits.replace("> Learn more\n  Organization prepaid AI credits are empty\n  Not now", "> Not now"))).toBe(true);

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

  it("rejects quoted, cursorless, doubled-cursor, fenced, post-Not-now, and unrecognized multi-option menus", () => {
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

    // Non-indented row or extra option after Not now.
    const extraAfterNotNow = NOT_NOW_ONLY_PANE.replace(
      "  Wait until quota resets Dec 28 at 1:07 AM",
      "  Wait until quota resets Dec 28 at 1:07 AM\nUnexpected trailing row",
    );
    expect(agyQuotaLimitDialogActive(extraAfterNotNow)).toBe(false);

    // Unrecognized multi-option menu above Not now (>4 rows, no recognized action option — Rule 12 hold).
    const unknownMultiOption = [
      "Quota limit reached  (Google Workspace)",
      "",
      "> Unknown option one",
      "  First description",
      "  Unknown option two",
      "  Second description",
      "  Unknown option three",
      "  Not now",
      "",
      "Keyboard: ↑/↓ Navigate  enter Select  esc Close",
    ].join("\n");
    expect(agyQuotaLimitDialogActive(unknownMultiOption)).toBe(false);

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
