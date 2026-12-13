import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  parseContextPercent,
  parseMuseContextPercent,
  parseTokenContextRatio,
  readStatuslineContextPct,
  readStatuslineModel,
  resolveInstanceContext,
  TopicCommands,
} from "../src/topic-commands.js";

// Captured from a live muse 1.3.0 `/status` pane (2026-09-22). Keep the
// panel below the CONTEXT row: parseContextPercent scans bottom-up and the
// real capture must prove the lower status bar does not steal the answer.
const MUSE_STATUS_PANE = `┌─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┐
│  MUSE CODE 1.3.0 / amber-stellar                                                                              COMPLETED │
│                                                                                                                         │
│  MODEL          muse-spark-1.3-contributor · high                                                                       │
│                 meta · native-basic                                                                                     │
│                                                                                                                         │
│  ACCESS         Launch overrides                                                                                        │
│                 Meta account                                                                                            │
│                                                                                                                         │
│  USAGE          23,058 tokens · 1 turn · 0 subagents                                                                    │
│  CONTEXT        98% left · 23.2K used / 1008K · normal                                                                  │
│                                                                                                                         │
│  ACTIVITY       no tasks                                                                                                │
│                 0 terminals · inbox clear                                                                               │
│                                                                                                                         │
│  BILLING        Subscription · Muse Code Everyday Usage                                                                 │
└─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┘

────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
❯
────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  muse-spark-1.3-contributor · high · /t/c/-/c/scratchpad/muse-cap · Launch overrides`;

// Captured from the same live session's `/usage` panel. The top frame had
// scrolled out; unlike `/status`, this pane contains no context percentage.
const MUSE_USAGE_PANE = `│                                                      │
│    Input      22,942                                 │
│    Cached     17,521                                 │
│    Output        116                                 │
│    Total      23,058                                 │
│                                                      │
│    Turns            1                                │
│    Subagents     none                                │
│                                                      │
│  Subscription · Muse Code Everyday Usage             │
│    Current        0% used · Resets at 2:37 AM        │
│    Weekly         0% used · Resets Sep 28 at 8:00 AM │
└──────────────────────────────────────────────────────┘`;

describe("context parsers for kiro / grok / codex / muse", () => {
  it("kiro pie statusline → used %", () => {
    expect(parseContextPercent("kiro_default · auto · ◕ 63% · λ")).toBe(63);
  });

  it("codex Context N% left → inverted used %", () => {
    expect(parseContextPercent("  Context 33% left")).toBe(67);
  });

  it("muse /status live pane → inverted used %", () => {
    expect(parseContextPercent(MUSE_STATUS_PANE)).toBe(2);
  });

  it("muse /usage live pane has no context reading", () => {
    expect(parseContextPercent(MUSE_USAGE_PANE)).toBeNull();
  });

  it("grok token ratio → used %", () => {
    const ratio = parseTokenContextRatio("  67K / 500K │ 0/4 ✓");
    expect(ratio?.percentage).toBeCloseTo(13.4);
    expect(parseContextPercent("  67K / 500K │ 0/4 ✓")).toBeCloseTo(13.4);
  });

  it("ignores an impossible prose ratio below Grok's real title bar", () => {
    const pane = [
      "branch ~/repo [Click here to Upgrade] 153K / 500K │ 4/4 ✓",
      "agent discussion: compare 200K / 11.1K records",
    ].join("\n");
    expect(parseTokenContextRatio(pane)?.percentage).toBeCloseTo(30.6);
    expect(parseContextPercent(pane)).toBeCloseTo(30.6);
  });

  it("ignores an impossible percent below Kiro's real statusline", () => {
    const pane = [
      "kiro_default · auto · ◕ 63% · λ",
      "projected growth is 133% > last year",
    ].join("\n");
    expect(parseContextPercent(pane)).toBe(63);
  });

  it("returns null when a pane contains only impossible context candidates", () => {
    expect(parseTokenContextRatio("200K / 11.1K")).toBeNull();
    expect(parseContextPercent("Context 133% used\nContext 140% left")).toBeNull();
  });
});

