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
import { AUTOCOMPACT_FILE, AUTOCOMPACT_FRESH_MS, AutocompactRecorder, autocompactPointOf, autocompactWindow, contextFacts, readAutocompactCached, readStatuslineIn, statuslineWindow } from "../src/context-window.js";
import { parseTokenContextRatio } from "../src/context-percent.js";
import { TranscriptMonitor } from "../src/transcript-monitor.js";
import { FleetManager } from "../src/fleet-manager.js";
import { createLogger } from "../src/logger.js";

const boundary = (o: Record<string, unknown> = {}, meta: Record<string, unknown> = { trigger: "auto", preTokens: 400_123 }) =>
  ({ type: "system", subtype: "compact_boundary", timestamp: "2026-12-12T03:00:00.000Z", sessionId: "s-1", compactMetadata: meta, ...o });
const STATUSLINE = { session_id: "s-1", context_window: { context_window_size: 1_000_000, used_percentage: 62,
  current_usage: { input_tokens: 2, output_tokens: 9, cache_creation_input_tokens: 19_998, cache_read_input_tokens: 600_000 } } };

describe("the facts, from what Claude writes", () => {
  it("an automatic compaction of the main conversation: its preTokens and its own time; manual, a sidechain's or a malformed one: none", () => {
    expect(autocompactPointOf(boundary())).toEqual({ preTokens: 400_123, at: Date.parse("2026-12-12T03:00:00.000Z"), sessionId: "s-1" });
    expect(autocompactPointOf(boundary({ sessionId: undefined }))).toBeNull();          // no conversation to bind it to
    expect(autocompactPointOf(boundary({}, { trigger: "manual", preTokens: 120_000 }))).toBeNull();
    expect(autocompactPointOf(boundary({ isSidechain: true }))).toBeNull();
    expect(autocompactPointOf(boundary({}, { trigger: "auto" }))).toBeNull();
    expect(autocompactPointOf(boundary({}, { trigger: "auto", preTokens: -1 }))).toBeNull();
    expect(autocompactPointOf(boundary({ timestamp: "never" }))).toBeNull();
    expect(autocompactPointOf({ type: "assistant", compactMetadata: { trigger: "auto", preTokens: 5 } })).toBeNull();
  });
  it("the statusline: its window, and the tokens in use (input + cache writes + cache reads, not output)", () => {
    expect(statuslineWindow(STATUSLINE)).toEqual({ window: 1_000_000, used: 620_000, sessionId: "s-1" });
    expect(statuslineWindow({ context_window: { context_window_size: 200_000 } })).toEqual({ window: 200_000, used: null, sessionId: null });
    expect(statuslineWindow({ context_window: { context_window_size: 200_000, current_usage: { input_tokens: 5 } } })).toEqual({ window: 200_000, used: null, sessionId: null });
    expect(statuslineWindow(undefined)).toEqual({ window: null, used: null, sessionId: null });
  });
  it("the row's facts: Claude's window and use; its last point only while the same conversation reports the same window", () => {
    const seen = { preTokens: 400_000, at: 1, sessionId: "s-1", window: 1_000_000 };
    const ok = { context_window: 1_000_000, context_used: 620_000 };
    expect(contextFacts("claude-code", { statusline: STATUSLINE, autocompact: seen })).toEqual({ ...ok, autocompact_seen: 400_000 });
    expect(contextFacts("claude-code", { statusline: STATUSLINE, autocompact: null })).toEqual(ok);
    // Prism on #5173: after /clear (a new conversation) an old point that still fits the window says nothing about it.
    expect(contextFacts("claude-code", { statusline: { ...STATUSLINE, session_id: "s-2" }, autocompact: seen })).toEqual(ok);
    // An old 150k point from a 200k window, in the same conversation after a switch to a 1M model: not this window's.
    expect(contextFacts("claude-code", { statusline: STATUSLINE, autocompact: { ...seen, preTokens: 150_000, window: 200_000 } })).toEqual(ok);
    // Seen when the statusline was another conversation's (window unknown): never shown.
    expect(contextFacts("claude-code", { statusline: STATUSLINE, autocompact: { ...seen, window: null } })).toEqual(ok);
    expect(contextFacts("claude-code", { statusline: { session_id: "s-1", context_window: { context_window_size: 200_000 } }, autocompact: { ...seen, window: 200_000 } })).toEqual({ context_window: 200_000 });
    expect(contextFacts("claude-code", { statusline: {}, autocompact: seen })).toEqual({});
    expect(contextFacts("codex", { statusline: STATUSLINE })).toEqual({});
  });
  it("Prism on #5173: Grok gets no window or use — its pane parser takes a plausible ratio from the conversation's own text", () => {
    const pane = ["branch ~/repo 12K / 500K │ 4/4 ✓", "agent: compared 30K / 100K records"].join("\n");
    expect(parseTokenContextRatio(pane)).toMatchObject({ usedLabel: "30K", totalLabel: "100K" });   // why it is not read as a window
    expect(contextFacts("grok", { statusline: STATUSLINE })).toEqual({});
    for (const f of ["src/fleet-manager.ts", "src/web-api.ts"]) expect(readFileSync(f, "utf8")).not.toMatch(/contextFacts\([^)]*tokenRatio/);
  });
});

