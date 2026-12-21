/**
 * M-4095 (Claude Code 2.1.334): an MCP tool's permission card is held for a person in every shape — never answered by
 * AgEnD, never read as the dangerous-command menu.
 *
 * Fixtures:
 *  - live: the leader's capture of a real claude-artifacts delete confirmation (unnumbered "❯ No / Yes", asked even under
 *    bypass permissions), with its account values replaced by synthetic ones. Before this, nothing recognised it: the
 *    agent stalled with no Needs you.
 *  - derived (named "-derived-"): the live shape at 60 and 44 columns and with the cursor on Yes. Its rows outside the
 *    note and the options are real rig captures of the same card (scripts: a private-tmux rig with a local stdio MCP
 *    server named claude-artifacts, `--permission-mode default`); the note row is wrapped the way 2.1.334 wraps the
 *    tool description above it in the same rig (a long URL is broken mid-word, wrap-ansi `hard`); the options are the
 *    live capture's. The unnumbered card itself needs the real connector (an account), so it cannot be captured offline.
 *  - real rig captures (numbered, "-mcp-permission-"): 3 options at 160 columns (no buttons before: the catch-all held it
 *    as an unknown prompt), and 2 options at 60 and 44 columns (option 2 does not fit): `1. Yes / 2. No`, which the
 *    dangerous-command entries answered Down, Enter — refusing the agent's tool call without a word.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ClaudeCodeBackend, claudeDangerousCommandPromptState, claudeFileSendCardActive, claudeMcpToolPrompt, claudeShellCommandCardProven } from "../src/backend/claude-code.js";
import { Daemon } from "../src/daemon.js";

const dirs: string[] = [];
afterEach(() => { vi.useRealTimers(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const fixtures = join(__dirname, "fixtures");
const pane = (name: string) => readFileSync(join(fixtures, `claude-2.1.334-${name}.pane.txt`), "utf8");
const backend = new ClaudeCodeBackend("/tmp/agend-test-cc4095-nonexistent");
const runtime = () => backend.getRuntimeDialogs!();
const acting = (p: string) => runtime().filter(d => { d.pattern.lastIndex = 0; return d.isActive ? d.isActive(p) : d.pattern.test(p); });
const MCP_DESCRIPTION = "Claude MCP tool permission — waiting for a person, never auto-answered";
const NOTE = "Permanently delete https://claude.ai/artifact/00000000-0000-4000-8000-000000000001?";

const UNNUMBERED: Array<[string, number]> = [
  ["mcp-confirm-live-wide", 0],
  ["mcp-confirm-derived-wide-cursor-yes", 1],
  ["mcp-confirm-derived-narrow60", 0],
  ["mcp-confirm-derived-narrow60-cursor-yes", 1],
  ["mcp-confirm-derived-narrow44", 0],
  ["mcp-confirm-derived-narrow44-cursor-yes", 1],
];
const NUMBERED: Array<[string, number, number]> = [
  ["mcp-permission-3opt-wide", 3, 0],
  ["mcp-permission-3opt-wide-cursor2", 3, 1],
  ["mcp-permission-2opt-narrow60", 2, 0],
  ["mcp-permission-2opt-narrow60-cursor-no", 2, 1],
  ["mcp-permission-2opt-narrow44", 2, 0],
];
const ALL = [...UNNUMBERED.map(([n]) => n), ...NUMBERED.map(([n]) => n)];

describe("M-4095: Claude's MCP tool permission card", () => {
  it.each(UNNUMBERED)("%s: the unnumbered No / Yes card is read whole — tool, note, arguments, cursor", (name, cursor) => {
    const p = claudeMcpToolPrompt(pane(name))!;
    expect(p).not.toBeNull();
    expect(p.numbered).toBe(false);
    expect(p.options).toEqual(["No", "Yes"]);
    expect(p.cursor).toBe(cursor);
    expect(p.tool).toMatch(/^claude-artifacts — Delete this arti(?:fact Tool:|…) \(MCP\)$/);
    expect(p.note).toBe(NOTE);                                                    // the wrapped URL is joined back whole
    expect(p.args.join(" ")).toMatch(/^slug:/);
  });

  it.each(NUMBERED)("%s: the numbered card (real rig capture) is read whole", (name, count, cursor) => {
    const p = claudeMcpToolPrompt(pane(name))!;
    expect(p).not.toBeNull();
    expect(p.numbered).toBe(true);
    expect(p.options).toHaveLength(count);
    expect([p.options[0], p.options[count - 1]]).toEqual(["Yes", "No"]);
    expect(p.cursor).toBe(cursor);
    expect(p.note).toBeNull();
  });

  it.each(ALL)("%s: held for a person — the first runtime entry, no keys, delivery and input blocked, a permission wait", name => {
    const p = pane(name);
    const [dialog] = acting(p);
    expect(dialog.description).toBe(MCP_DESCRIPTION);
    expect(dialog.keys).toEqual([]);
    expect([dialog.holdOnly, dialog.blocksDelivery, dialog.inputBlocked]).toEqual([true, true, true]);
    expect(dialog.interactionKind).toBe("permission");                          // needs-you.ts: "Permission waiting"
    // No entry at all would send it a key.
    expect(acting(p).filter(d => (d.keys?.length ?? 0) > 0).map(d => d.description)).toEqual([]);
  });

  it("issue 1: the 2-option numbered card shares the dangerous-command menu's shape, but is never answered as one, at any width or cursor", () => {
    for (const name of ["mcp-permission-2opt-narrow60", "mcp-permission-2opt-narrow60-cursor-no", "mcp-permission-2opt-narrow44"]) {
      const p = pane(name);
      expect(claudeDangerousCommandPromptState(p).active, name).toBe(true);    // the shape it shares
      expect(acting(p).filter(d => d.interactionKind === "dangerous_command").map(d => d.description), name).toEqual([]);
    }
  });

  it("the cursor moving is the same request: one identity per card, whichever row holds ❯ (the footer hint changes too)", () => {
    const id = (name: string) => claudeMcpToolPrompt(pane(name))!.identity;
    expect(id("mcp-confirm-live-wide")).toBe(id("mcp-confirm-derived-wide-cursor-yes"));
    expect(id("mcp-confirm-derived-narrow60")).toBe(id("mcp-confirm-derived-narrow60-cursor-yes"));
    expect(id("mcp-permission-3opt-wide")).toBe(id("mcp-permission-3opt-wide-cursor2"));   // footer loses "· Tab to amend"
    expect(id("mcp-permission-2opt-narrow60")).toBe(id("mcp-permission-2opt-narrow60-cursor-no"));
    const p = pane("mcp-confirm-live-wide");
    expect(claudeMcpToolPrompt(p.replace('artifact_title: "Example artifact"', 'artifact_title: "Other artifact"'))!.identity).not.toBe(id("mcp-confirm-live-wide"));
    expect(claudeMcpToolPrompt(p.replace("000000000001?", "000000000002?"))!.identity).not.toBe(id("mcp-confirm-live-wide"));
    expect(backend.getRuntimeDialogs!().find(d => d.description === MCP_DESCRIPTION)!.requestIdentity!(p)).toBe(id("mcp-confirm-live-wide"));
  });

  it("only the live card at the bottom: a quote, a Bash card, a reworded option, extra rows or a missing tool row are not it", () => {
    const p = pane("mcp-confirm-live-wide");
    expect(claudeMcpToolPrompt(`${p.trimEnd()}\n\n❯ \n`)).toBeNull();                               // composer below: a quote
    expect(claudeMcpToolPrompt(p.replace(" Esc to cancel · Tab to amend", " later output"))).toBeNull();
    expect(claudeMcpToolPrompt(p.replace(" Tool use", " Bash command"))).toBeNull();
    expect(claudeMcpToolPrompt(p.replace(" Tool use\n", " Something else\n"))).toBeNull();
    expect(claudeMcpToolPrompt(p.replace("Tool: (MCP)", "Tool:"))).toBeNull();
    expect(claudeMcpToolPrompt(p.replace("   Yes\n", "   Maybe\n"))).toBeNull();
    expect(claudeMcpToolPrompt(p.replace("   Yes\n", "   Yes\n   Yes\n"))).toBeNull();
    expect(claudeMcpToolPrompt(p.replace("   Yes\n", "   Yes\n   something else\n"))).toBeNull();
    const n = pane("mcp-permission-3opt-wide");
    expect(claudeMcpToolPrompt(n.replace("   3. No", "   4. No"))).toBeNull();                       // numbering must run 1..n
    expect(claudeMcpToolPrompt(n.replace("   3. No", "   3. Later"))).toBeNull();
  });

  it("#4745 review P2: a numbered Yes/No menu not proven a shell command's card is held, never keyed — a long or clipped MCP card", () => {
    const p = pane("mcp-permission-2opt-narrow60");
    const sending = (q: string) => acting(q).filter(d => (d.keys?.length ?? 0) > 0).map(d => d.description);
    // A long argument list: 80 more wrapped rows, more than a pane shows (the reader still finds the card's top rule).
    const long = p.replace("   │ wrapping\n", `   │ wrapping\n${Array.from({ length: 80 }, (_, i) => `   │ row ${i}`).join("\n")}\n`);
    expect(claudeMcpToolPrompt(long)).not.toBeNull();
    expect(sending(long)).toEqual([]);
    // A clipped capture: the card's header (its top rule, "Tool use", the tool row) is above what was captured.
    const rows = p.split("\n");
    const clipped = rows.slice(rows.findIndex(r => r.startsWith(" slug:"))).join("\n");
    expect(claudeMcpToolPrompt(clipped)).toBeNull();
    expect(claudeDangerousCommandPromptState(clipped).active).toBe(true);           // only the footer is left
    expect(claudeShellCommandCardProven(clipped)).toBe(false);
    expect(sending(clipped)).toEqual([]);
    expect(acting(clipped)[0]).toMatchObject({ holdOnly: true, keys: [] });
    // Another card's header, not a shell command's.
    const other = p.replace(" Tool use\n claude-artifacts — Delete this artifact Tool: (MCP)\n", " Something else\n");
    expect(claudeShellCommandCardProven(other)).toBe(false);
    expect(sending(other)).toEqual([]);
    // The genuine shell control: the dangerous rm menu (a "Bash command" card) is still answered No.
    for (const v of ["2.1.316", "2.1.333"]) {
      const rm = readFileSync(join(fixtures, `claude-${v}-bypass-dangerous-rm-prompt.pane.txt`), "utf8");
      expect(claudeShellCommandCardProven(rm), v).toBe(true);
      expect(acting(rm)[0].keys, v).toEqual(["Down"]);                               // Prism #5165 P1: Enter on a later poll
      const onNo = readFileSync(join(fixtures, `claude-${v}-danger-enter-swallowed.pane.txt`), "utf8");
      expect(acting(onNo)[0].keys, v).toEqual(["Enter"]);
    }
  });

  it("#4745 review P3: a ❯ or › inside an argument or the note is part of the request (only the option selector is blanked)", () => {
    const p = pane("mcp-confirm-live-wide");
    const id = (q: string) => claudeMcpToolPrompt(q)!.identity;
    expect(id(p.replace('"Example artifact"', '"Example ❯ artifact"'))).not.toBe(id(p.replace('"Example artifact"', '"Example   artifact"')));
    expect(id(p.replace('"Example artifact"', '"Example › artifact"'))).not.toBe(id(p.replace('"Example artifact"', '"Example ❯ artifact"')));
    expect(id(p.replace("artifact/0000", "artifact/❯000"))).not.toBe(id(p.replace("artifact/0000", "artifact/ 000")));
    expect(id(p)).toBe(id(pane("mcp-confirm-derived-wide-cursor-yes")));             // the cursor moving stays one request
  });

  it("no other Claude fixture is this card, except the older real MCP and file-send cards (the file-send entry still comes first)", () => {
    const others = readdirSync(fixtures).filter(f => f.startsWith("claude") && f.endsWith(".txt") && !ALL.some(n => f === `claude-2.1.334-${n}.pane.txt`));
    expect(others.length).toBeGreaterThan(300);
    const hits = others.filter(f => claudeMcpToolPrompt(readFileSync(join(fixtures, f), "utf8")) !== null);
    // M-4101's cut-row captures are this card too (claude-auto-mode-screens-4101.test.ts holds them), and so are the
    // 2.1.339 audit's (M-4263: the hints in the other order; claude-2.1.339-prompt-footer-m4263.test.ts holds them), and
    // the 2.1.340 audit's (M-4285; claude-2.1.340-screens.test.ts holds them), the 2.1.341 audit's (M-4359, lower-case hints),
    // and the 2.1.346 audit's (M-4447; claude-2.1.346-screens.test.ts holds them), and the 2.1.347 audit's cut-row
    // captures (M-4594; claude-2.1.347-screens.test.ts holds them), and the 2.1.348 audit's (M-4644; claude-2.1.348-screens.test.ts),
    // and the 2.1.352 audit's project .mcp.json tool card on both versions (M-4781; claude-2.1.352-screens.test.ts holds them),
    // and the 2.1.353 audit's (M-4821; claude-2.1.353-screens.test.ts holds it).
    expect(hits.filter(f => !f.includes("-file-send-"))).toEqual(["claude-2.1.317-mcp-permission.pane.txt",
      "claude-2.1.334-mcp-permission-3opt-cut-down.pane.txt", "claude-2.1.334-mcp-permission-3opt-cut.pane.txt",
      "claude-2.1.339-mcp-tool-prompt-160-down.pane.txt", "claude-2.1.339-mcp-tool-prompt-160.pane.txt",
      "claude-2.1.339-mcp-tool-prompt-44-down.pane.txt", "claude-2.1.339-mcp-tool-prompt-44.pane.txt",
      "claude-2.1.340-mcp-tool-prompt-160-down.pane.txt", "claude-2.1.340-mcp-tool-prompt-160.pane.txt",
      "claude-2.1.340-mcp-tool-prompt-44-down.pane.txt", "claude-2.1.340-mcp-tool-prompt-44.pane.txt",
      "claude-2.1.341-mcp-tool-prompt-160-down.pane.txt", "claude-2.1.341-mcp-tool-prompt-160.pane.txt",
      "claude-2.1.341-mcp-tool-prompt-44-down.pane.txt", "claude-2.1.341-mcp-tool-prompt-44.pane.txt",
      "claude-2.1.346-mcp-tool-prompt-160-down.pane.txt", "claude-2.1.346-mcp-tool-prompt-160.pane.txt",
      "claude-2.1.346-mcp-tool-prompt-44-down.pane.txt", "claude-2.1.346-mcp-tool-prompt-44.pane.txt",
      "claude-2.1.347-mcp-tool-prompt-3opt-cut-down.pane.txt", "claude-2.1.347-mcp-tool-prompt-3opt-cut.pane.txt",
      "claude-2.1.348-mcp-tool-prompt-3opt-cut-down.pane.txt", "claude-2.1.348-mcp-tool-prompt-3opt-cut.pane.txt",
      "claude-2.1.351-m4781-mcp-json-tool-card.pane.txt", "claude-2.1.352-m4781-mcp-json-tool-card.pane.txt",
      "claude-2.1.353-m4821-mcp-json-tool-card.pane.txt"]);
    for (const f of hits.filter(f => f.includes("-file-send-"))) {
      const p = readFileSync(join(fixtures, f), "utf8");
      expect(claudeFileSendCardActive(p), f).toBe(true);
      expect(acting(p)[0].description, f).toBe("Claude connector file-send approval — waiting for a human choice, never auto-approving");
    }
    // The dangerous rm menus (a Bash card) are untouched: still answered No.
    const rm = others.filter(f => f.includes("bypass-dangerous-rm-prompt"));
    expect(rm.length).toBeGreaterThan(5);
    for (const f of rm) expect(acting(readFileSync(join(fixtures, f), "utf8"))[0].interactionKind, f).toBe("dangerous_command");
  });

  describe("in the real Daemon (fake tmux, 3 minutes)", () => {
    function makeDaemon(initial: string) {
      const dir = mkdtempSync(join(tmpdir(), "agend-4095-"));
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
      const parked: any[] = [], blocked: any[] = [];
      daemon.on("dialog_parked", (e: any) => parked.push(e));
      daemon.on("input_blocked", (e: any) => blocked.push(e));
      return { daemon, tmux, parked, blocked };
    }

    it.each(["mcp-confirm-live-wide", "mcp-confirm-derived-narrow44-cursor-yes", "mcp-permission-2opt-narrow60", "mcp-permission-3opt-wide"])(
      "%s: a permission wait with input blocked, parked once, and no key ever sent", async name => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"] });
        const { daemon, tmux, parked, blocked } = makeDaemon(pane(name));
        expect(daemon.interactionEvidence(pane(name), daemon.runtimeDialogs())).toMatchObject({ kind: "permission" });
        daemon.startErrorMonitor();
        await vi.advanceTimersByTimeAsync(180_000);
        expect(tmux.sendKeys).not.toHaveBeenCalled();
        expect(tmux.sendSpecialKey).not.toHaveBeenCalled();
        expect(tmux.pasteText).not.toHaveBeenCalled();
        expect(blocked).toEqual([expect.objectContaining({ blocked: true, description: MCP_DESCRIPTION })]);
        expect(parked).toEqual([expect.objectContaining({ holdOnly: true, description: MCP_DESCRIPTION })]);
        daemon.freezeRuntimeMonitors();
      });
  });
});
