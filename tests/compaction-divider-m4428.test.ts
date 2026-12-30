import { installTmuxProcessFixture } from "./helpers/tmux-process-stub.js";
installTmuxProcessFixture();
/**
 * M-4428 PR3: a line in the web chat where the agent's conversation was compacted — 「🗜 對話已自動壓縮 · 14:02 · 約 380k →
 * 40k」. Only what the CLI writes: Claude's `compact_boundary` (trigger, preTokens, postTokens: every version 2.1.234–2.1.346
 * on this host writes all three); Codex's `context_compacted` (no trigger: a /compact only when AgEnD wrote one just
 * before) with the `token_count` usage either side. History is never told again.
 * Record shapes: a real Claude 2.1.346 boundary and a real codex 0.169 rollout's lines around an automatic compaction
 * (229,658 → 30,327 of a 258,400 window), ids and text synthetic.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodexCompactions, claudeCompactionOf, compactionFromMessage, compactionText, tokensText, webCompactionOf } from "../src/compaction-divider.js";
import { getLocale, setLocale, t } from "../src/locale.js";
import { TranscriptMonitor } from "../src/transcript-monitor.js";
import { CodexRolloutSource } from "../src/transcript-sources.js";
import { resetSharedRolloutIndexesForTests } from "../src/rollout-index.js";
import { Daemon } from "../src/daemon.js";
import { CodexBackend } from "../src/backend/codex.js";
import { FleetManager } from "../src/fleet-manager.js";
import { WebChatHistory } from "../src/web-chat-history.js";
import { createLogger } from "../src/logger.js";
import { createHash, randomUUID } from "node:crypto";
import { RuntimeTranscriptSource } from "../src/runtime-transcript-source.js";
import type { RuntimeTranscriptPort } from "../src/runtime-transcript-delta-reader.js";
import { PANE_TRANSCRIPT_EMPTY_ANCHOR, type PaneTranscriptCursor, type RuntimeTranscriptReference } from "../src/runtime-pane-transcript-protocol.js";
import { page, settle } from "./helpers/app-harness.js";
// @ts-expect-error — a JS module of the app, with no types (it sets globalThis.AgendChatRender)
await import("../src/ui/chat-render.js");

const iso = (ms: number) => new Date(ms).toISOString();
/** Claude 2.1.346's record (preCompactDiscoveredTools and the preserved segment trimmed). */
const boundary = (over: Record<string, unknown> = {}, meta: Record<string, unknown> = {}) => ({
  parentUuid: null, logicalParentUuid: "5b56c1d4-0000-4000-8000-000000000001", isSidechain: false, type: "system", subtype: "compact_boundary",
  content: "Conversation compacted", isMeta: false, timestamp: "2026-12-12T04:13:47.038Z", uuid: "e1563e3a-0000-4000-8000-000000000002", level: "info",
  sessionId: "s-1", version: "2.1.346", compactMetadata: { trigger: "auto", preTokens: 944_805, postTokens: 30_571, durationMs: 111, precomputed: true, ...meta }, ...over,
});
/** codex 0.169's lines around a compaction (the long `compacted` record's replacement history cut to one item). */
const cx = {
  meta: (over: Record<string, unknown> = {}) => ({ timestamp: "2026-07-28T07:32:56.600Z", type: "session_meta", payload: { id: "019fa7a4-0000-7000-8000-000000000001", timestamp: "2026-07-28T07:32:56.510Z", cwd: "/w", originator: "codex-tui", cli_version: "0.169.0", ...over } }),
  started: (turn: string, startedAt: number, at = "2026-07-28T09:20:00.000Z") => ({ timestamp: at, type: "event_msg", payload: { type: "task_started", turn_id: turn, started_at: startedAt, model_context_window: 258_400, collaboration_mode_kind: "default" } }),
  count: (input: number, at: string) => ({ timestamp: at, type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: 14_829_070, cached_input_tokens: 14_227_712, output_tokens: 37_675, total_tokens: 14_866_745 },
    last_token_usage: { input_tokens: input, cached_input_tokens: Math.max(0, input - 2_586), output_tokens: input ? 120 : 0, total_tokens: input ? input + 120 : 0 }, model_context_window: 258_400 } } }),
  compacted: (at: string) => ({ timestamp: at, type: "compacted", payload: { message: "", replacement_history: [{ type: "message", role: "user", content: [{ type: "input_text", text: "earlier ask" }] }] } }),
  done: (at: string) => ({ timestamp: at, type: "event_msg", payload: { type: "context_compacted" } }),
  complete: (turn: string, at: string) => ({ timestamp: at, type: "event_msg", payload: { type: "task_complete", turn_id: turn, last_agent_message: "ok" } }),
};
/** The real rollout's order: the last request, the compaction, a zero count, its event, then the next request. */
const autoCompaction = (at: number) => [cx.count(229_658, iso(at - 45_000)), cx.compacted(iso(at - 8)), cx.count(0, iso(at - 2)), cx.done(iso(at)), cx.count(30_327, iso(at + 3_014))];

describe("Claude: its compact_boundary says it all", () => {
  it("automatic and /compact, with both sizes and the record's own time", () => {
    expect(claudeCompactionOf(boundary())).toEqual({ at: Date.parse("2026-12-12T04:13:47.038Z"), trigger: "auto", pre: 944_805, post: 30_571 });
    expect(claudeCompactionOf(boundary({}, { trigger: "manual", preTokens: 150_005, postTokens: 4_327 }))).toMatchObject({ trigger: "manual", pre: 150_005, post: 4_327 });
  });
  it("a subagent's, one with no time or another record: none; an unknown trigger or sizes are left unknown, never guessed", () => {
    expect(claudeCompactionOf(boundary({ isSidechain: true }))).toBeNull();
    expect(claudeCompactionOf(boundary({ timestamp: undefined }))).toBeNull();
    expect(claudeCompactionOf({ ...boundary(), subtype: "turn_duration" })).toBeNull();
    expect(claudeCompactionOf(null)).toBeNull();
    expect(claudeCompactionOf(boundary({}, { trigger: "later", preTokens: -1, postTokens: "4k" }))).toMatchObject({ trigger: null, pre: null, post: null });
    expect(claudeCompactionOf(boundary({ compactMetadata: undefined }))).toMatchObject({ trigger: null, pre: null, post: null });
  });
});

