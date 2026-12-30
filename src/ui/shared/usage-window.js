// M-4382: account windows on the same hourly report as Fleet → Usage.
import { register, t } from "./app-i18n.js";

register("usageWindow", {
  en: {
    tokens: "Tokens on the AgEnD computer",
    pastShort: "Past 5 hours", pastLong: "Past 7 days",
    rolling: "No reset time is available. These totals cover the past hours or days shown.",
    excluded: "Models that couldn’t be matched to a pool are excluded.",
    manualReset: "After a manual reset, the AgEnD computer's totals can still include use from before it.",
    scope: "The AgEnD computer's agents only. The account meter includes all computers and apps.",
    short: "Current 5-hour window",
    long: "Current 7-day window",
    about: "About {0} tokens",
    boundary: "Includes the full hour in which this window started.",
    agents: "Top agents",
    unavailable: "Reset time unavailable",
    unrecorded: "Account usage not recorded",
    open: "Open in Fleet Usage",
    estimated: "Estimated",
    notMeasured: "Not measured",
  },
  "zh-TW": {
    tokens: "AgEnD 電腦使用的 token",
    pastShort: "過去 5 小時", pastLong: "過去 7 天",
    rolling: "目前沒有重置時間，這裡顯示的是過去這段時間的用量。",
    excluded: "未計入無法對應到模型群組的模型。",
    manualReset: "手動重置後，AgEnD 電腦的用量仍可能包含重置前的部分。",
    scope: "這裡只算 AgEnD 電腦上的 Agent。帳號用量包含所有電腦和 App。",
    short: "目前的 5 小時額度",
    long: "目前的 7 天額度",
    about: "約 {0} 個 token",
    boundary: "包含這段額度開始時所在的整個小時。",
    agents: "用量最高的 Agent",
    unavailable: "目前沒有重置時間",
    unrecorded: "尚未記錄這個帳號的用量",
    open: "在 Fleet 用量中查看",
    estimated: "估算值",
    notMeasured: "未量測",
  },
});

const HOUR = 3_600_000;
export const windowWord = (key, ...args) => t(`usageWindow.${key}`, ...args);

export function tokens(n) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${Math.round(n / 1e3)}k`;
  return String(Math.round(n));
}

export function accountWindows(provider, now) {
  if (!provider.backend || provider.profile === "unknown" || provider.profile === "unrecorded") return [];
  const { backend } = provider;
  const metrics = (provider.metrics || []).filter(m => m.type === "percent" && !m.scope && m.resetKind !== "expiry");
  const pooled = backend === "antigravity";
  const pools = pooled ? [...new Set(metrics.map(m => m.pool?.label).filter(Boolean))] : [null];
  const periods = [[5 * HOUR, "short", "pastShort"], [168 * HOUR, "long", "pastLong"]];
  return pools.flatMap(pool => periods.flatMap(([duration, current, past]) => {
    const choices = metrics.filter(m => m.windowMs === duration && (pool ? m.pool?.label === pool : !m.pool));
    // Muse can have no relay frame at all. Never pretend an expired or ambiguous reading is current.
    if (!choices.length && !(backend === "muse" && !metrics.length)) return [];
    const metric = choices[0];
    const rolling = choices.length <= 1 && !metric?.resetPassed && !metric?.resetsAt;
    const reset = rolling ? Infinity : choices.length === 1 && !metric.resetPassed ? Date.parse(metric.resetsAt) : NaN;
    const fromMs = (rolling ? now : reset) - duration;
    return [{ label: rolling ? past : current, reset, rolling, pool: metric?.pool, hours: fromMs < now && now < reset ? {
      fromMs, toMs: now, backend, profile: provider.profile || "default", ...(pool ? { pool } : {}),
    } : null }];
  }));
}

export function accountUsageQuery(hours, group = "instance") {
  return new URLSearchParams({ range: "hours", group, fromMs: hours.fromMs, toMs: hours.toMs,
    backend: hours.backend, profile: hours.profile, ...(hours.pool ? { pool: hours.pool } : {}) }).toString();
}
