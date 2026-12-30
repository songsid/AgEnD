/**
 * S-363 (M-4266): the words for a company join that could not reach the Hub as itself — a redirect answered instead of
 * the Hub (a network sign-in page, a proxy), a member port answering with a certificate that is not the Hub's (TLS
 * inspection), the Hub's own "restarting or updating" — and a Start refused before anything was sent, with the probe's
 * own words for its reason, or one this computer could not save (local-write). A module of its own, so a tab that kept an older strings module still has every new word.
 */
import { register, t } from "/assets/app-i18n.js";
import { j1 } from "./hub-join-one-strings.js";
register("joinReach", {
  en: {
    redirect: "{0} answered with a redirect instead of the Hub. A network sign-in page or a proxy may be in the way. Open {0} in a browser on the AgEnD computer, finish any network sign-in, then try again.",
    memberCertificate: "{0}, the address the Hub uses to connect Fleets, answered with a certificate that is not the Hub's. Something on the network between the AgEnD computer and the Hub, such as TLS inspection, may be answering in its place. Ask your network administrator to let that computer reach {0} directly, then press Cancel connection and start again.",
    memberCertificateRecover: "{0}, the address the Hub uses to connect Fleets, answered with a certificate that is not the Hub's. Something on the network between the AgEnD computer and the Hub, such as TLS inspection, may be answering in its place. The Hub may already have this request. Once that computer can reach {0} directly, press Recover this connection.",
    hubUnavailable: "The Hub is restarting or updating and can't take this connection right now. Wait a minute, then press Cancel connection and start again.",
    hubUnavailableRecover: "The Hub is restarting or updating. The Hub may already have this request. Wait a minute, then press Recover this connection.",
    localWrite: "This Fleet couldn't save this connection attempt on the AgEnD computer. Check that the disk has free space and that AgEnD can write to its folder, then start again.",
  },
  "zh-TW": {
    redirect: "{0} 回應的是轉址，而不是 Hub。可能有網路登入頁或 Proxy 擋在中間。請在 AgEnD 電腦的瀏覽器開啟 {0}，完成網路登入後再試一次。",
    memberCertificate: "{0} 是 Hub 用來連接 Fleet 的位址，但它回應的憑證不是 Hub 的。AgEnD 電腦和 Hub 之間的網路設備（例如 TLS 檢查）可能代替 Hub 回應。請網路管理員讓那台電腦能直接連到 {0}，再按「取消連接」並重新開始。",
    memberCertificateRecover: "{0} 是 Hub 用來連接 Fleet 的位址，但它回應的憑證不是 Hub 的。AgEnD 電腦和 Hub 之間的網路設備（例如 TLS 檢查）可能代替 Hub 回應。Hub 可能已經收到這次請求。等那台電腦能直接連到 {0} 後，請按「恢復這次連接」。",
    hubUnavailable: "Hub 正在重新啟動或更新，暫時無法接受這次連接。請等一分鐘，再按「取消連接」並重新開始。",
    hubUnavailableRecover: "Hub 正在重新啟動或更新。Hub 可能已經收到這次請求。請等一分鐘，再按「恢復這次連接」。",
    localWrite: "這個 Fleet 無法在 AgEnD 電腦上儲存這次連接的資料。請確認磁碟還有空間，且 AgEnD 能寫入它的資料夾，然後再重新開始。",
  },
});
const jx = (key, ...args) => t(`joinReach.${key}`, ...args);
/** Held reasons said by this module that keep Cancel and start again (no Recover: nothing reached the Hub). */
export const REACH_START_AGAIN = Object.freeze(["member-certificate", "hub-unavailable"]);
/**
 * The words for a reach code, else null: a held view's reason (member-certificate, hub-unavailable, each with -recover),
 * a probe's redirect, or a Start refused before anything was sent (reach-<probe reason>). `host` names the address.
 */
export function reachMessage(code, host) {
  switch (code) {
    case "redirect": case "reach-redirect": return jx("redirect", host);
    case "reach-unreachable": return j1("E3", host);
    case "reach-certificate": return j1("E4", host);
    case "reach-not-hub": return j1("E5", host);
    case "member-certificate": return jx("memberCertificate", host);
    case "member-certificate-recover": return jx("memberCertificateRecover", host);
    case "hub-unavailable": return jx("hubUnavailable");
    case "hub-unavailable-recover": return jx("hubUnavailableRecover");
    case "local-write": return jx("localWrite");
    default: return null;
  }
}
