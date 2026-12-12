import { installTmuxProcessFixture } from "./helpers/tmux-process-stub.js";
installTmuxProcessFixture();
/**
 * M-4428 PR2: an agent's context window, the tokens in use and where Claude last compacted on its own — in the row
 * tooltip, Details and the composer ring; the row's % amber at 85 % of that point. Only what the CLI reports: Claude's
 * statusline (window, current usage) and its transcript's automatic `compact_boundary` (preTokens). No threshold is
 * computed — Claude publishes none and its point moves.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AUTOCOMPACT_FILE, AutocompactRecorder, autocompactPointOf, contextFacts, readAutocompactCached, statuslineWindow } from "../src/context-window.js";
import { TranscriptMonitor } from "../src/transcript-monitor.js";
import { FleetManager } from "../src/fleet-manager.js";
import { createLogger } from "../src/logger.js";

const boundary = (o: Record<string, unknown> = {}, meta: Record<string, unknown> = { trigger: "auto", preTokens: 400_123 }) =>
  ({ type: "system", subtype: "compact_boundary", timestamp: "2026-12-12T03:00:00.000Z", compactMetadata: meta, ...o });
const STATUSLINE = { context_window: { context_window_size: 1_000_000, used_percentage: 62,
  current_usage: { input_tokens: 2, output_tokens: 9, cache_creation_input_tokens: 19_998, cache_read_input_tokens: 600_000 } } };

describe("the facts, from what Claude writes", () => {
  it("an automatic compaction of the main conversation: its preTokens and its own time; manual, a sidechain's or a malformed one: none", () => {
    expect(autocompactPointOf(boundary())).toEqual({ preTokens: 400_123, at: Date.parse("2026-12-12T03:00:00.000Z") });
    expect(autocompactPointOf(boundary({}, { trigger: "manual", preTokens: 120_000 }))).toBeNull();
    expect(autocompactPointOf(boundary({ isSidechain: true }))).toBeNull();
    expect(autocompactPointOf(boundary({}, { trigger: "auto" }))).toBeNull();
    expect(autocompactPointOf(boundary({}, { trigger: "auto", preTokens: -1 }))).toBeNull();
    expect(autocompactPointOf(boundary({ timestamp: "never" }))).toBeNull();
    expect(autocompactPointOf({ type: "assistant", compactMetadata: { trigger: "auto", preTokens: 5 } })).toBeNull();
  });
  it("the statusline: its window, and the tokens in use (input + cache writes + cache reads, not output)", () => {
    expect(statuslineWindow(STATUSLINE)).toEqual({ window: 1_000_000, used: 620_000 });
    expect(statuslineWindow({ context_window: { context_window_size: 200_000 } })).toEqual({ window: 200_000, used: null });
    expect(statuslineWindow({ context_window: { context_window_size: 200_000, current_usage: { input_tokens: 5 } } })).toEqual({ window: 200_000, used: null });
    expect(statuslineWindow(undefined)).toEqual({ window: null, used: null });
  });
  it("the row's facts: Claude's window, use and last point (kept only within the window it reports now); Grok's pane; others none", () => {
    const seen = { preTokens: 400_000, at: 1 };
    expect(contextFacts("claude-code", { statusline: STATUSLINE, autocompact: seen })).toEqual({ context_window: 1_000_000, context_used: 620_000, autocompact_seen: 400_000 });
    expect(contextFacts("claude-code", { statusline: STATUSLINE, autocompact: null })).toEqual({ context_window: 1_000_000, context_used: 620_000 });
    // A point from a 1M session says nothing about a 200k window the agent reports now.
    expect(contextFacts("claude-code", { statusline: { context_window: { context_window_size: 200_000 } }, autocompact: seen })).toEqual({ context_window: 200_000 });
    expect(contextFacts("claude-code", { statusline: {}, autocompact: seen })).toEqual({});
    expect(contextFacts("grok", { tokenRatio: { usedLabel: "12K", totalLabel: "500K", percentage: 2.4 } })).toEqual({ context_window: 500_000, context_used: 12_000 });
    expect(contextFacts("codex", { statusline: STATUSLINE })).toEqual({});
  });
});

describe("the newest automatic compaction, kept in the instance folder", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "m4428-ac-")); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("a newer one replaces it; an older one (history read again) changes nothing; the cached read follows the file", async () => {
    const r = new AutocompactRecorder(dir);
    expect(readAutocompactCached(dir)).toBeNull();
    r.note({ preTokens: 290_000, at: 100 }); await r.idle();
    expect(readAutocompactCached(dir)).toEqual({ preTokens: 290_000, at: 100 });
    r.note({ preTokens: 967_000, at: 300 }); r.note({ preTokens: 444_000, at: 200 }); await r.idle();
    expect(readAutocompactCached(dir)).toEqual({ preTokens: 967_000, at: 300 });
    // A new recorder (a daemon restart) starts from the file: an older record still changes nothing.
    const again = new AutocompactRecorder(dir);
    again.note({ preTokens: 235_000, at: 250 }); await again.idle();
    expect(JSON.parse(readFileSync(join(dir, AUTOCOMPACT_FILE), "utf8"))).toEqual({ preTokens: 967_000, at: 300 });
    writeFileSync(join(dir, AUTOCOMPACT_FILE), "not json");
    expect(readAutocompactCached(dir)).toBeNull();
  });
});

describe("the transcript monitor tells an automatic compaction", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "m4428-tm-")); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("an auto boundary, once each — one already in the file too (a real past compaction); a manual or sidechain one never", async () => {
    const monitor = new TranscriptMonitor(dir, createLogger("silent"));
    const path = join(dir, "s.jsonl");
    writeFileSync(path, JSON.stringify(boundary({ timestamp: "2000-01-01T00:00:00.000Z" })) + "\n");
    monitor.setTranscriptPath(path);
    const seen: unknown[] = []; monitor.on("autocompact", (p) => seen.push(p));
    await monitor.pollIncrement();
    const past = { preTokens: 400_123, at: Date.parse("2000-01-01T00:00:00.000Z") };
    expect(seen).toEqual([past]);
    appendFileSync(path, JSON.stringify(boundary({ timestamp: "2099-01-01T00:00:00.000Z" }, { trigger: "manual", preTokens: 1 })) + "\n");
    appendFileSync(path, JSON.stringify(boundary({ timestamp: "2099-01-01T00:00:00.000Z", isSidechain: true })) + "\n");
    await monitor.pollIncrement(); expect(seen).toEqual([past]);
    appendFileSync(path, JSON.stringify(boundary({ timestamp: "2099-01-01T00:00:01.000Z" }, { trigger: "auto", preTokens: 967_097 })) + "\n");
    await monitor.pollIncrement(); await monitor.pollIncrement();
    expect(seen).toEqual([past, { preTokens: 967_097, at: Date.parse("2099-01-01T00:00:01.000Z") }]);
  });

  it("the daemon keeps what its own monitor tells in the instance folder", () => {
    const src = readFileSync("src/daemon.ts", "utf8");
    expect(src).toMatch(/monitor\.on\("autocompact", \(point: AutocompactPoint\) => \{\s*if \(this\.transcriptMonitor !== monitor \|\| typeof this\.instanceDir !== "string"\) return;\s*this\.autocompactRecorder \?\?= new AutocompactRecorder\(this\.instanceDir/);
    expect(src).toContain("this.autocompactRecorder.note(point);");
  });
});

describe("the status row carries them", () => {
  let tmpDir: string;
  beforeEach(() => { tmpDir = mkdtempSync(join(tmpdir(), "m4428-fm-")); });
  afterEach(() => rmSync(tmpDir, { recursive: true, force: true }));
  const row = (fm: FleetManager, name: string) => (fm.getUiStatus() as { instances: Array<Record<string, unknown>> }).instances.find((i) => i.name === name)!;
  const pick = (r: Record<string, unknown>) => Object.fromEntries(["context_pct", "context_window", "context_used", "autocompact_seen"].filter((k) => k in r).map((k) => [k, r[k]]));

  it("Claude: the window, the tokens in use and its last automatic point; with no share (just compacted) none of them", () => {
    const fm = new FleetManager(tmpDir);
    fm.fleetConfig = { defaults: { backend: "claude-code" }, instances: { atlas: { working_directory: "/tmp" }, sol: { working_directory: "/tmp" }, nova: { working_directory: "/tmp" } } } as never;
    for (const n of ["atlas", "sol", "nova"]) mkdirSync(join(tmpDir, "instances", n), { recursive: true });
    writeFileSync(join(tmpDir, "instances/atlas/statusline.json"), JSON.stringify(STATUSLINE));
    writeFileSync(join(tmpDir, "instances/atlas", AUTOCOMPACT_FILE), JSON.stringify({ preTokens: 400_000, at: 5 }));
    writeFileSync(join(tmpDir, "instances/sol/statusline.json"), JSON.stringify({ context_window: { context_window_size: 1_000_000, used_percentage: null } }));
    writeFileSync(join(tmpDir, "instances/sol", AUTOCOMPACT_FILE), JSON.stringify({ preTokens: 400_000, at: 5 }));
    writeFileSync(join(tmpDir, "instances/nova/statusline.json"), JSON.stringify({ context_window: { ...STATUSLINE.context_window, used_percentage: 38 } }));
    expect(pick(row(fm, "atlas"))).toEqual({ context_pct: 62, context_window: 1_000_000, context_used: 620_000, autocompact_seen: 400_000 });
    expect(pick(row(fm, "sol"))).toEqual({ context_pct: null });
    expect(pick(row(fm, "nova"))).toEqual({ context_pct: 38, context_window: 1_000_000, context_used: 620_000 });
  });
});
