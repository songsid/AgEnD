/**
 * Grok Build's free-usage modal (1.0.100 and 1.0.104). Three SuperGrok upgrades and
 * Shift+x:dismiss. The ready pattern matches "Grok Build" in the Heavy row, so without
 * this detector AgEnD treats the pane as ready and can type into a paid upgrade.
 * Captures: tests/fixtures/grok-1.0.104-free-usage/ (the modal, the weekly picker, trust,
 * the composer, and the dismissed composer).
 *
 * Isolation: temp dirs; mocked tmux; no grok process, no network.
 */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GrokBackend } from "../src/backend/grok.js";
import { Daemon } from "../src/daemon.js";
import { setLocale, t } from "../src/locale.js";
import { deriveNeedsYou } from "../src/needs-you.js";
import { quotaPausedLine } from "../src/quota-notice.js";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/grok-1.0.104-free-usage/${name}`, import.meta.url), "utf8");
const MODAL = fixture("limit-m-120.pane.txt");
const WEEKLY = fixture("limit-n-120.pane.txt");
const READY = fixture("limit-m-120-ready.pane.txt");
const TRUST = fixture("limit-m-120-trust.pane.txt");
const DISMISSED = fixture("limit-n-120-dismissed.pane.txt");
// Fable's live Esc on this capture: the question footer becomes the scrollback legend.
// Spacing matches the captured modal; the legend matcher allows the same gaps.
const SCROLLBACK = MODAL.replace(
  "Tab:next answer  │  Esc:scrollback  │  Shift+x:dismiss",
  "Tab:question  │  Ctrl+e:collapse thinking  │  Ctrl+x:shortcuts",
);
const TITLE = "Grok's free usage is used up. Press Shift+x in its View tab to close the upgrade offer.";
const TITLE_ZH = "Grok 的免費用量已用完。到這個 Agent 的「檢視」分頁按 Shift+x 關閉升級畫面。";
const dirs: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  setLocale("en");
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeDaemon(pane: string) {
  const dir = mkdtempSync(join(tmpdir(), "agend-grok-free-usage-"));
  dirs.push(dir);
  const backend = new GrokBackend(dir);
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const daemon = new Daemon("grok-free", {
    working_directory: "/tmp", backend: "grok",
    restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 },
    context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 },
    hang_detector: { enabled: false, timeout_minutes: 10, idle_debounce_ms: 10 },
    log_level: "silent",
  } as any, dir, false, backend, undefined, { child: () => logger } as any) as any;
  const tmux = {
    capturePane: vi.fn(async () => pane),
    isWindowAlive: vi.fn(async () => true),
    sendSpecialKey: vi.fn(async () => true),
    sendKeys: vi.fn(async (_key?: string) => true),
    pasteText: vi.fn(async () => true),
    pasteBuffer: vi.fn(async () => true),
  };
  daemon.tmux = tmux;
  daemon.isPaneIdleForDelivery = vi.fn(() => true);
  return { daemon, backend, tmux, logger };
}

const matches = (dialogs: Array<{ pattern: RegExp; isActive?: (pane: string) => boolean }>, pane: string) =>
  dialogs.filter(dialog => dialog.isActive ? dialog.isActive(pane) : dialog.pattern.test(pane));
const freeOf = (dialogs: Array<{ pattern: RegExp; isActive?: (pane: string) => boolean }>, pane: string) =>
  matches(dialogs, pane).find(dialog => dialog.pattern.source.includes("free usage limit"));

describe("Grok free-usage limit modal", () => {
  it("holds at startup with no keys, and at runtime types Shift+x once", () => {
    const backend = new GrokBackend("/tmp/grok-free-usage-test");
    const startup = freeOf(backend.getStartupDialogs(), MODAL);
    expect(startup).toMatchObject({
      keys: [], holdOnly: true, blocksDelivery: true, inputBlocked: true, answeredByAgend: false,
      interactionKind: "grok_free_usage",
      description: "Grok free usage limit — Shift+x closes it",
    });
    expect((startup as { dismissIncident?: unknown }).dismissIncident).toBeUndefined();
    expect((startup as { literalKeys?: unknown }).literalKeys).toBeUndefined();
    const runtime = freeOf(backend.getRuntimeDialogs(), MODAL);
    expect(runtime).toMatchObject({
      keys: ["X"], literalKeys: true, blocksDelivery: true, inputBlocked: true, verifyAfterKeys: true,
      answeredByAgend: true, interactionKind: "grok_free_usage", autoResolutionKey: "grok-free-usage-limit",
      dismissIncident: { type: "quota", action: "pause", message: "Grok free usage limit used up — paused",
        notice: "⚠️ Grok free usage limit used up — paused" },
    });
    expect((runtime as { holdOnly?: unknown }).holdOnly).toBeFalsy();
    // The Heavy row says "Grok Build", which the ready pattern matches. The hold has to win.
    expect(backend.getReadyPattern().test(MODAL)).toBe(true);
  });

  it("does not match the weekly picker, trust, a composer, a quote, an extra row, or a different legend", () => {
    const backend = new GrokBackend("/tmp/grok-free-usage-test");
    const weeklyStartup = matches(backend.getStartupDialogs(), WEEKLY).filter(dialog => /weekly limit/.test(dialog.pattern.source));
    const weeklyRuntime = matches(backend.getRuntimeDialogs(), WEEKLY).filter(dialog => /weekly limit/.test(dialog.pattern.source));
    expect(weeklyStartup.length).toBeGreaterThan(0);
    expect(weeklyRuntime.some(dialog => (dialog as { keys?: string[] }).keys?.[0] === "X")).toBe(true);
    expect(freeOf(backend.getStartupDialogs(), WEEKLY)).toBeUndefined();
    expect(freeOf(backend.getRuntimeDialogs(), WEEKLY)).toBeUndefined();

    const quoted = `${MODAL}\n╭──╮\n│ ❯  │\n╰──╯\nShift+Tab:mode  │  Ctrl+x:shortcuts\n`;
    const extra = MODAL.replace("↑/↓ navigate", "4 (○) Leave it   Stay on the free plan\n  ┃  ↑/↓ navigate");
    const reworded = MODAL.replace("For everyday coding and productivity tasks", "For a different product entirely");
    const footer = MODAL.replace("Shift+x:dismiss", "Shift+z:close");
    for (const pane of [READY, TRUST, DISMISSED, quoted, extra, reworded, footer]) {
      expect(freeOf(backend.getStartupDialogs(), pane)).toBeUndefined();
      expect(freeOf(backend.getRuntimeDialogs(), pane)).toBeUndefined();
    }
    const truncated = MODAL.replace("For everyday coding and productivity tasks", "For everyday coding…");
    expect(freeOf(backend.getRuntimeDialogs(), truncated)?.pattern.source).toContain("free usage limit");
  });

  it("keeps startup on the modal and sends no keys", async () => {
    const { daemon, tmux, logger } = makeDaemon(MODAL);
    await expect(daemon.dismissDialogsUntilReady(100, 10)).resolves.toBe(true);
    const warnings = logger.warn.mock.calls.map((call: unknown[]) => String(call.at(-1)));
    expect(warnings.some((message: string) => /deliveries stay blocked/.test(message))).toBe(true);
    expect(tmux.sendSpecialKey).not.toHaveBeenCalled();
    expect(tmux.sendKeys).not.toHaveBeenCalled();
    expect(tmux.pasteText).not.toHaveBeenCalled();
  });

  it("blocks delivery, types Shift+x once, and raises one quota pause", async () => {
    vi.useFakeTimers();
    setLocale("en");
    const { daemon, tmux } = makeDaemon(MODAL);
    const parked: unknown[] = [];
    const errors: Array<{ type: string; action: string; message: string; notice?: string; skipUsageVerify?: boolean }> = [];
    daemon.on("dialog_parked", (event: unknown) => parked.push(event));
    daemon.on("pty_error", (event: { type: string; action: string; message: string; notice?: string; skipUsageVerify?: boolean }) => errors.push(event));

    await expect(daemon.paneReadinessForDelivery("@grok")).resolves.toBe("dialog");
    expect((await daemon.probeBlockingDialog()).state).toBe("dialog");

    let pane = MODAL;
    tmux.capturePane.mockImplementation(async () => pane);
    tmux.sendKeys.mockImplementation(async (key?: string) => { if (key === "X") pane = DISMISSED; return true; });
    daemon.startErrorMonitor();
    try {
      await vi.advanceTimersByTimeAsync(70_000);
      expect(tmux.sendKeys.mock.calls.map((c: unknown[]) => c[0])).toEqual(["X"]);
      expect(tmux.sendSpecialKey).not.toHaveBeenCalled();
      expect(tmux.pasteText).not.toHaveBeenCalled();
      expect(tmux.pasteBuffer).not.toHaveBeenCalled();
      expect(parked).toEqual([]);
      expect(errors).toEqual([expect.objectContaining({
        type: "quota", action: "pause", skipUsageVerify: true,
        message: "Grok free usage limit used up — paused",
        notice: "⚠️ Grok free usage limit used up — paused",
      })]);
    } finally {
      daemon.freezeRuntimeMonitors();
    }
  });

  it("words Needs you in English and zh-TW, including a tab that still has an older app-i18n.js", async () => {
    setLocale("en");
    expect(t("needs.reason.grok_free_usage")).toBe(TITLE);
    expect(t("interactive.kind.grok_free_usage")).toBe("free usage limit — Shift+x closes it");
    expect(quotaPausedLine("Grok", "free")).toBe("⚠️ Grok free usage limit used up — paused");
    setLocale("zh-TW");
    expect(t("needs.reason.grok_free_usage")).toBe(TITLE_ZH);
    expect(t("interactive.kind.grok_free_usage")).toBe("免費用量上限 — 按 Shift+x 關閉");
    expect(quotaPausedLine("Grok", "free")).toBe("⚠️ Grok 免費用量用完，已暫停");

    const items = deriveNeedsYou({
      prompts: [], deliveries: [], ownerOf: () => undefined,
      instances: [{ name: "grok", state: "awaiting_input",
        interaction: { kind: "grok_free_usage", owner: "boot", episode: 1, since: 10 },
        interactionSummary: "waiting" }],
    });
    expect(items).toEqual([expect.objectContaining({ type: "awaiting_input", instance: "grok", reason: "grok_free_usage" })]);

    // @ts-expect-error browser JavaScript is exercised through Vite; it has no declaration file.
    const i18n = await import("../src/ui/shared/app-i18n.js");
    // @ts-expect-error browser JavaScript is exercised through Vite; it has no declaration file.
    const needs = await import("../src/ui/shared/app-needs.js");
    i18n.setLang("en", { store: false });
    expect(needs.reasonText({ reason: "grok_free_usage" })).toBe(TITLE);
    i18n.setLang("zh-TW", { store: false });
    expect(needs.reasonText({ reason: "grok_free_usage" })).toBe(TITLE_ZH);
    i18n.setLang("en", { store: false });

    const { createHash } = await import("node:crypto");
    const released = readFileSync("tests/fixtures/app-i18n-v2.4.0-beta.23.js.txt");
    const blob = createHash("sha1").update(Buffer.concat([Buffer.from(`blob ${released.length}\0`), released])).digest("hex");
    expect(blob).toBe("17adf966de6cce1ae1dd37fef6a641d115c161db");
    expect(released.toString()).not.toContain("grok_free_usage");
    const dir = mkdtempSync(join(tmpdir(), "agend-free-usage-i18n-"));
    dirs.push(dir);
    const assets = join(dir, "assets");
    cpSync("src/ui/shared", assets, { recursive: true });
    writeFileSync(join(assets, "app-i18n.js"), released);
    const staleI18n = await import(join(assets, "app-i18n.js"));
    const staleNeeds = await import(join(assets, "app-needs.js"));
    staleI18n.setLang("en", { store: false });
    expect(staleNeeds.reasonText({ reason: "grok_free_usage" })).toBe(TITLE);
    staleI18n.setLang("zh-TW", { store: false });
    expect(staleNeeds.reasonText({ reason: "grok_free_usage" })).toBe(TITLE_ZH);
  });

  it("holds Esc scrollback and presses Tab, then Shift+x, so a delivery is not pasted into it", async () => {
    const backend = new GrokBackend("/tmp/grok-free-usage-test");
    const startup = freeOf(backend.getStartupDialogs(), SCROLLBACK);
    expect(startup).toMatchObject({
      keys: [], holdOnly: true, blocksDelivery: true, inputBlocked: true, answeredByAgend: false,
    });
    expect((startup as { literalKeys?: unknown }).literalKeys).toBeUndefined();
    const runtime = freeOf(backend.getRuntimeDialogs(), SCROLLBACK);
    expect(runtime).toMatchObject({
      keys: ["\t"], literalKeys: true, blocksDelivery: true, inputBlocked: true, verifyAfterKeys: true,
      answeredByAgend: true, autoResolutionKey: "grok-free-usage-scrollback",
    });
    expect((runtime as { dismissIncident?: unknown }).dismissIncident).toBeUndefined();
    expect(freeOf(backend.getRuntimeDialogs(), MODAL)).toMatchObject({ autoResolutionKey: "grok-free-usage-limit" });
    const withSpace = SCROLLBACK.replace("Tab:question", "Tab/Space:question");
    expect(freeOf(backend.getRuntimeDialogs(), withSpace)).toMatchObject({ keys: ["\t"] });

    vi.useFakeTimers();
    const { daemon, tmux } = makeDaemon(SCROLLBACK);
    expect(daemon.interactionEvidence(SCROLLBACK, daemon.runtimeDialogs())).toBeNull();
    const parked: unknown[] = [];
    const errors: Array<{ type: string; action: string }> = [];
    daemon.on("dialog_parked", (event: unknown) => parked.push(event));
    daemon.on("pty_error", (event: { type: string; action: string }) => errors.push(event));
    await expect(daemon.paneReadinessForDelivery("@grok")).resolves.toBe("dialog");

    let pane = SCROLLBACK;
    tmux.capturePane.mockImplementation(async () => pane);
    tmux.sendKeys.mockImplementation(async (key?: string) => {
      if (key === "\t") pane = MODAL;
      if (key === "X") pane = DISMISSED;
      return true;
    });
    daemon.startErrorMonitor();
    try {
      await vi.advanceTimersByTimeAsync(70_000);
      expect(tmux.sendKeys.mock.calls.map((c: unknown[]) => c[0])).toEqual(["\t", "X"]);
      expect(tmux.sendSpecialKey).not.toHaveBeenCalled();
      expect(tmux.pasteText).not.toHaveBeenCalled();
      expect(tmux.pasteBuffer).not.toHaveBeenCalled();
      expect(parked).toEqual([]);
      expect(errors).toEqual([expect.objectContaining({ type: "quota", action: "pause" })]);
    } finally {
      daemon.freezeRuntimeMonitors();
    }
  });
});
