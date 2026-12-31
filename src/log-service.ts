/**
 * #1218 phase 1: the Log tab's server side — on demand only (the user's decision on load, 2026-10-13). Off by default
 * (`web.log_tab`); off, it answers `{ enabled: false }` and does no work at all. On:
 *
 * - **Nothing runs in the background.** No collector, no step log on disk: each GET /ui/steps reads a bounded range of
 *   the instance's own transcript (async, ≤ 8 MiB back or ≤ 4 MiB forward) and parses it with the backend's parser
 *   (log-steps.ts). Step ids depend on the bytes, not on the range, so the page merges ranges.
 * - **Live only under a watch.** A request with `watch` holds a lease (WATCH_LEASE_MS, renewed by every request); while
 *   one is held the fleet looks at the transcript's size every WATCH_POLL_MS and, when it moved, broadcasts a tiny
 *   `steps_tick { instance }` — the page then fetches `after=` its cursor. No lease: no timer, no read.
 * - **Fleet events** (crash, restart, hang, a prompt waiting, a pause) come from the existing event log, by id.
 *
 * Nothing here runs in the daemon, and nothing reads a CLI's file on a tool call.
 */
import { homedir } from "node:os";
import { ClaudeStepParser, CodexStepParser, bounded, chatStep, readTailRecords, type LogStep } from "./log-steps.js";
import type { ToolProgressLevel } from "./tool-progress.js";
import { AntigravityStepParser, GrokStepParser, readGrokPhase, type GrokPhase } from "./log-steps-agy-grok.js";
import { grokEventsPath, type LogFormat } from "./log-transcript-paths.js";
export type { LogFormat };
import { SCREEN_MAX_BYTES } from "./dialog-screen-text.js";
import { LOOKS_PER_POLL, isClaudeAssistantHead, readNewLines, readWholeLine, statTranscript, type LongLine } from "./transcript-jsonl.js";

/**
 * AGEND-197: whether thinking is switched on — `web.log_thinking` is exactly `true` (OFF by default: unset, false and junk
 * are all off). The one test every use shares: the service's thinking steps, and AgEnD's asking Claude Code for thinking
 * summaries at launch (which writes `showThinkingSummaries` into Claude's settings — never while this is off).
 */
export const thinkingOn = (web: { log_thinking?: unknown } | null | undefined): boolean => web?.log_thinking === true;

export const LOG_STEPS_LIMIT = 200;
export const LOG_OLDER_LIMIT = 100;
export const LOG_RESPONSE_MAX_BYTES = 512 * 1024;
export const WATCH_LEASE_MS = 45_000;
export const WATCH_POLL_MS = 2_000;
export const LOG_EVENTS_LIMIT = 50;
/** How far back a Codex poll reads to learn the turn and the call in flight (#3787): the last records before its cursor. */
export const PRIME_BYTES = 256 * 1024;
export const PRIME_RECORDS = 300;

/** Where an instance's steps come from, as the fleet resolves it (only when the Log asks). */
export interface LogSource {
  backend: string;
  /** The transcript to read, or null: none known now. */
  path: string | null;
  /** The parser for it: claude / codex / antigravity / grok (kiro: its own reader, later in phase 1); null: this backend has none. */
  format: LogFormat | null;
  /** Why there is nothing to read: "not_running" (its transcript is found while it runs), "no_transcript", "unsupported". */
  reason?: string;
  /** Set for an instance that produces its steps live (no file): they are served from here, `path` and `format` unused. */
  live?: LiveSteps;
}

/**
 * Steps an instance produces itself, live, instead of a transcript file (an `acp` instance, #3731). The cursor is a
 * revision counter; `key` names this run's timeline, so a page holding a cursor of another run starts again.
 */
export interface LiveSteps {
  readonly key: string;
  snapshot(after: number | undefined, opts: { thoughts: boolean; limit?: number }): { steps: LogStep[]; rev: number; older: boolean };
  /** Told when a step is added or changed; returns the way to stop being told. */
  subscribe(listener: () => void): () => void;
}

export interface LogEventRow { id: number; event_type: string; payload: unknown; created_at: string }

