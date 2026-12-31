/**
 * S-362: why a Settings → Hub connection was refused or held, for the words its own dictionaries lacked — a member port this
 * computer cannot reach, and the Fleet's own refusals (snake_case codes). A module of its own, so a tab that kept an older
 * hub-company-join-strings.js / hub-join-one-strings.js still has every new word.
 */
import { register, t } from "/assets/app-i18n.js";
import { reachMessage } from "./settings-hub-join-reach.js";
register("joinRefusal", {
  en: {
    memberUnreachable: "This Fleet can't reach {0}, the address the Hub uses to connect Fleets. The Hub web page may still open while this port is blocked. Ask your network administrator to let the AgEnD computer reach {0}, then press Cancel connection and start again.",
    memberUnreachableRecover: "This Fleet can't reach {0}, the address the Hub uses to connect Fleets. The Hub may already have this request. If it stays blocked, ask your network administrator to open it. Once the AgEnD computer can reach {0}, press Recover this connection.",
    privateSession: "Connecting to a Hub needs an administrator signed in on the AgEnD computer's own dashboard, or a verified administrator over the fixed public link. Sign in there, then start again from Settings → Hub.",
    verifyFirst: "Connecting to a Hub needs a verified administrator. Authorize this browser, then try again.",
    adminConfirmation: "The administrator confirmation didn't finish or has expired. Start again from Settings → Hub.",
  },
  "zh-TW": {
    memberUnreachable: "這個 Fleet 連不上 {0}，這是 Hub 用來連接 Fleet 的位址。這個連接埠被擋住時，Hub 網頁仍可能正常開啟。請網路管理員讓 AgEnD 電腦能連到 {0}，再按「取消連接」並重新開始。",
    memberUnreachableRecover: "這個 Fleet 連不上 {0}，這是 Hub 用來連接 Fleet 的位址。Hub 可能已經收到這次請求。如果一直連不上，請網路管理員開放。等 AgEnD 電腦能連到 {0} 後，請按「恢復這次連接」。",
    privateSession: "連接 Hub 需要管理員在 AgEnD 電腦自己的儀表板登入，或由已驗證的管理員透過固定連結操作。請在那裡登入，再從「設定 → Hub」重新開始。",
    verifyFirst: "連接 Hub 需要已驗證的管理員。請先授權這個瀏覽器，再試一次。",
    adminConfirmation: "管理員確認沒有完成，或已經過期。請從「設定 → Hub」重新開始。",
  },
});
const jr = (key, ...args) => t(`joinRefusal.${key}`, ...args);
/**
 * The code a refused Settings request carries: a held replay's bounded outcome detail (`apply_rejected: <code>`, the Fleet's
 * own codes are snake_case), else the answer's own `error`.
 */
export function refusalCode(result) {
  const detail = result?.confirmed?.outcome?.detail, match = typeof detail === "string" && /^apply_rejected: ([a-z0-9_-]{1,64})$/.exec(detail);
  return match ? match[1] : result?.body?.error;
}
/** The words for a code this module knows (a held view's reason, or a refused request's code), else null. */
export function refusalMessage(code, view) {
  return code === "member-unreachable" ? jr("memberUnreachable", hostOf(view?.memberOrigin))
    : code === "member-unreachable-recover" ? jr("memberUnreachableRecover", hostOf(view?.memberOrigin)) : code === "private_session_required" ? jr("privateSession")
    : code === "verified_admin_required" ? jr("verifyFirst")   // #6243: over the fixed public link
    : code === "admin_confirmation_required" ? jr("adminConfirmation")
    // S-363: the member port's own certificate and the Hub's 503 name the member address; a Start's reach refusal the typed one.
    : reachMessage(code, hostOf(/^(?:member-|hub-)/.test(code ?? "") ? view?.memberOrigin : view?.address ?? view?.webOrigin));
}
/** host[:port] of an origin, to name it to the person (an unparsable one as given). */
function hostOf(origin) {
  try { return new URL(origin).host; } catch { return typeof origin === "string" ? origin : ""; }
}
