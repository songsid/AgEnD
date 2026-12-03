/**
 * M-4101 (from M-4100's real-CLI rig): three Claude Code 2.1.334 screens AgEnD read as clear.
 *   1. The start-up nudge "Make auto mode your default permission mode?" (manual mode): its `❯` passed for ready.
 *      Answered "No, keep manual mode" (Down from Yes, Enter on No): the permission mode stays as launched.
 *   2. "Auto mode can't check actions in this session" (Auto mode behind ANTHROPIC_BASE_URL): held for a person, no key.
 *   3. The 3-option MCP tool prompt at 120 columns in a long folder: row 2 ("… commands in <cwd>") is cut with "…".
 *      The card offers the rows shown whole, Yes (row 1) and No (row 3), keyed in on a verified cursor.
 * Fixtures: real 2.1.334 captures at 120×36 (scripts/manual/claude-version-audit/auto-mode-screens.sh), rig paths
 * rewritten to /scratch/rig-m4101-audits (same length, so the cut lands where it did). "-derived-" ones are edits of them.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ClaudeCodeBackend, claudeAutoModeGatewayActive, claudeAutoModeNudgeState, claudeMcpToolCard, claudeMcpToolPrompt } from "../src/backend/claude-code.js";
import { answerRemoteCard, type RemoteCardIo } from "../src/remote-card-answer.js";
import { Daemon } from "../src/daemon.js";

const dirs: string[] = [];
afterEach(() => { vi.useRealTimers(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const pane = (name: string) => readFileSync(join(__dirname, "fixtures", `claude-2.1.334-${name}.pane.txt`), "utf8");
const backend = new ClaudeCodeBackend("/tmp/agend-test-cc4101-nonexistent");
type Entry = { pattern: RegExp; isActive?: (p: string) => boolean; keys: string[]; holdOnly?: boolean; description: string };
const matches = (d: Entry, p: string) => { d.pattern.lastIndex = 0; return d.isActive ? d.isActive(p) : d.pattern.test(p); };
/** The entry the daemon acts on: the first that matches (startup scan and runtime monitor alike). */
const first = (table: Entry[], p: string) => table.find(d => matches(d, p)) ?? null;
const startup = () => backend.getStartupDialogs() as Entry[];
const runtime = () => backend.getRuntimeDialogs!() as Entry[];
const nullStartup = () => (ClaudeCodeBackend.prototype.getStartupDialogs.call(null) as Entry[]);