export interface LogServiceDeps {
  enabled(): boolean;
  /** AGEND-181: `web.log_thinking` (default OFF, AGEND-197): only `true` lets a request have thinking, whatever the route says. */
  thinking?(): boolean;
  /**
   * AGEND-197: an instance's own `tool_progress` (its setting, else the fleet default, else off) — what the chat's activity
   * block is gated by, instead of `web.log_tab`. Not given: the chat's block is never offered.
   */
  toolProgress?(name: string): ToolProgressLevel;
  /** AGEND-181: an instance's working directory — the page shows paths under it relative (display only). */
  cwd?(name: string): string | undefined;
  /** An instance the Log may show (a fleet instance or a ClassicBot room). */
  known(name: string): boolean;
  source(name: string): LogSource;
  /** The instance's newest event-log rows (newest first), at most `limit`. */
  events(name: string, limit: number): LogEventRow[];
  /** Broadcast to the web stream. */
  emit(event: string, data: unknown): void;
  now?(): number;
  setInterval?(fn: () => void, ms: number): unknown;
  clearInterval?(handle: unknown): void;
}

export interface LogQuery {
  /**
   * AGEND-197: this is the chat's activity block asking (not the Log tab), and this viewer may have it. Set by the route
   * only for an admin session on the local dashboard. It is gated by the instance's `tool_progress` — not `web.log_tab` —
   * and the steps are cut to that level (chatStep): `off` answers no steps and reads nothing.
   */
  chat?: boolean;
  after?: number; before?: number; key?: string; skip?: boolean; limit?: number; watch?: boolean; ev?: number;
  /**
   * AGEND-181: the thinking steps are wanted AND this viewer may have them. Set by the route only for an admin session
   * on the local dashboard, and only with `web.log_thinking` on (off by default); absent: the parser does not make them,
   * so they are never in an answer for anyone else (filtered here on the server, not hidden by the page).
   */
  thinking?: boolean;
  /**
   * The reader is an admin of this fleet (not a guest, not the public link): the only reader a permission request's answer
   * buttons are for (#3731, `cli_adapter: acp`). Set by the route from the session, never read from the query string.
   */
  admin?: boolean }

/** A fleet event as the page shows it: its type (the page words it) and its details, masked. */
export interface LogEvent { id: number; ts: number; type: string; detail?: string;
  /** M-2269: the dialog or prompt as it was on screen (dialog_parked, interactive_prompt), masked; shown folded. */
  screen?: string }

/** The event types a Log shows: what changed for the instance itself, not bookkeeping (tips, cost snapshots). */
export const LOG_EVENT_TYPES: ReadonlySet<string> = new Set([
  "working_state", "kiro_reconcile",
  "crash_respawn", "crash_loop", "hang_detected", "hang_action", "instance_paused", "instance_resumed",
  "interactive_prompt", "interactive_prompt_assist", "dialog_parked", "model_failover", "model_recovered",
  "mcp_died", "mcp_recovered", "mcp_auto_restart", "message_failed", "messages_cancelled", "pty_error", "pty_recovered",
  "backend_unreachable", "startup_backend_unreachable", "backend_launch_warning", "clear_action", "normal_exit_action",
  "reply_drop_detected", "reply_drop_recovered", "reply_drop_unrecovered", "supervision_ended", "tmux_server_crash",
  "malformed_tool_call", "health_check_error", "context_lost", "resume_held", "remote_card", "remote_card_answer",
  // M-4238: AgEnD answered Claude's account question after its own profile switch (copied to the new account).
  "claude_account_copied",
  // M-4350 PR 2: a sub-topic's lifecycle (sub-topic-controller.ts).
  "sub_topic_started", "sub_topic_closed", "sub_topic_archived", "sub_topic_reopened", "sub_topic_deleted",
  // M-4417 (Prism #5144): AgEnD answered it (copy and continue), but the screen never proved a new copy.
  "claude_account_copy_unconfirmed",
]);

