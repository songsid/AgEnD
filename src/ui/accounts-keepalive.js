// #3292: Settings → Accounts → "Keep sign-in alive", one line under a Claude Code, Codex or (AGEND-119) Antigravity row (signin-keepalive.ts on the
// server decides and runs; this page only shows and asks). A module of its own with its own words and stylesheet: a tab
// that loaded an older accounts-view.js never shows it, and it never meets an older cached strings file or accounts.css.
// - The switch: once a day AgEnD renews this sign-in when no agent or room is using it — `claude auth status` / Codex's
//   app-server, no model request.
// - Claude Code only, once switched on: allow one tiny request on the smallest model when that check did not renew it.
// - One line at the foot of the account's box. What each switch does is the settings pages' own ⓘ after it (`InfoTip`, settings-shared.js: shown on
//   hover or focus, pinned by a tap — so a phone has it too — and closed by Esc or a click elsewhere; a layer over the box, it moves nothing).
// - What it knows: when the sign-in ends (Claude Code: a fixed date renewing cannot move), and the last check's result.
import { html, useEffect, useRef, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { toast } from "/assets/ui-toast.js";
import { InfoTip } from "./settings-shared.js";
import { assetUrl } from "/assets/asset-url.js";
import { dateTimeText } from "/assets/clock-text.js";

register("accountsKeepAlive", {
  en: {
    label: "Keep connection alive",
    hint_claude: "Once a day, if no agent is using it, AgEnD renews this connection with Claude Code's own status check. No model request.",
    hint_codex: "Once a day, if no agent is using it, AgEnD renews this connection through Codex's own refresh. No model request.",
    hint_antigravity: "About once an hour, when the access token is close to lapsing and no agent is using it, AgEnD runs `agy models` for this account, which renews the token. That is what keeps its usage current. No model request.",
    fallback: "Backup renewal (a tiny request if the status check doesn't renew)",
    fallbackHint: "When the regular status check can't extend the sign-in, allow one very short request on the smallest model (a few dozen tokens) to keep it connected.",
    plan: "Plan: {0}", last: "Last check {0}: {1}",
    o_refreshed: "renewed", o_fallback_refreshed: "renewed with the small request", o_not_needed: "still valid", o_checked: "connected",
    o_in_use: "in use, kept alive by its agents", o_unsupported: "nothing to renew (an API key)", o_keyring: "kept in the system keyring: nothing here to renew", o_not_renewed: "checked, Claude Code renews it when next used",
    o_needs_sign_in: "needs reconnecting", o_transient: "couldn't reach the service; will try again later",
    standby: "On standby: its agents renew this sign-in while they work. Keep connection alive checks it once they've all been idle for an hour, and takes over when no agent uses this account.",
    standby_named: "On standby: its agents ({0}) renew this sign-in while they work. Keep connection alive checks it once they've all been idle for an hour, and takes over when no agent uses this account.",
    idle_look: "Checked {0} while they were all idle: still signed in.",
    codexInUse: "An agent is still using this account.",
    takeover: "No agent uses this account now. Keep connection alive takes over at its next check, within the hour.",
    standby_launched: "On standby: {0} still run on this sign-in (they started before their account setting changed) and renew it while they work. Keep connection alive checks it once they've all been idle for an hour, and takes over when they stop using it.",
    on: "Keep connection alive is on.", off: "Keep connection alive is off.", failed: "That didn't work. Try again.",
  },
  "zh-TW": {
    label: "保持連接",
    hint_claude: "沒有 Agent 使用時，AgEnD 每天用 Claude Code 自己的狀態檢查續期這個連接一次。不會呼叫模型。",
    hint_codex: "沒有 Agent 使用時，AgEnD 每天透過 Codex 自己的刷新續期這個連接一次。不會呼叫模型。",
    hint_antigravity: "沒有 Agent 使用、而且存取權杖快過期時，AgEnD 大約每小時替這個帳號執行一次 `agy models`，它會更新權杖，用量才不會顯示（未更新）。不會呼叫模型。",
    fallback: "備援續期（狀態檢查未續期時改送極小請求）",
    fallbackHint: "當一般狀態檢查未能延長登入效期時，允許改用最小模型送一次極短請求（約數十 token）來維持連接。",
    plan: "方案：{0}", last: "上次檢查 {0}：{1}",
    o_refreshed: "已續期", o_fallback_refreshed: "已用小請求續期", o_not_needed: "仍有效", o_checked: "已連接",
    o_in_use: "使用中，由它的 Agent 保持連接", o_unsupported: "沒有需要續期的（API 金鑰）", o_keyring: "憑證存在系統鑰匙圈，這裡沒有可續期的檔案", o_not_renewed: "已檢查，Claude Code 下次使用時會續期",
    o_needs_sign_in: "需要重新連接", o_transient: "連不上服務；稍後會再試",
    standby: "待命中：它的 Agent 運作時會自行續期這個登入。它們都閒置一小時後，保持連接會檢查這個登入，沒有 Agent 使用這個帳號時就由它接手。",
    standby_named: "待命中：它的 Agent（{0}）運作時會自行續期這個登入。它們都閒置一小時後，保持連接會檢查這個登入，沒有 Agent 使用這個帳號時就由它接手。",
    idle_look: "{0} 在它們都閒置時檢查過：仍然登入中。",
    codexInUse: "這個帳號仍有 Agent 在使用。",
    takeover: "現在沒有 Agent 使用這個帳號。保持連接會在一小時內的下次檢查接手。",
    standby_launched: "待命中：{0} 仍在使用這個登入（它們在帳號設定改變前就已啟動），運作時會自行續期。它們都閒置一小時後，保持連接會檢查這個登入，它們不再使用時就由它接手。",
    on: "已開啟保持連接。", off: "已關閉保持連接。", failed: "沒有成功，請再試一次。",
  },
});
const tk = (k, ...v) => t(`accountsKeepAlive.${k}`, ...v);
/** The words that say what the switch does for a CLI. */
function hintKey(backend) {
  if (backend === "claude-code") return "hint_claude";
  if (backend === "antigravity") return "hint_antigravity";
  return "hint_codex";
}
const WARN_MS = 10 * 86_400_000;

/** This control's stylesheet, linked once (an older accounts.css has no rules for it). */
export function linkKeepAliveCss(doc = typeof document !== "undefined" ? document : null) {
  try {
    if (!doc || !doc.head || doc.querySelector('link[data-accounts-keepalive-css="1"]')) return;
    const link = doc.createElement("link");
    link.setAttribute("rel", "stylesheet"); link.setAttribute("href", assetUrl("/assets/accounts-keepalive.css")); link.setAttribute("data-accounts-keepalive-css", "1");
    doc.head.appendChild(link);
  } catch { /* the control still works without it */ }
}

const stamp = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? "" : dateTimeText(d); };