describe("the newest automatic compaction, kept in the instance folder", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "m4428-ac-")); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("a newer one replaces it; an older one (history read again) changes nothing; the cached read follows the file", async () => {
    const r = new AutocompactRecorder(dir);
    const P = (preTokens: number, at: number) => ({ preTokens, at, sessionId: "s-1" });
    expect(readAutocompactCached(dir)).toBeNull();
    r.note(P(290_000, 100), 1_000_000); await r.idle();
    expect(readAutocompactCached(dir)).toEqual({ ...P(290_000, 100), window: 1_000_000 });
    r.note(P(967_000, 300), 1_000_000); r.note(P(444_000, 200), 1_000_000); await r.idle();
    expect(readAutocompactCached(dir)).toEqual({ ...P(967_000, 300), window: 1_000_000 });
    // A new recorder (a daemon restart) starts from the file: an older record still changes nothing.
    const again = new AutocompactRecorder(dir);
    again.note(P(235_000, 250), 1_000_000); await again.idle();
    expect(JSON.parse(readFileSync(join(dir, AUTOCOMPACT_FILE), "utf8"))).toEqual({ ...P(967_000, 300), window: 1_000_000 });
    again.note(P(400_000, 400), null); await again.idle();                       // seen when the window was another conversation's
    expect(readAutocompactCached(dir)).toEqual({ ...P(400_000, 400), window: null });
    writeFileSync(join(dir, AUTOCOMPACT_FILE), "not json");
    expect(readAutocompactCached(dir)).toBeNull();
  });
  it("Prism on #5173: a failed write is forgotten, so the same record read again is saved once writing works", async () => {
    const blocked = join(dir, "blocked");
    writeFileSync(blocked, "a file where the folder should be");             // every write under it fails
    const errors: unknown[] = [];
    const r = new AutocompactRecorder(join(blocked, "inst"), (e) => errors.push(e));
    r.note({ preTokens: 700_000, at: 500, sessionId: "s-1" }, 1_000_000); await r.idle();
    expect(errors).toHaveLength(1);
    rmSync(blocked); mkdirSync(join(blocked, "inst"), { recursive: true });
    r.note({ preTokens: 700_000, at: 500, sessionId: "s-1" }, 1_000_000); await r.idle();   // the same record, read again
    expect(readAutocompactCached(join(blocked, "inst"))).toEqual({ preTokens: 700_000, at: 500, sessionId: "s-1", window: 1_000_000 });
    expect(errors).toHaveLength(1);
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
    const seen: unknown[] = [], live: boolean[] = []; monitor.on("autocompact", (p, l) => { seen.push(p); live.push(l); });
    await monitor.pollIncrement();
    const past = { preTokens: 400_123, at: Date.parse("2000-01-01T00:00:00.000Z"), sessionId: "s-1" };
    expect(seen).toEqual([past]);
    appendFileSync(path, JSON.stringify(boundary({ timestamp: "2099-01-01T00:00:00.000Z" }, { trigger: "manual", preTokens: 1 })) + "\n");
    appendFileSync(path, JSON.stringify(boundary({ timestamp: "2099-01-01T00:00:00.000Z", isSidechain: true })) + "\n");
    await monitor.pollIncrement(); expect(seen).toEqual([past]);
    appendFileSync(path, JSON.stringify(boundary({ timestamp: "2099-01-01T00:00:01.000Z" }, { trigger: "auto", preTokens: 967_097 })) + "\n");
    await monitor.pollIncrement(); await monitor.pollIncrement();
    expect(seen).toEqual([past, { preTokens: 967_097, at: Date.parse("2099-01-01T00:00:01.000Z"), sessionId: "s-1" }]);
    expect(live).toEqual([false, true]);                    // the one already there is told as replayed
  });

  it("the daemon keeps what its own monitor tells in the instance folder, with the window autocompactWindow allows", () => {
    const src = readFileSync("src/daemon.ts", "utf8");
    expect(src).toMatch(/monitor\.on\("autocompact", \(point: AutocompactPoint, live: boolean\) => \{\s*if \(this\.transcriptMonitor !== monitor \|\| typeof this\.instanceDir !== "string"\) return;\s*this\.autocompactRecorder \?\?= new AutocompactRecorder\(this\.instanceDir/);
    expect(src).toMatch(/this\.autocompactRecorder\.note\(point, autocompactWindow\(point, live, readStatuslineIn\(this\.instanceDir\)\)\);/);
  });
  it("a window is bound only to a boundary read as it happened, in the conversation the statusline is", () => {
    const now = Date.parse("2026-12-12T05:00:00.000Z"), point = { preTokens: 700_000, at: now - 5_000, sessionId: "s-1" };
    expect(autocompactWindow(point, true, STATUSLINE, now)).toBe(1_000_000);
    expect(autocompactWindow(point, false, STATUSLINE, now)).toBeNull();                                   // replayed
    expect(autocompactWindow({ ...point, at: now - AUTOCOMPACT_FRESH_MS - 1 }, true, STATUSLINE, now)).toBeNull();   // not fresh
    expect(autocompactWindow(point, true, { ...STATUSLINE, session_id: "s-2" }, now)).toBeNull();          // another conversation
    expect(autocompactWindow(point, true, undefined, now)).toBeNull();
  });

  // Prism on #5173 (r2): a 150k compaction from a 200k window, then a same-conversation switch to 1M, then this build's
  // first start. The startup tail replays the boundary; today's statusline is the same conversation at 1M.
  it("Prism r2: a boundary the startup tail replays is kept with no window, so it never shows or turns the % amber", async () => {
    const path = join(dir, "s-1.jsonl"), startedAt = Date.now() - 1000;
    writeFileSync(path, JSON.stringify(boundary({ timestamp: new Date(Date.now() - 60_000).toISOString() }, { trigger: "auto", preTokens: 150_000 })) + "\n");
    await new Promise((r) => setTimeout(r, 20));                                      // the file predates the monitor
    const statusline = { ...STATUSLINE, _agendLaunchId: "launch-A", transcript_path: path, context_window: { ...STATUSLINE.context_window, used_percentage: 13,
      current_usage: { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 128_000 } } };
    writeFileSync(join(dir, "statusline.json"), JSON.stringify(statusline));
    const monitor = new TranscriptMonitor(dir, createLogger("silent"), null, () => ({ id: "launch-A", startedAt }) as never);
    const recorder = new AutocompactRecorder(dir), told: Array<[unknown, boolean]> = [];
    monitor.on("autocompact", (p, live) => { told.push([p, live]); recorder.note(p, autocompactWindow(p, live, readStatuslineIn(dir))); });
    await monitor.pollIncrement(); await recorder.idle();
    expect(told).toEqual([[expect.objectContaining({ preTokens: 150_000, sessionId: "s-1" }), false]]);
    expect(readAutocompactCached(dir)).toMatchObject({ preTokens: 150_000, sessionId: "s-1", window: null });
    expect(contextFacts("claude-code", { statusline, autocompact: readAutocompactCached(dir) })).toEqual({ context_window: 1_000_000, context_used: 128_000 });
    // The next one it sees happen is bound, and shown.
    appendFileSync(path, JSON.stringify(boundary({ timestamp: new Date().toISOString() }, { trigger: "auto", preTokens: 900_000 })) + "\n");
    await monitor.pollIncrement(); await recorder.idle();
    expect(told.at(-1)![1]).toBe(true);
    expect(contextFacts("claude-code", { statusline, autocompact: readAutocompactCached(dir) })).toEqual({ context_window: 1_000_000, context_used: 128_000, autocompact_seen: 900_000 });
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
    writeFileSync(join(tmpDir, "instances/atlas", AUTOCOMPACT_FILE), JSON.stringify({ preTokens: 400_000, at: 5, sessionId: "s-1", window: 1_000_000 }));
    writeFileSync(join(tmpDir, "instances/sol/statusline.json"), JSON.stringify({ context_window: { context_window_size: 1_000_000, used_percentage: null } }));
    writeFileSync(join(tmpDir, "instances/sol", AUTOCOMPACT_FILE), JSON.stringify({ preTokens: 400_000, at: 5, sessionId: "s-1", window: 1_000_000 }));
    writeFileSync(join(tmpDir, "instances/nova/statusline.json"), JSON.stringify({ context_window: { ...STATUSLINE.context_window, used_percentage: 38 } }));
    expect(pick(row(fm, "atlas"))).toEqual({ context_pct: 62, context_window: 1_000_000, context_used: 620_000, autocompact_seen: 400_000 });
    expect(pick(row(fm, "sol"))).toEqual({ context_pct: null });
    expect(pick(row(fm, "nova"))).toEqual({ context_pct: 38, context_window: 1_000_000, context_used: 620_000 });
  });
});