export type LogAnswer =
  | { enabled: false }
  | {
    enabled: true; instance: string; backend: string; supported: boolean; reason?: string;
    /** AGEND-181: whether this answer may hold `thinking` steps (the request asked and was allowed). */
    thinking: boolean;
    /** AGEND-197: for the chat's block, the level its steps were cut to (`off`: none were read). Absent: the Log's answer. */
    level?: ToolProgressLevel;
    /** AGEND-181: where paths are shortened from — the instance's working directory and the server's home (display only).
     *  Present only for the chat's block and a thinking answer (an admin session on the local dashboard): they name the OS user. */
    cwd?: string; home?: string;
    /**
     * for the chat's block of a grok instance, where grok is in its turn now (from its `events.jsonl`: reasoning,
     * running a tool…), so the live line can say it. Only the chat's answer (an admin session), only while a turn is open and only
     * a value of the closed set — nothing else of that file. Absent: not grok, no such file, no turn open, or a phase not known.
     */
    phase?: GrokPhase;
    /** The transcript's identity (device-inode): a cursor of another one is reset. */
    key?: string;
    steps: LogStep[]; events: LogEvent[];
    /** Offset to ask `before=` for older steps; null: nothing older. */
    before: number | null;
    /** Offset to ask `after=` for newer steps (with `skip` when it is inside a long record). */
    after: number | null; skip?: boolean;
    /** More is already waiting after `after`. */
    more?: boolean;
    /** The page's cursor was for another transcript (a new session) or past its end: start again from this answer. */
    reset?: boolean;
    /** Incremental live step delta exceeded LOG_RESPONSE_MAX_BYTES: steps are a bounded reset snapshot, not a new conversation. */
    overflow?: boolean;
    /** The newest event id this answer saw (for `ev=`). */
    ev: number;
  };

/** LogService.readBack's answer: the steps before `end`, or why there are none (`reason`, no `steps`). */
export type ReadBack =
  | { backend: string; format: LogFormat | null; reason: string; key?: undefined; steps?: undefined }
  | { backend: string; format: LogFormat; key: string; steps: LogStep[]; before: number | null; end: number; reset?: boolean; reason?: undefined };

const parserFor = (format: LogFormat, thinking = false) => {
  switch (format) {
    case "claude": return new ClaudeStepParser({ thinking });
    case "codex": return new CodexStepParser({ thinking });
    case "antigravity": return new AntigravityStepParser({ thinking });
    case "grok": return new GrokStepParser({ thinking });
  }
};
/**
 * The long records worth reading whole for a Log (a reply, a turn record); every other long one by its head. agy's
 * transcript.jsonl clips its own fields (no line passes 20 KB in the sample) and grok's long lines are file reads: neither
 * has a record worth reading whole.
 */