describe("1. the auto-mode nudge: answered 'No, keep manual mode'", () => {
  const nudge = pane("auto-nudge"), down = pane("auto-nudge-down");
  // Seen live in M-4100's rig: the footer is painted once the nudge has waited a while.
  const withFooter = nudge.replace("    No, keep manual mode\n", "    No, keep manual mode\n\n  Not answered yet · ↑/↓ to choose · Esc to cancel\n");

  it("reads the live screens: cursor on Yes, then on No (and with the footer)", () => {
    expect(withFooter).not.toBe(nudge);
    expect(claudeAutoModeNudgeState(nudge)).toEqual({ active: true, cursor: "yes" });
    expect(claudeAutoModeNudgeState(down)).toEqual({ active: true, cursor: "no" });
    expect(claudeAutoModeNudgeState(withFooter)).toEqual({ active: true, cursor: "yes" });
    expect(claudeAutoModeNudgeState(pane("auto-nudge-answered")).active).toBe(false);
    expect(claudeAutoModeNudgeState(pane("auto-start")).active).toBe(false);
  });

  it.each([["startup", startup], ["runtime", runtime], ["startup, read without an instance", nullStartup]] as const)("%s table: Down from Yes, Enter on No — never Enter on Yes", (_label, table) => {
    expect(first(table(), nudge)).toMatchObject({ keys: ["Down"], description: "Claude auto-mode nudge — move the cursor to 'No, keep manual mode'" });
    expect(first(table(), withFooter)?.keys).toEqual(["Down"]);
    expect(first(table(), down)).toMatchObject({ keys: ["Enter"], description: expect.stringContaining("confirm 'No, keep manual mode'") });
    // After it: the composer, nothing to answer.
    expect(first(table(), pane("auto-nudge-answered"))).toBeNull();
  });

  it("an unknown cursor or a changed row is held (no key); a quote above the composer is not the nudge", () => {
    const noCursor = nudge.replace("  ❯ Yes, set auto mode", "    Yes, set auto mode");
    const twoCursors = nudge.replace("    No, keep manual mode", "  ❯ No, keep manual mode");
    const reworded = nudge.replace("No, keep manual mode", "No, ask me later");
    for (const [label, p] of Object.entries({ noCursor, twoCursors, reworded })) {
      expect(p, label).not.toBe(nudge);
      for (const table of [startup(), runtime()]) expect(first(table, p), label).toMatchObject({ keys: [], holdOnly: true, description: expect.stringContaining("auto-mode nudge (unrecognised shape)") });
    }
    // The nudge's text quoted in a reply, with the real composer under it: no entry at all.
    const quoted = pane("auto-nudge-answered").replace("\n────", `\n${nudge.trimEnd().split("\n").slice(-12).join("\n")}\n\n────`);
    expect(quoted).toContain("Make auto mode your default permission mode?");
    expect(claudeAutoModeNudgeState(quoted).active).toBe(false);
    expect(first(startup(), quoted)).toBeNull();
    expect(first(runtime(), quoted)).toBeNull();
  });

  it("#4753 review N2–N4: each entry stands on its own; a nudge not shown whole, or not under its rule, gets no key", () => {
    // N2: the Enter entry alone never takes the Yes cursor (the table order is not what keeps Enter off "Yes").
    for (const table of [startup(), runtime()]) {
      const enter = table.find(d => d.keys.length === 1 && d.keys[0] === "Enter" && d.description.includes("auto-mode nudge"))!;
      const downKey = table.find(d => d.keys.length === 1 && d.keys[0] === "Down" && d.description.includes("auto-mode nudge"))!;
      expect(enter.isActive!(nudge)).toBe(false);
      expect(enter.isActive!(withFooter)).toBe(false);
      expect(enter.isActive!(down)).toBe(true);
      expect(downKey.isActive!(down)).toBe(false);
    }
    const lines = nudge.split("\n");
    const title = lines.findIndex(l => l.includes("Make auto mode your default permission mode?"));
    expect(lines[title - 1]).toMatch(/^─{20,}$/);
    const variants: Record<string, string> = {
      // N3: another option or a composer between the title and Yes/No.
      "extra ❯ option": nudge.replace("  ❯ Yes, set auto mode", "  ❯ Ask me every time\n    Yes, set auto mode"),
      "composer row between": nudge.replace("\n  Auto mode lets Claude", `\n${"─".repeat(120)}\n❯ \n${"─".repeat(120)}\n  Auto mode lets Claude`),
      // N4: the title not under the dialog's top rule (a quote, a reply's text).
      "no top rule": [...lines.slice(0, title - 1), "", ...lines.slice(title)].join("\n"),
      // N14: the title far above Yes/No (more than 12 rows of prose between them).
      "title far off": nudge.replace("\n  Auto mode lets Claude", `\n${"  More text about auto mode.\n".repeat(12)}  Auto mode lets Claude`),
    };
    for (const [label, p] of Object.entries(variants)) {
      expect(p, label).not.toBe(nudge);
      expect(claudeAutoModeNudgeState(p).active, label).toBe(false);
      for (const table of [startup(), runtime()]) expect(table.filter(d => matches(d, p) && d.keys.length > 0).map(d => d.description), label).toEqual([]);
    }
    // Without its rule it is not held either (it is not the live dialog); with an extra option it is held for a person.
    expect(first(runtime(), variants["no top rule"]!)).toBeNull();
    expect(first(runtime(), variants["extra ❯ option"]!)).toMatchObject({ keys: [], holdOnly: true });
  });

  it("the real Daemon's runtime monitor: Down, then Enter on No, then nothing (fake tmux following the keys)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"] });
    let screen = nudge;
    const { daemon, tmux } = makeDaemon(() => screen);
    tmux.sendSpecialKey.mockImplementation(async (key: string) => {
      if (key === "Down" && screen === nudge) screen = down;
      else if (key === "Enter" && screen === down) screen = pane("auto-nudge-answered");
      return true;
    });
    daemon.startErrorMonitor();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(tmux.sendSpecialKey.mock.calls.map((c: unknown[]) => c[0])).toEqual(["Down", "Enter"]);
    expect(tmux.sendKeys).not.toHaveBeenCalled();
    daemon.freezeRuntimeMonitors();
  });
});

