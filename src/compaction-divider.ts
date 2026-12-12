/**
 * M-4428 PR3: a line in the web chat where the agent's conversation was compacted — automatic or a /compact, when, and
 * how big the conversation was before and after.
 *
 * Only what the CLI writes:
 * - **Claude Code**: its `system` `compact_boundary` record (main conversation) says it all — `compactMetadata.trigger`
 *   ("auto" or "manual"), `preTokens` and `postTokens` (every version 2.1.234–2.1.346 seen writes both).
 * - **Codex**: its `event_msg` `context_compacted` says when. It names no trigger, so a compaction is a /compact only when
 *   it can be tied to one AgEnD sent (compactionTrigger); otherwise it is said without one, never guessed as automatic. The sizes are the `token_count` usage (input, cached included) of the last request before it and of the
 *   first one after it — the line waits for that request, or for its turn's end (then without sizes).
 * - Grok (only its "Compacting…" spinner), Kiro classic (its pane, for a /compact AgEnD sent), Antigravity (a transcript
 *   CHECKPOINT) and Kiro V3, Muse and OpenCode (nothing) get no line yet.
 *
 * The record says it once: history read at a start (the monitor's `history`, a baseline) is never told again, and a
 * forked rollout's copied history (re-stamped at the fork) is skipped up to the fork's first own turn.
 */
export type CompactionTrigger = "auto" | "manual";
/** One compaction as read: its record's time (ms), its trigger when the CLI or AgEnD knows it, and the sizes (tokens). */
export interface Compaction { at: number; trigger: CompactionTrigger | null; pre: number | null; post: number | null; turn?: CompactionTurn }
/** What the chat row keeps (web-chat-history.ts): each field only when known. */
export interface WebCompaction { trigger?: CompactionTrigger; pre?: number; post?: number }

/** A /compact AgEnD wrote is the cause of a compaction read within this long after it (compact-watch's own limit). */
export const MANUAL_COMPACT_WINDOW_MS = 10 * 60_000;
/** A record's clock may run a little behind the daemon's: a compaction stamped this much before the write still follows it. */
const CLOCK_SLACK_MS = 5_000;

const tokens = (v: unknown): number | null => typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : null;
const timeOf = (v: unknown): number | null => { const at = typeof v === "string" ? Date.parse(v) : NaN; return Number.isFinite(at) ? at : null; };

/** Claude: a main-conversation `compact_boundary` record, or null. */
export function claudeCompactionOf(entry: unknown): Compaction | null {
  const r = entry as { type?: unknown; subtype?: unknown; isSidechain?: unknown; timestamp?: unknown;
    compactMetadata?: { trigger?: unknown; preTokens?: unknown; postTokens?: unknown } } | null;
  if (!r || typeof r !== "object" || r.type !== "system" || r.subtype !== "compact_boundary" || r.isSidechain === true) return null;
  const at = timeOf(r.timestamp);
  if (at === null) return null;
  const m = r.compactMetadata && typeof r.compactMetadata === "object" ? r.compactMetadata : {};
  const trigger = m.trigger === "auto" || m.trigger === "manual" ? m.trigger : null;
  return { at, trigger, pre: tokens(m.preTokens), post: tokens(m.postTokens) };
}

/**
 * The Codex task a compaction ran in, as far as it was read when the compaction was told: when it started (ms), whether a
 * person's message is in it (before or after the compaction: Codex can compact right after `task_started`, before the
 * turn's own prompt is written), and whether it ended right after the compaction with no request in between.
 */
export interface CompactionTurn { startedAt: number; user: boolean; ended: boolean }

/**
 * Codex: follows one rollout's records in order and returns each compaction once its size after is known (the next
 * request's `token_count`), or its task ended without one. `reset()` when another file (or a gap) starts;
 * `dropPending()` at a baseline's end — what it read is history, a compaction still waiting there included.
 */
export class CodexCompactions {
  private lastUsed: number | null = null;
  /** `turn` is the task's own record, read on until the compaction is told (a person's message after it still counts). */
  private pending: { at: number; pre: number | null; turn: { startedAt: number; user: boolean } | null } | null = null;
  private turn: { startedAt: number; user: boolean } | null = null;
  /** A forked rollout: its copied history is skipped until a turn that started at the fork or later. */
  private forkAt: number | null = null;
  private first = true;

  reset(): void { this.lastUsed = null; this.pending = null; this.turn = null; this.forkAt = null; this.first = true; }
  dropPending(): void { this.pending = null; }

  private told(post: number | null, ended = false): Compaction {
    const p = this.pending!; this.pending = null;
    return { at: p.at, trigger: null, pre: p.pre, post, ...(p.turn ? { turn: { ...p.turn, ended } } : {}) };
  }

