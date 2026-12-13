// M-4298: Settings → Accounts → a setup-token profile's "Usage sign-in" line. A normal Claude sign-in, in a folder of its
// own, used only to read the account's usage (per-model limits such as Fable included); the agents keep running on the
// setup-token. The server (usage/claude-usage-signin.ts) decides and runs; this line shows the state and asks:
// - Connect / Sign in again: the dashboard's sign-in window with `usage: true` (backend-signin.js openUsageSignIn).
// - Disconnect: `claude auth logout` in its folder, then the folder goes (POST /ui/accounts/claude-usage).
// - Keep connection alive: on unless turned off; when the access token is due, `claude auth status` in its own folder.
// - "May end on <date>" within 3 days of the stored end; "has ended" once the login was refused; "looks like a different
//   account" when its weekly usage does not match the agents' own (Usage then shows the agents' numbers).
// Its own words and module: a tab that loaded an older accounts-view.js never shows it.
import { html, useEffect, useRef, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { toast } from "/assets/ui-toast.js";
import { InfoTip } from "./settings-shared.js";
import { dateTimeText } from "/assets/clock-text.js";
import { openUsageSignIn } from "./backend-signin.js";

register("accountsUsageSignin", {
  en: {
    label: "Usage sign-in",
    hint: "A normal Claude sign-in used only to read this account's usage, per-model limits such as Fable included. The agents keep running on the setup-token, and nothing is ever sent to a model with this sign-in.",
    connect: "Connect", reconnect: "Sign in again", disconnect: "Disconnect",
    connected: "Connected", notConnected: "Not connected", plan: "Plan: {0}",
    endsSoon: "This usage sign-in may end on {0}. Sign in again to keep reading usage.",
    pending: "Renewal pending",
    pendingHint: "Claude hasn't renewed this usage sign-in yet. You can sign in again to see your plan and model limits.",
    ended: "This usage sign-in has ended. Sign in again to read usage.",
    different: "This sign-in looks like a different account from the agents' setup-token, so Usage shows the agents' own numbers. Check the account, or disconnect it.",
    keepAlive: "Keep connection alive",
    keepAliveHint: "Before the usage sign-in expires, AgEnD runs Claude Code's status check in the separate usage folder. This sends no model request.",
    on: "Keep connection alive is on.", off: "Keep connection alive is off.", failed: "That didn't work. Try again.",
    disconnected: "Usage sign-in disconnected.",
  },
  "zh-TW": {
    label: "用量登入",
    hint: "一般的 Claude 登入，只用來讀取這個帳號的用量，包括 Fable 等各模型的限制。Agent 繼續用 setup-token 執行，這個登入不會對模型送出任何請求。",
    connect: "連接", reconnect: "重新登入", disconnect: "中斷連接",
    connected: "已連接", notConnected: "未連接", plan: "方案：{0}",
    endsSoon: "這個用量登入可能會在 {0} 結束。重新登入才能繼續讀取用量。",
    pending: "等待更新",
    pendingHint: "Claude 尚未更新這個用量登入。你可以重新登入，查看方案和各模型的限額。",
    ended: "這個用量登入已結束。重新登入才能讀取用量。",
    different: "這個登入看起來和 Agent 的 setup-token 不是同一個帳號，所以「用量」顯示的是 Agent 自己的數字。請檢查帳號，或中斷連接。",
    keepAlive: "保持連接",
    keepAliveHint: "用量登入到期前，AgEnD 會在獨立的用量資料夾裡執行 Claude Code 的狀態檢查。這不會向模型送出請求。",
    on: "已開啟保持連接。", off: "已關閉保持連接。", failed: "沒有成功，請再試一次。",
    disconnected: "已中斷用量登入。",
  },
});
const tu = (k, ...v) => t(`accountsUsageSignin.${k}`, ...v);
const stamp = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? "" : dateTimeText(d); };

/** POST a change; true when the server took it. */
export async function postUsageSignin(body, fetchImpl = fetch) {
  try {
    const r = await fetchImpl("/ui/accounts/claude-usage", { method: "POST", credentials: "same-origin", cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return r.ok;
  } catch { return false; }
}

/** The row's usage sign-in line. `onSaved`: read the view again (accounts-view.js passes a fresh read). */
export function UsageSigninLine({ row, onSaved, blocked = false }) {
  const u = row && row.usageSignin;
  const [busy, setBusy] = useState(false);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  if (!u || !row.profile) return null;
  const act = async (body, okText) => {
    if (busy) return;
    setBusy(true);
    try {
      const ok = await postUsageSignin({ profile: row.profile, ...body });
      if (!live.current) return;
      toast(ok ? okText : tu("failed"), ok);
      if (ok && typeof onSaved === "function") { try { await onSaved(); } catch { /* the next read shows it */ } }
    } finally { if (live.current) setBusy(false); }
  };
  const state = u.ended ? "ended" : u.renewalPending ? "pending" : u.connected ? "connected" : "none";
  const needsSignIn = state !== "connected" || u.endsSoon === true;
  return html`<div class="s-account-usage-signin" data-usage-signin=${state}>
    <span class="s-usage-signin-head"><strong>${tu("label")}</strong><${InfoTip} text=${tu("hint")} name=${tu("label")} />
      <span class=${`tag s-auth-state is-${state === "connected" ? "usable" : state === "ended" ? "not_signed_in" : "unknown"}`}>${state === "connected" ? tu("connected") : state === "pending" ? tu("pending") : tu("notConnected")}</span>
      ${u.plan ? html`<small>${tu("plan", u.plan)}</small>` : null}</span>
    <span class="s-actions">
      ${needsSignIn ? html`<button type="button" class=${state === "connected" ? "btn btn-sm" : "btn btn-sm btn-primary"} disabled=${busy || blocked} onClick=${() => openUsageSignIn(row.profile)}>${state === "none" ? tu("connect") : tu("reconnect")}</button>` : null}
      ${state !== "none" ? html`<button type="button" class="btn btn-sm btn-ghost" disabled=${busy} onClick=${() => act({ disconnect: true }, tu("disconnected"))}>${tu("disconnect")}</button>` : null}
    </span>
    ${state === "pending" ? html`<p class="note" data-usage-signin-pending>${tu("pendingHint")}</p>` : null}
    ${state === "ended" ? html`<p class="note" data-usage-signin-ended>${tu("ended")}</p>` : null}
    ${state === "connected" && u.endsSoon && u.endsAt ? html`<p class="note" data-usage-signin-ends-soon>${tu("endsSoon", stamp(u.endsAt))}</p>` : null}
    ${state === "connected" && u.seat === "different" ? html`<p class="note" data-usage-signin-different>${tu("different")}</p>` : null}
    ${state !== "none" ? html`<label class="check"><input class="s-ui-toggle" type="checkbox" role="switch" checked=${u.keepAlive !== false} disabled=${busy}
        onChange=${(e) => { const on = e.currentTarget.checked; act({ keepAlive: on }, tu(on ? "on" : "off")); }} /><span>${tu("keepAlive")}</span></label>
      <${InfoTip} text=${tu("keepAliveHint")} name=${tu("keepAlive")} />` : null}
  </div>`;
}
