// M-4298: Settings → Accounts → a setup-token profile's "Usage sign-in" line. A normal Claude sign-in, in a folder of its
// own, used to read the account's usage (per-model limits such as Fable included); the agents keep running on the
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
    defaultHint: "Only used to read usage. Agents keep using the setup-token.",
    subscription: "Usage source: subscription sign-in", agent: "Usage source: agent status line",
    unconfirmed: "AgEnD can't confirm whether this sign-in and the setup-token belong to the same account.",
    hint: "A normal Claude sign-in used to read this account's usage, per-model limits such as Fable included. The agents keep using the setup-token. Automatic checks never send model requests.",
    connect: "Connect", reconnect: "Sign in again", disconnect: "Disconnect",
    connected: "Connected", notConnected: "Not connected", plan: "Plan: {0}",
    endsSoon: "This usage sign-in may end on {0}. Sign in again to keep reading usage.",
    renew: "Renew now",
    renewHint: "AgEnD checks the usage sign-in first. If it hasn't renewed, Claude Haiku gets one request to reply OK.",
    renewCost: "This uses a little of your quota.",
    renewed: "Usage sign-in renewed.",
    stillPending: "Renewal is still pending. Sign in again to see your plan and model limits.",
    required: "Sign in again",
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
    defaultHint: "只用來讀取用量。Agent 仍使用 setup-token。",
    subscription: "用量來源：訂閱登入", agent: "用量來源：Agent 狀態列",
    unconfirmed: "目前無法確認這個登入和 setup-token 是否屬於同一個帳號。",
    hint: "一般的 Claude 登入，用來讀取這個帳號的用量，包括 Fable 等各模型的限制。Agent 繼續使用 setup-token。自動檢查不會向模型送出請求。",
    connect: "連接", reconnect: "重新登入", disconnect: "中斷連接",
    connected: "已連接", notConnected: "未連接", plan: "方案：{0}",
    endsSoon: "這個用量登入可能會在 {0} 結束。重新登入才能繼續讀取用量。",
    renew: "立即更新",
    renewHint: "AgEnD 會先檢查用量登入。如果還沒更新，會請 Claude Haiku 回覆一次 OK。",
    renewCost: "這會用掉少量額度。",
    renewed: "用量登入已更新。",
    stillPending: "用量登入仍在等待更新。請重新登入，查看方案和各模型的限額。",
    required: "需要重新登入",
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

/** Renewal returns the verified result. Other changes return a boolean. */
export async function postUsageSignin(body, fetchImpl = fetch) {
  try {
    const r = await fetchImpl("/ui/accounts/claude-usage", { method: "POST", credentials: "same-origin", cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (body.renew && r.ok) {
      const { result } = await r.json();
      return ["renewed", "pending", "ended"].includes(result) ? result : false;
    }
    return r.ok;
  } catch { return false; }
}

/** The row's usage sign-in line. `onSaved`: read the view again (accounts-view.js passes a fresh read). */
export function UsageSigninLine({ row, onSaved, blocked = false }) {
  const u = row && row.usageSignin;
  const [busy, setBusy] = useState(false);
  const live = useRef(true);
  const [retry, setRetry] = useState(false);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const target = u?.defaultTarget || row?.profile;
  if (!u || !target) return null;
  const act = async (body, okText) => {
    if (busy) return;
    setBusy(true);
    try {
      const ok = await postUsageSignin({ profile: target, ...body });
      if (!live.current) return;
      if (body.renew && ok) {
        setRetry(ok !== "renewed");
        toast(tu(ok === "renewed" ? "renewed" : ok === "ended" ? "ended" : "stillPending"), ok === "renewed");
      } else toast(ok ? okText : tu("failed"), !!ok);
      if (ok && typeof onSaved === "function") { try { await onSaved(); } catch { /* the next read shows it */ } }
    } finally { if (live.current) setBusy(false); }
  };
  const state = u.ended ? "ended" : u.renewalPending ? "pending" : u.connected ? "connected" : "none";
  // M-5059: a pending Default sign-in can be renewed, as a named one; only an ended one requires signing in again.
  const required = u.defaultTarget && state === "ended";
  const needsSignIn = state !== "connected" || u.endsSoon === true || (retry && u.canRenew);
  return html`<div class="s-account-usage-signin s-account-title-bar" data-usage-signin=${state}>
    <span class="s-usage-signin-head s-account-title-left">
      <span class="s-usage-signin-label" data-usage-signin-pending=${state === "pending" ? "" : null}>
        <strong>${tu("label")}</strong>
        <${InfoTip} text=${state === "pending" && !required ? html`<span>${tu("pendingHint")}</span><span>${tu("hint")}</span>` : tu("hint")} name=${tu("label")} />
      </span>
      <span class=${`tag s-auth-state is-${state === "connected" ? "usable" : state === "ended" ? "not_signed_in" : "unknown"}`}>${required ? tu("required") : state === "connected" ? tu("connected") : state === "pending" ? tu("pending") : tu("notConnected")}</span>
      ${u.plan ? html`<small>${tu("plan", u.plan)}</small>` : null}</span>
    <span class="s-actions">
      ${u.canRenew ? html`<button type="button" class="btn btn-sm btn-primary" data-usage-renew disabled=${busy || blocked} onClick=${() => act({ renew: true })}>${tu("renew")}</button>` : null}
      ${needsSignIn ? html`<button type="button" class=${u.canRenew || state === "connected" ? "btn btn-sm" : "btn btn-sm btn-primary"} disabled=${busy || blocked} onClick=${() => openUsageSignIn(target)}>${state === "none" ? tu("connect") : tu("reconnect")}</button>` : null}
      ${state !== "none" ? html`<button type="button" class="btn btn-sm btn-ghost" disabled=${busy} onClick=${() => act({ disconnect: true }, tu("disconnected"))}>${tu("disconnect")}</button>` : null}
      ${u.canRenew ? html`<span class="s-usage-signin-cost" data-usage-renew-hint>
        <small>${tu("renewCost")}</small><${InfoTip} text=${tu("renewHint")} name=${tu("renew")} />
      </span>` : null}
    </span>
    ${u.defaultTarget ? html`<p class="note">${tu("defaultHint")}</p>` : null}
    ${u.meterSource ? html`<p class="note">${tu(u.meterSource)}</p>` : null}
    ${u.unconfirmed ? html`<p class="note">${tu("unconfirmed")}</p>` : null}
    ${state === "ended" ? html`<p class="note" data-usage-signin-ended>${tu("ended")}</p>` : null}
    ${state === "connected" && u.endsSoon && u.endsAt ? html`<p class="note" data-usage-signin-ends-soon>${tu("endsSoon", stamp(u.endsAt))}</p>` : null}
    ${state === "connected" && u.seat === "different" ? html`<p class="note" data-usage-signin-different>${tu("different")}</p>` : null}
    ${state !== "none" ? html`<div class="s-usage-signin-keep"><label class="check"><input class="s-ui-toggle" type="checkbox" role="switch" checked=${u.keepAlive !== false} disabled=${busy}
        onChange=${(e) => { const on = e.currentTarget.checked; act({ keepAlive: on }, tu(on ? "on" : "off")); }} /><span>${tu("keepAlive")}</span></label>
      <${InfoTip} text=${tu("keepAliveHint")} name=${tu("keepAlive")} /></div>` : null}
  </div>`;
}