describe("resolveInstanceContext", () => {
  it("reads claude-code from statusline.json", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "ctx-resolve-"));
    const inst = "claude-bot";
    mkdirSync(join(dataDir, "instances", inst), { recursive: true });
    writeFileSync(
      join(dataDir, "instances", inst, "statusline.json"),
      JSON.stringify({ context_window: { used_percentage: 41.2 } }),
    );
    expect(readStatuslineContextPct(dataDir, inst)).toBeCloseTo(41.2);
    const { context } = resolveInstanceContext(dataDir, inst, "claude-code", { bypassCache: true });
    expect(context).toBeCloseTo(41.2);
  });

  it("reads Claude's actually active model from statusline.json", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "model-resolve-"));
    const inst = "claude-bot";
    mkdirSync(join(dataDir, "instances", inst), { recursive: true });
    writeFileSync(
      join(dataDir, "instances", inst, "statusline.json"),
      JSON.stringify({ model: { id: "claude-sonnet-5", display_name: "Sonnet 5" } }),
    );
    expect(readStatuslineModel(dataDir, inst)).toBe("Sonnet 5 (claude-sonnet-5)");
  });

  it("/ctx prefers Claude's live model over the configured rejected model", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "ctx-live-model-"));
    const inst = "claude-bot";
    mkdirSync(join(dataDir, "instances", inst), { recursive: true });
    writeFileSync(
      join(dataDir, "instances", inst, "statusline.json"),
      JSON.stringify({
        context_window: { used_percentage: 12 },
        model: { id: "claude-sonnet-5", display_name: "Sonnet 5" },
      }),
    );
    const commands = new TopicCommands({
      dataDir,
      fleetConfig: {
        defaults: {},
        instances: { [inst]: { backend: "claude-code", model: "claude-opus-4-6[1m]" } },
      },
      modelDisplayForInstance: () => "claude-opus-4-6[1m]",
    } as any);

    const text = await commands.getCtxText(inst);
    expect(text).toContain("Sonnet 5 (claude-sonnet-5)");
    expect(text).not.toContain("claude-opus-4-6[1m]");
  });

  it("clamps a trusted statusline reading to the user-visible range", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "ctx-resolve-clamp-"));
    const inst = "claude-overflow";
    mkdirSync(join(dataDir, "instances", inst), { recursive: true });
    writeFileSync(
      join(dataDir, "instances", inst, "statusline.json"),
      JSON.stringify({ context_window: { used_percentage: 133 } }),
    );
    expect(readStatuslineContextPct(dataDir, inst)).toBe(100);
  });

  it("does not use statusline.json for non-claude backends (stale after switch)", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "ctx-resolve-stale-"));
    const inst = "was-claude-now-kiro";
    mkdirSync(join(dataDir, "instances", inst), { recursive: true });
    writeFileSync(
      join(dataDir, "instances", inst, "statusline.json"),
      JSON.stringify({ context_window: { used_percentage: 99 } }),
    );
    // No tmux pane in test → scrape fails → null (must NOT return 99 from statusline)
    const { context } = resolveInstanceContext(dataDir, inst, "kiro-cli", { bypassCache: true });
    expect(context).toBeNull();
  });
});

