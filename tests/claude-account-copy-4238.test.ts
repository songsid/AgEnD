/**
 * M-4238 part 2: Claude Code 2.1.339's account question, captured on the real CLI (two of our own accounts in one org,
 * the transcript carried the way a profile switch carries it, resumed with `--continue`). Fixtures:
 * tests/fixtures/claude-2.1.339-account-m4238 (account and folder replaced with placeholders; `.ansi.txt` keeps the colours).
 *
 * The question is answered "Copy to <account> and continue", one verified key per screen. M-4417 (the user's rule,
 * 12-11): on every switch, AgEnD's own or not, any organization, to the account the screen names; held (with a card a
 * person answers) only when the screen is not consistent enough to act on.
 */
import { EventEmitter } from "node:events";
import { execFileSync } from "node:child_process";
import { realpathSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClaudeCodeBackend, claudeAccountCopiedNow, claudeAccountOwnerCard, claudeAccountOwnerDialogActive, claudeAccountOwnerState } from "../src/backend/claude-code.js";
import {
  CLAUDE_ACCOUNT_SWITCH_FILE, CLAUDE_ACCOUNT_SWITCH_TTL_MS, claudeAccountDisplay, readClaudeAccountSwitch, writeClaudeAccountSwitch,
} from "../src/backend/claude-account-switch.js";
import { credentialProfileHome } from "../src/backend/credential-profile.js";
import { copyOfLaunched } from "../src/claude-conversation.js";
import { Daemon } from "../src/daemon.js";
import { FleetManager } from "../src/fleet-manager.js";
import { InstanceLifecycle, type LifecycleContext } from "../src/instance-lifecycle.js";
import { LOG_EVENT_TYPES } from "../src/log-service.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const scratch = () => { const d = mkdtempSync(join(tmpdir(), "agend-m4238-")); dirs.push(d); return d; };

const fixture = (name: string): string => name === "blank" ? "\n" : name === "copied-old-view"
  // The old success view back on screen: the same rows as after a copy (what an earlier copy left), no new row printed.
  ? fixture("copied")
  : readFileSync(new URL(`./fixtures/claude-2.1.339-account-m4238/${name}.pane.txt`, import.meta.url), "utf8");
const ACCOUNT = "new-user@example.test (Example Org)";
/** M-4417: an unrecorded switch to another organization — the captures with the account replaced. */
const CROSS = "someone@other-org.test (Other Org)";
const cross = (name: string) => fixture(name).split(ACCOUNT).join(CROSS);
const composer = "\n────────────────────────────────────────────────────────────────────────────────\n❯ \n────────────────────────────────────────────────────────────────────────────────\n  ⏵⏵ auto mode on (shift+tab to cycle)\n";

type Entry = { pattern: RegExp; isActive?: (p: string) => boolean; keys: string[]; holdOnly?: boolean; blocksDelivery?: boolean; inputBlocked?: boolean;
  description: string; answerLog?: { event: string; detail: () => Record<string, unknown> }; onAnswered?: () => void };
const matches = (d: Entry, p: string) => { d.pattern.lastIndex = 0; return d.isActive ? d.isActive(p) : d.pattern.test(p); };
const tables = (backend: ClaudeCodeBackend) => [["startup", backend.getStartupDialogs() as Entry[]], ["runtime", backend.getRuntimeDialogs!() as Entry[]]] as const;
/** The entry the daemon acts on: the first that matches. */
const first = (table: Entry[], p: string) => table.find(d => matches(d, p)) ?? null;
const HOLD = "Claude account dialog: this session belongs to another account";

function withRecord(record?: { account?: string; at?: number }) {
  const dir = scratch();
  if (record) writeFileSync(join(dir, CLAUDE_ACCOUNT_SWITCH_FILE), JSON.stringify({ from: "profile-a", to: "profile-b", account: record.account ?? ACCOUNT, at: record.at ?? Date.now() }));
  return { dir, backend: new ClaudeCodeBackend(dir) };
}

