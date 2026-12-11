// M-4382: account windows on the same hourly report as Fleet → Usage.
import { register, t } from "./app-i18n.js";

register("usageWindow", {
  en: {
    tokens: "Tokens on this computer",
    scope: "This computer's agents only. The account meter includes all computers and apps.",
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
    tokens: "這台電腦使用的 token",
    scope: "這裡只算這台電腦上的 Agent。帳號用量包含所有電腦和 App。",
    short: "目前的 5 小時額度",
    long: "目前的 7 天額度",
    about: "約 {0} 個 token",
    boundary: "包含這段額度開始時所在的整個小時。",
    agents: "用量最高的 Agent",
    unavailable: "目前沒有重設時間",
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
  const metrics = (provider.metrics || []).filter(m => m.type === "percent" && !m.scope && !m.pool && m.resetKind !== "expiry");
  return [[5 * HOUR, "short"], [168 * HOUR, "long"]].flatMap(([duration, label]) => {
    const choices = metrics.filter(m => m.windowMs === duration);
    if (!choices.length) return [];
    const reset = choices.length === 1 && !choices[0].resetPassed ? Date.parse(choices[0].resetsAt || "") : NaN;
    const fromMs = reset - duration;
    return [{ label, reset, hours: fromMs < now && now < reset ? {
      fromMs, toMs: now, backend: provider.backend, profile: provider.profile || "default",
    } : null }];
  });
}

export function accountUsageQuery(hours, group = "instance") {
  return new URLSearchParams({ range: "hours", group, fromMs: hours.fromMs, toMs: hours.toMs,
    backend: hours.backend, profile: hours.profile }).toString();
}