describe("Codex: context_compacted, sized by the requests either side", () => {
  const AT = Date.parse("2026-07-28T09:26:33.302Z");
  const run = (lines: unknown[], c = new CodexCompactions()) => lines.flatMap((l) => c.observe(l));

  it("the real order: told when the next request is counted — 229,658 before, 30,327 after, no trigger", () => {
    const c = new CodexCompactions();
    expect(run([cx.meta(), cx.started("t1", 1785229200), ...autoCompaction(AT).slice(0, 4)], c)).toEqual([]);   // waits for the next count
    expect(c.observe(autoCompaction(AT)[4])).toEqual([{ at: AT, trigger: null, pre: 229_658, post: 30_327 }]);
    expect(c.observe(cx.count(41_000, iso(AT + 9_000)))).toEqual([]);                                        // told once
  });
  it("the leader on #5179: never a trigger — an early compaction before the turn's prompt, a /compact-like task of its own, mid-turn", () => {
    const c = new CodexCompactions(), started = 1785229200;
    const lines = [cx.started("t1", started), cx.done(iso(AT)), { timestamp: iso(AT + 5), type: "event_msg", payload: { type: "user_message", message: "go on" } }, cx.count(30_327, iso(AT + 3_000)),
      cx.complete("t1", iso(AT + 9_000)), cx.started("t2", started + 60), cx.count(31_000, iso(AT + 60_500)), cx.done(iso(AT + 62_000)), cx.complete("t2", iso(AT + 62_050))];
    expect(lines.flatMap((l) => c.observe(l))).toEqual([{ at: AT, trigger: null, pre: null, post: 30_327 }, { at: AT + 62_000, trigger: null, pre: 31_000, post: null }]);
  });
  it("a turn that ends first (a /compact's own task): told then, with no size after", () => {
    expect(run([cx.count(180_000, iso(AT - 9_000)), cx.done(iso(AT)), cx.complete("t", iso(AT + 50))])).toEqual([{ at: AT, trigger: null, pre: 180_000, post: null }]);
    expect(run([cx.done(iso(AT)), { timestamp: iso(AT + 50), type: "event_msg", payload: { type: "turn_aborted", turn_id: "t" } }])).toEqual([{ at: AT, trigger: null, pre: null, post: null }]);
  });
  it("two in a row: the first is told without an after size when the second begins", () => {
    expect(run([cx.count(250_000, iso(AT - 5_000)), cx.done(iso(AT)), cx.done(iso(AT + 1_000)), cx.count(20_000, iso(AT + 4_000))]))
      .toEqual([{ at: AT, trigger: null, pre: 250_000, post: null }, { at: AT + 1_000, trigger: null, pre: null, post: 20_000 }]);
  });
  it("a forked rollout: the copied history (re-stamped at the fork) is skipped until the fork's own first turn", () => {
    const fork = Date.parse("2026-12-08T07:11:10.027Z"), copiedAt = (n: number) => iso(fork + 1_000 + n);
    const lines = [
      cx.meta({ forked_from_id: "019fa7a4-0000-7000-8000-000000000001", timestamp: iso(fork) }),
      cx.meta(),                                                                // the original's header, copied
      cx.started("old", 1785224023, copiedAt(1)), cx.count(229_658, copiedAt(2)), cx.done(copiedAt(3)), cx.count(30_327, copiedAt(4)), cx.complete("old", copiedAt(5)),
      cx.started("new", Math.floor(fork / 1000) + 30, iso(fork + 30_000)), cx.count(200_000, iso(fork + 40_000)), cx.done(iso(fork + 50_000)), cx.count(25_000, iso(fork + 53_000)),
    ];
    expect(run(lines)).toEqual([{ at: fork + 50_000, trigger: null, pre: 200_000, post: 25_000 }]);
  });
  it("a copied session_meta further down never starts a fork's skipping; reset() forgets a waiting one", () => {
    expect(run([cx.meta(), cx.meta({ forked_from_id: "x", timestamp: iso(AT + 60_000) }), ...autoCompaction(AT)])).toHaveLength(1);
    const c = new CodexCompactions();
    run([cx.count(1_000, iso(AT - 1)), cx.done(iso(AT))], c); c.reset();
    expect(c.observe(cx.count(2_000, iso(AT + 1)))).toEqual([]);
  });
});

describe("what a row keeps, and its text in the fleet's language", () => {
  let locale: ReturnType<typeof getLocale>;
  beforeEach(() => { locale = getLocale(); });
  afterEach(() => setLocale(locale));
  it("sizes only as a pair; an unknown trigger is left out; anything else is no compaction", () => {
    expect(webCompactionOf({ trigger: "auto", pre: 380_000, post: 40_000 })).toEqual({ trigger: "auto", pre: 380_000, post: 40_000 });
    expect(webCompactionOf({ trigger: "auto", pre: 380_000, post: null })).toEqual({ trigger: "auto" });
    expect(webCompactionOf({ trigger: "sometimes", pre: 1.5, post: 2 })).toEqual({});
    expect(webCompactionOf([1])).toBeNull();
    expect(webCompactionOf("auto")).toBeNull();
    expect(compactionFromMessage({ at: "soon" })).toBeNull();
    expect(compactionFromMessage({ type: "compaction", at: 5, trigger: "auto", pre: 7, post: 0 })).toEqual({ at: 5, trigger: "auto", pre: 7, post: null });
  });
  it("token counts as people say them", () => {
    expect([tokensText(944_805), tokensText(30_571), tokensText(1_000_000), tokensText(1_540_000), tokensText(950)]).toEqual(["945k", "31k", "1M", "1.5M", "950"]);
  });
  it("EN and zh-TW: the leader's words, the row's time beside them", () => {
    setLocale("en");
    expect(compactionText({ trigger: "auto", pre: 380_000, post: 40_000 }, t)).toBe("🗜 Conversation compacted automatically · about 380k → 40k");
    expect(compactionText({ trigger: "manual", pre: 120_000, post: 18_000 }, t)).toBe("🗜 Conversation compacted (/compact) · about 120k → 18k");
    expect(compactionText({}, t)).toBe("🗜 Conversation compacted");
    setLocale("zh-TW");
    expect(compactionText({ trigger: "auto", pre: 380_000, post: 40_000 }, t)).toBe("🗜 對話已自動壓縮 · 約 380k → 40k");
    expect(compactionText({ trigger: "manual", pre: 120_000, post: 18_000 }, t)).toBe("🗜 對話已壓縮（/compact）· 約 120k → 18k");
    expect(compactionText({ pre: 230_000, post: 30_000 }, t)).toBe("🗜 對話已壓縮 · 約 230k → 30k");
  });
});

