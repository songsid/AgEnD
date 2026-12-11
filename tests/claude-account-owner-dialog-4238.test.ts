/**
 * M-4238: Claude Code 2.1.339 binds a conversation to the account that started it. Sent under another account, it asks
 * which account to use; reportedly its cursor starts on "Exit Claude Code", so a stray Enter ends the agent.
 * AgEnD holds it for a person: no delivery and no AgEnD key, the parked notice explains the choices.
 * The option labels are the 2.1.339 binary's strings; the screen is not captured yet, so these panes are built from
 * them (title, order and cursor are guesses, and the detector depends on none of them).
 */
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ClaudeCodeBackend, claudeAccountOwnerDialogActive } from "../src/backend/claude-code.js";
import { InstanceLifecycle, type LifecycleContext } from "../src/instance-lifecycle.js";
import { setLocale, t } from "../src/locale.js";

afterEach(() => setLocale("en"));

const backend = new ClaudeCodeBackend("/tmp/agend-test-cc4238-nonexistent");
type Entry = { pattern: RegExp; isActive?: (p: string) => boolean; keys: string[]; holdOnly?: boolean; blocksDelivery?: boolean; inputBlocked?: boolean; parkedAdvice?: string; description: string };
const matches = (d: Entry, p: string) => { d.pattern.lastIndex = 0; return d.isActive ? d.isActive(p) : d.pattern.test(p); };
const runtime = () => backend.getRuntimeDialogs!() as Entry[];
const first = (p: string) => runtime().find(d => matches(d, p)) ?? null;

const transcript = [
  "❯ hello",
  "",
  "● Hi! What would you like to work on?",
  "",
].join("\n");
const composer = [
  "────────────────────────────────────────────────────────────────────────────────",
  "❯ ",
  "────────────────────────────────────────────────────────────────────────────────",
  "  ⏵⏵ auto mode on (shift+tab to cycle)",
].join("\n");
const options = (cursor: number) => [
  "Continue this session as new-user@example.test",
  "Continue, and don't ask again for new-user@example.test",
  "Change login",
  "Exit Claude Code. You won't be asked again about sessions started as old-user@example.test",
].map((o, i) => `${i + 1 === cursor ? " ❯" : "  "} ${i + 1}. ${o}`);
const dialog = (cursor = 4, extra: string[] = []) => [
  transcript,
  "────────────────────────────────────────────────────────────────────────────────",
  "  This session belongs to another account",
  "",
  "  Started as old-user@example.test",
  "  Using      new-user@example.test",
  "",
  "  Continuing this conversation in a new account shares its history, including the files that Claude read, with",
  "  that account. Its organization's admins may be able to read it.",
  "",
  ...options(cursor),
  ...extra,
  "",
  "  Enter to confirm · Esc to cancel",
].join("\n");

