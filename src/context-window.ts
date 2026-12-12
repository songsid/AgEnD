/**
 * M-4428 PR2: the context window, the tokens in use, and where Claude last compacted on its own — for the row tooltip,
 * Details and the composer ring.
 *
 * Only what a CLI reports. Claude Code writes its window and the current usage to the statusline, and a `system`
 * `compact_boundary` record (with `compactMetadata.trigger` and `preTokens`) to its transcript when it compacts. It
 * publishes no autocompact threshold, and the point moves (an observed 1M session compacted near 290k, 444k, 235k and
 * then 967k), so nothing here computes one: the point is the last automatic compaction, said as such.
 */
import { join } from "node:path";
import { readFileSync, statSync } from "node:fs";
import { atomicWriteFile } from "./atomic-write-async.js";

export const AUTOCOMPACT_FILE = "autocompact.json";

/** One automatic compaction, from its transcript record. `at` is the record's own time (ms); `sessionId` its conversation. */
export interface AutocompactPoint { preTokens: number; at: number; sessionId: string }
/**
 * What is kept: the point, and the window Claude reported for that conversation when it was seen (null when the
 * statusline then was another conversation's). Shown only while the same conversation reports the same window.
 */
export interface SavedAutocompact extends AutocompactPoint { window: number | null }

/** The facts the status row and Details carry beside `context_pct`; each is absent when the CLI does not report it. */
export interface ContextFacts {
  context_window?: number;
  context_used?: number;
  /** The tokens in use when Claude last compacted on its own (its record's preTokens), within the current window. */
  autocompact_seen?: number;
}

const count = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : null;

/** An automatic `compact_boundary` record of the main conversation (a sidechain's is not the agent's context). */
export function autocompactPointOf(entry: unknown): AutocompactPoint | null {
  const r = entry as { type?: unknown; subtype?: unknown; isSidechain?: unknown; timestamp?: unknown; sessionId?: unknown;
    compactMetadata?: { trigger?: unknown; preTokens?: unknown } } | null;
  if (!r || r.type !== "system" || r.subtype !== "compact_boundary" || r.isSidechain === true) return null;
  if (r.compactMetadata?.trigger !== "auto") return null;
  const preTokens = count(r.compactMetadata.preTokens);
  const at = typeof r.timestamp === "string" ? Date.parse(r.timestamp) : NaN;
  const sessionId = typeof r.sessionId === "string" && r.sessionId ? r.sessionId : null;
  return preTokens && Number.isFinite(at) && sessionId ? { preTokens, at, sessionId } : null;
}

/** Claude's statusline: its window, the tokens the current request used (input, cache writes and cache reads), its conversation. */
export function statuslineWindow(statusline: unknown): { window: number | null; used: number | null; sessionId: string | null } {
  const sl = statusline as { session_id?: unknown; context_window?: { context_window_size?: unknown; current_usage?: Record<string, unknown> | null } } | null | undefined;
  const cw = sl?.context_window;
  const window = count(cw?.context_window_size) || null;
  const u = cw?.current_usage;
  const parts = u && typeof u === "object" ? [u.input_tokens, u.cache_creation_input_tokens, u.cache_read_input_tokens].map(count) : [];
  const used = parts.length && parts.every((n) => n != null) ? (parts as number[]).reduce((a, b) => a + b, 0) : null;
  return { window, used, sessionId: typeof sl?.session_id === "string" && sl.session_id ? sl.session_id : null };
}

/**
 * The status row's facts — Claude's only: its statusline, and its last automatic compaction while the same conversation
 * reports the same window (after /clear, a resume into another conversation or a model switch, the old point says
 * nothing about this one). Other CLIs: none (Grok's pane ratio is not told apart from a ratio in the conversation's text).
 */
