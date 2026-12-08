/**
 * M-4238 part 2: Claude Code 2.1.339's account question, captured on the real CLI (two of our own accounts in one org,
 * the transcript carried the way a profile switch carries it, resumed with `--continue`). Fixtures:
 * tests/fixtures/claude-2.1.339-account-m4238 (account and folder replaced with placeholders; `.ansi.txt` keeps the colours).
 *
 * The question is answered "Copy to <account> and continue" only after AgEnD's own switch, for exactly the account it
 * switched to, one verified key per screen; anything else is held for a person.
 */
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ClaudeCodeBackend, claudeAccountOwnerDialogActive, claudeAccountOwnerState } from "../src/backend/claude-code.js";
import {
  CLAUDE_ACCOUNT_SWITCH_FILE, CLAUDE_ACCOUNT_SWITCH_TTL_MS, claudeAccountDisplay, readClaudeAccountSwitch, writeClaudeAccountSwitch,
} from "../src/backend/claude-account-switch.js";
import { credentialProfileHome } from "../src/backend/credential-profile.js";
import { Daemon } from "../src/daemon.js";
import { FleetManager } from "../src/fleet-manager.js";
import { InstanceLifecycle, type LifecycleContext } from "../src/instance-lifecycle.js";
import { LOG_EVENT_TYPES } from "../src/log-service.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const scratch = () => { const d = mkdtempSync(join(tmpdir(), "agend-m4238-")); dirs.push(d); return d; };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/claude-2.1.339-account-m4238/${name}.pane.txt`, import.meta.url), "utf8");
const ACCOUNT = "new-user@example.test (Example Org)";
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

  it("a quote of either step above the live composer is not the question", () => {
    for (const n of ["dialog", "down2", "confirm", "confirm-up"]) {
      expect(claudeAccountOwnerDialogActive(`${fixture(n).trimEnd()}\n● That was Claude's account question.\n${composer}`), n).toBe(false);
    }
  });

  it("with no switch record, both steps are held in both tables: no key, deliveries and input blocked", () => {
    const { backend } = withRecord();
    for (const n of ["dialog", "down1", "down2", "confirm", "confirm-up"]) {
      for (const [table, t] of tables(backend)) {
        const d = first(t, fixture(n));
        expect(d?.description, `${n} ${table}`).toBe(HOLD);
        expect(d!.keys).toEqual([]);
        expect(d!.holdOnly && d!.blocksDelivery && d!.inputBlocked).toBe(true);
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

  it("held instead when the record names another account, is stale or from the future, or the two rows disagree", () => {
    const now = Date.now();
    for (const record of [{ account: "other@example.test (Example Org)" }, { account: "new-user@example.test (Other Org)" },
      { at: now - CLAUDE_ACCOUNT_SWITCH_TTL_MS - 1000 }, { at: now + 60_000 }]) {
      const { backend } = withRecord(record);
      for (const n of ["dialog", "down2", "confirm-up"]) for (const [table, t] of tables(backend)) expect(first(t, fixture(n))?.description, `${JSON.stringify(record)} ${n} ${table}`).toBe(HOLD);
    }
    // "Logged in as" names someone else than the Copy row (or the title says another account): never answered.
    const { backend } = withRecord({});
    const loggedOther = fixture("down2").replace(`Logged in as  ${ACCOUNT}`, "Logged in as  other@example.test (Example Org)");
    const confirmOther = fixture("confirm-up").replace(`Copy this session to ${ACCOUNT}?`, "Copy this session to other@example.test (Example Org)?");
    for (const p of [loggedOther, confirmOther]) for (const [table, t] of tables(backend)) expect(first(t, p)?.description, table).toBe(HOLD);
  });

  it("a backend called without an instance (this null) never answers", () => {
    const t = ClaudeCodeBackend.prototype.getStartupDialogs.call(null) as Entry[];
    expect(first(t, fixture("down2"))?.keys).toEqual([]);
  });

  it("the confirming Enter logs the choice and spends the record; a second question then waits for a person", () => {
    const { dir, backend } = withRecord({});
    const d = first(backend.getRuntimeDialogs!() as Entry[], fixture("confirm-up"))!;
    expect(d.answerLog?.event).toBe("claude_account_copied");
    expect(d.answerLog!.detail()).toEqual({ from: "profile-a", to: "profile-b", account: ACCOUNT });
    d.onAnswered!();
    expect(existsSync(join(dir, CLAUDE_ACCOUNT_SWITCH_FILE))).toBe(false);
    expect(first(backend.getRuntimeDialogs!() as Entry[], fixture("dialog"))?.description).toBe(HOLD);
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
