// M-5223: why a share link's tunnel did not start, for the page and Office share dialogs. The host names one of a fixed
// set (public-link-progress.ts PublicLinkFailure); a reason the person can act on has its own sentence, the rest say it
// did not start. The code itself is never shown.
import { register, t } from "/assets/app-i18n.js";

register("shareTunnel", {
  en: {
    unsupported: "Share links don't work on the AgEnD computer: AgEnD has no cloudflared for its system.",
    download: "cloudflared couldn't be downloaded. Check the AgEnD computer's internet connection, then try again.",
    checksum: "The downloaded cloudflared didn't match its checksum, so it was deleted. Try again later.",
    program: "cloudflared couldn't be installed or started on the AgEnD computer. The reason is in the AgEnD log.",
    other: "The share link's tunnel did not start. Try again later.",
  },
  "zh-TW": {
    unsupported: "AgEnD 電腦無法使用分享連結：AgEnD 沒有這個系統可用的 cloudflared。",
    download: "無法下載 cloudflared。請檢查 AgEnD 電腦的網路連線，再試一次。",
    checksum: "下載的 cloudflared 與校驗碼不符，已刪除，請稍後再試。",
    program: "無法在 AgEnD 電腦安裝或啟動 cloudflared，原因記錄在 AgEnD 的日誌。",
    other: "分享連結的通道沒有啟動，請稍後再試。",
  },
});
const SENTENCE = new Map([["unsupported-platform", "unsupported"], ["download-failed", "download"], ["checksum-mismatch", "checksum"],
  ["install-failed", "program"], ["spawn-failed", "program"]]);
export const tunnelText = (reason) => t(`shareTunnel.${SENTENCE.get(reason) ?? "other"}`);