export function contextFacts(backend: string, opts: { statusline?: unknown; autocompact?: SavedAutocompact | null }): ContextFacts {
  if (backend !== "claude-code") return {};
  const { window, used, sessionId } = statuslineWindow(opts.statusline);
  if (!window) return {};
  const ac = opts.autocompact;
  const seen = ac && sessionId && ac.sessionId === sessionId && ac.window === window && ac.preTokens <= window ? ac.preTokens : null;
  return { context_window: window, ...(used != null ? { context_used: used } : {}), ...(seen ? { autocompact_seen: seen } : {}) };
}

/** How near a boundary's own time must be to when it is read for the statusline then to be its conversation's window. */
export const AUTOCOMPACT_FRESH_MS = 10 * 60_000;

/**
 * The window to keep with a point: the statusline's, only when the boundary was read as it happened (`live`: not a
 * replayed record — the startup tail, a transcript read again from its top — and its own time within
 * AUTOCOMPACT_FRESH_MS) and the statusline is the same conversation's. Else null, and the point is never shown: a replayed
 * boundary may come from before a model switch in the same conversation, so today's window says nothing about it.
 */
export function autocompactWindow(point: AutocompactPoint, live: boolean, statusline: unknown, now = Date.now()): number | null {
  if (!live || Math.abs(now - point.at) > AUTOCOMPACT_FRESH_MS) return null;
  const sl = statuslineWindow(statusline);
  return sl.sessionId === point.sessionId ? sl.window : null;
}

/** The statusline Claude last wrote in an instance folder (undefined when there is none or it is unreadable). */
export function readStatuslineIn(instanceDir: string): unknown {
  try { return JSON.parse(readFileSync(join(instanceDir, "statusline.json"), "utf-8")); } catch { return undefined; }
}

const held = new Map<string, { id: string; value: SavedAutocompact | null }>();

/** The instance's last automatic compaction, parsed again only when its file changed (a status build is N stats). */
export function readAutocompactCached(instanceDir: string): SavedAutocompact | null {
  const path = join(instanceDir, AUTOCOMPACT_FILE);
  let id: string;
  try { const st = statSync(path, { bigint: true }); id = `${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`; }
  catch { held.delete(path); return null; }
  const h = held.get(path);
  if (h && h.id === id) return h.value;
  let value: SavedAutocompact | null = null;
  try {
    const raw = JSON.parse(readFileSync(path, "utf-8")) as { preTokens?: unknown; at?: unknown; sessionId?: unknown; window?: unknown };
    const preTokens = count(raw.preTokens), at = count(raw.at), window = count(raw.window) || null;
    const sessionId = typeof raw.sessionId === "string" && raw.sessionId ? raw.sessionId : null;
    value = preTokens && at && sessionId ? { preTokens, at, sessionId, window } : null;
  } catch { value = null; }
  held.set(path, { id, value });
  return value;
}

/**
 * Keeps the newest automatic compaction an instance's transcript shows, with the window its conversation reported then
 * (`window`: the statusline's, when the statusline is that conversation's; else null, and it is never shown). A record no
 * newer than one saved or being saved (history read again) changes nothing; a failed write is forgotten, so the same
 * record read again is saved then. Writes are atomic and run one after another.
 */
export class AutocompactRecorder {
  private saved: number | null = null;
  private pending = 0;
  private chain: Promise<void> = Promise.resolve();
  constructor(private instanceDir: string, private onError: (err: unknown) => void = () => {}) {}

  note(point: AutocompactPoint, window: number | null): void {
    if (this.saved === null) this.saved = readAutocompactCached(this.instanceDir)?.at ?? 0;
    if (point.at <= Math.max(this.saved, this.pending)) return;
    this.pending = point.at;
    const data = JSON.stringify({ preTokens: point.preTokens, at: point.at, sessionId: point.sessionId, window }) + "\n";
    this.chain = this.chain.then(() => atomicWriteFile(join(this.instanceDir, AUTOCOMPACT_FILE), data)).then(
      () => { this.saved = Math.max(this.saved ?? 0, point.at); },
      (err) => { if (this.pending === point.at) this.pending = this.saved ?? 0; this.onError(err); });
  }

  /** Settles once every write noted so far has finished (tests). */
  idle(): Promise<void> { return this.chain; }
}
