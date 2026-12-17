// S-327: Settings → Advanced → "Version and update" — Go back, one step, to the version before the latest update
// (update-transaction-m3770.md §5.7). A module of its own (the module-skew rule): settings-update.js imports it and passes
// what it needs from app-update.js (`deps`), so a tab still holding an older app-update.js keeps working.
// The server's GET /ui/update names the offer (`goBack`); the confirmation reads what Go back sets aside
// (GET /ui/update/go-back?attempt=) and names it — AgEnD's data returns to the update's date (#4480: "names what is lost").
// POST /ui/update/go-back starts it, like Update now: the progress is GET /ui/update's.
import { html } from "/assets/app-html.js";
import { register, t, lang } from "/assets/app-i18n.js";
import { confirmDialog } from "/assets/ui-confirm.js";
import { toast } from "/assets/ui-toast.js";
import { dateTimeText } from "/assets/clock-text.js";

register("goback", {
  en: {
    row: "Go back", until: "You can go back to v{0} until {1}.", button: "Go back to v{0}",
    confirmTitle: "Go back to v{0}?", confirmGo: "Go back and restart",
    confirmBody: "AgEnD returns to v{0}, and its data returns to how it was on {1}, just before v{2} was installed.",
    confirmMoved: "Changes made since then are moved aside, and AgEnD stops using them.",
    confirmNone: "Nothing has changed in AgEnD's data since then.",
    confirmRestart: "AgEnD restarts. Every Agent stops briefly and comes back on its own.",
    confirmSignin: "Browsers that signed in after v{0} was installed will need to sign in again. Sign-outs made since then stay in effect.",
    setAside: "Moved aside ({0})",
    started: "Started going back to v{0}.", unavailable: "Go back isn't available any more.", failed: "Going back could not be started: {0}",
    why_stopping: "AgEnD is stopping.", why_unreadable: "what it would move aside can't be read.", why_unrecorded: "its progress couldn't be recorded.",
    why_admin: "only a Fleet admin can go back.", why_network: "AgEnD couldn't be reached.", why_other: "AgEnD didn't finish the request.",
    running: "An update is already running.",
    changed: "What Go back moves aside has changed. Check it again.",
    // M-4664: why Go back is never offered here (this Fleet's updates take the previous path, with no trial).
    prev_default: "The default updater doesn't offer Go back.",
    prev_manual: "Go back isn't offered here: this Fleet was started by hand, so it updates the previous way.",
    prev_mac: "Go back isn't offered here: a macOS service install updates the previous way.",
    prev_approvals: "Go back isn't offered here: with request-based contact approvals on, this Fleet updates the previous way.",
  },
  "zh-TW": {
    row: "退回", until: "{1} 前可以退回 v{0}。", button: "退回 v{0}",
    confirmTitle: "退回 v{0}？", confirmGo: "退回並重新啟動",
    confirmBody: "AgEnD 會回到 v{0}，資料也會回到 {1} 安裝 v{2} 之前的樣子。",
    confirmMoved: "之後的變更會移到一旁，AgEnD 不再使用。",
    confirmNone: "在那之後，AgEnD 的資料都沒有變更。",
    confirmRestart: "AgEnD 會重新啟動，所有 Agent 會短暫停下，之後自動回來。",
    confirmSignin: "安裝 v{0} 之後才登入的瀏覽器需要重新登入。在那之後登出的瀏覽器也會維持登出。",
    setAside: "移到一旁的項目（{0}）",
    started: "已開始退回 v{0}。", unavailable: "已經不能退回了。", failed: "無法開始退回：{0}",
    why_stopping: "AgEnD 正在停止。", why_unreadable: "讀不到會移到一旁的項目。", why_unrecorded: "無法記錄進度。",
    why_admin: "只有 Fleet 管理員可以退回。", why_network: "連不上 AgEnD。", why_other: "AgEnD 沒有完成這個要求。",
    running: "已經有一個更新在進行中。",
    changed: "會移到一旁的項目有變動，請再確認一次。",
    prev_default: "預設的更新方式不提供退回。",
    prev_manual: "這裡不提供退回：這個 Fleet 是手動啟動的，會用原本的方式更新。",
    prev_mac: "這裡不提供退回：macOS 服務安裝會用原本的方式更新。",
    prev_approvals: "這裡不提供退回：這個 Fleet 已開啟「依請求核准聯絡」，會用原本的方式更新。",
  },
});

/** The web sign-in files Go back filters (src/update-restore-web-signin.ts): one of them set aside means a sign-in changed. */
const WEB_SIGNIN_FILES = ["web-sessions.json", "web-devices.json", "web-authorizations.json", "web-authority.json"];