describe("M-4238 the real 2.1.339 account question", () => {
  it("reads both steps from the capture: unnumbered rows, the cursor starting on Exit, then on Go Back", () => {
    expect(claudeAccountOwnerState(fixture("dialog"))).toEqual({ step: "choose", cursor: "exit", account: ACCOUNT, copyTarget: ACCOUNT });
    expect(claudeAccountOwnerState(fixture("down1"))).toEqual({ step: "choose", cursor: "change", account: ACCOUNT, copyTarget: ACCOUNT });
    expect(claudeAccountOwnerState(fixture("down2"))).toEqual({ step: "choose", cursor: "copy", account: ACCOUNT, copyTarget: ACCOUNT });
    expect(claudeAccountOwnerState(fixture("confirm"))).toEqual({ step: "confirm", cursor: "back", target: ACCOUNT });
    expect(claudeAccountOwnerState(fixture("confirm-up"))).toEqual({ step: "confirm", cursor: "continue", target: ACCOUNT });
    // After the copy: the notice, the next message, a later --continue — none is the question.
    for (const n of ["copied", "next-message", "relaunch"]) expect(claudeAccountOwnerDialogActive(fixture(n)), n).toBe(false);
  });

  it("M-5996: 2.1.358 asks the same question for --resume <id>, with a small first letter in its footer: AgEnD walks to Copy", () => {
    const real = readFileSync(new URL("./fixtures/claude-2.1.358-account-m5996/dialog.pane.txt", import.meta.url), "utf8");
    expect(real).toContain("enter to confirm · esc to exit");
    const { backend } = withRecord({});
    for (const [cursor, key] of [["Exit Claude Code", "Down"], ["Change login", "Down"], [`Copy to ${ACCOUNT} and continue`, "Enter"]] as const) {
      const screen = real.replace("❯ Exit Claude Code", "  Exit Claude Code").replace(`  ${cursor}`, `❯ ${cursor}`);
      for (const [table, t] of tables(backend)) expect(first(t, screen)?.keys, `${cursor} ${table}`).toEqual([key]);
    }
  });

  it("a quote of either step above the live composer is not the question", () => {
    for (const n of ["dialog", "down2", "confirm", "confirm-up"]) {
      expect(claudeAccountOwnerDialogActive(`${fixture(n).trimEnd()}\n● That was Claude's account question.\n${composer}`), n).toBe(false);
    }
  });

  it("M-4417: with no switch record, and to another organization, the same walk in both tables", () => {
    const { backend } = withRecord();
    const want: Record<string, string[]> = { dialog: ["Down"], down1: ["Down"], down2: ["Enter"], confirm: ["Up"], "confirm-up": ["Enter"] };
    for (const read of [fixture, cross]) for (const [n, keys] of Object.entries(want)) {
      for (const [table, t] of tables(backend)) {
        const d = first(t, read(n));
        expect(d?.keys, `${n} ${table}`).toEqual(keys);
        expect(d!.holdOnly).toBeUndefined();
        expect(d!.blocksDelivery && d!.inputBlocked).toBe(true);
      }
    }
  });

  it("after AgEnD's own switch to that account: Down, Down, Enter on Copy; Up, Enter on Continue — never Escape", () => {
    const { backend } = withRecord({});
    const want: Record<string, string[]> = { dialog: ["Down"], down1: ["Down"], down2: ["Enter"], confirm: ["Up"], "confirm-up": ["Enter"] };
    for (const [n, keys] of Object.entries(want)) {
      for (const [table, t] of tables(backend)) {
        const d = first(t, fixture(n));
        expect(d?.keys, `${n} ${table}`).toEqual(keys);
        expect(d!.holdOnly).toBeUndefined();
        expect(d!.blocksDelivery && d!.inputBlocked).toBe(true);
      }
    }
    // No entry of either table sends Escape (it exits on the first step) or Enter anywhere but on Copy / Continue.
    for (const n of ["dialog", "down1", "down2", "confirm", "confirm-up"]) {
      for (const [, t] of tables(backend)) {
        for (const d of t.filter(x => matches(x, fixture(n)))) {
          expect(d.keys).not.toContain("Escape");
          if (d.keys.includes("Enter")) expect(["down2", "confirm-up"]).toContain(n);
        }
      }
    }
  });

  it("M-4417: the record never decides (another account in it, stale, from the future); the screen's account is copied to", () => {
    const now = Date.now();
    for (const record of [{ account: "other@example.test (Example Org)" }, { account: "new-user@example.test (Other Org)" },
      { at: now - CLAUDE_ACCOUNT_SWITCH_TTL_MS - 1000 }, { at: now + 60_000 }]) {
      const { backend } = withRecord(record);
      for (const [n, keys] of [["dialog", ["Down"]], ["down2", ["Enter"]], ["confirm-up", ["Enter"]]] as const) {
        for (const [table, t] of tables(backend)) expect(first(t, fixture(n))?.keys, `${JSON.stringify(record)} ${n} ${table}`).toEqual(keys);
      }
    }
  });

  it("held (with the account card) when the first step's rows disagree: \"Logged in as\" names someone else than the Copy row", () => {
    const { backend } = withRecord({});
    const loggedOther = fixture("down2").replace(`Logged in as  ${ACCOUNT}`, "Logged in as  other@example.test (Example Org)");
    for (const [table, t] of tables(backend)) {
      const d = first(t, loggedOther) as Entry & { remoteCard?: (p: string) => unknown };
      expect(d?.description, table).toBe(HOLD);
      expect(d!.remoteCard).toBe(claudeAccountOwnerCard);
    }
  });

  it("a backend called without an instance (this null) answers the same, with no record to spend", () => {
    const t = ClaudeCodeBackend.prototype.getStartupDialogs.call(null) as Entry[];
    expect(first(t, fixture("down2"))?.keys).toEqual(["Enter"]);
  });

  it("the confirming Enter logs the choice (the account the screen named) and spends the record; a second question is answered too", () => {
    const { dir, backend } = withRecord({});
    first(backend.getRuntimeDialogs!() as Entry[], fixture("down2"));          // the first step names the account
    const d = first(backend.getRuntimeDialogs!() as Entry[], fixture("confirm-up"))!;
    expect(d.answerLog?.event).toBe("claude_account_copied");
    expect(d.answerLog!.detail()).toEqual({ account: ACCOUNT, from: "profile-a", to: "profile-b", recorded: true });
    d.onAnswered!();
    expect(existsSync(join(dir, CLAUDE_ACCOUNT_SWITCH_FILE))).toBe(false);
    expect(first(backend.getRuntimeDialogs!() as Entry[], fixture("dialog"))?.keys).toEqual(["Down"]);
  });

  it("M-4417: unrecorded and cross-org, the log names the account the dialog named, recorded false", () => {
    const { backend } = withRecord();
    first(backend.getRuntimeDialogs!() as Entry[], cross("down2"));
    const d = first(backend.getRuntimeDialogs!() as Entry[], cross("confirm-up"))!;
    expect(d.answerLog!.detail()).toEqual({ account: CROSS, recorded: false });
  });

  it("the daemon emits the Log line (detail read before onAnswered) and the fleet writes it to the agent's Log", () => {
    const order: string[] = [];
    const fake = Object.assign(new EventEmitter(), { name: "worker", logger: { info: vi.fn(), warn: vi.fn() } });
    const events: unknown[] = [];
    fake.on("dialog_answer_logged", e => { order.push("emit"); events.push(e); });
    (Daemon.prototype as any).noteDialogAnswered.call(fake, {
      description: "x", keys: ["Enter"], pattern: /x/,
      answerLog: { event: "claude_account_copied", detail: () => { order.push("detail"); return { to: "profile-b" }; } },
      onAnswered: () => order.push("answered"),
    });
    expect(order).toEqual(["detail", "answered", "emit"]);
    expect(events).toEqual([{ name: "worker", event: "claude_account_copied", detail: { to: "profile-b" } }]);

    const insert = vi.fn();
    const ctx = {
      fleetConfig: { instances: { worker: { backend: "claude-code" } }, defaults: {} },
      logger: { info() {}, warn() {}, error() {}, debug() {} }, eventLog: { insert }, isPlannedRestart: () => false, notifyInstanceTopic: vi.fn(),
      webhookEmit: vi.fn(), clearCancelButton: vi.fn(), checkModelFailover() {}, restartSingleInstance: async () => {},
      getInstanceDir: (n: string) => `/nonexistent/${n}`,
    } as unknown as LifecycleContext;
    const daemon = Object.assign(new EventEmitter(), { requestPauseWhenIdle: vi.fn() });
    new InstanceLifecycle(ctx).attachIncidentHandlers("worker", daemon as any);
    daemon.emit("dialog_answer_logged", events[0]);
    expect(insert).toHaveBeenCalledWith("worker", "claude_account_copied", { to: "profile-b" });
    expect(LOG_EVENT_TYPES.has("claude_account_copied")).toBe(true);
    // Logging an answer never sends a chat notice.
    daemon.emit("dialog_answer_logged", { name: "worker", event: "claude_account_copied", detail: { account: CROSS, recorded: false } });
    expect(ctx.notifyInstanceTopic).not.toHaveBeenCalled();
  });
});

