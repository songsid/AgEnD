/**
 * #5906 (QiZai0520, 2.5.0-beta.8): Claude Code asked about a 4,400-character command. The top of its card was off the screen, so
 * AgEnD held it, offered no button, reported it once a minute later, and the queue warning printed the pattern it matches
 * dialogs by. Now: such a card is declined with Esc when Claude's own warning is in its place (leader 12-24, decision e836a515
 * rule 2), and the agent and the person are told; anything else stays held, is reported in about 10 s with its question, and
 * said again until it is answered. The cards are real 2.1.353 panes (m4945-danger.sh); changed copies say what was changed.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ClaudeCodeBackend, claudeClippedDangerNotice, claudeClippedDangerWarning, claudeDangerWarning, claudeDangerousCancelCard } from "../src/backend/claude-code.js";
import { Daemon } from "../src/daemon.js";
import { dialogQuestion, dialogScreenText } from "../src/dialog-screen-text.js";
import { InstanceLifecycle, type LifecycleContext } from "../src/instance-lifecycle.js";
import { setLocale, t } from "../src/locale.js";
import { ParkedNotices } from "../src/parked-notices.js";

const pane = (name: string) => readFileSync(new URL(`./fixtures/claude-2.1.353-m4945-${name}.pane.txt`, import.meta.url), "utf8");
const CLIPPED = ["tall-titleless-bypass-160", "tall-titleless-bypass-80", "tall-titleless-default-160-down"];
const card = pane(CLIPPED[0]!);
const WARNING = " │ Dangerous rm operation on statically-unresolvable target: command substitution output";
/** The same card with a warning AgEnD does not know: nothing proves what it asks about. */
const unknownWarning = card.replace(WARNING, " │ Something new about this command");
const READY = "──────────\n❯\n──────────\n  ok";
const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "agend-5906-")); dirs.push(d); return d; };
afterEach(() => { vi.useRealTimers(); setLocale("en"); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const backend = new ClaudeCodeBackend("/tmp/agend-5906-fixture");
type Entry = { pattern: RegExp; isActive?: (p: string) => boolean; keys: string[]; holdOnly?: boolean; requestIdentity?: (p: string) => string | null };
const first = (p: string) => (backend.getRuntimeDialogs() as unknown as Entry[]).find(e => (e.isActive ? e.isActive(p) : e.pattern.test(p)));

describe("#5906: a card whose top is off the screen", () => {
  it("Claude's own warning under the command box: Esc, never Yes", () => {
    expect(card).toContain(WARNING);
    for (const n of CLIPPED) {
      expect(claudeDangerWarning(pane(n)), n).toBeNull();                          // the whole-card reader proves nothing
      expect(claudeClippedDangerWarning(pane(n)), n).toEqual({ op: "rm" });
      expect(first(pane(n))?.keys, n).toEqual(["Escape"]);
    }
    const unsure = card.replace(WARNING, " │ Claude Code can't tell where this command ends, so it can't rule out a dangerous removal");
    expect(claudeClippedDangerWarning(unsure)).toEqual({ op: null });
    expect(first(unsure)?.keys).toEqual(["Escape"]);
  });
  it("anything else is held, with no key", () => {
    const closing = /^╌{10,}$/m;
    const held: Record<string, string> = {
      "a warning AgEnD does not know": unknownWarning,
      "the warning's words inside the command box, not under it": card.replace(WARNING, "").replace(" │ echo step-20", WARNING),
      "text between the warning and the question": card.replace(WARNING, `${WARNING}\n Something else`),
      "no closing rule of the box": card.replace(closing, ""),
      "a third rule": card.replace(" │ echo step-20", "╌".repeat(40)).replace(" │ echo step-25", "╌".repeat(40)),
      "a box row Claude did not draw": card.replace(" │ echo step-20", " echo step-20"),
      "an MCP tool's row": card.replace(" │ echo step-3\n", " server - tool (MCP)\n"),
      "nothing of the box in view": card.slice(card.search(closing)),
    };
    for (const [why, p] of Object.entries(held)) {
      expect(p, why).not.toBe(card);
      expect(first(p), why).toMatchObject({ holdOnly: true, keys: [] });
      expect(claudeDangerousCancelCard(p), why).toBeNull();
    }
  });
  it("still on screen after the Esc: a card with No only, bound to this command, that the countdown does not change", () => {
    const c = claudeDangerousCancelCard(card)!;
    expect(c.options.map(o => [o.title, o.submitKey])).toEqual([["No", "Escape"]]);
    setLocale("zh-TW");
    expect(claudeDangerousCancelCard(card)!.options[0]!.title).toBe("否");
    setLocale("en");
    expect(c).toMatchObject({ webOnly: true, humanOnly: true, noSkip: true });
    expect(c.question).toBe("Dangerous rm operation on statically-unresolvable target: command substitution output\nDo you want to proceed?");
    expect(claudeDangerousCancelCard(card.replace("in 1:59", "in 1:12"))!.identity).toBe(c.identity);
    expect(claudeDangerousCancelCard(card.replace("echo step-20", "echo other"))!.identity).not.toBe(c.identity);
  });
  it("the agent's notice: two lines, no command text", () => {
    const notice = claudeClippedDangerNotice(card);
    expect(notice.split("\n")).toHaveLength(2);
    expect(notice).toContain("a dangerous `rm` operation");
    expect(notice).not.toContain("step-");
    expect(claudeClippedDangerNotice(card.replace("Dangerous rm", "Dangerous zap"))).not.toContain("zap");
  });
});

function daemonOn(start: string, escapeWorks = true) {
  const dir = tmp(); writeFileSync(join(dir, "window-id"), "@9");
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const d = new Daemon("w", { working_directory: "/tmp", backend: "claude-code", restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 },
    context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 }, hang_detector: { enabled: false, timeout_minutes: 10, idle_debounce_ms: 10 }, log_level: "silent",
  } as any, dir, false, new ClaudeCodeBackend(dir), undefined, { child: () => logger } as any) as any;
  const state = { pane: start }, keys: string[] = [], events: Array<[string, any]> = [];
  d.tmux = { capturePane: vi.fn(async () => state.pane), isWindowAlive: vi.fn(async () => true),
    sendSpecialKey: vi.fn(async (k: string) => { keys.push(k); if (escapeWorks && k === "Escape") state.pane = READY; return true; }),
    pasteText: vi.fn(async () => true), pasteBuffer: vi.fn(async () => true), getWindowId: () => "@9", getLastPasteError: () => null,
    isLastPasteFailureRecoverable: () => true, getLastSendSpecialKeyError: () => null };
  d.submitSystemPaste = vi.fn(async () => true);
  d.controlClient = { isIdle: () => true, waitUntilIdle: async () => true };
  for (const e of ["dialog_parked", "dialog_unparked", "dialog_declined"]) d.on(e, (x: any) => events.push([e, x]));
  return { d, state, keys, events, named: (e: string) => events.filter(x => x[0] === e).map(x => x[1]) };
}