describe("the transcript monitor tells Claude's live compactions only", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "m4428c-tm-")); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  it("one already in the file is history (told when it happened); a new one is told once; a subagent's never", async () => {
    const monitor = new TranscriptMonitor(dir, createLogger("silent"));
    const path = join(dir, "s.jsonl");
    writeFileSync(path, JSON.stringify(boundary({ timestamp: "2000-01-01T00:00:00.000Z" })) + "\n");
    monitor.setTranscriptPath(path);
    const told: unknown[] = []; monitor.on("compaction", (c) => told.push(c));
    await monitor.pollIncrement();
    expect(told).toEqual([]);
    const now = Date.now();
    appendFileSync(path, JSON.stringify(boundary({ timestamp: iso(now), isSidechain: true })) + "\n");
    appendFileSync(path, JSON.stringify(boundary({ timestamp: iso(now) }, { trigger: "manual", preTokens: 150_005, postTokens: 4_327 })) + "\n");
    await monitor.pollIncrement(); await monitor.pollIncrement();
    expect(told).toEqual([{ at: now, trigger: "manual", pre: 150_005, post: 4_327 }]);
  });
});

describe("Codex: from a real rollout source through the daemon to the fleet", () => {
  const silent: any = new Proxy({}, { get: (_t, k) => (k === "child" ? () => silent : () => {}) });
  let dirs: string[] = [];
  afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
  const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };
  function daemon() {
    const dir = tmp("m4428c-d-");
    writeFileSync(join(dir, "window-id"), "@9");
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const d = new Daemon("codex-compact", {
      working_directory: "/tmp", backend: "codex", restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 },
      context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 }, hang_detector: { enabled: false, timeout_minutes: 10, idle_debounce_ms: 10 }, log_level: "silent",
    } as any, dir, false, new CodexBackend(dir) as any, undefined, { child: () => logger } as any) as any;
    const sent: any[] = [];
    d.broadcastFleetMessage = (m: Record<string, unknown>) => { if (m.type === "compaction") sent.push(m); };
    return { d, sent };
  }

  it("each with its sizes and no trigger; a monitor no longer the agent's tells nothing", async () => {
    resetSharedRolloutIndexesForTests(0);
    const work = tmp("m4428c-work-"), sessions = tmp("m4428c-sess-");
    const { d, sent } = daemon();
    const monitor = d.buildTranscriptMonitor(new CodexRolloutSource(work, sessions, Date.now() - 1000));
    d.transcriptMonitor = monitor;
    await monitor.initialize(); await monitor.pollIncrement();
    const day = join(sessions, "2026", "12", "12"); mkdirSync(day, { recursive: true });
    const file = join(day, "rollout-2026-12-12T00-00-00-new.jsonl"), add = (lines: unknown[]) => appendFileSync(file, lines.map((l) => JSON.stringify(l) + "\n").join(""));
    const at = Date.now();
    writeFileSync(file, "");
    add([{ ...cx.meta({ cwd: work }) }, cx.started("t1", Math.floor(at / 1000)), ...autoCompaction(at), cx.complete("t1", iso(at + 9_000))]);
    await monitor.pollIncrement();
    expect(sent).toEqual([{ type: "compaction", at, trigger: null, pre: 229_658, post: 30_327 }]);
    // A /compact's own task (no prompt, no request after it): still no trigger — Codex records none.
    const written = Date.now();
    add([cx.started("t2", Math.ceil(written / 1000)), cx.count(31_000, iso(written + 500)), cx.done(iso(written + 2_000)), cx.complete("t2", iso(written + 2_050))]);
    await monitor.pollIncrement();
    expect(sent[1]).toEqual({ type: "compaction", at: written + 2_000, trigger: null, pre: 31_000, post: null });
    add([cx.started("t3", Math.floor(written / 1000) + 5), ...autoCompaction(written + 60_000)]);
    await monitor.pollIncrement();
    expect(sent[2]).toMatchObject({ trigger: null, pre: 229_658, post: 30_327 });
    d.transcriptMonitor = null;
    add([cx.started("t4", Math.floor(written / 1000) + 9), ...autoCompaction(written + 120_000)]);
    await monitor.pollIncrement();
    expect(sent).toHaveLength(3);
  });

  it("Prism on #5179: one appended, then a checkpoint that moves past it before the next poll — still told", async () => {
    resetSharedRolloutIndexesForTests(0);
    const work = tmp("m4428c-work-"), sessions = tmp("m4428c-sess-");
    const day = join(sessions, "2026", "12", "12"); mkdirSync(day, { recursive: true });
    const file = join(day, "rollout-2026-12-12T00-00-00-cp.jsonl"), at = Date.now();
    writeFileSync(file, JSON.stringify(cx.meta({ cwd: work })) + "\n");
    const src = new CodexRolloutSource(work, sessions, Date.now() - 1000);
    await src.poll();
    appendFileSync(file, [cx.started("t", Math.floor(at / 1000)), ...autoCompaction(at)].map((l) => JSON.stringify(l) + "\n").join(""));
    expect(await src.checkpoint()).not.toBeNull();
    const records = (await src.poll()).records ?? [];
    expect(records.filter((r) => r[0] === "compaction").map((r) => r[1])).toEqual([{ at, trigger: null, pre: 229_658, post: 30_327 }]);
  });
});

