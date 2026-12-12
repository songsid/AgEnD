// M-4428 PR2: an agent's context window, the tokens in use and where Claude last compacted on its own — the row tooltip,
// Details and the composer ring. Only what the CLI reports (the status row's context_window, context_used and
// autocompact_seen): Claude publishes no autocompact threshold, so the point is the last automatic compaction, said as such.
// A module of its own with its own words, so the lazy chat panel loads it fresh in a tab opened before an upgrade.
import { register, t } from "./app-i18n.js";

register("ctxWindow", {
  "en": {
    window: "Context window {window} · about {used} used",
    seen: "Last compacted automatically at about {point}",
    decides: "{cli} decides when to compact",
    none: "This CLI doesn't report its context window",
  },
  "zh-TW": {
    window: "上下文視窗 {window} · 已用約 {used}",
    seen: "上次在約 {point} 時自動壓縮",
    decides: "自動壓縮點：由 {cli} 決定",
    none: "上下文視窗：這個 CLI 沒有提供",
  },
});

const fill = (key, values) => {
  let s = t(`ctxWindow.${key}`);
  for (const [k, v] of Object.entries(values)) s = s.split(`{${k}}`).join(String(v));
  return s;
};
const positive = (n) => typeof n === "number" && Number.isFinite(n) && n > 0;

/** A token count as people say it: 1M, 1.5M, 620k, 950. */
export function tokensText(n) {
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return "";
  const k = Math.round(n / 1000);
  if (k >= 1000) return `${Math.round(n / 100_000) / 10}M`;
  return n >= 1000 ? `${k}k` : String(Math.round(n));
}

/** A share is shown (the row, Details and the ring show none for a Windows agent or an unknown share). */
const hasShare = (it) => !!it && it.runtime !== "windows" && typeof it.context_pct === "number" && Number.isFinite(it.context_pct);
const usedOf = (it) => (typeof it.context_used === "number" && Number.isFinite(it.context_used) ? it.context_used
  : positive(it.context_window) ? Math.round(it.context_window * Math.min(100, Math.max(0, it.context_pct)) / 100) : null);

/**
 * CLIs that do report a window, where it is not read here or not yet: Claude (its statusline, before its first turn) and
 * Grok (its title bar, which a pane capture cannot tell apart from a ratio in the conversation). They say nothing more.
 */
const REPORTS_WINDOW = new Set(["claude-code", "grok"]);

/**
 * The lines under the share: the window and the tokens in use, then where it last compacted on its own, or that its CLI
 * decides. A CLI that reports no window says so in one line. No share: nothing.
 */
export function contextWindowLines(it, cli) {
  if (!hasShare(it)) return [];
  if (!positive(it.context_window)) return REPORTS_WINDOW.has(it.backend) ? [] : [t("ctxWindow.none")];
  const used = usedOf(it);
  return [
    fill("window", { window: tokensText(it.context_window), used: tokensText(used ?? 0) }),
    positive(it.autocompact_seen) ? fill("seen", { point: tokensText(it.autocompact_seen) }) : fill("decides", { cli: cli || "CLI" }),
  ];
}

/** The share of the last automatic compaction point at which the row's % turns amber. */
export const NEAR_AUTOCOMPACT = 0.85;

/** In use at or past 85 % of where it last compacted on its own (only with a point; never guessed). */
export function nearAutocompact(it) {
  if (!hasShare(it) || !positive(it.autocompact_seen)) return false;
  const used = usedOf(it);
  return used != null && used >= NEAR_AUTOCOMPACT * it.autocompact_seen;
}