/** POST the setting; the server answers ok or a refusal code. */
export async function saveKeepAlive(row, enabled, fallback, fetchImpl = fetch) {
  try {
    const r = await fetchImpl("/ui/accounts/keep-alive", { method: "POST", credentials: "same-origin", cache: "no-store", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ backend: row.backend, profile: row.profile || null, enabled: !!enabled, ...(row.backend === "claude-code" ? { fallback: !!fallback } : {}) }) });
    return r.ok;
  } catch { return false; }
}

/** The row's keep-alive line. `onSaved`: read the view again (accounts-view.js passes a fresh read). */
export function KeepAliveControl({ row, onSaved }) {
  const given = row && row.keepAlive;
  const [busy, setBusy] = useState(false);
  const busyNow = useRef(false);
  // #3313 review P2-6 (r2): what the server acknowledged, shown and built on until a read that began after the write
  // has been applied (onSaved answers true), or the row says the same. A read from before the write, or one that failed,
  // never brings back a setting the person already withdrew.
  const [ack, setAck] = useState(null);
  useEffect(() => { if (ack && given && !!given.enabled === ack.enabled && !!given.fallback === ack.fallback) setAck(null); }, [given, ack]);
  // #3313 review (web-claude P3): an answer that arrives after the row is gone (the person left the page) says nothing
  // and reads nothing again.
  const live = useRef(true);
  useEffect(() => { live.current = true; linkKeepAliveCss(); return () => { live.current = false; }; }, []);
  if (!given) return null;
  const k = ack ? { ...given, ...ack } : given;
  // One change at a time, held until the view has been read again after it.
  const save = async (enabled, fallback) => {
    if (busyNow.current) return;
    busyNow.current = true; setBusy(true);
    try {
      const ok = await saveKeepAlive(row, enabled, fallback);
      if (!live.current) return;
      toast(ok ? tk(enabled ? "on" : "off") : tk("failed"), ok);
      if (!ok) return;
      setAck({ enabled: !!enabled, fallback: !!fallback });
      let fresh = false;
      if (typeof onSaved === "function") { try { fresh = (await onSaved()) === true; } catch { fresh = false; } }
      if (fresh && live.current) setAck(null);
    } finally {
      busyNow.current = false;
      if (live.current) setBusy(false);
    }
  };
  // M-2932: no end date (M-4297's "may end" note is the row's own, for Team and Enterprise logins) — a Claude login's stored one is not a deadline (it renews), so it is not shown.
  // M-4296: in use, keep connected is on standby — said as such (with the agents keeping it, and its last idle look), not as a check.
  // M-4296: "in use" from a check before its agents went away would contradict the row's "used by no agent": until the
  // next wake (within the hour) takes it over, the card says that instead.
  const unused = !!row.usedBy && !row.usedBy.agents?.length && !row.usedBy.classic?.length;
  // The row's agent line reads each agent's setting; keptBy names the agents running on this sign-in as launched (one
  // started before its setting changed still uses it): those are named, not "takes over".
  const kept = Array.isArray(k.keptBy) && k.keptBy.length ? k.keptBy.join(", ") : "";
  const codexInUse = row.backend === "codex" && k.enabled && k.lastOutcome === "in_use";
  const takeover = !codexInUse && k.enabled && k.lastOutcome === "in_use" && unused && !kept;
  const standby = k.enabled && k.lastOutcome === "in_use" && row.backend === "claude-code" && !takeover;
  const last = !codexInUse && k.enabled && k.lastAt && k.lastOutcome && !standby && !takeover ? tk("last", stamp(k.lastAt), tk(`o_${k.lastOutcome}`)) : null;
  const bad = k.lastOutcome === "needs_sign_in";
  return html`<div class="s-account-keepalive" data-keepalive=${k.enabled ? "on" : "off"}>
    ${/* Ridge #3321 S10: an on/off feature is the shared switch (s-ui-toggle), as Hub membership and web authority; the paid fallback stays a checkbox. */ ""}
    <label class="check"><input class="s-ui-toggle" type="checkbox" role="switch" checked=${!!k.enabled} disabled=${busy} onChange=${(e) => save(e.currentTarget.checked, k.fallback)} />
      <span>${tk("label")}</span></label>
    <${InfoTip} text=${tk(hintKey(row.backend))} name=${tk("label")} />
    ${row.backend === "claude-code" && k.enabled ? html`<span class="s-keepalive-fallback"><label class="check"><input type="checkbox" checked=${!!k.fallback} disabled=${busy} onChange=${(e) => save(true, e.currentTarget.checked)} />
      <span>${tk("fallback")}</span></label><${InfoTip} text=${tk("fallbackHint")} name=${tk("fallback")} /></span>` : null}
    ${k.planType ? html`<small class="s-keepalive-plan">${tk("plan", k.planType)}</small>` : null}
    ${last ? html`<small class=${`s-keepalive-last${bad ? " is-bad" : ""}`}>${last}</small>` : null}
    ${codexInUse ? html`<small class="s-keepalive-last">${tk("codexInUse")}</small>` : null}
    ${takeover ? html`<small class="s-keepalive-last s-keepalive-takeover">${tk("takeover")}</small>` : null}
    ${standby ? html`<small class="s-keepalive-last s-keepalive-standby">${kept ? tk(unused ? "standby_launched" : "standby_named", kept) : tk("standby")}</small>` : null}
    ${standby && k.idleLookAt ? html`<small class="s-keepalive-last s-keepalive-idle-look">${tk("idle_look", stamp(k.idleLookAt))}</small>` : null}
  </div>`;
}