describe("2. Auto mode can't check actions (gateway): held for a person", () => {
  const gateway = pane("auto-gateway");

  it("held in the runtime table with no key, blocking deliveries; the screens around it are not it", () => {
    expect(claudeAutoModeGatewayActive(gateway)).toBe(true);
    expect(first(runtime(), gateway)).toMatchObject({ keys: [], holdOnly: true, blocksDelivery: true, inputBlocked: true,
      description: "Claude Auto mode can't check actions (gateway) — waiting for a person, never auto-answered" });
    expect(runtime().filter(d => matches(d, gateway) && d.keys.length > 0)).toEqual([]);
    // The Auto-mode start banner with its composer, and the screen after Esc: nothing held.
    for (const p of [pane("auto-start"), pane("mcp-permission-3opt-cut-esc")]) {
      expect(claudeAutoModeGatewayActive(p)).toBe(false);
      expect(first(runtime(), p)).toBeNull();
    }
    // Quoted above the real composer: not the live screen.
    const quoted = pane("auto-start").replace("\n────", `\n${gateway.slice(gateway.indexOf("  Auto mode can't check")).trimEnd()}\n\n────`);
    expect(quoted).toContain("Auto mode can't check actions in this session");
    expect(claudeAutoModeGatewayActive(quoted)).toBe(false);
    // #4753 review N8: the whole screen, its top rule included, with the real composer under it — a quote, not held.
    const section = gateway.trimEnd().split("\n");
    const top = section.findIndex(l => l.includes("Auto mode can't check actions in this session")) - 1;
    expect(section[top]).toMatch(/^─{20,}$/);
    const quotedWhole = pane("auto-start").replace("\n────", `\n${section.slice(top).join("\n")}\n\n────`);
    expect(quotedWhole).toMatch(/─{20,}\n  Auto mode can't check actions in this session/);
    expect(claudeAutoModeGatewayActive(quotedWhole)).toBe(false);
    expect(first(runtime(), quotedWhole)).toBeNull();
  });

  it("the real Daemon: no key in 3 minutes, and the hold is reported for a person", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"] });
    const { daemon, tmux } = makeDaemon(() => gateway);
    const parked: any[] = [];
    daemon.on("dialog_parked", (e: any) => parked.push(e));
    daemon.startErrorMonitor();
    await vi.advanceTimersByTimeAsync(180_000);
    expect(tmux.sendSpecialKey).not.toHaveBeenCalled();
    expect(tmux.sendKeys).not.toHaveBeenCalled();
    expect(tmux.pasteText).not.toHaveBeenCalled();
    expect(parked.map(e => [e.description, e.holdOnly])).toEqual([["Claude Auto mode can't check actions (gateway) — waiting for a person, never auto-answered", true]]);
    daemon.freezeRuntimeMonitors();
  });
});