describe("M-4238 the account dialog is held for a person", () => {
  it("recognises the dialog whichever option the cursor is on, with or without a footer", () => {
    for (const c of [1, 2, 3, 4]) expect(claudeAccountOwnerDialogActive(dialog(c))).toBe(true);
    expect(claudeAccountOwnerDialogActive(dialog(4).replace(/\n\n  Enter to confirm · Esc to cancel$/, ""))).toBe(true);
    // Without the numbers or the cursor glyph (a different drawing) it is still the dialog.
    expect(claudeAccountOwnerDialogActive(dialog(4).replace(/^ (?:❯| ) \d\. /gm, "  "))).toBe(true);
  });

  it("the runtime table holds it: no key, deliveries and input blocked, the account advice for the notice", () => {
    const d = first(dialog());
    expect(d).not.toBeNull();
    expect(d!.description).toBe("Claude account dialog: this session belongs to another account");
    expect(d!.keys).toEqual([]);
    expect(d!.holdOnly).toBe(true);
    expect(d!.blocksDelivery).toBe(true);
    expect(d!.inputBlocked).toBe(true);
    expect(d!.parkedAdvice).toBe("claude-account-owner");
  });

  it("a quote of the dialog above the real composer is not the dialog", () => {
    const quoted = `${dialog()}\n\n● That was the account dialog.\n\n${composer}`;
    expect(claudeAccountOwnerDialogActive(quoted)).toBe(false);
    expect(first(quoted)?.description).not.toBe("Claude account dialog: this session belongs to another account");
  });

  it("needs two option rows, one of them a Continue row", () => {
    const one = `${transcript}\n  ❯ 1. Continue this session as new-user@example.test\n`;
    expect(claudeAccountOwnerDialogActive(one)).toBe(false);
    const noContinue = `${transcript}\n  ❯ 1. Change login\n    2. Exit Claude Code. You won't be asked again about sessions started as x@example.test\n`;
    expect(claudeAccountOwnerDialogActive(noContinue)).toBe(false);
    // Prose mentioning the labels mid-sentence is not an option row.
    const prose = `${transcript}\n● Pick "Continue this session as you" or "Change login" there.\n`;
    expect(claudeAccountOwnerDialogActive(prose)).toBe(false);
  });

  it("the not-sent notice raises a notify-only incident; the pre-send notice does not", () => {
    const patterns = backend.getErrorPatterns();
    const hit = (text: string) => patterns.find(p => { p.pattern.lastIndex = 0; return p.pattern.test(text); });
    for (const row of [
      "  ⎿  This session belongs to another account, so nothing was sent. Send a message to choose which account to use.",
      "● Nothing was sent: this session can't continue on your current sign-in. To continue it here, sign in again with the account or API key it began with.",
    ]) {
      const p = hit(`${transcript}${row}\n${composer}`);
      expect(p?.type).toBe("config_error");
      expect(p?.action).toBe("notify");
      expect(p?.message).toBe("Claude Code didn't send the message: this conversation belongs to another Claude account. Open the agent's View to choose which account to use.");
    }
    expect(hit(`${transcript}  ⎿  This session belongs to another account. Send a message to see your options.\n${composer}`)?.type).not.toBe("config_error");
    expect(hit(`${transcript}● The CLI said "Nothing was sent: this session can't continue on your current sign-in." yesterday.\n${composer}`)).toBeUndefined();
  });

  it("the not-sent incident is posted as the localized notice line", () => {
    const p = backend.getErrorPatterns().find(y => y.message.startsWith("Claude Code didn't send"));
    expect(p?.notice?.(null)).toBe(t("notice.claude_account_not_sent"));
    expect(t("notice.claude_account_not_sent")).not.toBe("notice.claude_account_not_sent");
  });

  it("the parked notice names the agent three times (both languages carry {0} three times)", () => {
    const line = t("inst.dialog_parked_claude_account", "dev");
    expect(line).not.toBe("inst.dialog_parked_claude_account");
    expect(line.split("dev").length - 1).toBe(3);
  });

  function lifecycle() {
    const notifyInstanceTopic = vi.fn();
    const ctx = {
      fleetConfig: { instances: { worker: { backend: "claude-code" } }, defaults: {} },
      logger: { info() {}, warn() {}, error() {}, debug() {} }, eventLog: null, isPlannedRestart: () => false, notifyInstanceTopic,
      webhookEmit: vi.fn(), clearCancelButton: vi.fn(), checkModelFailover() {}, restartSingleInstance: async () => {},
      getInstanceDir: (n: string) => `/nonexistent/${n}`,
    } as unknown as LifecycleContext;
    const daemon = Object.assign(new EventEmitter(), { requestPauseWhenIdle: vi.fn() });
    new InstanceLifecycle(ctx).attachIncidentHandlers("worker", daemon as any);
    return { daemon, text: () => String(notifyInstanceTopic.mock.calls.at(-1)?.[1] ?? "") };
  }

  it.each([
    // M-4417: now only when AgEnD could not answer it; the person chooses on the card.
    ["en", /Claude Code's account question/, /couldn't answer it on its own/, /Choose on the card/, /Exit Claude Code/],
    ["zh-TW", /Claude Code 的帳號問題/, /無法自動回答/, /請在卡片上選擇/, /Exit Claude Code/],
  ] as const)("%s: the parked notice is the account one, not the generic hold", (lang, ...want) => {
    setLocale(lang);
    const d = first(dialog())!;
    const { daemon, text } = lifecycle();
    daemon.emit("dialog_parked", { name: "worker", description: d.description, holdOnly: true, advice: d.parkedAdvice });
    for (const re of want) expect(text()).toMatch(re);
    expect(text()).not.toContain(d.description);
  });
});
