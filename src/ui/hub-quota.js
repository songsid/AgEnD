// Lazy B/C seam. New words stay here so a cached Hub dictionary can load this module after an upgrade.
import { html } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { assetUrl } from "/assets/asset-url.js";

if (typeof document !== "undefined" && !document.querySelector('link[data-hub-quota]')) {
  const css = document.createElement("link"); css.rel = "stylesheet"; css.href = assetUrl("/assets/hub-quota.css");
  css.setAttribute("data-hub-quota", ""); document.head.appendChild(css);
}

register("hubQuota", {
  en: {
    title: "Subscription quota", status: "Availability", available: "Available", near_limit: "Near limit", exhausted: "Exhausted", unknown: "Unknown",
    back: "Exhausted, back about {0}", queue: "Questions will queue until the agent can answer again.",
    coarse: "Only a broad availability band is shared.",
  },
  "zh-TW": {
    title: "訂閱額度", status: "可用狀態", available: "充足", near_limit: "快用完", exhausted: "用完", unknown: "未知",
    back: "用完，約 {0} 恢復", queue: "問題會排隊等候，待 Agent 可以回答時再處理。",
    coarse: "只分享概略的可用狀態。",
  },
});
const word = (key, ...args) => t(`hubQuota.${key}`, ...args);
const bands = new Set(["available", "near_limit", "exhausted", "unknown"]);
function quotaOf(room) { return room && room.quota && bands.has(room.quota.band) ? room.quota : null; }
const statusClass = band => band === "available" ? "ok" : band === "near_limit" ? "warn" : band === "exhausted" ? "crit" : "";
export function quotaLabel(quota) {
  if (!quota || !bands.has(quota.band)) return word("unknown");
  const at = quota.resetsAt;
  if (quota.band === "exhausted" && Number.isSafeInteger(at) && at > 0 && at <= 8.64e15 && at % 300_000 === 0) {
    const date = new Date(at);
    const clock = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
    return word("back", clock);
  }
  return word(quota.band);
}
export function QuotaCard({ room }) {
  const quota = quotaOf(room);
  if (!quota) return null;
  return html`<section class="u-provider hub-quota-card" aria-label=${word("title")}>
    <div class="u-head"><strong>${word("title")}</strong></div>
    <div class="u-metric"><div class="u-row"><span class="u-label">${word("status")}</span>
      <span class=${`u-status ${statusClass(quota.band)}`} role="status">${quotaLabel(quota)}</span></div>
      <div class="u-sub">${word("coarse")}</div></div>
  </section>`;
}
export function QuotaChip({ room, fallback = null }) {
  const quota = quotaOf(room);
  if (!quota || quota.band === "available") return fallback;
  return html`<span class=${`tag u-status hub-quota-chip ${statusClass(quota.band)}`} role="status">${quotaLabel(quota)}</span>`;
}
export function QuotaBanner({ room }) {
  const quota = quotaOf(room);
  if (!quota || quota.band !== "exhausted") return null;
  return html`<div class="msg status-line hub-quota-banner" role="status"><div class="body"><div class="st-text">
    ${quotaLabel(quota)} · ${word("queue")}
  </div></div></div>`;
}
