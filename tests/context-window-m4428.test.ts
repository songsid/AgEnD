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
import { AUTOCOMPACT_FILE, AutocompactRecorder, StatuslineWindows, WINDOW_GAP_MS, autocompactPointOf, contextFacts, readAutocompactCached, statuslineWindow } from "../src/context-window.js";
import { parseContextPercent, parseTokenContextRatio } from "../src/context-percent.js";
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
    // Other CLIs: no figures, and "none" for those that report no window at all.
    expect(contextFacts("codex", { statusline: STATUSLINE })).toEqual({ context_window_none: true });
    expect(contextFacts("kiro-cli", {})).toEqual({ context_window_none: true });
  });
  it("Prism on #5173: Grok gets no window or use — its pane parser takes a plausible ratio from the conversation's own text", () => {
    const pane = ["branch ~/repo 12K / 500K │ 4/4 ✓", "agent: compared 30K / 100K records"].join("\n");
    expect(parseTokenContextRatio(pane)).toMatchObject({ usedLabel: "30K", totalLabel: "100K" });   // why it is not read as a window
    // Grok shows a window in its title bar: no figures, and never "this CLI doesn't report one" — whatever a capture held.
    expect(contextFacts("grok", { statusline: STATUSLINE })).toEqual({});
    // Prism on #5173 (r4): a capture with Grok's % but without its title bar — the row still says nothing about a window.
    expect(parseContextPercent("Grok · thinking… [37%]")).toBe(37);
    expect(parseTokenContextRatio("Grok · thinking… [37%]")).toBeNull();
    expect(contextFacts("grok", {})).toEqual({});
    // The callers pass no pane figures at all.
    for (const f of ["src/fleet-manager.ts", "src/web-api.ts"]) expect(readFileSync(f, "utf8")).toMatch(/contextFacts\(backend, \{ statusline,\s*autocompact:/);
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
    const seen: unknown[] = []; monitor.on("autocompact", (p) => seen.push(p));
    await monitor.pollIncrement();
    const past = { preTokens: 400_123, at: Date.parse("2000-01-01T00:00:00.000Z"), sessionId: "s-1" };
    expect(seen).toEqual([past]);
    appendFileSync(path, JSON.stringify(boundary({ timestamp: "2099-01-01T00:00:00.000Z" }, { trigger: "manual", preTokens: 1 })) + "\n");
    appendFileSync(path, JSON.stringify(boundary({ timestamp: "2099-01-01T00:00:00.000Z", isSidechain: true })) + "\n");
    await monitor.pollIncrement(); expect(seen).toEqual([past]);
    appendFileSync(path, JSON.stringify(boundary({ timestamp: "2099-01-01T00:00:01.000Z" }, { trigger: "auto", preTokens: 967_097 })) + "\n");
    await monitor.pollIncrement(); await monitor.pollIncrement();
    expect(seen).toEqual([past, { preTokens: 967_097, at: Date.parse("2099-01-01T00:00:01.000Z"), sessionId: "s-1" }]);
  });

  it("the daemon keeps what its own monitor tells in the instance folder, with the window the monitor's reads show", () => {
    const src = readFileSync("src/daemon.ts", "utf8");
    expect(src).toMatch(/monitor\.on\("autocompact", \(point: AutocompactPoint\) => \{\s*if \(this\.transcriptMonitor !== monitor \|\| typeof this\.instanceDir !== "string"\) return;\s*this\.autocompactRecorder \?\?= new AutocompactRecorder\(this\.instanceDir/);
    expect(src).toMatch(/this\.autocompactRecorder\.note\(point, monitor\.autocompactWindow\(point\)\);/);
  });
  it("the window in force at a boundary: only when the statusline reads show it", () => {
    const sl = (window: number, session = "s-1") => ({ session_id: session, context_window: { context_window_size: window } });
    const T = 1_000_000;
    // Written before T and still the current one at a read after T: in force at T.
    let w = new StatuslineWindows(); w.observe(sl(200_000), T - 5_000, T - 4_000); w.observe(sl(200_000), T - 5_000, T + 1_000);
    expect(w.at("s-1", T)).toBe(200_000);
    expect(w.at("s-2", T)).toBeNull();                                                    // another conversation's
    // Last read before T at 200k, then a 1M one written after T (a model switch around it): not known.
    w = new StatuslineWindows(); w.observe(sl(200_000), T - 5_000, T - 1_000); w.observe(sl(1_000_000), T + 500, T + 1_000);
    expect(w.at("s-1", T)).toBeNull();
    // The same window either side, read close together (Claude's statusline after it compacts): that window.
    w = new StatuslineWindows(); w.observe(sl(1_000_000), T - 5_000, T - 1_000); w.observe(sl(1_000_000), T + 500, T + 1_000);
    expect(w.at("s-1", T)).toBe(1_000_000);
    // … but not across a gap where a switch and a switch back could hide.
    w = new StatuslineWindows(); w.observe(sl(1_000_000), T - 5_000, T - 1_000); w.observe(sl(1_000_000), T + 500, T - 1_000 + WINDOW_GAP_MS + 1);
    expect(w.at("s-1", T)).toBeNull();
    // A read before T and none since: not known (it may have changed after that read).
    w = new StatuslineWindows(); w.observe(sl(1_000_000), T - 5_000, T - 1_000);
    expect(w.at("s-1", T)).toBeNull();
    // Nothing read before T: not known.
    w = new StatuslineWindows(); w.observe(sl(1_000_000), T + 500, T + 1_000);
    expect(w.at("s-1", T)).toBeNull();
  });

  // Prism on #5173 (r2): a 150k compaction from a 200k window, then a same-conversation switch to 1M, then this build's
  // first start. The startup tail replays the boundary; today's statusline is the same conversation at 1M.
  it("Prism r2: a boundary the startup tail replays, from before any statusline read, is kept with no window — never shown, never amber", async () => {
    const path = join(dir, "s-1.jsonl"), startedAt = Date.now() - 1000;
    writeFileSync(path, JSON.stringify(boundary({ timestamp: new Date(Date.now() - 60_000).toISOString() }, { trigger: "auto", preTokens: 150_000 })) + "\n");
    await new Promise((r) => setTimeout(r, 20));                                      // the file predates the monitor
    const statusline = { ...STATUSLINE, _agendLaunchId: "launch-A", transcript_path: path, context_window: { ...STATUSLINE.context_window, used_percentage: 13,
      current_usage: { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 128_000 } } };
    writeFileSync(join(dir, "statusline.json"), JSON.stringify(statusline));
    const monitor = new TranscriptMonitor(dir, createLogger("silent"), null, () => ({ id: "launch-A", startedAt }) as never);
    const recorder = new AutocompactRecorder(dir), told: unknown[] = [];
    monitor.on("autocompact", (p) => { told.push(p); recorder.note(p, monitor.autocompactWindow(p)); });
    await monitor.pollIncrement(); await recorder.idle();
    expect(told).toEqual([expect.objectContaining({ preTokens: 150_000, sessionId: "s-1" })]);   // told (replayed by the startup tail) …
    expect(readAutocompactCached(dir)).toMatchObject({ preTokens: 150_000, sessionId: "s-1", window: null });   // … with no read before it: no window
    expect(contextFacts("claude-code", { statusline, autocompact: readAutocompactCached(dir) })).toEqual({ context_window: 1_000_000, context_used: 128_000 });
    // The next one it sees happen is bound, and shown.
    appendFileSync(path, JSON.stringify(boundary({ timestamp: new Date().toISOString() }, { trigger: "auto", preTokens: 900_000 })) + "\n");
    await monitor.pollIncrement(); await recorder.idle();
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

describe("Prism r3 on #5173: a live boundary and a statusline that changes before the monitor reads it", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "m4428-r3-")); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const tick = () => new Promise((r) => setTimeout(r, 25));
  async function run(after: number) {
    const path = join(dir, "s-1.jsonl"); writeFileSync(path, "");
    const status = (window: number, used: number) => writeFileSync(join(dir, "statusline.json"), JSON.stringify({ session_id: "s-1", transcript_path: path,
      context_window: { context_window_size: window, used_percentage: Math.round(used / window * 100), current_usage: { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: used } } }));
    status(200_000, 150_000); await tick();
    const monitor = new TranscriptMonitor(dir, createLogger("silent"));
    const recorder = new AutocompactRecorder(dir), told: unknown[] = [];
    monitor.on("autocompact", (p) => { told.push(p); recorder.note(p, monitor.autocompactWindow(p)); });
    await monitor.pollIncrement(); await tick();                                   // the 200k statusline is read
    appendFileSync(path, JSON.stringify(boundary({ timestamp: new Date().toISOString() }, { trigger: "auto", preTokens: 150_000 })) + "\n");
    await tick(); status(after, 128_000);                                           // a new statusline before the next poll
    await monitor.pollIncrement(); await recorder.idle();
    expect(told).toHaveLength(1);
    return contextFacts("claude-code", { statusline: JSON.parse(readFileSync(join(dir, "statusline.json"), "utf8")), autocompact: readAutocompactCached(dir) });
  }
  it("switched to 1M before the read: the 150k point is kept with no window — nothing shown, no amber at 128k", async () => {
    expect(await run(1_000_000)).toEqual({ context_window: 1_000_000, context_used: 128_000 });
    expect(readAutocompactCached(dir)).toMatchObject({ preTokens: 150_000, window: null });
  });
  it("the same 200k window either side (Claude's statusline after it compacts): bound and shown", async () => {
    expect(await run(200_000)).toEqual({ context_window: 200_000, context_used: 128_000, autocompact_seen: 150_000 });
  });
});
