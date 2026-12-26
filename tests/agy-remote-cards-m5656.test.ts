/**
 * M-5656 (G6): Antigravity remoteCard readers for holdOnly runtime dialogs
 * (trustHoldDialog, permissionHoldDialog, error-retry prompt).
 * Verifies real choices, strict SHA-256 binding per e836a515, fail-closed edge cases,
 * answerRemoteCard step-by-step navigation/submission, and humanOnly/never-auto-answered behavior.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AntigravityBackend,
  agyPermissionCard,
  agyRetryPromptCard,
  agyTrustCard,
  agyTrustDialogState,
} from "../src/backend/antigravity.js";
import { Daemon } from "../src/daemon.js";
import { answerRemoteCard, type RemoteCardKey } from "../src/remote-card-answer.js";
import type { RemoteCard } from "../src/backend/types.js";

const fixtures = join(import.meta.dirname, "fixtures");
const readFixture = (rel: string) => readFileSync(join(fixtures, rel), "utf8");
const backend = () => new AntigravityBackend("/nonexistent-agy-5656", "/nonexistent-home", "/nonexistent-agend");
const runtimeMatches = (pane: string) => backend().getRuntimeDialogs().filter(d => (Daemon as any).dialogMatches(d, pane));

function makeSimIo(initial: string, onKey: (pane: string, key: RemoteCardKey) => string) {
  let pane = initial;
  let now = 0;
  const keys: RemoteCardKey[] = [];
  const io = {
    locked: async <T>(fn: () => Promise<T>) => fn(),
    read: async () => pane,
    key: async (k: RemoteCardKey) => { keys.push(k); pane = onKey(pane, k); return true; },
    paste: async () => true,
    sleep: async (ms: number) => { now += ms; },
    now: () => now,
  };
  return { io, keys, getPane: () => pane, setPane: (next: string) => { pane = next; } };
}

describe("M-5656: agyTrustCard (trustHoldDialog)", () => {
  const trust131 = readFixture("agy-1.3.1-trust-dialog.pane.txt");
  const trust135 = readFixture("agy-1.3.5-audit/trust-dialog.pane.txt");
  const trust157 = readFixture("agy-onboarding-1.5.7/trust.pane.txt");
  const trust164OnNo = readFixture("agy-1.6.4-m5656/trust-on-no.pane.txt");

  it.each([
    ["agy-1.3.1", trust131, "/work/agy-audit/proj", 0],
    ["agy-1.3.5", trust135, "/work/agy-audit/proj", 0],
    ["agy-1.5.7", trust157, "/fixture/agy-workspace", 0],
    ["agy-1.6.4 (cursor on No)", trust164OnNo, "/work", 1],
  ])("parses real fixture %s with workspace path, real options, and humanOnly/webOnly/noSkip", (_name, pane, expectedPath, expectedCursor) => {
    const card = agyTrustCard(pane)!;
    expect(card).not.toBeNull();
    expect(card).toMatchObject({
      kind: "question",
      title: "Antigravity",
      page: "options",
      cursor: expectedCursor,
      freeText: false,
      noSkip: true,
      webOnly: true,
      humanOnly: true,
    });
    expect(card.question).toContain(`Accessing workspace: ${expectedPath}`);
    expect(card.question).toContain("Do you trust the contents of this project?");
    expect(card.options.map(o => [o.n, o.title])).toEqual([
      [1, "Yes, I trust this folder"],
      [2, "No, exit"],
    ]);
    const hits = runtimeMatches(pane);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ holdOnly: true, humanOnly: true, keys: [], blocksDelivery: true, inputBlocked: true });
    expect(hits[0]!.remoteCard?.(pane)).toEqual(card);
    expect(hits[0]!.requestIdentity?.(pane)).toBe(card.identity);
  });

  it("keeps the same identity when cursor moves to No, changes identity when workspace path changes", () => {
    const onYes = agyTrustCard(trust131)!;
    const paneOnNo = trust131
      .replace("> Yes, I trust this folder", "  Yes, I trust this folder")
      .replace("  No, exit", "> No, exit");
    expect(agyTrustDialogState(paneOnNo)).toBe("other");
    const onNo = agyTrustCard(paneOnNo)!;
    expect(onNo.cursor).toBe(1);
    expect(onNo.identity).toBe(onYes.identity);

    const otherWorkspace = trust131.replace("/work/agy-audit/proj", "/work/other-repo");
    expect(agyTrustCard(otherWorkspace)!.identity).not.toBe(onYes.identity);
  });

  it("walks cursor via answerRemoteCard and refuses stale identity", async () => {
    const paneOnNo = trust131
      .replace("> Yes, I trust this folder", "  Yes, I trust this folder")
      .replace("  No, exit", "> No, exit");
    const card = agyTrustCard(paneOnNo)!;
    const sim = makeSimIo(paneOnNo, (p, key) => {
      if (key === "Up") {
        return p.replace("  Yes, I trust this folder", "> Yes, I trust this folder").replace("> No, exit", "  No, exit");
      }
      if (key === "Enter") return "─".repeat(40) + "\n>\n" + "─".repeat(40) + "\n? for shortcuts\n";
      return p;
    });
    const out = await answerRemoteCard(sim.io, p => agyTrustCard(p), card.identity, { kind: "option", n: 1 });
    expect(out).toEqual({ outcome: "answered" });
    expect(sim.keys).toEqual(["Up", "Enter"]);

    // Workspace changed underneath -> stale, 0 keys.
    const changed = trust131.replace("/work/agy-audit/proj", "/work/other-repo");
    const staleSim = makeSimIo(changed, p => p);
    const staleOut = await answerRemoteCard(staleSim.io, p => agyTrustCard(p), card.identity, { kind: "option", n: 1 });
    expect(staleOut).toEqual({ outcome: "stale" });
    expect(staleSim.keys).toEqual([]);
  });

  it("fails closed on missing cursor, doubled cursor, truncated path, open code fence, and control chars", () => {
    const noCursor = trust131.replace("> Yes, I trust this folder", "  Yes, I trust this folder");
    const twoCursors = trust131.replace("  No, exit", "> No, exit");
    const truncatedPath = trust131.replace("/work/agy-audit/proj", "/work/…/proj");
    const fenced = "```text\n" + trust131;
    const ctrl = trust131.replace("/work/agy-audit/proj", "/work/agy\x07proj");
    for (const bad of [noCursor, twoCursors, truncatedPath, fenced, ctrl]) {
      expect(agyTrustCard(bad)).toBeNull();
    }
  });
});

describe("M-5656: agyPermissionCard (permissionHoldDialog)", () => {
  const allowOnce = readFixture("agy-1.5.32-audit/permission-allow-once.pane.txt");
  const allowUntilExit = readFixture("agy-1.6.2-audit/allow-until-exit.pane.txt");
  const perm164 = readFixture("agy-1.6.4-m5656/permission-command.pane.txt");
  const cmdPrompt = [
    "Run this command?",
    "git status --short",
    "Reason: outside workspace",
    "edit/expand command",
    "> Yes, allow once",
    "  Yes, allow until Exit",
    "  No, deny",
    "  ↑/↓ Navigate · enter Confirm",
  ].join("\n");

  it("parses real agy 1.6.4 numbered command permission capture with all 4 choices and esc-to-cancel footer", () => {
    const card = agyPermissionCard(perm164)!;
    expect(card).not.toBeNull();
    expect(card).toMatchObject({
      kind: "question",
      title: "Antigravity",
      cursor: 0,
      noSkip: true,
      webOnly: true,
      humanOnly: true,
    });
    expect(card.question).toContain("Requesting permission for:");
    expect(card.question).toContain("touch /tmp/m5656-should-not-run && echo ran");
    expect(card.question).toContain("Run this command?");
    expect(card.options.map(o => [o.n, o.title])).toEqual([
      [1, "Yes, run command"],
      [2, "Yes, and always allow in this conversation for commands that start with 'touch'"],
      [3, "Yes, and always allow for commands that start with 'touch' (Persist to settings.json)"],
      [4, "No, cancel"],
    ]);
    const hits = runtimeMatches(perm164);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ holdOnly: true, humanOnly: true, interactionKind: "permission", keys: [] });
    expect(hits[0]!.remoteCard?.(perm164)).toEqual(card);
  });

  it("parses allow-once, allow-until-exit, and command approval fixtures with real choices and humanOnly", () => {
    const c1 = agyPermissionCard(allowOnce)!;
    expect(c1).toMatchObject({
      kind: "question",
      title: "Antigravity",
      question: "Allow calling this tool?",
      cursor: 0,
      noSkip: true,
      webOnly: true,
      humanOnly: true,
    });
    expect(c1.options.map(o => o.title)).toEqual([
      "Yes, allow once",
      "Yes, allow for this task",
      "No, deny access",
    ]);

    const c2 = agyPermissionCard(allowUntilExit)!;
    expect(c2.options.map(o => o.title)).toEqual(["Yes, allow until Exit", "No, deny"]);
    expect(c2.humanOnly).toBe(true);

    const c3 = agyPermissionCard(cmdPrompt)!;
    expect(c3.question).toContain("git status --short");
    expect(c3.question).toContain("Reason: outside workspace");
    expect(c3.options.map(o => o.title)).toEqual(["Yes, allow once", "Yes, allow until Exit", "No, deny"]);

    const hits = runtimeMatches(cmdPrompt);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ holdOnly: true, humanOnly: true, interactionKind: "permission", keys: [] });
    expect(hits[0]!.remoteCard?.(cmdPrompt)).toEqual(c3);
  });

  it("binds identity to full command & options (cursor excluded) and navigates via answerRemoteCard", async () => {
    const c1 = agyPermissionCard(cmdPrompt)!;
    const moved = cmdPrompt.replace("> Yes, allow once", "  Yes, allow once").replace("  No, deny", "> No, deny");
    expect(agyPermissionCard(moved)!.identity).toBe(c1.identity);
    expect(agyPermissionCard(moved)!.cursor).toBe(2);

    // Different command -> different identity.
    const diffCmd = cmdPrompt.replace("git status --short", "rm -rf /tmp/x");
    expect(agyPermissionCard(diffCmd)!.identity).not.toBe(c1.identity);

    // Walk Down twice from option 1 to option 3 ("No, deny") and press Enter.
    const frames = [
      cmdPrompt,
      cmdPrompt.replace("> Yes, allow once", "  Yes, allow once").replace("  Yes, allow until Exit", "> Yes, allow until Exit"),
      moved,
    ];
    let pos = 0;
    const sim = makeSimIo(frames[0]!, (_p, key) => {
      if (key === "Down" && pos < 2) { pos++; return frames[pos]!; }
      if (key === "Up" && pos > 0) { pos--; return frames[pos]!; }
      if (key === "Enter") return "─".repeat(40) + "\n>\n" + "─".repeat(40) + "\n? for shortcuts\n";
      return frames[pos]!;
    });
    const out = await answerRemoteCard(sim.io, p => agyPermissionCard(p), c1.identity, { kind: "option", n: 3 });
    expect(out).toEqual({ outcome: "answered" });
    expect(sim.keys).toEqual(["Down", "Down", "Enter"]);
  });

  it("fails closed on missing/doubled cursor, collapsed command, truncated grant, missing question, or code fence", () => {
    const noCursor = allowOnce.replace("> Yes, allow once", "  Yes, allow once");
    const twoCursors = allowOnce.replace("  No, deny access", "> No, deny access");
    const collapsed = [
      "Run this command?",
      "echo a",
      "… +12 lines (ctrl+e to expand)",
      "> Yes, allow once",
      "  No, deny",
      "  ↑/↓ Navigate · enter Confirm",
    ].join("\n");
    const truncatedOption = allowOnce.replace("Yes, allow for this task", "Yes, allow for…");
    const noQuestion = ["> Yes, allow once", "  No, deny", "  ↑/↓ Navigate · enter Confirm"].join("\n");
    const fenced = "```\n" + allowOnce;
    const mixedNum = perm164.replace("  4. No, cancel", "  No, cancel");
    const badSeq = perm164.replace("  4. No, cancel", "  5. No, cancel");
    for (const bad of [noCursor, twoCursors, collapsed, truncatedOption, noQuestion, fenced, mixedNum, badSeq]) {
      expect(agyPermissionCard(bad)).toBeNull();
    }
  });
});

describe("M-5656: agyRetryPromptCard (error-retry prompt)", () => {
  const belowError = readFixture("agy-1.5.20-retry-m3933/synthetic-retry-prompt-below-error.txt");
  const footerPrompt = readFixture("agy-1.5.20-retry-m3933/synthetic-retry-prompt-footer.txt");

  it.each([
    ["below-error", belowError],
    ["footer", footerPrompt],
  ])("parses %s with error context, Retry (Enter) and Dismiss (Escape), humanOnly", (_label, pane) => {
    const card = agyRetryPromptCard(pane)!;
    expect(card).not.toBeNull();
    expect(card).toMatchObject({
      kind: "question",
      title: "Antigravity",
      page: "options",
      cursor: null,
      noSkip: true,
      webOnly: true,
      humanOnly: true,
    });
    expect(card.question).toContain("⚠ rig error 500");
    expect(card.question).toContain("Error ID: a5b7bf05-6d11-4171-87a7-c2c9c780abbd-11");
    expect(card.question).toContain("Press enter to retry your last message, or esc to dismiss");
    expect(card.options.map(o => [o.title, o.submitKey])).toEqual([
      ["Retry", "Enter"],
      ["Dismiss", "Escape"],
    ]);
    const hits = runtimeMatches(pane);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ holdOnly: true, humanOnly: true, keys: [] });
    expect(hits[0]!.remoteCard?.(pane)).toEqual(card);
  });

  it("changes identity on a different error and submits Enter/Escape via answerRemoteCard", async () => {
    const c1 = agyRetryPromptCard(belowError)!;
    const c2 = agyRetryPromptCard(belowError.replace("a5b7bf05-6d11-4171-87a7-c2c9c780abbd-11", "00000000-0000-0000-0000-000000000099"))!;
    expect(c2.identity).not.toBe(c1.identity);

    const sim = makeSimIo(belowError, (_p, key) => key === "Escape" ? "─".repeat(40) + "\n>\n" + "─".repeat(40) + "\n? for shortcuts\n" : _p);
    const out = await answerRemoteCard(sim.io, p => agyRetryPromptCard(p), c1.identity, { kind: "option", n: 2 });
    expect(out).toEqual({ outcome: "answered" });
    expect(sim.keys).toEqual(["Escape"]);
  });

  it("fails closed on non-empty human draft in composer, queued ▸ prefix, or active working row below", () => {
    const draftBelow = belowError.replace(/^>$/m, "> do not submit this draft");
    const draftAboveFooter = footerPrompt.replace(/^>$/m, "> do not submit this draft");
    const queuedLine = belowError.replace("Press enter to retry your last message, or esc to dismiss", "▸ Press enter to retry your last message, or esc to dismiss");
    const busyBelow = belowError.replace("? for shortcuts", "⠋ Thinking… (1s · esc to cancel)");
    for (const bad of [draftBelow, draftAboveFooter, queuedLine, busyBelow]) {
      expect(agyRetryPromptCard(bad)).toBeNull();
    }
  });
});

const dirs: string[] = [];
afterEach(() => { vi.useRealTimers(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe("M-5656: Daemon emits remote_card and never auto-answers Antigravity humanOnly holds", () => {
  it.each([
    ["trust hold", readFixture("agy-1.3.1-trust-dialog.pane.txt")],
    ["permission hold", readFixture("agy-1.5.32-audit/permission-allow-once.pane.txt")],
    ["retry hold", readFixture("agy-1.5.20-retry-m3933/synthetic-retry-prompt-below-error.txt")],
  ])("%s: emits remote_card with humanOnly and sends zero keys", async (_label, pane) => {
    vi.useFakeTimers();
    const work = mkdtempSync(join(tmpdir(), "agend-agy-5656-"));
    dirs.push(work);
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const d = new Daemon("agy-m5656", {
      working_directory: work, backend: "antigravity", log_level: "silent",
      restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 },
      context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 },
      hang_detector: { enabled: false, timeout_minutes: 10, idle_debounce_ms: 10 },
    } as any, work, false, backend(), undefined, { child: () => logger } as any) as any;
    d.instanceState = "idle";
    d.tmux = {
      capturePane: vi.fn(async () => pane), capturePaneWithHistory: vi.fn(async () => pane),
      isWindowAlive: vi.fn(async () => true), getWindowId: () => "@owned-stub",
      pasteText: vi.fn(async () => true), pasteBuffer: vi.fn(async () => true),
      sendSpecialKey: vi.fn(async () => true), sendKeys: vi.fn(async () => true),
    };
    const cards: RemoteCard[] = [];
    d.on("remote_card", (e: { card: RemoteCard }) => cards.push(e.card));
    d.startErrorMonitor();
    try {
      await vi.advanceTimersByTimeAsync(15_000);
      expect(d.tmux.sendSpecialKey).not.toHaveBeenCalled();
      expect(d.tmux.sendKeys).not.toHaveBeenCalled();
      expect(d.tmux.pasteText).not.toHaveBeenCalled();
      expect(d.tmux.pasteBuffer).not.toHaveBeenCalled();
      expect(cards.length).toBeGreaterThanOrEqual(1);
      expect(cards[0]).toMatchObject({ kind: "question", title: "Antigravity", humanOnly: true, webOnly: true });
    } finally {
      d.freezeRuntimeMonitors?.();
    }
  });
});