function when(ms) {
  try { return dateTimeText(ms, { dateStyle: "medium", timeStyle: "short" }, lang() === "zh-TW" ? "zh-TW" : "en-US"); } catch { return ""; }
}
/** The date kept on one line inside a sentence (the confirmation's). */
const whenWhole = ms => when(ms).replace(/ /g, "\u00a0");

/** The offered step back from GET /ui/update's `goBack` (null: none offered, or an older server). */
export function goBackEntry(info) {
  const e = info && info.admin && info.goBack && info.goBack.eligible;
  return e && typeof e.attemptId === "string" && typeof e.from === "string" ? e : null;
}

/** The card's row: what Go back returns to and until when, and its button. `deps`: { busy, refresh, setStarting }. */
export function GoBackRow({ info, deps }) {
  const e = goBackEntry(info);
  if (!e) {
    // M-4664: no offer because this Fleet's updates take the previous path: one plain line says so (an admin's view only).
    const path = info && info.admin && info.goBack && info.goBack.previousPath;
    return ["default", "manual", "mac", "approvals"].includes(path) ? html`<p class="note muted s-goback-note" data-goback-previous=${path}>${t(`goback.prev_${path}`)}</p>` : null;
  }
  return html`<dl class="s-goback">
      <dt>${t("goback.row")}</dt><dd>${t("goback.until", e.from, when(e.expiresAt))}</dd>
    </dl>
    <div class="s-update-row">
      <button type="button" class="btn" disabled=${deps.busy} onClick=${() => { void goBack(e, deps); }}>${t("goback.button", e.from)}</button>
    </div>`;
}

/** Why a request was refused, in words (never a code): the leader's copy rule. */
function why(res, body) {
  const code = body && body.error;
  if (!res) return t("goback.why_network");
  if (code === "stopping") return t("goback.why_stopping");
  if (code === "go_back_unreadable") return t("goback.why_unreadable");
  if (code === "progress_not_recorded") return t("goback.why_unrecorded");
  if (res.status === 401 || res.status === 403) return t("goback.why_admin");
  return t("goback.why_other");
}

/** The one confirmation, naming what is set aside, then the start. */
export async function goBack(e, deps) {
  let changes = null, res = null;
  try {
    res = await fetch(`/ui/update/go-back?attempt=${encodeURIComponent(e.attemptId)}`, { cache: "no-store" });
    changes = await res.json().catch(() => null);
  } catch { changes = null; }
  if (!res || !res.ok || !changes || !Array.isArray(changes.changed) || changes.attemptId !== e.attemptId) {
    toast(res && res.status === 409 && !(changes && changes.error === "go_back_unreadable") ? t("goback.unavailable") : t("goback.failed", why(res, changes)), false);
    await deps.refresh();
    return { ok: false };
  }
  const changed = changes.changed.map(String);
  // S-334: web sign-ins come back as they were before the update, minus any withdrawn since (update-restore-web-signin.ts).
  const signins = changed.some(n => WEB_SIGNIN_FILES.includes(n));
  const yes = await confirmDialog({ title: t("goback.confirmTitle", changes.from), confirmLabel: t("goback.confirmGo", changes.from), danger: true,
    // The "moved aside" sentence only when something is (with nothing, it would contradict the next line).
    message: [t("goback.confirmBody", changes.from, whenWhole(changes.committedAt), e.version) + (changed.length ? (lang() === "zh-TW" ? "" : " ") + t("goback.confirmMoved") : ""),
      changed.length ? null : t("goback.confirmNone"), signins ? t("goback.confirmSignin", e.version) : null, t("goback.confirmRestart")].filter(Boolean).join("\n\n"),
    more: changed.length ? { label: t("goback.setAside", changed.length), lines: changed } : null });
  if (!yes) return { ok: false };
  deps.setStarting(true);
  const key = `go-back-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  let body = null;
  res = null;
  try {
    res = await fetch("/ui/update/go-back", { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": key },
      body: JSON.stringify({ confirm: "go-back-agend", attemptId: e.attemptId, setAside: changed }) });
    try { body = await res.json(); } catch { body = null; }
  } catch { res = null; }
  deps.setStarting(false);
  // Prism #4896 P2-1: more would be moved aside than this confirmation showed: say so and ask again with the fresh list.
  if (body && body.error === "go_back_changed") { toast(t("goback.changed"), false); return goBack(e, deps); }
  if (res && res.status === 202) toast(t("goback.started", e.from));
  else if (body && body.error === "update_running") toast(t("goback.running"), false);
  else if (body && body.error === "go_back_unavailable") toast(t("goback.unavailable"), false);
  else toast(t("goback.failed", why(res, body)), false);
  await deps.refresh();
  return { ok: !!res && res.status === 202 };
}
