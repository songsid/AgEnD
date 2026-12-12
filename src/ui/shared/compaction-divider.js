// M-4428 PR3: the chat's line where the agent's conversation was compacted — automatic or a /compact, when, and about
// how big it was before and after (the status row's `compaction`, compaction-divider.ts). Only what the CLI reported: no
// trigger, no line word for one; sizes only as a pair. A module of its own with its own words, so the lazy chat panel
// loads it fresh in a tab opened before an upgrade.
import { register, t } from "./app-i18n.js";
import { tokensText } from "./context-window.js";

register("compactLine", {
  "en": {
    auto: "Conversation compacted automatically",
    manual: "Conversation compacted (/compact)",
    plain: "Conversation compacted",
    sizes: "about {pre} → {post}",
  },
  "zh-TW": {
    auto: "對話已自動壓縮",
    manual: "對話已壓縮（/compact）",
    plain: "對話已壓縮",
    sizes: "約 {pre} → {post}",
  },
});

const positive = (n) => typeof n === "number" && Number.isSafeInteger(n) && n > 0;

/**
 * A status row's compaction line, as its words: `head` (automatic, a /compact, or neither) and `sizes` ("about 380k →
 * 40k", or "" when either is unknown). The chat puts the time between them. Null for any other row.
 */
export function compactionLine(x) {
  const c = x && x.role === "status" ? x.compaction : null;
  if (!c || typeof c !== "object") return null;
  const head = t(c.trigger === "auto" ? "compactLine.auto" : c.trigger === "manual" ? "compactLine.manual" : "compactLine.plain");
  const sizes = positive(c.pre) && positive(c.post)
    ? t("compactLine.sizes").split("{pre}").join(tokensText(c.pre)).split("{post}").join(tokensText(c.post)) : "";
  return { head, sizes };
}