  observe(entry: unknown): Compaction[] {
    const out: Compaction[] = [];
    const r = entry as { type?: unknown; timestamp?: unknown; payload?: Record<string, unknown> } | null;
    const first = this.first; this.first = false;
    if (!r || typeof r !== "object") return out;
    const p = r.payload && typeof r.payload === "object" ? r.payload : null;
    // Only the file's own first line names its fork; a copied session_meta further down is history.
    if (r.type === "session_meta") { if (first && p && typeof p.forked_from_id === "string" && p.forked_from_id) this.forkAt = timeOf(p.timestamp); return out; }
    if (r.type !== "event_msg" || !p) return out;
    if (p.type === "task_started") {
      const started = typeof p.started_at === "number" && Number.isFinite(p.started_at) ? p.started_at * 1000 : timeOf(r.timestamp);
      if (this.forkAt !== null && started !== null && started >= this.forkAt - CLOCK_SLACK_MS) this.forkAt = null;
      this.turn = this.forkAt === null && started !== null ? { startedAt: started, user: false } : null;
      return out;
    }
    if (this.forkAt !== null) return out;
    if (p.type === "user_message") { if (this.turn) this.turn.user = true; return out; }
    if (p.type === "token_count") {
      const info = p.info as { last_token_usage?: { input_tokens?: unknown } } | null | undefined;
      const used = tokens(info?.last_token_usage?.input_tokens);
      if (used === null) return out;                     // codex writes a zero count right at the compaction
      if (this.pending) out.push(this.told(used));
      this.lastUsed = used;
      return out;
    }
    if (p.type === "context_compacted") {
      const at = timeOf(r.timestamp);
      if (at === null) return out;
      if (this.pending) out.push(this.told(null));
      this.pending = { at, pre: this.lastUsed, turn: this.turn };
      this.lastUsed = null;
      return out;
    }
    if (p.type === "task_complete" || p.type === "turn_aborted") {
      if (this.pending) out.push(this.told(null, true));
      this.turn = null;
    }
    return out;
  }
}

/**
 * A /compact AgEnD wrote to the pane and the CLI took (its delivery proven): when it was written, and under which launch.
 * Codex names no trigger, so only this can make one of its compactions a /compact.
 */
export interface CompactIntent { writtenAt: number; launch: string }

/**
 * The trigger a compaction is told with: the CLI's own; else "manual" only when it can be tied to a /compact AgEnD sent
 * (Prism on #5179: positive evidence, else none) — the same launch, and the compaction a task of its own: one that
 * started after the write, held no person's message, and ended right after the compaction with no request in between
 * (a person's turn always has its prompt and a request; Codex may compact before the prompt is written, but the prompt
 * follows in the same task). Within MANUAL_COMPACT_WINDOW_MS. Never guessed either way.
 */
export function compactionTrigger(c: Compaction, intent: CompactIntent | null, launch: string): CompactionTrigger | null {
  if (c.trigger) return c.trigger;
  if (!intent || intent.launch !== launch || !c.turn || c.turn.user || !c.turn.ended) return null;
  return c.turn.startedAt >= intent.writtenAt - CLOCK_SLACK_MS && c.at - intent.writtenAt <= MANUAL_COMPACT_WINDOW_MS ? "manual" : null;
}

/** A compaction as the daemon tells it to the fleet (validated again there: compactionFromMessage). */
export function compactionFromMessage(msg: Record<string, unknown>): Compaction | null {
  const at = typeof msg.at === "number" && Number.isFinite(msg.at) && msg.at > 0 ? msg.at : null;
  if (at === null) return null;
  const trigger = msg.trigger === "auto" || msg.trigger === "manual" ? msg.trigger : null;
  return { at, trigger, pre: tokens(msg.pre), post: tokens(msg.post) };
}

/** What a chat row keeps: sizes only as a pair (one alone is not shown). */
export function webCompactionOf(raw: unknown): WebCompaction | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const out: WebCompaction = {};
  if (r.trigger === "auto" || r.trigger === "manual") out.trigger = r.trigger;
  const pre = tokens(r.pre), post = tokens(r.post);
  if (pre !== null && post !== null) { out.pre = pre; out.post = post; }
  return out;
}

/** A token count as people say it: 1M, 1.5M, 380k, 950 (the page's tokensText). */
export function tokensText(n: number): string {
  const k = Math.round(n / 1000);
  if (k >= 1000) return `${Math.round(n / 100_000) / 10}M`;
  return n >= 1000 ? `${k}k` : String(Math.round(n));
}

/**
 * The row's own text, in the fleet's language — what search finds and a page without the divider shows (the row's time
 * is beside it there). The chat draws the line itself, in the page's language, with the time in it. `t`: locale.ts's (this
 * module stays free of it: the transcript readers load it).
 */
export function compactionText(c: WebCompaction, t: (key: string, ...args: string[]) => string): string {
  const head = t(c.trigger === "auto" ? "compaction.auto" : c.trigger === "manual" ? "compaction.manual" : "compaction.plain");
  return c.pre !== undefined && c.post !== undefined ? `${head}${afterHead(head)}${t("compaction.sizes", tokensText(c.pre), tokensText(c.post))}` : head;
}

/** The separator after the line's first words: " · ", tight after a full-width bracket (「（/compact）· 14:02」, as passed). */
export const afterHead = (head: string): string => /[）」]$/.test(head) ? "· " : " · ";