describe("#5906: the daemon", () => {
  it("declines the cut-off card once, tells the agent, and says so for the person", async () => {
    vi.useFakeTimers();
    const { d, keys, named } = daemonOn(card);
    d.startErrorMonitor();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(keys).toEqual(["Escape"]);
    expect(d.submitSystemPaste).toHaveBeenCalledOnce();
    expect(d.submitSystemPaste.mock.calls[0][0]).toBe(claudeClippedDangerNotice(card));
    expect(named("dialog_declined")).toEqual([{ name: "w", reason: t("claude.danger.reason_op", "rm") }]);
    expect(named("dialog_parked")).toEqual([]);
    d.freezeRuntimeMonitors();
  });
  it("an Esc Claude ignores declines nothing: nobody is told it did, and only Esc is ever sent", async () => {
    vi.useFakeTimers();
    const { d, keys, named } = daemonOn(card, false);
    d.startErrorMonitor();
    await vi.advanceTimersByTimeAsync(90_000);
    expect(new Set(keys)).toEqual(new Set(["Escape"]));
    expect(named("dialog_declined")).toEqual([]);
    expect(d.submitSystemPaste).not.toHaveBeenCalled();
    expect(named("dialog_parked")).toHaveLength(1);
    d.freezeRuntimeMonitors();
  });
  it("a held card with an empty queue: reported in about 10 s with its question, again at 15 min, then hourly, until it goes", async () => {
    vi.useFakeTimers();
    const { d, state, keys, named } = daemonOn(unknownWarning);
    d.startErrorMonitor();
    await vi.advanceTimersByTimeAsync(9_000);
    expect(named("dialog_parked")).toEqual([]);
    await vi.advanceTimersByTimeAsync(11_000);
    expect(named("dialog_parked")).toEqual([expect.objectContaining({ holdOnly: true, kind: "dangerous_command", question: "Do you want to proceed?" })]);
    await vi.advanceTimersByTimeAsync(14 * 60_000);
    expect(named("dialog_parked")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(named("dialog_parked")).toHaveLength(2);
    expect(named("dialog_parked")[1].waitedMs).toBeGreaterThan(15 * 60_000);
    await vi.advanceTimersByTimeAsync(58 * 60_000);
    expect(named("dialog_parked")).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(63 * 60_000);
    expect(named("dialog_parked")).toHaveLength(4);
    expect(keys).toEqual([]);
    state.pane = READY;
    await vi.advanceTimersByTimeAsync(3 * 60 * 60_000);
    expect(named("dialog_parked")).toHaveLength(4);
    expect(named("dialog_unparked")).toHaveLength(1);
    d.freezeRuntimeMonitors();
  });
  it("a dialog AgEnD answers, or one whose card is already in the chat, keeps the minute", () => {
    vi.useFakeTimers();
    for (const extra of [{ holdOnly: false }, { holdOnly: true, remoteCard: () => ({}) as any }]) {
      const { d, named } = daemonOn("Ask?");
      const dialog = { pattern: /Ask\?/, description: "x", keys: [], ...extra };
      const see = (ms: number) => { vi.advanceTimersByTime(ms); d.trackDialogParked(dialog, "Ask?"); };
      see(0); see(30_000);
      expect(named("dialog_parked")).toEqual([]);
      see(31_000);
      expect(named("dialog_parked")).toHaveLength(1);
    }
  });
  it("the queue warning names the prompt in words, never the pattern", () => {
    const { d } = daemonOn(unknownWarning);
    d.updateInputBlockedState(unknownWarning);
    for (const locale of ["en", "zh-TW"] as const) {
      setLocale(locale);
      expect(d.notAcceptingReason()).toContain("Do you want to proceed?");
      expect(d.notAcceptingReason()).toContain(t("interactive.kind.dangerous_command"));
      expect(d.notAcceptingReason()).not.toMatch(/\^\[|\\\?|\/im/);
    }
  });
});

describe("#5906: dialogQuestion", () => {
  it("only the matched row, only when it is a question", () => {
    expect(dialogQuestion(/^[ \t]*Do you want to proceed\?[ \t]*$/im, card)).toBe("Do you want to proceed?");
    expect(dialogQuestion(/echo step-20/, card)).toBeNull();
    expect(dialogQuestion(/not there\?/, card)).toBeNull();
    expect(dialogQuestion(/rm[\s\S]*proceed\?/, card)).toBeNull();                  // more than one row
  });
  // The whole screen is masked before the row is taken: on its own, neither row below says it is part of a secret.
  it("a row inside a private-key block is not the question; one after the block still is", () => {
    const edge = (word: string) => `-----${word} RSA PRIVATE KEY-----`, body = `Fake${"x".repeat(40)}?`;
    const screen = [edge("BEGIN"), "y".repeat(60), body, edge("END"), "", "Continue?"].join("\n");
    expect(dialogQuestion(/Fakex+\?/, screen)).toBeNull();
    expect(dialogScreenText(screen)).not.toContain(body);
    expect(dialogQuestion(/^Continue\?$/m, screen)).toBe("Continue?");
  });
  it.each([
    ["Cookie, name and value", (v: string) => `Cookie: theme=dark;\n  sid=${v}; Do you want to proceed?`],
    ["Cookie, value alone", (v: string) => `Cookie: theme=dark;\n  ${v} Do you want to proceed?`],
    ["Set-Cookie", (v: string) => `Set-Cookie: a=1;\n\tsid=${v} Do you want to proceed?`],
  ])("a header folded onto the question's row (%s): the alert hides the value as the Log does", (_name, header) => {
    const value = `fake${"cookie".repeat(3)}91`, screen = `${header(value)}\n❯ 1. Yes\n  2. No`;
    expect(dialogScreenText(screen)).not.toContain(value);
    expect(dialogQuestion(/^.*proceed\?[ \t]*$/im, screen) ?? "").not.toContain(value);
  });
});

describe("#5906: what people are sent", () => {
  function lifecycle(planned = false) {
    const ctx = { fleetConfig: { defaults: {}, instances: { w: { display_name: "Wren" } } }, logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
      dataDir: tmp(), getInstanceDir: (n: string) => n, eventLog: { insert: vi.fn() }, isPlannedRestart: () => planned, isClassicInstance: () => false,
      notifyInstanceTopic: vi.fn(() => true), notifyFleetError: vi.fn(), showParkedNotice: vi.fn(), resolveParkedNotice: vi.fn() };
    const daemon = new EventEmitter();
    new InstanceLifecycle(ctx as unknown as LifecycleContext).attachIncidentHandlers("w", daemon as any);
    return { ctx, daemon };
  }
  const held = { name: "w", description: "internal words", holdOnly: true, kind: "dangerous_command", backend: "claude-code", question: "Do you want to proceed?" };
  it("the alert carries the question; a reminder says how long and is a new message; the Log has it once", () => {
    const { ctx, daemon } = lifecycle();
    daemon.emit("dialog_parked", held);
    daemon.emit("dialog_parked", { ...held, waitedMs: 15 * 60_000 });
    const [alert, reminder] = ctx.showParkedNotice.mock.calls as any[][];
    for (const text of [alert![1], alert![2], reminder![1], reminder![2]]) { expect(text).toContain("Do you want to proceed?"); expect(text).not.toContain("internal words"); }
    expect(alert).toHaveLength(3);
    expect(reminder![1].startsWith(t("inst.dialog_reminder", 15))).toBe(true);
    expect(reminder![2].startsWith(t("inst.dialog_reminder", 15))).toBe(true);
    expect(reminder![3]).toEqual({ again: true });
    expect(ctx.eventLog.insert).toHaveBeenCalledOnce();
  });
  it("an update in progress holds the alert back, and the log says so", () => {
    const { ctx, daemon } = lifecycle(true);
    daemon.emit("dialog_parked", held);
    expect(ctx.showParkedNotice).not.toHaveBeenCalled();
    expect(ctx.logger.info).toHaveBeenCalledWith({ name: "w", kind: "dialog_parked" }, expect.stringContaining("suppressed"));
  });
  it("a declined command: one message in the agent's topic, with why", () => {
    const { ctx, daemon } = lifecycle();
    daemon.emit("dialog_declined", { name: "w", reason: t("claude.danger.reason_op", "rm") });
    expect(ctx.notifyInstanceTopic).toHaveBeenCalledExactlyOnceWith("w", t("inst.command_declined", "Wren", t("claude.danger.reason_op", "rm")));
  });
});

describe("#5906: a reminder in the notice ledger", () => {
  function ledger(post: () => Promise<any>) {
    const adapter = { editMessage: vi.fn(async () => {}), deleteMessage: vi.fn(async () => {}) };
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
    const notices = new ParkedNotices({ file: join(tmp(), "n.json"), logger: logger as any, post, adapterFor: () => adapter as any, resolvedText: () => "✓", render: (_r, x) => x });
    return { notices, adapter, logger };
  }
  it("posts a new message, then deletes the one it replaces; posting and taking back are logged", async () => {
    let n = 0;
    const { notices, adapter, logger } = ledger(async () => ({ adapterId: "a", chatId: "c", messageId: `m${++n}` }));
    await notices.show("w", "topic", "held");
    await notices.show("w", "topic", "held", true);                                 // even with the same words
    await notices.resolve("w"); await notices.dispose();
    expect(adapter.editMessage).not.toHaveBeenCalled();
    expect(adapter.deleteMessage.mock.calls.map((c: any[]) => c[1])).toEqual(["m1", "m2"]);
    expect(logger.info.mock.calls.map(c => [c[1], (c[0] as any).messageId])).toEqual([["Parked-dialog notice posted", "m1"], ["Parked-dialog notice posted", "m2"],
      ["Parked-dialog notice taken back", "m1"], ["Parked-dialog notice taken back", "m2"]]);
  });
  it("a reminder that cannot be posted leaves the earlier message", async () => {
    let n = 0;
    const { notices, adapter } = ledger(async () => { if (n++) throw new Error("offline"); return { adapterId: "a", chatId: "c", messageId: "m1" }; });
    await notices.show("w", "topic", "held");
    await notices.show("w", "topic", "held", true);
    expect(adapter.deleteMessage).not.toHaveBeenCalled();
    expect(notices.hasLive("w")).toBe(true);
    await notices.dispose();
  });
});
