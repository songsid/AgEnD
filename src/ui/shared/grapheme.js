// Shared grapheme and favorite-cap primitives (W2-9): keeps Hub room lists independent of Fleet's instance-nav.js.
export const MAX_FAVORITES = 50;

const GRAPHEMES = typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
  ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
  : null;

/** The first user-perceived character, upper-cased where that means anything. */
export function firstCharacter(text) {
  const s = String(text == null ? "" : text).trim();
  if (!s) return "?";
  if (GRAPHEMES) for (const { segment } of GRAPHEMES.segment(s)) return segment.toLocaleUpperCase();
  return Array.from(s)[0].toLocaleUpperCase();
}
