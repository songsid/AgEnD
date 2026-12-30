/**
 * A company join refused because this computer's clock is too far from the Hub's (more than 5 minutes): how far, which way,
 * and what to do. A module of its own, so a tab that kept an older strings module still has these words.
 * The Fleet says it as `clock-behind-<seconds>` / `clock-ahead-<seconds>` (a held attempt's reason, a refused Start's code;
 * `-recover` after it when the Hub may already hold the request, which keeps Recover)
 * or, while the address is looked up, as { ok: false, reason: "clock", clockOffsetMs } (the Hub's time minus this computer's).
 */
import { register, t } from "/assets/app-i18n.js";
register("joinClock", {
  en: {
    behind: "The AgEnD computer's clock is {0} seconds behind the Hub. Correct the time, then start again.",
    ahead: "The AgEnD computer's clock is {0} seconds ahead of the Hub. Correct the time, then start again.",
    behindRecover: "The AgEnD computer's clock is {0} seconds behind the Hub. The Hub may already have this request. Correct the time, then press Recover this connection.",
    aheadRecover: "The AgEnD computer's clock is {0} seconds ahead of the Hub. The Hub may already have this request. Correct the time, then press Recover this connection.",
    hint: "On Linux or WSL, sudo hwclock -s sets it from the hardware clock.",
  },
  "zh-TW": {
    behind: "AgEnD 電腦的時間比 Hub 慢 {0} 秒。請校正時間後再重新開始。",
    ahead: "AgEnD 電腦的時間比 Hub 快 {0} 秒。請校正時間後再重新開始。",
    behindRecover: "AgEnD 電腦的時間比 Hub 慢 {0} 秒。Hub 可能已經收到這次請求。請校正時間後，按「恢復這次連接」。",
    aheadRecover: "AgEnD 電腦的時間比 Hub 快 {0} 秒。Hub 可能已經收到這次請求。請校正時間後，按「恢復這次連接」。",
    hint: "在 Linux 或 WSL 上，可執行 sudo hwclock -s 依硬體時鐘校正。",
  },
});
const jk = (key, ...args) => t(`joinClock.${key}`, ...args);
/** The clock message for a reason/code string or a lookup result, else null. */
export function clockMessage(value) {
  let behind, seconds, recover = false;
  if (typeof value === "string") {
    const match = /^clock-(behind|ahead)-([0-9]{1,9})(-recover)?$/.exec(value);
    if (!match) return null;
    behind = match[1] === "behind"; seconds = Number(match[2]); recover = !!match[3];
  } else if (value && value.ok === false && value.reason === "clock" && Number.isFinite(value.clockOffsetMs)) {
    behind = value.clockOffsetMs > 0; seconds = Math.round(Math.abs(value.clockOffsetMs) / 1000);
  } else return null;
  return `${jk((behind ? "behind" : "ahead") + (recover ? "Recover" : ""), seconds.toLocaleString())} ${jk("hint")}`;
}
/** Whether a held attempt's reason is the clock on the first push (nothing reached the Hub: start again, no Recover). */
export function isClockReason(reason) {
  return typeof reason === "string" && /^clock-(?:behind|ahead)-[0-9]{1,9}$/.test(reason);
}
