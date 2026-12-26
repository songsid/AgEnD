/**
 * M-4095 part 2: Claude's MCP tool permission card (held for a person since part 1) is offered on Needs you and in the
 * agent's chat as a card that names the tool and its target, with the card's own options as buttons (No / Yes), keyed in
 * on a verified cursor by a person — never by AgEnD. #2968: only a request shown whole gets a card; the hold stays either
 * way. Fixtures: see claude-mcp-tool-prompt-4095.test.ts (live capture, "-derived-" variants, real rig captures).
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ClaudeCodeBackend, claudeMcpToolCard, claudeMcpToolPrompt } from "../src/backend/claude-code.js";
import { answerRemoteCard, type RemoteCardIo } from "../src/remote-card-answer.js";
import { remoteCardPrompt } from "../src/remote-card-prompt.js";
import { Daemon } from "../src/daemon.js";

const dirs: string[] = [];
afterEach(() => { vi.useRealTimers(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const pane = (name: string) => readFileSync(join(__dirname, "fixtures", `claude-2.1.334-${name}.pane.txt`), "utf8");
const backend = new ClaudeCodeBackend("/tmp/agend-test-cc4095b-nonexistent");
const MCP_DESCRIPTION = "Claude MCP tool permission — waiting for a person, never auto-answered";
const entry = () => backend.getRuntimeDialogs!().find(d => d.description === MCP_DESCRIPTION)!;
const NOTE = "Permanently delete https://claude.ai/artifact/00000000-0000-4000-8000-000000000001?";

/** The live card with the cursor on row `cursor` (0: No, 1: Yes), or the screen after it closed. */
const live = pane("mcp-confirm-live-wide");
const liveAt = (cursor: number) => cursor === 0 ? live : live.replace(" ❯ No\n   Yes\n", "   No\n ❯ Yes\n");
const AFTER = "● claude-artifacts - Delete this artifact (MCP)\n\n────────\n❯ \n────────\n";