describe("M-4505 Claude account copies stay in the Log tab", () => {
  it.each([
    ["topic", { account: ACCOUNT, from: "profile-a", to: "profile-b", recorded: true }],
    ["topic", { account: CROSS, recorded: false }],
    ["classic", { account: CROSS, recorded: false }],
    ["web", { account: CROSS, recorded: false }],
    ["fallback", { account: CROSS, recorded: false }],
    ["none", { recorded: false }],
  ] as const)("logs a confirmed copy once without notifying %s", (route, detail) => {
    const notifyInstanceTopic = vi.fn(), insert = vi.fn();
    const ctx = {
      fleetConfig: { instances: { worker: { backend: "claude-code", topic_id: 42 } }, defaults: {} },
      logger: { info() {}, warn() {}, error() {}, debug() {} }, eventLog: { insert }, isPlannedRestart: () => false, notifyInstanceTopic,
      isClassicInstance: () => route === "classic", instanceNoticeRoute: () => route,
      webhookEmit: vi.fn(), clearCancelButton: vi.fn(), checkModelFailover() {}, restartSingleInstance: async () => {},
      getInstanceDir: (n: string) => `/nonexistent/${n}`,
    } as unknown as LifecycleContext;
    const daemon = Object.assign(new EventEmitter(), { requestPauseWhenIdle: vi.fn() });
    new InstanceLifecycle(ctx).attachIncidentHandlers("worker", daemon as any);
    daemon.emit("dialog_answer_confirmed", { name: "worker", event: "claude_account_copied", detail });
    expect(insert.mock.calls).toEqual([["worker", "claude_account_copied", detail]]);
    expect(notifyInstanceTopic).not.toHaveBeenCalled();
  });

  it("no fresh proof: the Log tab says the answer was given but the copy not confirmed; nothing in the chat", () => {
    const notifyInstanceTopic = vi.fn(), insert = vi.fn();
    const ctx = {
      fleetConfig: { instances: { worker: { backend: "claude-code", topic_id: 42 } }, defaults: {} },
      logger: { info() {}, warn() {}, error() {}, debug() {} }, eventLog: { insert }, isPlannedRestart: () => false, notifyInstanceTopic,
      instanceNoticeRoute: () => "topic", webhookEmit: vi.fn(), clearCancelButton: vi.fn(), checkModelFailover() {}, restartSingleInstance: async () => {},
      getInstanceDir: (n: string) => `/nonexistent/${n}`,
    } as unknown as LifecycleContext;
    const daemon = Object.assign(new EventEmitter(), { requestPauseWhenIdle: vi.fn() });
    new InstanceLifecycle(ctx).attachIncidentHandlers("worker", daemon as any);
    daemon.emit("dialog_answer_unconfirmed", { name: "worker", event: "claude_account_copied", detail: { account: CROSS, recorded: false } });
    expect(insert).toHaveBeenCalledWith("worker", "claude_account_copy_unconfirmed", { account: CROSS, recorded: false });
    expect(notifyInstanceTopic).not.toHaveBeenCalled();
    expect(LOG_EVENT_TYPES.has("claude_account_copy_unconfirmed")).toBe(true);
  });
});

describe("M-4417 (Prism #5144) the copy's proof is bound to this answer and is the newest thing on screen", () => {
  it("Claude's own success row right above the composer box: proof", () => {
    expect(claudeAccountCopiedNow(fixture("copied"), ACCOUNT)).toBe(true);
  });
  it("an older copy line with later rows below it, a quote, another account, or the dialog still open: no proof", () => {
    expect(claudeAccountCopiedNow(fixture("next-message"), ACCOUNT)).toBe(false);
    const quoted = fixture("copied").replace(`∷ Copied to ${ACCOUNT}.`, `● As it said: Copied to ${ACCOUNT}.`);
    expect(claudeAccountCopiedNow(quoted, ACCOUNT)).toBe(false);
    expect(claudeAccountCopiedNow(fixture("copied"), CROSS)).toBe(false);
    expect(claudeAccountCopiedNow(fixture("confirm-up"), ACCOUNT)).toBe(false);
  });
  it("the check is bound when the answer is logged: a later question naming another account does not change it", () => {
    const { backend } = withRecord();
    const confirmEntry = () => (backend.getRuntimeDialogs!() as Array<Entry & { answerConfirmed?: () => { count(p: string): number; newest(p: string): boolean } | null }>).find(d => d.answerConfirmed)!;
    first(backend.getRuntimeDialogs!() as Entry[], fixture("confirm-up"));
    const proof = confirmEntry().answerConfirmed!()!;
    first(backend.getRuntimeDialogs!() as Entry[], cross("confirm-up"));         // the next question names CROSS
    expect([proof.newest(fixture("copied")), proof.count(fixture("copied"))]).toEqual([true, 1]);
    expect([proof.newest(cross("copied")), proof.count(cross("copied"))]).toEqual([false, 0]);
  });
});