const wholeFor = (format: LogFormat) => (head: string) => (format === "claude"
  ? isClaudeAssistantHead(head)
  : format === "codex"
    ? head.includes('"type":"event_msg"') || (head.includes('"type":"response_item"') && /"payload":\{"type":"message"/.test(head))
    : false);

const dbTime = (s: string): number => { const t = Date.parse(s.replace(" ", "T") + "Z"); return Number.isFinite(t) ? t : 0; };

export class LogService {
  /** `chat` / `log`: who holds the watch (the chat's block: gated by tool_progress; the Log tab: by log_tab) — either keeps it. */
  private readonly watches = new Map<string, { until: number; path: string; size: number; ino: number; timer: unknown; chat: boolean; log: boolean; phasePath: string | null; phase: GrokPhase | null }>();
  constructor(private readonly deps: LogServiceDeps) {}

  private now(): number { return this.deps.now ? this.deps.now() : performance.now(); }

  /** GET /ui/steps — null: no such instance. */
  async steps(name: string, q: LogQuery): Promise<LogAnswer | null> {
    const chat = q.chat === true;
    // The Log tab is `web.log_tab`'s. The chat's block is the instance's own `tool_progress`'s (AGEND-197): with log_tab off it
    // still works, and with log_tab on but tool_progress off it shows nothing.
    if (!chat && !this.deps.enabled()) {
      this.unwatchAll(false);
      // An ACP instance's permission request is a step a person has to answer, so it reaches an admin's page even with the
      // Log switched off — and nothing else of the Log does.
      if (q.admin === true && this.deps.known(name)) {
        const src = this.deps.source(name);
        if (src.live) {
          const base = { enabled: true as const, instance: name, backend: src.backend, events: [] as LogEvent[], ev: q.ev ?? 0, thinking: false };
          return this.liveAnswer(name, src.live, q, base, (a) => ({ ...a, thinking: false }), () => ({ enabled: false }), false, "permission");
        }
      }
      return { enabled: false };
    }
    if (!this.deps.known(name)) return null;
    const level: ToolProgressLevel = chat ? (this.deps.toolProgress?.(name) ?? "off") : "verbose";
    const src = this.deps.source(name);
    if (chat && level === "off") {
      // Only the chat's own hold on the watch ends — the Log tab, when it is watching this instance, keeps its (AGEND-210).
      this.unwatch(name, "chat"); this.releaseLive(name, "chat");
      return { enabled: true, instance: name, backend: src.backend, supported: !!src.format, level, thinking: false, steps: [], events: [], ev: q.ev ?? 0, before: null, after: null };
    }
    const evs = chat ? { events: [] as LogEvent[], ev: q.ev ?? 0 } : this.eventsFor(name, q.ev);
    // Thinking: only when asked, only for the viewer the route let it through, and only while `web.log_thinking` is ON.
    // (Codex: a reasoning summary only when the model wrote one — its `encrypted_content` is never read.)
    const thinking = q.thinking === true && this.deps.thinking?.() === true;
    // The OS user name (home) and the working directory are for the viewer the route let the chat's block or thinking
    // through (an admin session on the local dashboard) — never the public link or a guest: the page only shortens paths.
    const named = chat || thinking;
    const cwd = named ? this.deps.cwd?.(name) : undefined;
    const base = { enabled: true as const, instance: name, backend: src.backend, events: evs.events, ev: evs.ev, thinking,
      ...(chat ? { level } : {}), ...(cwd ? { cwd } : {}), ...(named ? { home: homedir() } : {}) };
    const offAnswer = (): LogAnswer => ({ enabled: true, instance: name, backend: src.backend, supported: !!src.format, level: "off", thinking: false, steps: [], events: [], ev: q.ev ?? 0, before: null, after: null });
    /**
     * Prism #3709 R2: the policy is the one in force when the answer LEAVES, not when the read began — `tool_progress` and
     * `web.log_thinking` can change while the transcript is read. Looked at again for every forward / backward result:
     * thinking gone when it is now off, the summary cut of the level now set, and nothing at all when the chat's is now off.
     * (A read that began with thinking off never parsed any — the parser stays opt-in; this only ever removes.)
     */
    const settle = <T extends { steps: LogStep[] }>(a: T): (T & { thinking: boolean; level?: ToolProgressLevel }) | null => {
      const now: ToolProgressLevel = chat ? (this.deps.toolProgress?.(name) ?? "off") : "verbose";
      if (chat && now === "off") return null;
      const thinkingNow = thinking && this.deps.thinking?.() === true;
      const kept = thinkingNow ? a.steps : a.steps.filter((x) => x.kind !== "thinking");
      const steps = chat && now !== "off" ? kept.map((x) => chatStep(x, now)) : kept;
      return { ...a, steps, thinking: thinkingNow, ...(chat ? { level: now } : {}) };
    };
    if (src.live) return this.liveAnswer(name, src.live, q, base, settle, offAnswer, chat);
    if (!src.format || !src.path) {
      return { ...base, supported: !!src.format, reason: src.reason ?? (src.format ? "no_transcript" : "unsupported"), steps: [], before: null, after: null };
    }
    let st: { dev: number; ino: number; size: number };
    try { st = await statTranscript(src.path); } catch { return { ...base, supported: true, reason: "no_transcript", steps: [], before: null, after: null }; }
    const key = `${st.dev}-${st.ino}`;
    // grok's own phase, for the chat's block only (this request is the admin's: the route refused anyone else).
    const phasePath = chat && src.format === "grok" ? grokEventsPath(src.path) : null;
    const phase = phasePath ? await readGrokPhase(phasePath) : null;
    if (q.watch) this.watch(name, src.path, st.size, st.ino, chat, phasePath, phase);
    const answer = { ...base, supported: true, key, ...(phase ? { phase } : {}) };
    const done = (settled: ReturnType<typeof settle>, rest: object = {}): LogAnswer => {
      if (!settled) { this.unwatch(name, "chat"); return offAnswer(); }
      return { ...answer, ...settled, ...rest } as LogAnswer;
    };
    const fresh = q.key !== undefined && q.key !== key;
    const past = q.after !== undefined && q.after > st.size;
    if (q.after !== undefined && !fresh && !past) return done(settle(await this.forward(src.path, src.format, q.after, !!q.skip, thinking)));
    if (q.before !== undefined && !fresh) return done(settle(await this.backward(src.path, src.format, q.before, Math.min(q.limit ?? LOG_OLDER_LIMIT, LOG_OLDER_LIMIT), thinking)), { after: null });
    return done(settle(await this.backward(src.path, src.format, undefined, Math.min(q.limit ?? LOG_STEPS_LIMIT, LOG_STEPS_LIMIT), thinking)),
      (fresh || past) && (q.after !== undefined || q.before !== undefined) ? { reset: true } : {});
  }

  private readonly liveWatches = new Map<string, { key: string; logUntil: number; chatUntil: number; stop: () => void; timer: unknown }>();

  /**
   * An instance's own live steps (an `acp` instance): only what changed since the page's cursor. Thought text and the chat's
   * summary cut follow the same rules as a transcript's (`settle`); the answer buttons of a permission request are for an admin alone.
   */
  private liveAnswer(name: string, live: LiveSteps, q: LogQuery, base: { enabled: true; instance: string; backend: string; events: LogEvent[]; ev: number; thinking: boolean },
    settle: (a: { steps: LogStep[] }) => ({ steps: LogStep[]; thinking: boolean; level?: ToolProgressLevel }) | null, offAnswer: () => LogAnswer, chat: boolean, only?: "permission"): LogAnswer {
    if (q.watch) this.watchLive(name, live, chat || only !== undefined);
    const thoughts = base.thinking;
    const limit = q.limit !== undefined ? Math.min(q.limit, LOG_STEPS_LIMIT) : undefined;
    const stale = (q.key !== undefined && q.key !== live.key) || (q.after !== undefined && q.after > live.snapshot(undefined, { thoughts, limit: 1 }).rev);
    const after = stale ? undefined : q.after;
    const project = (steps: LogStep[]) => {
      // Only a local fleet admin sees a waiting permission request's answer buttons (`q.admin === true`, set by the route from local admin admission).
      const wanted = only ? steps.filter(s => s.kind === only) : steps;
      const mine = q.admin === true ? wanted : wanted.map(s => { if (s.kind !== "permission" || !s.options) return s; const { options: _options, ...rest } = s; return rest; });
      return settle({ steps: mine });
    };
    const got = live.snapshot(after, { thoughts, ...(limit !== undefined ? { limit } : {}) });
    const settled = project(got.steps);
    if (!settled) { this.releaseLive(name, "chat"); return offAnswer(); }
    const fitted = fitBytes(settled.steps);
    // If an incremental poll overflowed LOG_RESPONSE_MAX_BYTES and dropped earlier changed rows (e.g. a tool completion
    // followed by a >512 KiB burst), never advance `after` past dropped revisions without telling the page to reset:
    // return a bounded reset snapshot instead so the page replaces its list cleanly.
    if (after !== undefined && fitted.length < settled.steps.length) {
      const full = live.snapshot(undefined, { thoughts, limit: Math.min(q.limit ?? LOG_STEPS_LIMIT, LOG_STEPS_LIMIT) });
      const fullSettled = project(full.steps);
      if (!fullSettled) { this.releaseLive(name, "chat"); return offAnswer(); }
      return {
        ...base, supported: true, key: live.key, ...fullSettled, steps: fitBytes(fullSettled.steps), before: null, after: full.rev, reset: true, overflow: true,
      };
    }
    return {
      ...base, supported: true, key: live.key, ...settled, steps: fitted, before: null, after: got.rev,
      ...(stale && (q.after !== undefined || q.before !== undefined) ? { reset: true } : {}),
    };
  }

  /** Tell the page (`steps_tick`) when the live timeline moved, while it holds a watch lease (the Log's or the chat's own). */
  private watchLive(name: string, live: LiveSteps, chat: boolean): void {
    const until = this.now() + WATCH_LEASE_MS;
    let held = this.liveWatches.get(name);
    let prevLog = 0, prevChat = 0;
    // If the agent restarted within the watch lease and swapped to a new live store (new key), rebind the subscription
    // to the new store while preserving both existing leases.
    if (held && held.key !== live.key) {
      prevLog = held.logUntil; prevChat = held.chatUntil;
      this.stopLive(name);
      held = undefined;
    }
    if (!held) {
      const setT = this.deps.setInterval ?? ((fn: () => void, ms: number) => { const t = setInterval(fn, ms); (t as { unref?: () => void }).unref?.(); return t; });
      const entry = { key: live.key, logUntil: prevLog, chatUntil: prevChat, stop: () => undefined as void, timer: null as unknown };
      const wanted = (): boolean => entry.chatUntil > this.now() || (entry.logUntil > this.now() && this.deps.enabled());
      let queued = false;
      entry.stop = live.subscribe(() => {
        if (this.liveWatches.get(name) !== entry) return;
        if (!wanted()) { this.stopLive(name); return; }
        if (queued) return;
        queued = true;
        // Coalesce a burst of chunks into one tick: the page fetches what changed after it.
        setTimeout(() => { queued = false; if (this.liveWatches.get(name) === entry) this.deps.emit("steps_tick", { instance: name }); }, 200).unref?.();
      });
      // A lease that nobody renews ends even when the timeline is quiet.
      entry.timer = setT(() => { if (this.liveWatches.get(name) === entry && !wanted()) this.stopLive(name); }, WATCH_POLL_MS);
      this.liveWatches.set(name, entry);
      held = entry;
    }
    if (chat) held.chatUntil = until; else held.logUntil = until;
  }

  /** One hold ends (the chat's block went off); the watch itself ends when nothing holds it. */
  private releaseLive(name: string, hold: "chat" | "log"): void {
    const w = this.liveWatches.get(name);
    if (!w) return;
    if (hold === "chat") w.chatUntil = 0; else w.logUntil = 0;
    if (w.chatUntil <= this.now() && w.logUntil <= this.now()) this.stopLive(name);
  }

  private stopLive(name: string): void {
    const w = this.liveWatches.get(name);
    if (!w) return;
    w.stop();
    (this.deps.clearInterval ?? ((h: unknown) => clearInterval(h as ReturnType<typeof setInterval>)))(w.timer);
    this.liveWatches.delete(name);
  }

  /**
   * Claude history in the View (view-history.ts): the steps before `end` (the newest when undefined), at most `limit` —
   * read the way the Log reads them, but without the Log's switch, its watch or its events: the View's own access rules
   * were applied before this is asked (view-api.ts). `end` of a cursor for another transcript (a new session), or past
   * this one's end, reads the newest instead (`reset`). Null: no such instance.
   */
  async readBack(name: string, q: { end?: number; key?: string; limit: number }): Promise<ReadBack | null> {
    if (!this.deps.known(name)) return null;
    const src = this.deps.source(name);
    if (!src.format || !src.path) return { backend: src.backend, format: src.format, reason: src.reason ?? (src.format ? "no_transcript" : "unsupported") };
    let st: { dev: number; ino: number; size: number };
    try { st = await statTranscript(src.path); } catch { return { backend: src.backend, format: src.format, reason: "no_transcript" }; }
    const key = `${st.dev}-${st.ino}`;
    const limit = Math.max(1, Math.min(q.limit, LOG_STEPS_LIMIT));
    const stale = q.end !== undefined && ((q.key !== undefined && q.key !== key) || q.end > st.size);
    if (q.end !== undefined && !stale) {
      const back = await this.backward(src.path, src.format, q.end, limit);
      return { backend: src.backend, format: src.format, key, steps: back.steps, before: back.before, end: q.end };
    }
    const back = await this.backward(src.path, src.format, undefined, limit);
    return { backend: src.backend, format: src.format, key, steps: back.steps, before: back.before, end: back.after, ...(stale ? { reset: true } : {}) };
  }

  /** The steps before `end` (the newest when undefined), at most `limit`, and where older ones start. */
  private async backward(path: string, format: LogFormat, end: number | undefined, limit: number, thinking = false): Promise<{ steps: LogStep[]; before: number | null; after: number; skip?: true }> {
    const tail = await readTailRecords(path, { maxLines: 4000, ...(end !== undefined ? { end } : {}) });
    const parser = parserFor(format, thinking);
    const whole = wholeFor(format);
    const firstAt = new Map<string, number>();
    for (const r of tail.records) {
      let record: string | LongLine = r.record;
      // #1788 review P3: a long reply or turn record is read whole here too, as the live read does.
      if (typeof record !== "string" && whole(record.head)) {
        const text = await readWholeLine(path, r.at, record.bytes).catch(() => null);
        if (text !== null) record = text;
      }
      for (const s of parser.push(record, r.at)) if (!firstAt.has(s.id)) firstAt.set(s.id, r.at);
    }
    let steps = fitBytes(parser.steps.slice(-limit));
    // #1788 review P3: cut only at a record's boundary — one record can make several steps (a reply's text and its
    // call): the oldest kept record comes whole, so `before` (its start) never leaves one of its steps out for good.
    let from = parser.steps.length - steps.length;
    const recordOf = (i: number) => firstAt.get(parser.steps[i]!.id);
    while (from > 0 && steps.length && recordOf(from - 1) === recordOf(from)) from--;
    steps = parser.steps.slice(from);
    // Older steps exist when the read stopped before the file's start, or when steps it parsed were left out (the limit,
    // the answer's size): they start at the record of the oldest step shown. Otherwise nothing is older.
    const all = !tail.truncated && steps.length === parser.steps.length;
    const first = steps.length ? Math.min(...steps.map(s => firstAt.get(s.id) ?? Infinity)) : (tail.records[0]?.at ?? 0);
    const before = !all && Number.isFinite(first) && first > 0 ? first : null;
    // `skip`: the file ends inside an unfinished record longer than the read's budget — the cursor is in it, not at a boundary.
    return { steps, before, after: tail.end, ...(tail.skip ? { skip: true as const } : {}) };
  }

  /** The steps after `from` (≤ LOOKS_PER_POLL looks), and the cursor after them. */
  private async forward(path: string, format: LogFormat, from: number, skip: boolean, thinking = false): Promise<{ steps: LogStep[]; before: null; after: number; skip?: boolean; more?: boolean }> {
    const parser = parserFor(format, thinking);
    const whole = wholeFor(format);
    let offset = from, skipping = skip, more = false;
    // Codex: a poll begins in the middle of a turn, usually between an `exec` call and the item that finishes it (the file does
    // not grow while a command runs). A parser that has met nothing of the turn cannot tell the item is that call's: the
    // action would be two steps. So it first reads the few records before the cursor (bounded) and learns the turn and the call
    // in flight from them; what it makes of them is not sent (the page has it) — only what the new records change of it.
    const primed = new Set<string>();
    const touched = new Map<string, LogStep>();
    if (format === "codex" && from > 0) {
      try {
        const before = await readTailRecords(path, { maxBytes: PRIME_BYTES, maxLines: PRIME_RECORDS, end: from });
        for (const r of before.records) parser.push(r.record, r.at);
        for (const s of parser.steps) primed.add(s.id);
      } catch { /* a transcript that cannot be read back: read forward without it */ }
    }
    const feed = (item: string | LongLine, at: number): void => {
      for (const s of parser.push(item, at)) if (primed.has(s.id)) touched.set(s.id, s);
    };
    for (let look = 0; look < LOOKS_PER_POLL; look++) {
      const read = await readNewLines(path, offset, { skipping });
      const moved = read.newOffset !== offset;
      offset = read.newOffset; skipping = read.skipping; more = read.more;
      // In file order: complete lines with their offsets, long lines by their head — or whole, for a reply or turn record.
      let li = 0;
      const pushLong = async (l: LongLine) => {
        if (l.complete && whole(l.head)) {
          const text = await readWholeLine(path, l.offset, l.bytes).catch(() => null);
          if (text !== null) { feed(text, l.offset); return; }
        }
        feed(l, l.offset);
      };
      for (const l of read.long) {
        while (li < l.at) { feed(read.lines[li]!, read.offsets[li]!); li++; }
        await pushLong(l);
      }
      while (li < read.lines.length) { feed(read.lines[li]!, read.offsets[li]!); li++; }
      if (!moved || !read.more) break;
    }
    // Steps the priming made and the new records did not touch are the page's already; the ones they changed come first (file order).
    const steps = fitBytes(primed.size ? [...touched.values(), ...parser.steps.filter((s) => !primed.has(s.id))] : parser.steps);
    return { steps, before: null, after: offset, ...(skipping ? { skip: true } : {}), ...(more || skipping ? { more: true } : {}) };
  }

  private eventsFor(name: string, after: number | undefined): { events: LogEvent[]; ev: number } {
    let rows: LogEventRow[] = [];
    try { rows = this.deps.events(name, LOG_EVENTS_LIMIT); } catch { rows = []; }
    const ev = rows.reduce((m, r) => Math.max(m, r.id), after ?? 0);
    const events = rows
      .filter(r => (after === undefined || r.id > after) && LOG_EVENT_TYPES.has(r.event_type))
      .map(r => {
        // M-2269: a dialog's screen text is its own field, masked again here, never folded into the JSON detail.
        const rawScreen = r.payload && typeof r.payload === "object" ? (r.payload as Record<string, unknown>).screen : undefined;
        const screen = typeof rawScreen === "string" && rawScreen ? bounded(rawScreen, SCREEN_MAX_BYTES).text : undefined;
        const detail = r.payload && typeof r.payload === "object"
          ? (() => {
            const { screen: _screen, ...p } = r.payload as Record<string, unknown>;
            // When the payload is only (or includes) a `message`, show that text rather than raw JSON.
            if (typeof p.message === "string" && p.message) return bounded(p.message, 300).text;
            const keys = Object.keys(p);
            return keys.length ? bounded(JSON.stringify(p), 300).text : undefined;
          })()
          : undefined;
        return { id: r.id, ts: dbTime(r.created_at), type: r.event_type, ...(detail ? { detail } : {}), ...(screen ? { screen } : {}) };
      })
      .reverse();
    return { events, ev };
  }

  /** Hold (or renew) the watch on `name`: its transcript's size is looked at while the lease lasts. */
  private watch(name: string, path: string, size: number, ino: number, chat = false, phasePath: string | null = null, phase: GrokPhase | null = null): void {
    const until = this.now() + WATCH_LEASE_MS;
    const held = this.watches.get(name);
    if (held && held.path === path) {
      held.until = until; held.chat ||= chat; held.log ||= !chat;
      if (chat && held.phasePath !== phasePath) { held.phasePath = phasePath; held.phase = phase; }
      return;
    }
    if (held) this.unwatch(name, "all");
    const setI = this.deps.setInterval ?? ((fn: () => void, ms: number) => { const t = setInterval(fn, ms); (t as { unref?: () => void }).unref?.(); return t; });
    const w = { until, path, size, ino, timer: null as unknown, chat, log: !chat, phasePath: chat ? phasePath : null, phase: chat ? phase : null };
    w.timer = setI(() => { void this.look(name); }, WATCH_POLL_MS);
    this.watches.set(name, w);
  }

  private async look(name: string): Promise<void> {
    const w = this.watches.get(name);
    if (!w) return;
    // Each holder is checked on its own switch: one whose switch went off lets go, the other keeps the watch.
    const logOk = w.log && this.deps.enabled();
    const chatOk = w.chat && (this.deps.toolProgress?.(name) ?? "off") !== "off";
    if (this.now() > w.until || (!logOk && !chatOk)) { this.unwatch(name, "all"); return; }
    w.log = logOk; w.chat = chatOk;
    let st: { size: number; ino: number };
    try { st = await statTranscript(w.path); } catch { return; }
    if (this.watches.get(name) !== w) return;
    // grok writes a thought to `updates.jsonl` only when it ends, but its phase to `events.jsonl` as it happens: a
    // change of that phase is a tick too (a bounded tail read, only while a chat holds the watch), so the live line moves from
    // "Reasoning…" to "Running a tool…" without waiting for a step. Not the file's size (it grows with every repeat of one
    // phase): only a different phase is a signal.
    const phase = w.chat && w.phasePath ? await readGrokPhase(w.phasePath) : w.phase;
    if (this.watches.get(name) !== w) return;
    const phaseMoved = phase !== w.phase;
    w.phase = phase;
    if (st.size !== w.size || st.ino !== w.ino || phaseMoved) {
      w.size = st.size; w.ino = st.ino;
      this.deps.emit("steps_tick", { instance: name });
    }
  }

  /**
   * Let go of `name`'s watch: `all` ends it; `log` / `chat` release only that holder's part (AGEND-210) — the watch goes
   * when no holder is left, and stays while the other still holds it (the chat reading `tool_progress` off must not end
   * the Log tab's live view, nor the Log being switched off the chat's).
   */
  private unwatch(name: string, part: "all" | "log" | "chat" = "all"): void {
    const w = this.watches.get(name);
    if (!w) return;
    if (part === "chat") w.chat = false; else if (part === "log") w.log = false;
    if (part !== "all" && (w.chat || w.log)) return;
    (this.deps.clearInterval ?? ((h: unknown) => clearInterval(h as ReturnType<typeof setInterval>)))(w.timer);
    this.watches.delete(name);
  }

  /**
   * Every watch ends (the fleet stops). `all` false: the Log was turned off — only what the Log held ends, and a chat's
   * block (gated by tool_progress, not log_tab) keeps its watch.
   */
  unwatchAll(all = true): void {
    for (const name of [...this.watches.keys()]) this.unwatch(name, all ? "all" : "log");
    for (const [name, w] of [...this.liveWatches]) { w.logUntil = 0; if (all || w.chatUntil <= this.now()) this.stopLive(name); }
  }

  /** How many instances are watched now (for tests and diagnostics). */
  watched(): number { return this.watches.size + this.liveWatches.size; }
}

/** The newest steps whose JSON fits LOG_RESPONSE_MAX_BYTES (each step is already bounded; this bounds their number). */
function fitBytes(steps: LogStep[]): LogStep[] {
  let total = 0, i = steps.length;
  while (i > 0) {
    const size = JSON.stringify(steps[i - 1]).length + 1;
    if (total + size > LOG_RESPONSE_MAX_BYTES) break;
    total += size; i--;
  }
  return steps.slice(i);
}
