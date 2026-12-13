// M-4466 (the user 12-13): the reasoning effort an agent runs at, as the chat chip, the pane menu, Details, the sidebar's
// tooltip and Settings show it. An effort set is shown as it is. With none set, the level the CLI reports in use
// (Claude Code's statusline, `effort_observed` in the status frame) is shown marked as the default, 「high（預設）」.
// "auto" stays only where the backend takes an effort and its CLI reports none. A module of its own with its own words,
// so a lazy panel loads it fresh in a tab opened before an upgrade.
import { register, t } from "./app-i18n.js";

register("effortShown", {
  "en": { dflt: "{0} (default)" },
  "zh-TW": { dflt: "{0}（預設）" },
});

/** A level the CLI chose itself, marked as the default: "high (default)". */
export const effortDefault = (level) => t("effortShown.dflt", level);

/**
 * The effort to show for an agent's status row: the set one; else the level its CLI reports in use, marked as the
 * default; else "auto" for a backend that takes an effort (`effort_supported`); else "". `word` dresses a level
 * ("high" → "High") before it is marked.
 */
export function effortShown(inst, word = (level) => level) {
  if (!inst) return "";
  if (inst.effort && inst.effort !== "auto") return word(inst.effort);
  if (typeof inst.effort_observed === "string" && inst.effort_observed) return effortDefault(word(inst.effort_observed));
  return inst.effort === "auto" || inst.effort_supported === true ? "auto" : "";
}
