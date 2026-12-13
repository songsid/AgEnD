import { PIE_PERCENT_RE } from "./tui-glyphs.js";

export interface TokenContextRatio {
  usedLabel: string;
  totalLabel: string;
  percentage: number;
}

function tokenCount(value: string): number {
  const suffix = value.at(-1)?.toLowerCase();
  const multiplier = suffix === "k" ? 1_000 : suffix === "m" ? 1_000_000 : 1;
  return parseFloat(value) * multiplier;
}

/** Clamp a trusted numeric context reading to the user-visible 0-100 range. */
export function clampContextPercent(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.min(100, Math.max(0, value));
}

/** Parse Grok's used/total token title-bar indicator, newest line first. */
export function parseTokenContextRatio(pane: string): TokenContextRatio | null {
  const lines = pane.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const match = lines[i].match(/(\d+\.?\d*[KkMm]?)\s*\/\s*(\d+\.?\d*[KkMm]?)/);
    if (!match) continue;
    const used = tokenCount(match[1]);
    const total = tokenCount(match[2]);
    // A captured pane can contain arbitrary user/agent prose such as
    // "200K / 11.1K" below Grok's real title bar. Context usage cannot exceed
    // its window, so reject that candidate and keep scanning for the title bar.
    if (Number.isFinite(used) && Number.isFinite(total) && total > 0 && used >= 0 && used <= total) {
      return { usedLabel: match[1], totalLabel: match[2], percentage: used / total * 100 };
    }
  }
  return null;
}

/**
 * Extract context USED percentage from a captured Muse pane. Muse shows no
 * persistent percentage (idle/busy screens carry none), only the `/status`
 * CONTEXT row ("CONTEXT 98% left · 23.2K used / 1008K"). The generic parser
 * below misreads conversation and tool text ("(100%)", "4/4 ✓", "100% >")
 * as usage and keeps stale pre-compaction lines after "Context compacted",
 * so Muse panes must only trust their own CONTEXT row. A compaction marker
 * resets the read: everything above it is pre-compaction and stale.
 */
export function parseMuseContextPercent(pane: string): number | null {
  const lines = pane.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    // Post-compaction: the real marker is exactly the system notice
    // "Context compacted" (binary-pinned in muse 1.4.28), never a prompt echo
    // ("❯ …?") or a question about it ("Context compacted? No."). Only the
    // observed bare form resets; everything above it is pre-compaction stale.
    if (/^[\s│]*context compacted\s*$/i.test(line)) return null;
    // All three value forms require the captured status field structure: the
    // │ border plus the CONTEXT label, a complete value in field position,
    // and a field separator or end of line. A sentence that merely starts
    // with the words ("Context 100% used? …") has no border and must not read.
    const left = line.match(/^\s*│\s*context\s+(\d+)%\s+left\b\s*(?:·|$)/i);
    if (left) {
      const remaining = parseInt(left[1], 10);
      if (remaining >= 0 && remaining <= 100) return 100 - remaining;
      continue;
    }
    const used = line.match(/^\s*│\s*context\s+(\d+)%\s+used\b\s*(?:·|$)/i);
    if (used) {
      const percentage = parseInt(used[1], 10);
      if (percentage >= 0 && percentage <= 100) return percentage;
      continue;
    }
    const ratio = line.match(/^\s*│\s*context\s+([\d.]+[KMkm]?)\s+used\s*\/\s*([\d.]+[KMkm]?)\s*(?:·|$)/i);
    if (ratio) {
      const usedTokens = tokenCount(ratio[1]);
      const totalTokens = tokenCount(ratio[2]);
      if (Number.isFinite(usedTokens) && Number.isFinite(totalTokens)
        && totalTokens > 0 && usedTokens >= 0 && usedTokens <= totalTokens) {
        return usedTokens / totalTokens * 100;
      }
    }
  }
  return null;
}

/**
 * Extract context USED percentage from a captured CLI pane. Invalid candidates
 * are ignored rather than clamped so an unrelated line cannot hide a valid
 * status line earlier in the capture. Muse panes must use
 * parseMuseContextPercent instead: this generic parser misreads their
 * conversation text as usage.
 */
export function parseContextPercent(pane: string): number | null {
  const lines = pane.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    const left = line.match(/Context\s+(\d+)%\s+left/i);
    if (left) {
      const remaining = parseInt(left[1], 10);
      if (remaining >= 0 && remaining <= 100) return 100 - remaining;
    }

    const ratio = parseTokenContextRatio(line);
    if (ratio) return ratio.percentage;

    const match = line.match(/(\d+)%.*[!❯>]/)
      || line.match(PIE_PERCENT_RE)
      || line.match(/\[(\d+)%\]/)
      || line.match(/Context\s+(\d+)%\s+used/i)
      || line.match(/\d+(?:\.\d+)?[KM]?\s*\((\d+)%\)/);
    if (!match) continue;
    const percentage = parseInt(match[1], 10);
    if (percentage >= 0 && percentage <= 100) return percentage;
  }
  return null;
}