describe("M-4095 part 2: the MCP tool permission card, answered by a person", () => {
  it("the live card names the tool and its target, offers No and Yes on the cursor it shows, never Esc, a person only", () => {
    const card = claudeMcpToolCard(live)!;
    expect(card).not.toBeNull();
    expect(card.approval).toBe(true);
    expect(card.question).toBe([
      "claude-artifacts — Delete this artifact (MCP)",
      'slug: "00000000-0000-4000-8000-000000000001"',
      'artifact_title: "Example artifact"',
      NOTE,
      "Do you want to proceed?",
    ].join("\n"));
    expect(card.options.map(o => [o.n, o.title])).toEqual([[1, "No"], [2, "Yes"]]);
    expect(card.cursor).toBe(0);
    expect([card.noSkip, card.webOnly, card.humanOnly, card.freeText, card.page]).toEqual([true, true, true, false, "options"]);
    expect(card.identity).toBe(claudeMcpToolPrompt(live)!.identity);              // the hold's episode and the card agree
    expect(card.identity).toBe(entry().requestIdentity!(live));
    expect(claudeMcpToolCard(liveAt(1))!.cursor).toBe(1);
    expect(claudeMcpToolCard(liveAt(1))!.identity).toBe(card.identity);           // moving the cursor is the same request
    expect(entry().remoteCard!(live)).toEqual(card);                               // the runtime entry advertises it
  });

  it("the chat message and buttons: the tool, its arguments, the note, then the card's own No and Yes", () => {
    const prompt = remoteCardPrompt("m365", claudeMcpToolCard(live)!);
    expect(prompt.message).toContain("claude-artifacts — Delete this artifact (MCP)");
    expect(prompt.message).toContain(NOTE);
    expect(prompt.message).toContain('artifact_title: "Example artifact"');
    expect(prompt.choices.map(c => [c.action, c.label])).toEqual([["opt-1", "1. No"], ["opt-2", "2. Yes"]]);   // no Skip
    expect(prompt.webInput).toBeNull();
  });

  it.each([
    ["mcp-confirm-derived-narrow60", ["No", "Yes"], 0],
    ["mcp-confirm-derived-narrow60-cursor-yes", ["No", "Yes"], 1],
    ["mcp-permission-3opt-wide", ["Yes", "Yes, and don't ask again for claude-artifacts — Delete this artifact commands in /scratch/cwd", "No"], 0],
    ["mcp-permission-3opt-wide-cursor2", ["Yes", "Yes, and don't ask again for claude-artifacts — Delete this artifact commands in /scratch/cwd", "No"], 1],
    ["mcp-permission-2opt-narrow60", ["Yes", "No"], 0],
    ["mcp-permission-2opt-narrow60-cursor-no", ["Yes", "No"], 1],
  ] as Array<[string, string[], number]>)("%s: a card with the CLI's own options (issue 2: the 3-option card gets its buttons)", (name, options, cursor) => {
    const card = claudeMcpToolCard(pane(name))!;
    expect(card).not.toBeNull();
    expect(card.options.map(o => o.title)).toEqual(options);
    expect(card.cursor).toBe(cursor);
    expect(card.question).toMatch(/^claude-artifacts — Delete this artifact \(MCP\)\nslug:/);
    expect(card.question.endsWith("\nDo you want to proceed?")).toBe(true);
  });

  it("#2968: a request not shown whole gets no card (the hold stays, answered at the terminal)", () => {
    // 44 columns: the tool row is truncated ("… Delete this arti… (MCP)").
    for (const name of ["mcp-confirm-derived-narrow44", "mcp-confirm-derived-narrow44-cursor-yes", "mcp-permission-2opt-narrow44"]) {
      expect(claudeMcpToolPrompt(pane(name)), name).not.toBeNull();
      expect(claudeMcpToolCard(pane(name)), name).toBeNull();
      expect(entry().isActive!(pane(name)), name).toBe(true);
    }
    expect(claudeMcpToolCard(live.replace('artifact_title: "Example artifact"', 'artifact_title: "Example arti…'))).toBeNull();
    expect(claudeMcpToolCard(live.replace('artifact_title: "Example artifact"', 'artifact_title: "Example artifact"\n … +12 lines (ctrl+o to expand)'))).toBeNull();
    // #4748 review K1: only the tool row truncated (arguments and note whole) — the approver would not see the tool's name.
    const toolCut = live.replace("claude-artifacts — Delete this artifact Tool: (MCP)", "claude-artifacts — Delete this arti… (MCP)");
    expect(toolCut).not.toBe(live);
    expect(claudeMcpToolPrompt(toolCut)).not.toBeNull();
    expect(claudeMcpToolCard(toolCut)).toBeNull();
    // #4748 review K3: only option 2 clipped on the wide 3-option card. M-4101: that row is left out — the card offers
    // the rows shown whole, Yes and No, on their own screen rows (claude-auto-mode-screens-4101.test.ts) — never the cut row.
    const wide = pane("mcp-permission-3opt-wide");
    const optionCut = wide.replace("2. Yes, and don't ask again for claude-artifacts — Delete this artifact commands in /scratch/cwd", "2. Yes, and don't ask again for claude-artifacts…");
    expect(optionCut).not.toBe(wide);
    expect(claudeMcpToolPrompt(optionCut)).not.toBeNull();
    expect(claudeMcpToolCard(optionCut)!.options.map(o => [o.n, o.title, o.row])).toEqual([[1, "Yes", 0], [2, "No", 2]]);
    // Any other option clipped still leaves no card.
    expect(claudeMcpToolCard(wide.replace("   3. No\n", "   3. N…\n"))).toBeNull();
    expect(claudeMcpToolCard(live.replace("   Yes\n", " ❯ Yes\n"))).toBeNull();                 // two cursors
    expect(claudeMcpToolCard(live.replace(" ❯ No\n", "   No\n"))).toBeNull();                   // none
    expect(claudeMcpToolCard(live.replace('"Example artifact"', '"Example\x07artifact"'))).toBeNull();
    expect(claudeMcpToolCard(live + " ".repeat(130_000))).toBeNull();
  });

  it("#4748 review F1–F3: every row of the request is on the card, or there is no card (the hold stays, no key)", () => {
    const rule = /^╌+$/m.exec(live)![0];
    const variants: Record<string, string> = {
      // V2: the arguments without their dashed rules — they would vanish from the question.
      "V2 no dashed rules": live.split("\n").filter(row => row !== rule).join("\n"),
      // V5: a second dashed section after the first.
      "V5 second dashed section": live.replace(`${rule}\n About the`, `${rule}\n also_delete_versions: true\n${rule}\n About the`),
      // An argument row outside the rules (above the first).
      "argument above the rules": live.replace(`(MCP)\n${rule}\n`, `(MCP)\n force: true\n${rule}\n`),
      // F2 / V3: the note clipped — the destructive target is cut.
      "V3 clipped note": live.replace(NOTE, "Permanently delete https://claude.ai/artifact/0000…?"),
      "note folded": live.replace(` ${NOTE}\n`, ` ${NOTE}\n … +2 lines (ctrl+o to expand)\n`),
      // F3 / V4: a paragraph between the description and the note.
      "V4 extra paragraph": live.replace(`\n\n ${NOTE}`, `\n\n This also deletes every version and shared link.\n\n ${NOTE}`),
      // The note not separated from the description by a blank row.
      "note glued to the description": live.replace(`(ctrl+o to expand description)\n\n ${NOTE}`, `(ctrl+o to expand description)\n ${NOTE}`),
    };
    for (const [label, p] of Object.entries(variants)) {
      expect(p, label).not.toBe(live);
      expect(claudeMcpToolCard(p), label).toBeNull();
      if (claudeMcpToolPrompt(p) !== null) {
        expect(entry().isActive!(p), label).toBe(true);                         // still held
        expect(entry().remoteCard!(p), label).toBeNull();
      }
      const sending = backend.getRuntimeDialogs!().filter(d => (d.isActive ? d.isActive(p) : d.pattern.test(p)) && (d.keys?.length ?? 0) > 0);
      expect(sending.map(d => d.description), label).toEqual([]);              // and no entry keys it
    }
    // Controls: the live card, the wide 3-option card (no "ctrl+o" row) and the 60-column card still read whole.
    for (const p of [live, pane("mcp-permission-3opt-wide"), pane("mcp-confirm-derived-narrow60")]) expect(claudeMcpToolCard(p)).not.toBeNull();
  });

  describe("answered on a verified cursor (remote-card-answer.ts)", () => {
    function screen() {
      let cursor = 0, closed = false, ticks = 0;
      const keys: string[] = [];
      const io: RemoteCardIo = {
        locked: fn => fn(), read: async () => closed ? AFTER : liveAt(cursor), sleep: async () => {}, now: () => ticks += 100,
        paste: async () => false,
        key: async key => { keys.push(key); if (key === "Down") cursor = Math.min(1, cursor + 1); if (key === "Up") cursor = Math.max(0, cursor - 1); if (key === "Enter") closed = true; return true; },
      };
      return { io, keys, at: () => cursor };
    }
    const identity = claudeMcpToolCard(live)!.identity;

    it("Yes from the cursor on No: Down, then Enter on the Yes row", async () => {
      const s = screen();
      expect(await answerRemoteCard(s.io, claudeMcpToolCard, identity, { kind: "option", n: 2 })).toEqual({ outcome: "answered" });
      expect(s.keys).toEqual(["Down", "Enter"]);
    });

    it("No from the cursor on No: Enter only", async () => {
      const s = screen();
      expect(await answerRemoteCard(s.io, claudeMcpToolCard, identity, { kind: "option", n: 1 })).toEqual({ outcome: "answered" });
      expect(s.keys).toEqual(["Enter"]);
    });

    it("a different request on screen (another target) is stale: no key at all", async () => {
      const other = live.replace("000000000001?", "000000000002?");
      const keys: string[] = [];
      const io: RemoteCardIo = { locked: fn => fn(), read: async () => other, sleep: async () => {}, now: () => 0, paste: async () => false, key: async k => { keys.push(k); return true; } };
      expect(await answerRemoteCard(io, claudeMcpToolCard, identity, { kind: "option", n: 2 })).toEqual({ outcome: "stale" });
      expect(keys).toEqual([]);
    });

    it("Esc is never offered", async () => {
      const s = screen();
      expect(await answerRemoteCard(s.io, claudeMcpToolCard, identity, { kind: "skip" })).toMatchObject({ outcome: "refused" });
      expect(s.keys).toEqual([]);
    });
  });

  describe("in the real Daemon (fake tmux, 3 minutes)", () => {
    function makeDaemon(initial: string) {
      const dir = mkdtempSync(join(tmpdir(), "agend-4095b-"));
      dirs.push(dir);
      writeFileSync(join(dir, "window-id"), "@9");
      const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
      const daemon = new Daemon("claude-4095", {
        working_directory: "/tmp", backend: "claude-code",
        restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 },
        context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 },
        hang_detector: { enabled: false, timeout_minutes: 10, idle_debounce_ms: 10 },
        log_level: "silent",
      } as any, dir, false, new ClaudeCodeBackend(dir), undefined, { child: () => logger } as any) as any;
      const tmux = {
        capturePane: vi.fn(async () => initial), isWindowAlive: vi.fn(async () => true),
        sendSpecialKey: vi.fn(async () => true), sendKeys: vi.fn(async () => true),
        pasteText: vi.fn(async () => true), pasteBuffer: vi.fn(async () => true),
        getWindowId: () => "@9", getLastPasteError: () => null, isLastPasteFailureRecoverable: () => true, getLastSendSpecialKeyError: () => null,
      };
      daemon.tmux = tmux;
      daemon.isPaneIdleForDelivery = vi.fn(() => true);
      const cards: any[] = [];
      daemon.on("remote_card", (e: any) => cards.push(e));
      return { daemon, tmux, cards };
    }

    it.each(["mcp-confirm-live-wide", "mcp-permission-3opt-wide", "mcp-permission-2opt-narrow60"])("%s: one card posted (No / Yes buttons), still no key from AgEnD", async name => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"] });
      const { daemon, tmux, cards } = makeDaemon(pane(name));
      daemon.startErrorMonitor();
      await vi.advanceTimersByTimeAsync(180_000);
      expect(tmux.sendKeys).not.toHaveBeenCalled();
      expect(tmux.sendSpecialKey).not.toHaveBeenCalled();
      expect(tmux.pasteText).not.toHaveBeenCalled();
      expect(cards).toHaveLength(1);
      expect(cards[0].card).toEqual(claudeMcpToolCard(pane(name)));
      daemon.freezeRuntimeMonitors();
    });

    it("44 columns (truncated tool row): held with no card", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"] });
      const { daemon, tmux, cards } = makeDaemon(pane("mcp-confirm-derived-narrow44"));
      daemon.startErrorMonitor();
      await vi.advanceTimersByTimeAsync(180_000);
      expect(tmux.sendSpecialKey).not.toHaveBeenCalled();
      expect(cards).toEqual([]);
      daemon.freezeRuntimeMonitors();
    });
  });
});