describe("M-4417 (Prism #5144) the strict reading: only the dialog's own block, as the live dialog draws it", () => {
  const { backend } = withRecord();
  const auto = (p: string) => (tables(backend)[1][1] as Entry[]).find(d => matches(d, p) && d.keys.length > 0) ?? null;
  it("the captures are read; the copy target is the one Copy row's account", () => {
    for (const n of ["dialog", "down1", "down2", "confirm", "confirm-up"]) expect(auto(fixture(n)), n).not.toBeNull();
  });
  it("two \"Logged in as\" rows that differ: not acted on (no one identity), but a person still gets the card", () => {
    // The top row (read last, bottom up) matches the Copy row; the one below it does not.
    const p = fixture("down2").replace(`Logged in as  ${ACCOUNT}`, `Logged in as  ${ACCOUNT}\n  Logged in as  other@example.test (Example Org)`);
    expect(auto(p)).toBeNull();
    expect(claudeAccountOwnerCard(p)).not.toBeNull();
  });
  it("a second Copy row: not acted on, but a person still gets the card with both", () => {
    const p = fixture("down2").replace(`Copy to ${ACCOUNT} and continue`, `Copy to ${ACCOUNT} and continue\n    Copy to x@y.test (Z) and continue`);
    expect(auto(p)).toBeNull();
    expect(claudeAccountOwnerCard(p)!.options.map(o => o.title)).toEqual(["Exit Claude Code", `Copy to ${ACCOUNT} and continue`, "Copy to x@y.test (Z) and continue"]);
  });
  it.each([
    ["an unrelated row between the title and the options", (p: string) => p.replace(`Logged in as  ${ACCOUNT}`, `Logged in as  ${ACCOUNT}\n  Note: something else`)],
    ["no top border above the title", (p: string) => p.replace(/▔{8,}/, "")],
    ["no footer as the last row", (p: string) => p.replace(/\n[^\n]*Enter to confirm · Esc to exit[^\n]*/, "")],
    ["a composer below", (p: string) => `${p.trimEnd()}\n${composer}`],
  ] as const)("not acted on, no card: %s", (_why, change) => {
    const p = change(fixture("down2"));
    expect(auto(p)).toBeNull();
    expect(claudeAccountOwnerCard(p)).toBeNull();
  });
});

describe("M-4238 the switch record", () => {
  it("names the account as the screen does, from the profile's .claude.json", () => {
    const dir = scratch(), path = join(dir, ".claude.json");
    writeFileSync(path, JSON.stringify({ oauthAccount: { emailAddress: "new-user@example.test", organizationName: "Example Org", accountUuid: "x" } }));
    expect(claudeAccountDisplay(path)).toBe(ACCOUNT);
    for (const bad of [{}, { oauthAccount: { emailAddress: "a@b.c" } }, { oauthAccount: { emailAddress: "a@b.c", organizationName: "x\ny" } }]) {
      writeFileSync(path, JSON.stringify(bad));
      expect(claudeAccountDisplay(path)).toBeNull();
    }
    expect(claudeAccountDisplay(join(dir, "missing.json"))).toBeNull();
  });

  it("is live for its window only", () => {
    const dir = scratch();
    writeClaudeAccountSwitch(dir, { from: null, to: "profile-b", account: ACCOUNT }, 1_000_000);
    expect(readClaudeAccountSwitch(dir, 1_000_000)).toEqual({ from: null, to: "profile-b", account: ACCOUNT, at: 1_000_000 });
    expect(readClaudeAccountSwitch(dir, 1_000_000 + CLAUDE_ACCOUNT_SWITCH_TTL_MS + 1)).toBeNull();
    expect(readClaudeAccountSwitch(dir, 999_000)).toBeNull();
    expect(readClaudeAccountSwitch(null)).toBeNull();
  });

  it("the fleet records a carried Claude switch, clears it when nothing was carried or the account is unknown", () => {
    const dataDir = scratch(), instanceDir = join(dataDir, "instances", "worker");
    mkdirSync(instanceDir, { recursive: true });
    const profile = credentialProfileHome(dataDir, "claude-code", "profile-b");
    mkdirSync(profile, { recursive: true });
    writeFileSync(join(profile, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "new-user@example.test", organizationName: "Example Org" } }));
    const fake = { dataDir, getInstanceDir: () => instanceDir, logger: { info: vi.fn(), warn: vi.fn() } };
    const record = (FleetManager.prototype as any).recordClaudeAccountSwitch;
    record.call(fake, "worker", { backend: "claude-code", from: "profile-a", to: "profile-b" }, true);
    expect(readClaudeAccountSwitch(instanceDir)).toMatchObject({ from: "profile-a", to: "profile-b", account: ACCOUNT });
    record.call(fake, "worker", { backend: "claude-code", from: "profile-b", to: "profile-a" }, false);
    expect(existsSync(join(instanceDir, CLAUDE_ACCOUNT_SWITCH_FILE))).toBe(false);
    record.call(fake, "worker", { backend: "claude-code", from: "profile-a", to: "nobody" }, true);
    expect(existsSync(join(instanceDir, CLAUDE_ACCOUNT_SWITCH_FILE))).toBe(false);
    record.call(fake, "worker", { backend: "codex", from: "a", to: "profile-b" }, true);
    expect(existsSync(join(instanceDir, CLAUDE_ACCOUNT_SWITCH_FILE))).toBe(false);
  });
});

/**
 * #4958 review F1: the real Daemon and backend on a stub tmux. A frame that lags behind a key (Claude is loading the
 * carried transcript) is the same screen scanned again: it must not get the key twice. Each step is its own claim.
 */