describe("a Windows agent's pane transcript (the native runner's): the baseline is history, what follows is told", () => {
  function source(provider: "codex" | "claude-code") {
    let data = "";
    const reference = { version: 1, machineId: randomUUID(), hostBootId: randomUUID(), paneId: randomUUID(), launchId: randomUUID(), agentId: randomUUID(), provider,
      cursor: { sessionId: randomUUID(), offset: 0, fileId: null, anchor: PANE_TRANSCRIPT_EMPTY_ANCHOR } } as RuntimeTranscriptReference;
    const batch = (cursor: PaneTranscriptCursor) => ({ state: "ready" as const, cursor: { ...cursor, fileId: "a".repeat(64), offset: Buffer.byteLength(data), anchor: createHash("sha256").update(data.slice(-4096)).digest("hex") },
      data: Buffer.from(data.slice(cursor.offset)).toString("base64"), gap: false, complete: true });
    const port: RuntimeTranscriptPort = { isTranscriptObservationCurrent: () => true, readTranscript: vi.fn(async (cursor: PaneTranscriptCursor) => batch(cursor)) as never };
    const src = new RuntimeTranscriptSource(port, reference, false);
    const add = (lines: unknown[]) => { data += lines.map((l) => JSON.stringify(l) + "\n").join(""); };
    const told = async () => ((await src.poll()).records ?? []).filter((r) => r[0] === "compaction").map((r) => r[1]);
    return { src, add, told };
  }
  it("Codex", async () => {
    const { src, add, told } = source("codex"), at = Date.now();
    add([cx.meta(), cx.started("old", Math.floor(at / 1000) - 600), ...autoCompaction(at - 300_000)]);
    await src.initialize();
    expect(await told()).toEqual([]);
    add([cx.started("new", Math.floor(at / 1000)), ...autoCompaction(at)]);
    expect(await told()).toEqual([{ at, trigger: null, pre: 229_658, post: 30_327 }]);
  });
  it("Prism on #5179: a baseline that ends between a compaction and its size after never tells it on the next live batch", async () => {
    const { src, add, told } = source("codex"), at = Date.now();
    const old = autoCompaction(at - 300_000);
    add([cx.meta(), cx.started("old", Math.floor(at / 1000) - 600), ...old.slice(0, 4)]);   // up to context_compacted
    await src.initialize();
    add([old[4]!]);                                                                          // its count after, now live
    expect(await told()).toEqual([]);
    add([cx.started("new", Math.floor(at / 1000)), ...autoCompaction(at)]);
    expect(await told()).toEqual([expect.objectContaining({ at, pre: 229_658, post: 30_327 })]);
  });
  it("Claude", async () => {
    const { src, add, told } = source("claude-code"), at = Date.now();
    add([boundary({ timestamp: iso(at - 300_000) })]);
    await src.initialize();
    expect(await told()).toEqual([]);
    add([boundary({ timestamp: iso(at), isSidechain: true }), boundary({ timestamp: iso(at) })]);
    expect(await told()).toEqual([{ at, trigger: "auto", pre: 944_805, post: 30_571 }]);
  });
});