describe("3. the 3-option MCP prompt with row 2 cut: a card from the rows shown whole", () => {
  const cut = pane("mcp-permission-3opt-cut"), cutDown = pane("mcp-permission-3opt-cut-down");
  const cutOnNo = cutDown.replace(" ❯ 2. Yes, and don't", "   2. Yes, and don't").replace("   3. No\n", " ❯ 3. No\n");
  const AFTER = "● claude-artifacts - Delete this artifact (MCP)\n\n────────\n❯ \n────────\n";
  const MCP = "Claude MCP tool permission — waiting for a person, never auto-answered";

  it("the live capture: row 2 cut at 120 columns; Yes and No offered, each on its own screen row; still held, no key", () => {
    expect(cut).toMatch(/2\. Yes, and don't ask again for .* commands in \/scratch\/rig-m4101-audit…\n/);
    expect(cutOnNo).not.toBe(cutDown);
    for (const [p, cursor] of [[cut, 0], [cutDown, 1], [cutOnNo, 2]] as const) {
      const card = claudeMcpToolCard(p)!;
      expect(card).not.toBeNull();
      expect(card.options.map(o => [o.n, o.title, o.row])).toEqual([[1, "Yes", 0], [2, "No", 2]]);
      expect(card.cursor).toBe(cursor);                                         // the screen row holding ❯
      expect(card.identity).toBe(claudeMcpToolPrompt(p)!.identity);             // the hold's episode and the card agree
      expect([card.noSkip, card.webOnly, card.humanOnly]).toEqual([true, true, true]);
      expect(card.question).toBe([
        "claude-artifacts — Delete this artifact (MCP)",
        'slug: "00000000-0000-4000-8000-000000000001"',
        'artifact_title: "Example artifact with a fairly long title for wrapping"',
        "Do you want to proceed?",
      ].join("\n"));
      expect(first(runtime(), p)).toMatchObject({ keys: [], holdOnly: true, description: MCP });
    }
    expect(claudeMcpToolCard(cutDown)!.identity).toBe(claudeMcpToolCard(cut)!.identity);   // moving the cursor: same request
  });

  it("only row 2 may be left out: any other cut row, or a row 2 that is not the 'don't ask again' row, leaves no card", () => {
    const variants: Record<string, string> = {
      "row 1 cut": cut.replace(" ❯ 1. Yes\n", " ❯ 1. Ye…\n"),
      "row 3 cut": cut.replace("   3. No\n", "   3. N…\n"),
      // #4753 review N15: row 3 whole but not "No" — only Yes and No are ever offered beside a left-out row 2.
      "row 3 not No": cut.replace("   3. No\n", "   3. No, and tell Claude what to do differently\n"),
      "row 2 another option, cut": cut.replace("2. Yes, and don't ask again for", "2. Yes, and allow every tool from"),
      "the tool row cut": cut.replace("claude-artifacts — Delete this artifact Tool: (MCP)", "claude-artifacts — Delete this arti… (MCP)"),
      "an argument cut": cut.replace('fairly long title for wrapping"', "fairly long ti…"),
    };
    for (const [label, p] of Object.entries(variants)) {
      expect(p, label).not.toBe(cut);
      expect(claudeMcpToolCard(p), label).toBeNull();
      if (claudeMcpToolPrompt(p)) expect(first(runtime(), p), label).toMatchObject({ keys: [], holdOnly: true });
    }
  });

  describe("answered on a verified cursor, walking the screen rows (the cut row included)", () => {
    function screen() {
      let row = 0, closed = false, ticks = 0;
      const keys: string[] = [];
      const at = [cut, cutDown, cutOnNo];
      const io: RemoteCardIo = {
        locked: fn => fn(), read: async () => closed ? AFTER : at[row]!, sleep: async () => {}, now: () => ticks += 100,
        paste: async () => false,
        key: async key => { keys.push(key); if (key === "Down") row = Math.min(2, row + 1); if (key === "Up") row = Math.max(0, row - 1); if (key === "Enter") closed = true; return true; },
      };
      return { io, keys, row: () => row };
    }
    const identity = () => claudeMcpToolCard(cut)?.identity ?? "no card";

    it("No (button 2): Down past the cut row, Down onto '3. No', then Enter there", async () => {
      const s = screen();
      expect(await answerRemoteCard(s.io, claudeMcpToolCard, identity(), { kind: "option", n: 2 })).toEqual({ outcome: "answered" });
      expect(s.keys).toEqual(["Down", "Down", "Enter"]);
      expect(s.row()).toBe(2);
    });

    it("Yes (button 1): Enter on row 1, never the cut 'don't ask again' row", async () => {
      const s = screen();
      expect(await answerRemoteCard(s.io, claudeMcpToolCard, identity(), { kind: "option", n: 1 })).toEqual({ outcome: "answered" });
      expect(s.keys).toEqual(["Enter"]);
      expect(s.row()).toBe(0);
    });

    it("there is no button 3, and Esc is never offered", async () => {
      const s = screen();
      expect(await answerRemoteCard(s.io, claudeMcpToolCard, identity(), { kind: "option", n: 3 })).toMatchObject({ outcome: "refused" });
      expect(await answerRemoteCard(s.io, claudeMcpToolCard, identity(), { kind: "skip" })).toMatchObject({ outcome: "refused" });
      expect(s.keys).toEqual([]);
    });
  });

  it("the real Daemon posts one card for the cut capture and sends no key (fake tmux, 3 minutes)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"] });
    const { daemon, tmux } = makeDaemon(() => cut);
    const cards: any[] = [];
    daemon.on("remote_card", (e: any) => cards.push(e));
    daemon.startErrorMonitor();
    await vi.advanceTimersByTimeAsync(180_000);
    expect(tmux.sendSpecialKey).not.toHaveBeenCalled();
    expect(tmux.sendKeys).not.toHaveBeenCalled();
    expect(cards).toHaveLength(1);
    expect(cards[0].card).toEqual(claudeMcpToolCard(cut));
    daemon.freezeRuntimeMonitors();
  });
});

function makeDaemon(read: () => string) {
  const dir = mkdtempSync(join(tmpdir(), "agend-4101-"));
  dirs.push(dir);
  writeFileSync(join(dir, "window-id"), "@9");
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const daemon = new Daemon("claude-4101", {
    working_directory: "/tmp", backend: "claude-code",
    restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 },
    context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 },
    hang_detector: { enabled: false, timeout_minutes: 10, idle_debounce_ms: 10 },
    log_level: "silent",
  } as any, dir, false, new ClaudeCodeBackend(dir), undefined, { child: () => logger } as any) as any;
  const tmux = {
    capturePane: vi.fn(async () => read()), isWindowAlive: vi.fn(async () => true),
    sendSpecialKey: vi.fn(async (_key: string) => true), sendKeys: vi.fn(async () => true),
    pasteText: vi.fn(async () => true), pasteBuffer: vi.fn(async () => true),
    getWindowId: () => "@9", getLastPasteError: () => null, isLastPasteFailureRecoverable: () => true, getLastSendSpecialKeyError: () => null,
  };
  daemon.tmux = tmux;
  daemon.isPaneIdleForDelivery = vi.fn(() => true);
  return { daemon, tmux };
}