describe("M-4238 one key per screen through the real daemon", () => {
  const NEXT: Record<string, string> = { "dialog|Down": "down1", "down1|Down": "down2", "down2|Enter": "confirm", "confirm|Up": "confirm-up", "confirm-up|Enter": "copied" };
  function rig(opts: { advance: boolean; unrecorded?: true; oldCopyInHistory?: true; copyFails?: true; instant?: true; messageWaits?: true; onCopied?: (dir: string) => void }) {
    const dir = scratch();
    writeFileSync(join(dir, "window-id"), "@9");
    if (!opts.unrecorded) writeFileSync(join(dir, CLAUDE_ACCOUNT_SWITCH_FILE), JSON.stringify({ from: "profile-a", to: "profile-b", account: ACCOUNT, at: Date.now() }));
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const daemon: any = new Daemon("worker", {
      working_directory: dir, backend: "claude-code", log_level: "silent",
      restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 },
      context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 },
      hang_detector: { enabled: false, timeout_minutes: 10, idle_debounce_ms: 10 },
    } as any, dir, false, new ClaudeCodeBackend(dir) as any, undefined, { child: () => logger } as any);
    const state = { screen: "dialog" };
    const keys: string[] = [];
    // M-6008: a message that waited for the agent is on screen right below Claude's row, before anyone could look.
    const shown = (name: string) => { const text = (opts.unrecorded ? cross : fixture)(name); return opts.messageWaits && name === "copied" ? text.replace(/(∷ Copied to .*)/, "$1\n\n❯ [from:someone] what did you work on last?\n\n● Looking.") : text; };
    daemon.tmux = {
      capturePane: vi.fn(async () => shown(state.screen)),
      // M-4417 (Prism #5144): the scrollback — an earlier copy's row above, when the test says so.
      // The old view back on screen is those same rows, not new ones: the scrollback holds the earlier row once.
      capturePaneWithHistory: vi.fn(async () => state.screen === "copied-old-view" ? fixture("copied")
        : (opts.oldCopyInHistory ? `${fixture("copied")}\n` : "") + shown(state.screen)),
      isWindowAlive: vi.fn(async () => true),
      sendSpecialKey: vi.fn(async (key: string) => {
        keys.push(key);
        if (opts.advance) {
          const next = NEXT[`${state.screen}|${key}`] ?? `unexpected ${key} on ${state.screen}`;
          // Claude prints its success row a moment after the confirming Enter (never at the key), or — the copy failed and
          // the dialog went away — goes back to what was on screen before.
          if (next === "copied" && opts.instant) state.screen = "copied";            // already on screen when the key resolves
          else if (next === "copied") { state.screen = "blank"; setTimeout(() => { state.screen = opts.copyFails ? "copied-old-view" : "copied"; if (!opts.copyFails) opts.onCopied?.(dir); }, 300); }
          else state.screen = next;
        }
        return true;
      }),
      sendKeys: vi.fn(async () => true), pasteText: vi.fn(async () => true), pasteBuffer: vi.fn(async () => true),
      getWindowId: () => "@9", getLastPasteError: () => null, isLastPasteFailureRecoverable: () => true, getLastSendSpecialKeyError: () => null,
    };
    daemon.controlClient = { isIdle: () => true, waitUntilIdle: async () => true, waitForIdle: async () => true };
    daemon.submitSystemPaste = vi.fn(async () => true);
    vi.spyOn(daemon, "paneLiveness").mockResolvedValue("alive");
    const logged: unknown[] = [];
    // M-4417 (Prism #5144): an answer with a proof is reported once proved (the Log tab's line).
    daemon.on("dialog_answer_confirmed", (e: unknown) => logged.push(e));
    // Fable #5144: and never as a plain "logged" answer (that is the Log tab's "copied" line without proof).
    const plain: unknown[] = [], unconfirmed: unknown[] = [];
    daemon.on("dialog_answer_logged", (e: unknown) => plain.push(e));
    daemon.on("dialog_answer_unconfirmed", (e: unknown) => unconfirmed.push(e));
    return { daemon, dir, state, keys, logged, plain, unconfirmed, logger };
  }
  async function startupScan(daemon: any, budgetMs: number) {
    let verdict: boolean | undefined;
    const done = daemon.dismissDialogsUntilReady(budgetMs, 250).then((v: boolean) => { verdict = v; });
    for (let i = 0; i < (budgetMs + 4_000) / 100 && verdict === undefined; i++) await vi.advanceTimersByTimeAsync(100);
    await done;
    return verdict;
  }
  afterEach(() => vi.useRealTimers());

  describe("M-6008: a message waits below the copy's row", () => {
    const LAUNCH = "11111111-2222-4333-8444-000000000001", OLD = "11111111-2222-4333-8444-000000000002", NEW = "11111111-2222-4333-8444-000000000003", FOLDER = "-work";
    let home: string;
    beforeEach(() => { home = scratch(); vi.stubEnv("AGEND_HOME", home); });
    afterEach(() => vi.unstubAllEnvs());
    /** What AgEnD and Claude keep: the launch's conversation, the status line, and the conversation the status line names. */
    const files = (dir: string, o: { now: string; from?: string; launch?: string; cut?: true }) => {
      writeFileSync(join(dir, "claude-conversation.json"), JSON.stringify({ v: 1, own: { account: "profile-b", folder: FOLDER, id: OLD }, next: "resume", launch: { account: "profile-b", folder: FOLDER, id: OLD, launch: LAUNCH, began: false }, known: [LAUNCH], due: [] }));
      writeFileSync(join(dir, "statusline.json"), JSON.stringify({ _agendLaunchId: o.launch ?? LAUNCH, session_id: o.now }));
      const at = join(credentialProfileHome(home, "claude-code", "profile-b"), "projects", FOLDER); mkdirSync(at, { recursive: true });
      const row = JSON.stringify({ type: "user", uuid: "u", ...(o.from ? { forkedFrom: { sessionId: o.from, messageUuid: "m" } } : {}) });
      writeFileSync(join(at, `${o.now}.jsonl`), `{"type":"session-owner"}\n${o.cut ? row.slice(0, -4) : `${row}\n`}`);
    };

    it.each(["ready", "partial", "changed", "timeout"])("screen first, then status, then file without idle (%s)", async scenario => {
      vi.useFakeTimers();
      vi.setSystemTime(Date.now() - 60_000); // fixture files are created after the simulated launch
      const { daemon, dir, logged, keys } = rig({ advance: true });
      files(dir, { now: OLD });
      const projects = realpathSync(join(credentialProfileHome(home, "claude-code", "profile-b"), "projects", FOLDER));
      daemon.backend.observationLaunchId = LAUNCH;
      daemon.backend.namedResume = { projects, source: OLD, launch: LAUNCH, name: "Demo" };
      await startupScan(daemon, 30_000);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(logged).toHaveLength(1);
      writeFileSync(join(dir, "statusline.json"), JSON.stringify({ _agendLaunchId: LAUNCH, session_id: NEW }));
      await vi.advanceTimersByTimeAsync(scenario === "timeout" ? 21_000 : 1_000);
      const id = scenario === "changed" ? "11111111-2222-4333-8444-000000000004" : NEW;
      if (scenario === "partial") {
        files(dir, { now: id, from: OLD, cut: true });
        await vi.advanceTimersByTimeAsync(1_000);
        expect(readFileSync(join(projects, id + ".jsonl"), "utf8")).not.toContain("custom-title");
      }
      files(dir, { now: id, from: OLD });
      await vi.advanceTimersByTimeAsync(1_000);
      const rows = readFileSync(join(projects, id + ".jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));
      expect(rows.filter(row => row.type === "custom-title")).toEqual(scenario === "ready" || scenario === "partial"
        ? [{ type: "custom-title", customTitle: "Demo", sessionId: NEW }] : []);
      expect(keys).toEqual(["Down", "Down", "Enter", "Up", "Enter"]);
    });

    it("Claude's own record proves the copy, and the Log tab says copied", async () => {
      vi.useFakeTimers();
      const { daemon, dir, logged, unconfirmed } = rig({ advance: true, messageWaits: true, onCopied: d => files(d, { now: NEW, from: OLD }) });
      files(dir, { now: OLD });
      await startupScan(daemon, 30_000);
      await vi.advanceTimersByTimeAsync(25_000);
      expect(logged).toHaveLength(1);
      expect(unconfirmed).toHaveLength(0);
    });

    it("without it the row alone is still no proof", async () => {
      vi.useFakeTimers();
      const { daemon, dir, logged, unconfirmed } = rig({ advance: true, messageWaits: true });
      files(dir, { now: OLD });
      await startupScan(daemon, 30_000);
      await vi.advanceTimersByTimeAsync(25_000);
      expect(logged).toHaveLength(0);
      expect(unconfirmed).toHaveLength(1);
    });

    it.each([
      ["the same conversation", { now: OLD, from: OLD }, false],
      ["another one that is no copy", { now: NEW }, false],
      ["a copy of something else", { now: NEW, from: LAUNCH }, false],
      ["another launch's status line", { now: NEW, from: OLD, launch: NEW }, false],
      ["a row that is not written to its end", { now: NEW, from: OLD, cut: true as const }, false],
      ["a copy of this launch's conversation", { now: NEW, from: OLD }, true],
    ] as const)("%s", (_n, then, proved) => {
      const dir = scratch();
      files(dir, { now: OLD });
      const copied = copyOfLaunched({ dataDir: home }, dir)!;
      expect(copied()).toBe(false);
      files(dir, then);
      expect(copied()).toBe(proved);
    });

    it("Prism on #6274: a copy the status line named before the last key proves nothing, a copy of that one does", () => {
      // The record still names the old conversation, while this launch is already in a copy of it.
      const dir = scratch(), THIRD = "11111111-2222-4333-8444-000000000004";
      files(dir, { now: NEW, from: OLD });
      const copied = copyOfLaunched({ dataDir: home }, dir)!;
      expect(copied(), "nothing has changed since").toBe(false);
      files(dir, { now: THIRD, from: OLD });
      expect(copied(), "not a copy of what the launch was in").toBe(false);
      files(dir, { now: THIRD, from: NEW });
      expect(copied()).toBe(true);
    });

    it("Prism on #6274: the same, and the answer failed: not confirmed", async () => {
      vi.useFakeTimers();
      const { daemon, dir, logged, unconfirmed } = rig({ advance: true, oldCopyInHistory: true, copyFails: true });   // the earlier copy's row is on screen again, no new one
      files(dir, { now: NEW, from: OLD });
      await startupScan(daemon, 30_000);
      await vi.advanceTimersByTimeAsync(25_000);
      expect(logged).toHaveLength(0);
      expect(unconfirmed).toHaveLength(1);
    });

    it.skipIf(process.platform === "win32")("Prism on #6274: a pipe or a link in the conversation's place is no proof, and nothing waits for it", () => {
      const dir = scratch(); files(dir, { now: OLD });
      const copied = copyOfLaunched({ dataDir: home }, dir)!, at = join(credentialProfileHome(home, "claude-code", "profile-b"), "projects", FOLDER, `${NEW}.jsonl`);
      files(dir, { now: NEW, from: OLD }); rmSync(at); execFileSync("mkfifo", [at]);
      const t = performance.now();
      expect(copied()).toBe(false);
      expect(performance.now() - t).toBeLessThan(1_000);
      rmSync(at); const real = join(home, "elsewhere.jsonl"); writeFileSync(real, `${JSON.stringify({ forkedFrom: { sessionId: OLD } })}\n`); symlinkSync(real, at);
      expect(copied()).toBe(false);
    });

    it("no record of a launch: nothing to prove it with", () => { expect(copyOfLaunched({ dataDir: home }, scratch())).toBeNull(); });
  });

  it("M-6008: daemon.log gets no mail address, the Log tab keeps the account", async () => {
    vi.useFakeTimers();
    const { daemon, logged, logger } = rig({ advance: true });
    await startupScan(daemon, 30_000);
    await vi.advanceTimersByTimeAsync(2_000);
    const line = logger.info.mock.calls.find((c: unknown[]) => String(c[1]).startsWith("Answered a CLI dialog"))!;
    expect(line[0]).toMatchObject({ account: "<mail> (Example Org)" });
    expect(JSON.stringify(logger.info.mock.calls) + JSON.stringify(logger.warn.mock.calls)).not.toContain("new-user@example.test");
    expect(logged[0]).toMatchObject({ detail: { account: ACCOUNT } });
  });

  it("startup: the screen never moves (a lagging frame) — one Down, never a second", async () => {
    vi.useFakeTimers();
    const { daemon, keys } = rig({ advance: false });
    await startupScan(daemon, 15_000);
    expect(keys).toEqual(["Down"]);
  });

  it("runtime: the same frame on every poll — one Down, never a second", async () => {
    vi.useFakeTimers();
    const { daemon, keys } = rig({ advance: false });
    daemon.startErrorMonitor();
    await vi.advanceTimersByTimeAsync(60_000);
    daemon.freezeRuntimeMonitors();
    expect(keys).toEqual(["Down"]);
  });

  it("startup: the captured walk gets exactly Down, Down, Enter, Up, Enter; logged once, record spent", async () => {
    vi.useFakeTimers();
    const { daemon, dir, state, keys, logged, logger } = rig({ advance: true });
    const checkpoint = vi.fn(() => "watch" as const);
    vi.spyOn(daemon.backend, "prepareCopyTitle").mockReturnValue(checkpoint);
    await startupScan(daemon, 30_000);
    expect(checkpoint).toHaveBeenCalled();
    expect(daemon.tmux.pasteText).not.toHaveBeenCalled();
    expect(daemon.tmux.sendKeys).not.toHaveBeenCalled();
    expect(keys).toEqual(["Down", "Down", "Enter", "Up", "Enter"]);
    expect(state.screen).toBe("copied");
    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ account: "<mail> (Example Org)", recorded: true }),   // M-6008: no address in daemon.log
      "Answered a CLI dialog: claude_account_copied");
    expect(logged).toEqual([{ name: "worker", event: "claude_account_copied", detail: { account: ACCOUNT, from: "profile-a", to: "profile-b", recorded: true } }]);
    expect(existsSync(join(dir, CLAUDE_ACCOUNT_SWITCH_FILE))).toBe(false);
  });

  it("M-4417 (Prism #5144): the Log tab's proof — confirmed once \"Copied to <account>.\" shows; none when Enter leaves the dialog open", async () => {
    vi.useFakeTimers();
    const ok = rig({ advance: true });
    const confirmed: unknown[] = [];
    ok.daemon.on("dialog_answer_confirmed", (e: unknown) => confirmed.push(e));
    await startupScan(ok.daemon, 30_000);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(confirmed).toEqual([{ name: "worker", event: "claude_account_copied", detail: { account: ACCOUNT, from: "profile-a", to: "profile-b", recorded: true } }]);

    // Prism #5144: the success row already on screen when the confirming key resolves — the baseline was taken before the
    // key, so the row is new: confirmed.
    const instant = rig({ advance: true, instant: true });
    const fast: unknown[] = [];
    instant.daemon.on("dialog_answer_confirmed", (e: unknown) => fast.push(e));
    await startupScan(instant.daemon, 30_000);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(fast).toHaveLength(1);

    // Prism #5144: the dialog closes (a composer) while the baseline read is held: the final Enter is never pressed.
    const closes = rig({ advance: true });
    const read0 = closes.daemon.tmux.capturePaneWithHistory;
    closes.daemon.tmux.capturePaneWithHistory = vi.fn(async () => { const text = await read0(); closes.state.screen = "next-message"; return text; });
    await startupScan(closes.daemon, 30_000);
    expect(closes.keys).toEqual(["Down", "Down", "Enter", "Up"]);
    expect([closes.logged, closes.plain, closes.unconfirmed]).toEqual([[], [], []]);

    // Fable #5144: no baseline (its read failed): the answer goes on, and can never be proved — "not confirmed" at once.
    const noBase = rig({ advance: true });
    const checkpoint = vi.fn(() => "watch" as const);
    vi.spyOn(noBase.daemon.backend, "prepareCopyTitle").mockReturnValue(checkpoint);
    noBase.daemon.tmux.capturePaneWithHistory = vi.fn(async () => { throw new Error("capture failed"); });
    await startupScan(noBase.daemon, 30_000);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(noBase.keys).toEqual(["Down", "Down", "Enter", "Up", "Enter"]);
    expect([noBase.logged, noBase.plain, noBase.unconfirmed.length]).toEqual([[], [], 1]);
    expect(checkpoint).not.toHaveBeenCalled();

    // Another spawn (or launch) after the answer: the proof on its pane is not this answer's — nothing confirmed.
    const respawned = rig({ advance: true });
    const after: unknown[] = [];
    respawned.daemon.on("dialog_answer_confirmed", (e: unknown) => after.push(e));
    // A respawn right after the answer: during the watcher's first read, the pane becomes another launch's.
    const baselineRead = respawned.daemon.tmux.capturePaneWithHistory;
    let reads = 0;
    respawned.daemon.tmux.capturePaneWithHistory = vi.fn(async () => {
      const text = await baselineRead();
      if (++reads === 2) respawned.daemon.spawnGeneration++;     // the first read is the baseline before the key; then the respawn
      return text;
    });
    await startupScan(respawned.daemon, 30_000);
    await vi.advanceTimersByTimeAsync(2_000);
    expect([respawned.logged.length, after, respawned.plain, respawned.unconfirmed.length]).toEqual([0, [], [], 1]);   // still a Log line

    // The dialog goes away back to an earlier copy's success view (its row already in the scrollback): no new row — no proof.
    const old = rig({ advance: true, oldCopyInHistory: true, copyFails: true });
    const oldSeen: string[] = [];
    old.daemon.on("dialog_answer_confirmed", () => oldSeen.push("confirmed"));
    old.daemon.on("dialog_answer_unconfirmed", () => oldSeen.push("unconfirmed"));
    await startupScan(old.daemon, 30_000);
    await vi.advanceTimersByTimeAsync(25_000);
    expect(oldSeen).toEqual(["unconfirmed"]);

    // The Enter is accepted by tmux, but the confirmation stays on screen: logged (the claim is spent), never confirmed.
    const stuck = rig({ advance: true });
    const NEXT_STUCK = (screen: string, key: string) => screen === "confirm-up" && key === "Enter" ? "confirm-up" : screen;
    stuck.daemon.tmux.sendSpecialKey = vi.fn(async (key: string) => {
      stuck.keys.push(key);
      const moved = ({ "dialog|Down": "down1", "down1|Down": "down2", "down2|Enter": "confirm", "confirm|Up": "confirm-up" } as Record<string, string>)[`${stuck.state.screen}|${key}`];
      stuck.state.screen = moved ?? NEXT_STUCK(stuck.state.screen, key);
      return true;
    });
    const seen: string[] = [];
    stuck.daemon.on("dialog_answer_confirmed", () => seen.push("confirmed"));
    stuck.daemon.on("dialog_answer_unconfirmed", () => seen.push("unconfirmed"));
    await startupScan(stuck.daemon, 30_000);
    await vi.advanceTimersByTimeAsync(25_000);
    expect(stuck.logged).toHaveLength(0);
    expect(seen).toEqual(["unconfirmed"]);
    // No proof in time: only "not confirmed" — never the plain answer event the Log tab reads as "copied", never the chat's.
    expect([stuck.plain, ok.plain, instant.plain, old.plain]).toEqual([[], [], [], []]);
  });

  it("M-4417: an unrecorded cross-org switch — the same walk at startup, logged with the account the dialog named", async () => {
    vi.useFakeTimers();
    const { daemon, state, keys, logged } = rig({ advance: true, unrecorded: true });
    await startupScan(daemon, 30_000);
    expect(keys).toEqual(["Down", "Down", "Enter", "Up", "Enter"]);
    expect(state.screen).toBe("copied");
    expect(logged).toEqual([{ name: "worker", event: "claude_account_copied", detail: { account: CROSS, recorded: false } }]);
  });

  it("Prism #5144 runtime: the dialog closes while the baseline read is held — no final Enter", async () => {
    vi.useFakeTimers();
    const closes = rig({ advance: true });
    const read0 = closes.daemon.tmux.capturePaneWithHistory;
    closes.daemon.tmux.capturePaneWithHistory = vi.fn(async () => { const text = await read0(); closes.state.screen = "next-message"; return text; });
    closes.daemon.startErrorMonitor();
    await vi.advanceTimersByTimeAsync(90_000);
    closes.daemon.freezeRuntimeMonitors();
    expect(closes.keys).toEqual(["Down", "Down", "Enter", "Up"]);
  });

  it("runtime: the captured walk gets exactly Down, Down, Enter, Up, Enter", async () => {
    vi.useFakeTimers();
    const { daemon, state, keys, logged } = rig({ advance: true });
    daemon.startErrorMonitor();
    await vi.advanceTimersByTimeAsync(90_000);
    daemon.freezeRuntimeMonitors();
    expect(keys).toEqual(["Down", "Down", "Enter", "Up", "Enter"]);
    expect(state.screen).toBe("copied");
    expect(logged).toHaveLength(1);
  });
});