// M-4489: the dashboard showed 100% for a Muse instance before compaction and
// still 100% after it, while Muse's own accounting was ~14% (144K prompt
// tokens of its 1008K window). Muse has no context source of its own
// (getContextUsage is null) and its idle/busy screens carry no percentage, so
// the generic scrollback parser invented the value twice over: stray
// conversation/tool text matched its patterns, and a stale pre-compaction
// CONTEXT row kept winning after "Context compacted" because the fresh pane
// has no percentage line. The strict Muse parser trusts only the `/status`
// CONTEXT row and resets on the compaction marker.
describe("muse strict context parser (M-4489)", () => {
  const MUSE_FOOTER = [
    "",
    "  Muse Code 1.4.28",
    "",
    "────────────────────────────────────────",
    "❯",
    "────────────────────────────────────────",
    "  muse-spark-1.3-contributor · high · ~/cwd · Launch overrides",
  ].join("\n");

  it("reads the real /status CONTEXT row", () => {
    expect(parseMuseContextPercent(MUSE_STATUS_PANE)).toBe(2);
  });

  it("a fresh idle pane reads unknown, not 0", () => {
    expect(parseMuseContextPercent(MUSE_FOOTER)).toBeNull();
  });

  it("ignores stray conversation and tool text the generic parser takes", () => {
    const pane = [
      "coverage (100%) done",
      "❯ run 4/4 ✓",
      "[100%]",
      "Tool: 4K used / 8K slots",
      "100% -> done",
      MUSE_FOOTER,
    ].join("\n");
    // The generic parser misreads this pane as 100% used.
    expect(parseContextPercent(pane)).toBe(100);
    expect(parseMuseContextPercent(pane)).toBeNull();
  });

  it("a stale pre-compaction row resets on the compaction marker", () => {
    const stale = "│  CONTEXT        0% left · 1008K used / 1008K · normal";
    const pane = [stale, "Context compacted", "summary here", MUSE_FOOTER].join("\n");
    // The generic parser keeps the stale 100% after compaction.
    expect(parseContextPercent(pane)).toBe(100);
    expect(parseMuseContextPercent(pane)).toBeNull();
  });

  // Prism P2 on #5244: the first strict cut still read prose. The row forms
  // are anchored to the CONTEXT label in field position, and the reset only
  // fires on the real marker — a system notice line starting with
  // "Context compacted" ("Context compacted" is binary-pinned in muse 1.4.28).
  it("ignores a prose question naming a percentage", () => {
    const pane = ["Context compacted", "❯ why does the dashboard say context 100% used?", MUSE_FOOTER].join("\n");
    expect(parseMuseContextPercent(pane)).toBeNull();
  });

  it("ignores a tool line with a ratio and the words", () => {
    const pane = ["Context compacted", "Tool: 4 used / 4 slots in context menu", MUSE_FOOTER].join("\n");
    expect(parseMuseContextPercent(pane)).toBeNull();
  });

  it("a question about compaction does not reset a valid row", () => {
    const pane = ["│  CONTEXT        86% left · normal", "❯ when is context compacted?", MUSE_FOOTER].join("\n");
    expect(parseMuseContextPercent(pane)).toBe(14);
  });

  // Prism P2 round 2 on #5244: line-leading prose still read, and a bare
  // question reset a valid row. Value rows now require the │ border plus the
  // CONTEXT label with a separator, and only the observed bare notice resets.
  it("ignores a line-leading prose percentage", () => {
    const pane = ["Context compacted", "Context 100% used? No, that is the bug.", MUSE_FOOTER].join("\n");
    expect(parseMuseContextPercent(pane)).toBeNull();
  });

  it("ignores a line-leading prose ratio", () => {
    const pane = ["Context compacted", "Context 4 used / 4 slots in the menu", MUSE_FOOTER].join("\n");
    expect(parseMuseContextPercent(pane)).toBeNull();
  });

  it("a bare question about compaction does not reset a valid row", () => {
    const pane = ["│  CONTEXT        86% left · normal", "Context compacted? No.", MUSE_FOOTER].join("\n");
    expect(parseMuseContextPercent(pane)).toBe(14);
  });

  it("a fresh status after the real marker reads", () => {
    const pane = [
      "│  CONTEXT        0% left · 1008K used / 1008K · normal",
      "Context compacted",
      "summary here",
      "│  CONTEXT        95% left · 50K used / 1008K · normal",
      MUSE_FOOTER,
    ].join("\n");
    expect(parseMuseContextPercent(pane)).toBe(5);
  });

  it("a CONTEXT row with no compaction marker still reads", () => {
    expect(parseMuseContextPercent("│  CONTEXT        0% left · 1008K used / 1008K · normal")).toBe(100);
    expect(parseMuseContextPercent("│  CONTEXT        5% used · normal")).toBe(5);
    expect(parseMuseContextPercent("│  CONTEXT        23.2K used / 1008K · normal")).toBeCloseTo(2.3, 1);
  });

  it("ignores an impossible ratio on a CONTEXT line instead of going stale", () => {
    expect(parseMuseContextPercent("│  CONTEXT        200K used / 11.1K · normal")).toBeNull();
  });
});