describe("the fleet: a status row in the agent's web chat", () => {
  const fm = (history = new WebChatHistory({ boot: "b1" }), record = false) => {
    const emitted: any[] = [];
    const checked: string[] = [];
    const self = { scheduleInstructionCheck: (name: string) => checked.push(name), compactionsTold: new Map<string, number>(), webChatHistory: history, remindSoulAfterCompact: () => {},   // M-4553: its own test
      emitSseEvent: (e: string, data: any) => { emitted.push([e, data]); if (record) history.record(data); } };
    const note = (name: string, msg: Record<string, unknown>) => (FleetManager.prototype as any).noteCompaction.call(self, name, msg);
    return { emitted, note, checked };
  };
  let locale: ReturnType<typeof getLocale>;
  beforeEach(() => { locale = getLocale(); setLocale("en"); });
  afterEach(() => setLocale(locale));
  it("at the compaction's own time, with its record; the same one (or an older one) again, or one from the future, is not told", () => {
    const { emitted, note, checked } = fm(), at = Date.now() - 5_000;
    note("w", { type: "compaction", at, trigger: "auto", pre: 380_000, post: 40_000 });
    expect(emitted).toEqual([["message", { instance: "w", sender: "AgEnD", role: "status", ts: iso(at), text: "🗜 Conversation compacted automatically · about 380k → 40k", compaction: { trigger: "auto", pre: 380_000, post: 40_000 } }]]);
    note("w", { type: "compaction", at, trigger: "auto", pre: 380_000, post: 40_000 });
    note("w", { type: "compaction", at: at - 1, trigger: null, pre: null, post: null });
    note("w", { type: "compaction", at: Date.now() + 120_000, trigger: null });
    note("w", { type: "compaction", at: "now" });
    expect(emitted).toHaveLength(1);
    note("other", { type: "compaction", at, trigger: null, pre: 230_000, post: null });
    expect(checked).toEqual(["w", "other"]);
    expect(emitted[1][1]).toMatchObject({ instance: "other", text: "🗜 Conversation compacted", compaction: {} });
  });
  it("Prism r2 on #5179: a boundary written, a later reply recorded, then the poll — the line stands before the reply, live and after a reload", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m4428c-order-"));
    try {
      let saved: any[] = [];
      const store = { schedule: (_i: string, rows: () => unknown[]) => { saved = rows() as any[]; } } as never;
      const history = new WebChatHistory({ boot: "b1", store });
      const { note, emitted } = fm(history, true);
      const monitor = new TranscriptMonitor(dir, createLogger("silent")), path = join(dir, "s.jsonl");
      writeFileSync(path, ""); monitor.setTranscriptPath(path); await monitor.pollIncrement();
      monitor.on("compaction", (c) => note("w", { type: "compaction", at: c.at, trigger: c.trigger, pre: c.pre, post: c.post }));
      history.record({ instance: "w", sender: "Alex", role: "user", text: "go on", ts: iso(Date.now() - 60_000) });
      const at = Date.now() - 3_000;
      appendFileSync(path, JSON.stringify(boundary({ timestamp: iso(at) })) + "\n");                       // the boundary, not yet read
      const reply = history.record({ instance: "w", sender: "w", role: "agent", text: "working on it", ts: iso(at + 2_000) });   // on screen first
      const late = history.record({ instance: "w", sender: "Alex", role: "user", text: "thanks", ts: iso(at + 2_500) });
      await monitor.pollIncrement();                                                                       // now it is read
      expect(emitted.at(-1)[1]).toMatchObject({ before: reply.id });
      const line = history.list("w").find((m: any) => m.compaction) as any;
      expect(history.list("w").map((m: any) => m.text.slice(0, 22))).toEqual(["go on", "🗜 Conversation compac", "working on it", "thanks"]);   // kept there
      expect(line).toMatchObject({ before: reply.id, compaction: { trigger: "auto" } });
      expect(line.id).toBeGreaterThan(late.id);                                         // its own id is the newest: cursors unchanged
      const order = (rows: any[]) => (globalThis as any).AgendChatRender.mergeMessages([], rows, 500).map((m: any) => m.text.slice(0, 22));
      const want = ["go on", "🗜 Conversation compac", "working on it", "thanks"];
      expect(order(history.list("w"))).toEqual(want);                                    // the page's order (history load)
      const shown = history.list("w").filter((m: any) => !m.compaction);                                      // go on, the reply, thanks: on screen
      expect((globalThis as any).AgendChatRender.mergeMessages(shown, [line], 500).map((m: any) => m.text.slice(0, 22))).toEqual(want);   // live
      const again = new WebChatHistory({ boot: "b2" });                                  // the next fleet start
      again.restore("w", saved);
      expect(order(again.list("w"))).toEqual(want);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it("the first of this boot's newest rows recorded after it; none when the newest is not later; never past an earlier boot's", () => {
    const at = Date.parse("2026-12-12T06:00:00Z");
    const old = new WebChatHistory({ boot: "b1" });
    old.record({ instance: "w", sender: "w", role: "agent", text: "from before the restart", ts: iso(at + 9_000) });
    const h = new WebChatHistory({ boot: "b2" }); h.restore("w", (old as any).byInstance.get("w").messages.map((m: any) => (old as any).stored(m)));
    expect(h.firstRecordedAfter("w", at)).toBeNull();                                 // only an earlier boot's row is later
    const a = h.record({ instance: "w", sender: "w", role: "agent", text: "a", ts: iso(at + 1_000) });
    h.record({ instance: "w", sender: "w", role: "agent", text: "b", ts: iso(at + 2_000) });
    expect(h.firstRecordedAfter("w", at)).toBe(a.id);
    expect(h.firstRecordedAfter("w", at + 2_000)).toBeNull();
    expect(h.firstRecordedAfter("nobody", at)).toBeNull();
  });
  it("Prism r3 on #5179: two lines told late, after one reply that followed both — both stand before the reply, in their own order", () => {
    const history = new WebChatHistory({ boot: "b1" });
    const { note } = fm(history, true), T = Date.now() - 60_000;
    history.record({ instance: "w", sender: "Alex", role: "user", text: "go on", ts: iso(T) });
    const reply = history.record({ instance: "w", sender: "w", role: "agent", text: "done", ts: iso(T + 20_000) });
    note("w", { type: "compaction", at: T + 10_000, trigger: "auto", pre: 400_000, post: 40_000 });
    note("w", { type: "compaction", at: T + 15_000, trigger: "auto", pre: 300_000, post: 30_000 });
    expect(history.list("w").filter((m: any) => m.compaction).map((m: any) => m.before)).toEqual([reply.id, reply.id]);
    expect(history.list("w").map((m: any) => m.compaction ? `line ${m.compaction.pre}` : m.text)).toEqual(["go on", "line 400000", "line 300000", "done"]);   // kept in that order
    expect((globalThis as any).AgendChatRender.mergeMessages([], history.list("w"), 500).map((m: any) => m.compaction ? `line ${m.compaction.pre}` : m.text))
      .toEqual(["go on", "line 400000", "line 300000", "done"]);
  });
  it("Prism r5 on #5179: a reply waiting at its reserved place (its files being copied) — a compaction before its time stands before it, live and paged", () => {
    const history = new WebChatHistory({ boot: "b1" });
    const { note, emitted } = fm(history, true), T = Date.now() - 60_000;
    history.record({ instance: "w", sender: "Alex", role: "user", text: "go on", ts: iso(T) });
    history.reserve("x", T + 15_000);                                                   // another chat's (an earlier place): never this line's
    const place = history.reserve("w", T + 20_000);                                     // the reply, said at T20; files copying
    const meanwhile = history.record({ instance: "w", sender: "Alex", role: "user", text: "and?", ts: iso(T + 25_000) });
    note("w", { type: "compaction", at: T + 10_000, trigger: "auto", pre: 400_000, post: 40_000 });     // told while it waits
    expect(emitted.at(-1)[1]).toMatchObject({ before: place });
    note("w", { type: "compaction", at: T + 30_000, trigger: "auto", pre: 300_000, post: 30_000 });     // after both: at the end
    expect(emitted.at(-1)[1].before).toBeUndefined();
    history.record({ instance: "w", sender: "w", role: "agent", text: "reply", ts: iso(T + 20_000), reserved: place });   // the copy done
    const label = (m: any) => m.compaction ? `line ${m.compaction.pre}` : m.text;
    const want = ["go on", "line 400000", "reply", "and?", "line 300000"];
    expect(history.list("w").map(label)).toEqual(want);                                 // kept: window, archive, pages
    const R = (globalThis as any).AgendChatRender;
    expect(R.mergeMessages([], history.list("w"), 500).map(label)).toEqual(want);        // a load
    const live = history.list("w").filter((m: any) => m.text !== "reply");               // the page before the reply came
    expect(R.mergeMessages(live, [history.list("w").find((m: any) => m.text === "reply")], 500).map(label)).toEqual(want);
    expect(history.older("w", `b1-${meanwhile.id}`, 10)!.messages.map(label)).toEqual(want.slice(0, 3));   // a page before "and?"
  });
  it("Prism r6 on #5179: two replies waiting at once — the server's order is the page's, before, between and after they land", () => {
    const history = new WebChatHistory({ boot: "b1" });
    const { note } = fm(history, true), T = Date.now() - 120_000;
    history.record({ instance: "w", sender: "Alex", role: "user", text: "go on", ts: iso(T) });
    const first = history.reserve("w", T + 20_000), second = history.reserve("w", T + 40_000);   // both copying files
    note("w", { type: "compaction", at: T + 10_000, trigger: "auto", pre: 100_000, post: 10_000 });
    note("w", { type: "compaction", at: T + 30_000, trigger: "auto", pre: 300_000, post: 30_000 });
    const label = (m: any) => m.compaction ? `line ${m.compaction.pre / 1000}k` : m.text;
    const R = (globalThis as any).AgendChatRender;
    const agree = () => {
      const server = history.list("w").map(label);
      expect(R.mergeMessages([], history.list("w"), 500).map(label)).toEqual(server);    // a load sorts as the server keeps
      return server;
    };
    expect(agree()).toEqual(["go on", "line 100k", "line 300k"]);
    history.record({ instance: "w", sender: "w", role: "agent", text: "reply 20", ts: iso(T + 20_000), reserved: first });
    expect(agree()).toEqual(["go on", "line 100k", "reply 20", "line 300k"]);
    history.record({ instance: "w", sender: "w", role: "agent", text: "reply 40", ts: iso(T + 40_000), reserved: second });
    const want = ["go on", "line 100k", "reply 20", "line 300k", "reply 40"];
    expect(agree()).toEqual(want);
    const rows = history.list("w");
    for (let k = 1; k < rows.length; k++) {                                              // every page edge agrees too
      expect([...history.older("w", `b1-${rows[k]!.id}`, 10)!.messages, rows[k], ...history.newer("w", `b1-${rows[k]!.id}`, 10)!.messages].map(label)).toEqual(want);
    }
  });
  it("Prism r5, the smallest case: the waiting reply is the newest row there will be — the line still stands before it", () => {
    const history = new WebChatHistory({ boot: "b1" });
    const { note } = fm(history, true), T = Date.now() - 60_000;
    history.record({ instance: "w", sender: "Alex", role: "user", text: "go on", ts: iso(T) });
    const place = history.reserve("w", T + 20_000);
    note("w", { type: "compaction", at: T + 10_000, trigger: "auto", pre: 400_000, post: 40_000 });
    history.record({ instance: "w", sender: "w", role: "agent", text: "reply", ts: iso(T + 20_000), reserved: place });
    const label = (m: any) => m.compaction ? "line" : m.text;
    expect(history.list("w").map(label)).toEqual(["go on", "line", "reply"]);
    expect((globalThis as any).AgendChatRender.mergeMessages([], history.list("w"), 500).map(label)).toEqual(["go on", "line", "reply"]);
  });
  it("the fleet reserves a reply's place for its chat, at the time it was said", () => {
    expect(readFileSync(new URL("../src/fleet-manager.ts", import.meta.url), "utf8")).toContain("const reserved = this.webChatHistory.reserve(instanceName, Date.parse(ts));");
  });
  it("a line naming a row the window does not hold (another chat's, or one gone) is kept at the end, with no `before`", () => {
    const history = new WebChatHistory({ boot: "b1" }), ts = iso(Date.now());
    const other = history.record({ instance: "x", sender: "x", role: "agent", text: "elsewhere", ts });
    history.record({ instance: "w", sender: "w", role: "agent", text: "here", ts });
    const line = history.record({ instance: "w", sender: "AgEnD", role: "status", text: "c", ts, compaction: {}, before: other.id });
    expect(line.before).toBeUndefined();
    expect(history.list("w").map((m: any) => m.text)).toEqual(["here", "c"]);
    const theirs = history.reserve("x", Date.now() + 5_000);                           // a place held for another chat's reply
    const line2 = history.record({ instance: "w", sender: "AgEnD", role: "status", text: "c2", ts, compaction: {}, before: theirs });
    expect(line2.before).toBeUndefined();
    expect(history.list("w").map((m: any) => m.text)).toEqual(["here", "c", "c2"]);
  });
  it("only the instance's current daemon is heard", () => {
    const src = readFileSync(new URL("../src/fleet-manager.ts", import.meta.url), "utf8");
    expect(src).toMatch(/msg\.type === "compaction"\) \{\n.*\n\s+if \(this\.instanceIpcClients\.get\(name\) === ipc\) this\.noteCompaction\(name, msg\);/);
  });
});

describe("the chat history keeps it: recorded, saved, read back after a restart and from the archive", () => {
  const ts = (n: number) => iso(Date.parse("2026-12-12T06:00:00Z") + n * 1000);
  it("on a status line only; validated again when read back", () => {
    let saved: any[] = [];
    const store = { schedule: (_i: string, rows: () => unknown[]) => { saved = rows() as any[]; } } as never;
    const h = new WebChatHistory({ boot: "b1", store });
    const line = h.record({ instance: "w", sender: "AgEnD", role: "status", text: "🗜 Conversation compacted automatically · about 380k → 40k", ts: ts(1), compaction: { trigger: "auto", pre: 380_000, post: 40_000 } });
    const user = h.record({ instance: "w", sender: "Alex", role: "user", text: "hi", ts: ts(2), compaction: { trigger: "auto" } });
    const odd = h.record({ instance: "w", sender: "AgEnD", role: "status", text: "x", ts: ts(3), compaction: { trigger: "now", pre: 5 } });
    expect([line.compaction, user.compaction, odd.compaction]).toEqual([{ trigger: "auto", pre: 380_000, post: 40_000 }, undefined, {}]);
    expect(saved.map((r) => r.compaction)).toEqual([{ trigger: "auto", pre: 380_000, post: 40_000 }, undefined, {}]);
    saved[2].compaction = { trigger: "auto", pre: 7, post: "9" };                    // a row changed on disk
    const again = new WebChatHistory({ boot: "b2" });
    again.restore("w", saved);
    expect(again.list("w").map((m: any) => m.compaction)).toEqual([{ trigger: "auto", pre: 380_000, post: 40_000 }, undefined, { trigger: "auto" }]);
    const fromArchive = (line: Record<string, unknown>) => (again as any).fromArchive({ key: "b1-9", sender: "AgEnD", text: "x", ts: ts(9), ...line }, "w");
    expect(fromArchive({ role: "status", compaction: { trigger: "manual", pre: 120_000, post: 18_000 } }).compaction).toEqual({ trigger: "manual", pre: 120_000, post: 18_000 });
    expect(fromArchive({ role: "status", compaction: "auto" }).compaction).toBeUndefined();
    expect(fromArchive({ role: "agent", compaction: { trigger: "auto" } }).compaction).toBeUndefined();
  });
});

describe("Prism r3 on #5179: scrolling back past a late line at the page's edge", () => {
  const mounted: ReturnType<typeof page>[] = [];
  afterEach(() => { for (const p of mounted.splice(0)) p.restore(); });
  it("the store's cursors are the boot's lowest and highest ids, not the first or last row shown: every older row is reached", async () => {
    mounted.push(page({ url: "http://127.0.0.1:19280/ui/chat/w", storage: { agend_lang: "en" } }));
    const T0 = Date.UTC(2026, 11, 12, 6, 0, 0);
    const history = new WebChatHistory({ boot: "b0" });
    for (let n = 1; n <= 300; n++) history.record({ instance: "w", sender: "w", role: "agent", text: `m${n}`, ts: new Date(T0 + n * 1000).toISOString() });
    const at = T0 + 101_500, before = history.firstRecordedAfter("w", at)!;
    history.record({ instance: "w", sender: "AgEnD", role: "status", text: "line", ts: new Date(at).toISOString(), compaction: { trigger: "auto" }, before });
    const reads: string[] = [];
    const fetch = async (path: string) => {
      reads.push(path);
      const u = new URL(path, "http://x"), q = u.searchParams, limit = Number(q.get("limit"));
      const body = u.pathname === "/ui/history" ? { messages: history.list("w", limit) }
        : u.pathname === "/ui/history/older" ? history.older("w", q.get("before")!, limit)
        : u.pathname === "/ui/history/newer" ? history.newer("w", q.get("after")!, limit) : null;
      return { ok: true, status: 200, json: async () => body ?? { error: "not_found" } };
    };
    const { createChatStore } = await import("/ui/js/chat-store.js") as any;
    const st = createChatStore({ fetch, t: (k: string) => k, toast: () => {}, announce: () => {}, now: () => 1, setTimeout, confirm: async () => true });
    await st.openHistory("w"); await settle(2);
    const shown = () => (st.state.msgs.w || []).map((m: any) => m.text);
    expect(shown()[0]).toBe("line");                                                   // the late line is the page's first row
    for (let i = 0; i < 4 && st.pagingState("w").olderMore !== false; i++) await st.loadOlder("w");
    expect(shown().slice(0, 3)).toEqual(["m1", "m2", "m3"]);
    expect(shown().indexOf("line")).toBe(shown().indexOf("m102") - 1);
    expect(reads.filter((r) => r.includes("/older")).map((r) => /before=([^&]+)/.exec(r)![1])).toEqual(["b0-301", "b0-2"]);   // the line's place: kept before 102
  });
  it("Prism r4 on #5179: open, page older until the newest end is unloaded, then newer back to the live end — nothing skipped", async () => {
    mounted.push(page({ url: "http://127.0.0.1:19280/ui/chat/w", storage: { agend_lang: "en" } }));
    const T0 = Date.UTC(2026, 11, 12, 6, 0, 0);
    const history = new WebChatHistory({ boot: "b0", perInstance: 5000, perInstanceChars: 10_000_000 });
    for (let n = 1; n <= 1100; n++) history.record({ instance: "w", sender: "w", role: "agent", text: `m${n}`, ts: new Date(T0 + n * 1000).toISOString() });
    const at = T0 + 901_500, before = history.firstRecordedAfter("w", at)!;
    history.record({ instance: "w", sender: "AgEnD", role: "status", text: "line", ts: new Date(at).toISOString(), compaction: { trigger: "auto" }, before });
    const fetch = async (path: string) => {
      const u = new URL(path, "http://x"), q = u.searchParams, limit = Number(q.get("limit"));
      const body = u.pathname === "/ui/history" ? { messages: history.list("w", limit) }
        : u.pathname === "/ui/history/older" ? history.older("w", q.get("before")!, limit)
        : u.pathname === "/ui/history/newer" ? history.newer("w", q.get("after")!, limit) : null;
      return { ok: true, status: 200, json: async () => body ?? { error: "not_found" } };
    };
    const { createChatStore } = await import("/ui/js/chat-store.js") as any;
    const st = createChatStore({ fetch, t: (k: string) => k, toast: () => {}, announce: () => {}, now: () => 1, setTimeout, confirm: async () => true });
    await st.openHistory("w"); await settle(2);
    const shown = () => (st.state.msgs.w || []).map((m: any) => m.text);
    for (let i = 0; i < 20 && !st.pagingState("w").detached; i++) await st.loadOlder("w");
    expect(st.pagingState("w").detached).toBe(true);                                  // the newest end unloaded
    expect(shown().includes("line")).toBe(true);
    expect(shown().at(-1)).not.toBe("m1100");
    for (let i = 0; i < 20 && st.pagingState("w").detached; i++) await st.loadNewer("w");
    expect(st.pagingState("w").detached).toBe(false);                                 // back at the live end
    const rows = shown(), first = Number(rows.find((x: string) => x !== "line")!.slice(1));
    const want = Array.from({ length: 1100 - first + 1 }, (_, k) => `m${first + k}`);
    want.splice(want.indexOf("m902"), 0, "line");
    expect(rows).toEqual(want);                                                        // every row from the first held to m1100, the line before m902
  });
});

describe("a compaction line's `before`: kept with the row, validated wherever it is read back", () => {
  it("only on a compaction line, only an earlier id; saved, restored and read from the archive", () => {
    let saved: any[] = [];
    const store = { schedule: (_i: string, rows: () => unknown[]) => { saved = rows() as any[]; } } as never;
    const h = new WebChatHistory({ boot: "b1", store }), ts = iso(Date.now());
    const reply = h.record({ instance: "w", sender: "w", role: "agent", text: "r", ts });
    const line = h.record({ instance: "w", sender: "AgEnD", role: "status", text: "c", ts, compaction: { trigger: "auto" }, before: reply.id });
    const plain = h.record({ instance: "w", sender: "AgEnD", role: "status", text: "s", ts, before: reply.id });
    const self = h.record({ instance: "w", sender: "AgEnD", role: "status", text: "c2", ts, compaction: {}, before: 99 });
    expect([line.before, plain.before, self.before]).toEqual([reply.id, undefined, undefined]);
    expect(saved.map((r) => r.text)).toEqual(["c", "r", "s", "c2"]);                  // the line kept before the reply
    expect(saved.map((r) => r.before)).toEqual([reply.id, undefined, undefined, undefined]);
    saved[3].before = saved[3].id;                                                      // changed on disk: not an earlier id
    const again = new WebChatHistory({ boot: "b2" }); again.restore("w", saved);
    expect(again.list("w").map((m: any) => m.before)).toEqual([reply.id, undefined, undefined, undefined]);
    const fromArchive = (l: Record<string, unknown>) => (again as any).fromArchive({ key: "b1-9", sender: "AgEnD", text: "x", ts, role: "status", ...l }, "w");
    expect(fromArchive({ compaction: { trigger: "auto" }, before: 4 }).before).toBe(4);
    expect(fromArchive({ compaction: { trigger: "auto" }, before: 9 }).before).toBeUndefined();
    expect(fromArchive({ before: 4 }).before).toBeUndefined();
  });
});

describe("the chat draws it: one centred line, its time inside, in the page's language", () => {
  const mounted: ReturnType<typeof page>[] = [];
  afterEach(() => { for (const p of mounted.splice(0)) p.restore(); });
  let i18n: any, divider: any;
  beforeAll(async () => {
    // @ts-expect-error — a JS module of the app, with no types
    await import("../src/ui/chat-render.js");
  });
  async function draw(lang: string, rows: any[], withLine = true) {
    const p = page({ url: "http://127.0.0.1:19280/ui", storage: {} }); mounted.push(p);
    i18n = await import("/assets/app-i18n.js"); i18n.setLang(lang, { store: false });
    await import("/ui/js/chat-strings.js");
    divider = await import("/assets/compaction-divider.js");
    const chatThread = await import("/assets/chat-thread.js");
    const list = p.document.createElement("div"), sc = p.document.createElement("div"); sc.append(list); p.document.body.append(sc);
    const tr = (k: string, ...a: unknown[]) => i18n.t(k, ...a);
    const th = chatThread.createThread(list, p.document.createElement("div"), { t: tr, tf: tr, isUser: (x: any) => x.role === "user", onJump() {}, onEmpty() {}, ...(withLine ? { compactionLine: divider.compactionLine } : {}) });
    th.attach(sc); th.render(rows);
    return list as any;
  }
  const row = (id: number, compaction: unknown, text = "🗜 Conversation compacted automatically · about 380k → 40k") =>
    ({ boot: "b", id, instance: "w", role: "status", sender: "AgEnD", ts: "2026-12-12T06:02:00Z", text, compaction });
  const words = (el: any) => String(el.querySelector(".cl-text").textContent).replace(/\s+/g, " ").trim();

  it("EN: automatic, /compact and neither; sizes only when both are known", async () => {
    const list = await draw("en", [row(1, { trigger: "auto", pre: 380_000, post: 40_000 }), row(2, { trigger: "manual", pre: 120_000, post: 18_000 }), row(3, {}), row(4, { trigger: "auto" })]);
    const lines = [...list.querySelectorAll(".msg.compact-line")];
    expect(lines).toHaveLength(4);
    const time = lines[0].querySelector(".meta .time[data-ts]");
    expect(time.dataset.ts).toBe("2026-12-12T06:02:00Z");
    expect(time.textContent).toMatch(/\d{1,2}:\d{2}|\//);                                  // the chat's own time label
    const label = time.textContent;
    expect(lines.map(words)).toEqual([
      `🗜 Conversation compacted automatically · ${label} · about 380k → 40k`,
      `🗜 Conversation compacted (/compact) · ${label} · about 120k → 18k`,
      `🗜 Conversation compacted · ${label}`,
      `🗜 Conversation compacted automatically · ${label}`,
    ]);
    expect(lines[0].querySelector(".cl-icon").getAttribute("aria-hidden")).toBe("true");
    expect(lines[0].hasAttribute("data-key")).toBe(false);                               // no menu, no reply: not a message
    expect(list.querySelector(".msg.status-line")).toBeNull();
  });
  it("zh-TW: the leader's words", async () => {
    const list = await draw("zh-TW", [row(1, { trigger: "auto", pre: 380_000, post: 40_000 }), row(2, { trigger: "manual", pre: 120_000, post: 18_000 }), row(3, {})]);
    const lines = [...list.querySelectorAll(".msg.compact-line")];
    const label = lines[0].querySelector(".meta .time").textContent;
    expect(lines.map(words)).toEqual([`🗜 對話已自動壓縮 · ${label} · 約 380k → 40k`, `🗜 對話已壓縮（/compact）· ${label} · 約 120k → 18k`, `🗜 對話已壓縮 · ${label}`]);
  });
  it("any other status line is drawn as before; a page without the words (the Hub's) draws the row's own text", async () => {
    const list = await draw("en", [{ ...row(1, undefined), text: "Leader → w: on it" }]);
    expect(list.querySelector(".msg.status-line .st-text").textContent).toContain("Leader → w: on it");
    const plain = await draw("en", [row(2, { trigger: "auto", pre: 380_000, post: 40_000 })], false);
    expect(plain.querySelector(".msg.compact-line")).toBeNull();
    expect(plain.querySelector(".msg.status-line .st-text").textContent).toContain("Conversation compacted automatically · about 380k → 40k");
  });
  it("the Fleet chat passes the words; the page may load the module (the shared assets list)", () => {
    expect(readFileSync(new URL("../src/ui/panel-chat.js", import.meta.url), "utf8")).toMatch(/isUser: \(x\) => store\.isUser\(x, name\), compactionLine,/);
    expect(readFileSync(new URL("../src/auth-api.ts", import.meta.url), "utf8")).toContain('"compaction-divider.js",');
  });
});