describe("M-4417 the account card (when AgEnD does not answer it itself)", () => {
  it("first step: the continue choice and Exit by their physical rows; Change login stays in the pane; no Esc; humanOnly", () => {
    const card = claudeAccountOwnerCard(fixture("down2"))!;
    expect(card).toMatchObject({ kind: "question", title: "Claude Code", page: "options", noSkip: true, webOnly: true, humanOnly: true, cursor: 2 });
    expect(card.options.map(o => [o.n, o.title, o.row])).toEqual([[1, "Exit Claude Code", 0], [2, `Copy to ${ACCOUNT} and continue`, 2]]);
    expect(card.options.every(o => o.confirmation?.message)).toBe(true);
    expect(card.question).toContain("This session belongs to another account");
    // Moving the cursor is the same card (identity has no cursor).
    expect(claudeAccountOwnerCard(fixture("dialog"))!.identity).toBe(card.identity);
    expect(claudeAccountOwnerCard(fixture("dialog"))!.cursor).toBe(0);
  });

  it("second step: Continue and Go Back, the cursor where the screen has it; another card than the first step", () => {
    const card = claudeAccountOwnerCard(fixture("confirm"))!;
    expect(card.options.map(o => [o.title, o.row])).toEqual([["Continue", 0], ["Go Back", 1]]);
    expect([card.cursor, claudeAccountOwnerCard(fixture("confirm-up"))!.cursor]).toEqual([1, 0]);
    expect(card.question).toContain(`Copy this session to ${ACCOUNT}?`);
    expect(card.identity).not.toBe(claudeAccountOwnerCard(fixture("dialog"))!.identity);
  });

  it("no card off the dialog: after the copy, or a quote above the composer", () => {
    for (const n of ["copied", "next-message", "relaunch"]) expect(claudeAccountOwnerCard(fixture(n)), n).toBeNull();
    expect(claudeAccountOwnerCard(`${fixture("dialog").trimEnd()}\n● quoted\n${composer}`)).toBeNull();
  });
});
