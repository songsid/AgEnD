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
import { tokenCount, type TokenContextRatio } from "./context-percent.js";

export const AUTOCOMPACT_FILE = "autocompact.json";

/** One automatic compaction, from its transcript record. `at` is the record's own time (ms). */
export interface AutocompactPoint { preTokens: number; at: number }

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
  const r = entry as { type?: unknown; subtype?: unknown; isSidechain?: unknown; timestamp?: unknown;
    compactMetadata?: { trigger?: unknown; preTokens?: unknown } } | null;
  if (!r || r.type !== "system" || r.subtype !== "compact_boundary" || r.isSidechain === true) return null;
  if (r.compactMetadata?.trigger !== "auto") return null;
  const preTokens = count(r.compactMetadata.preTokens);
  const at = typeof r.timestamp === "string" ? Date.parse(r.timestamp) : NaN;
  return preTokens && Number.isFinite(at) ? { preTokens, at } : null;
}

/** Claude's statusline: its window and the tokens the current request used (input, cache writes and cache reads). */
export function statuslineWindow(statusline: unknown): { window: number | null; used: number | null } {
  const cw = (statusline as { context_window?: { context_window_size?: unknown; current_usage?: Record<string, unknown> | null } } | null | undefined)?.context_window;
  const window = count(cw?.context_window_size) || null;
  const u = cw?.current_usage;
  const parts = u && typeof u === "object" ? [u.input_tokens, u.cache_creation_input_tokens, u.cache_read_input_tokens].map(count) : [];
  const used = parts.length && parts.every((n) => n != null) ? (parts as number[]).reduce((a, b) => a + b, 0) : null;
  return { window, used };
}

/**
 * The status row's facts. Claude: its statusline and its last automatic compaction (kept only while it fits the window
 * it reports now: a point from a larger window says nothing about this one). Grok: its pane's "12K / 500K". Others: none.
 */
export function contextFacts(backend: string, opts: { statusline?: unknown; tokenRatio?: TokenContextRatio | null; autocompact?: AutocompactPoint | null }): ContextFacts {
  if (backend === "claude-code") {
    const { window, used } = statuslineWindow(opts.statusline);
    if (!window) return {};
    const seen = opts.autocompact?.preTokens;
    return { context_window: window, ...(used != null ? { context_used: used } : {}),
      ...(seen && seen <= window ? { autocompact_seen: seen } : {}) };
  }
  if (opts.tokenRatio) {
    const window = count(tokenCount(opts.tokenRatio.totalLabel)), used = count(tokenCount(opts.tokenRatio.usedLabel));
    return window ? { context_window: window, ...(used != null ? { context_used: used } : {}) } : {};
  }
  return {};
}

const held = new Map<string, { id: string; value: AutocompactPoint | null }>();

/** The instance's last automatic compaction, parsed again only when its file changed (a status build is N stats). */
export function readAutocompactCached(instanceDir: string): AutocompactPoint | null {
  const path = join(instanceDir, AUTOCOMPACT_FILE);
  let id: string;
  try { const st = statSync(path, { bigint: true }); id = `${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`; }
  catch { held.delete(path); return null; }
  const h = held.get(path);
  if (h && h.id === id) return h.value;
  let value: AutocompactPoint | null = null;
  try {
    const raw = JSON.parse(readFileSync(path, "utf-8")) as { preTokens?: unknown; at?: unknown };
    const preTokens = count(raw.preTokens), at = count(raw.at);
    value = preTokens && at ? { preTokens, at } : null;
  } catch { value = null; }
  held.set(path, { id, value });
  return value;
}

/**
 * Keeps the newest automatic compaction an instance's transcript shows. A record older than the one kept (history read
 * again after a transcript switch) changes nothing; writes are atomic and run one after another.
 */
export class AutocompactRecorder {
  private newest: number | null = null;
  private chain: Promise<void> = Promise.resolve();
  constructor(private instanceDir: string, private onError: (err: unknown) => void = () => {}) {}

  note(point: AutocompactPoint): void {
    if (this.newest === null) this.newest = readAutocompactCached(this.instanceDir)?.at ?? 0;
    if (point.at <= this.newest) return;
    this.newest = point.at;
    const data = JSON.stringify({ preTokens: point.preTokens, at: point.at }) + "\n";
    this.chain = this.chain.then(() => atomicWriteFile(join(this.instanceDir, AUTOCOMPACT_FILE), data)).catch(this.onError);
  }

  /** Settles once every write noted so far has finished (tests). */
  idle(): Promise<void> { return this.chain; }
}
