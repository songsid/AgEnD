// #1939 S2b (design §0.1): "Authorize this browser". The app shows this browser's state — verified (until when), a
// Confirm card waiting in the account's Discord or Telegram DM (with its countdown), or why it can't be authorized here —
// and asks for the card. The card itself is the gate: nothing here can authorize anything.
import { html, useEffect, useLayoutEffect, useRef, useState } from "./app-html.js";
import { register, t } from "./app-i18n.js";
import { guestPage } from "./app-store.js";
import { dateTimeText, timeText } from "./clock-text.js";

register("webauth", {
  en: {
    authorizedGuest: "Authorized guest · until {0}",
    verified: "Verified · speaks as you until {0}",
    notVerified: "Not verified",
    authorize: "Authorize this browser",
    waiting: "Waiting for your Confirm in Discord or Telegram ({0})",
    sent: "Sent — confirm it in your DM within 5 minutes.",
    reason_disabled: "Web authority is turned off.",
    reason_loopback_only: "Only this computer can authorize, and this browser is not on it.",
    reason_no_account: "This browser has no chat-account identity. Open General in Telegram or Discord and send /web to sign in as your account.",
    reason_host_sign_in: "This browser no longer has this computer's admin authority. Re-bind it with a new sign-in code from this computer.",
    reason_not_admin: "Your account is not a fleet admin here.",
    reason_not_admin_session: "Guests can't authorize.",
    reason_token_rotated: "The dashboard's token changed: sign in again.",
    reason_public_link: "This sign-in can't be authorized over this link.",
    reason_named_link_off: "Over your named link: turn on \"Also over my named link\" in Settings → Access & security on this computer.",
    reason_quick_link_off: "Over the temporary public link: turn on \"Also over the temporary public link\" in Settings → Access & security on this computer.",
    reason_not_session: "Sign in to authorize.",
    reason_other: "This browser can't be authorized here.",
    refusal_pending: "A request is already waiting in your DM.",
    refusal_rate_limited: "Three requests this hour — try again in {0} min.",
    refusal_dm_unavailable: "Couldn't send you a DM. Open your DMs with the bot, then try again.",
    refusal_other: "That didn't work: {0}",
    settings: "Settings",
    verifiedShort: "Verified",
    authorizeShort: "Authorize",
    authorizeWhy: "Not verified: authorize this browser to speak as you",
    notVerifiedWhy: "Not verified: {0}",
    waitingShort: "Waiting for your Confirm ({0})",
    // AGEND-138: sign this browser in again, in place, with a fresh code from this computer.
    rebind: "Re-bind",
    rebindHow: "On this computer, run agend web --code and enter the sign-in code it prints.",
    rebindCode: "Sign-in code from agend web --code",
    rebindPlaceholder: "XXXX-XXXX",
    rebindGo: "Bind",
    rebindWorking: "Binding…",
    rebindRefused: "That sign-in code didn't work. Run agend web --code again for a new one.",
    rebindPaused: "Too many wrong codes. Wait a moment, then try again.",
    rebindUnconfirmed: "The fleet could not confirm the sign-in. Try again with a new sign-in code.",
    rebindNetwork: "Could not reach the fleet. Try again.",
  },
  "zh-TW": {
    authorizedGuest: "已授權訪客 · 有效至 {0}",
    verified: "已驗證 · 以你的身分發言到 {0}",
    notVerified: "未驗證",
    authorize: "授權這個瀏覽器",
    waiting: "等你在 Discord 或 Telegram 按下確認（{0}）",
    sent: "已送出——請在 5 分鐘內到私訊確認。",
    reason_disabled: "網頁授權已關閉。",
    reason_loopback_only: "只有這台電腦可以授權，而這個瀏覽器不在這台電腦上。",
    reason_no_account: "這個瀏覽器沒有聊天帳號身分。請到 Telegram 或 Discord 的 General 傳送 /web，以你的帳號登入。",
    reason_host_sign_in: "這個瀏覽器已沒有這台電腦的管理員授權。請用這台電腦的新登入碼重新綁定。",
    reason_not_admin: "你的帳號在這裡不是 Fleet 管理員。",
    reason_not_admin_session: "訪客無法授權。",
    reason_token_rotated: "儀表板的權杖已變更：請重新登入。",
    reason_public_link: "這個登入無法透過這個連結授權。",
    reason_named_link_off: "透過固定網域：請在這台電腦的 設定 → 存取與安全 開啟「也允許透過我的固定網域」。",
    reason_quick_link_off: "透過臨時公開連結：請在這台電腦的 設定 → 存取與安全 開啟「也允許透過臨時公開連結」。",
    reason_not_session: "登入後才能授權。",
    reason_other: "這個瀏覽器在這裡無法授權。",
    refusal_pending: "已經有一個請求在你的私訊中等待。",
    refusal_rate_limited: "這一小時已請求三次——請 {0} 分鐘後再試。",
    refusal_dm_unavailable: "無法私訊給你。請開放與 bot 的私訊後再試一次。",
    refusal_other: "沒有成功：{0}",
    settings: "設定",
    verifiedShort: "已驗證",
    authorizeShort: "授權",
    authorizeWhy: "未驗證：授權這個瀏覽器以你的身分發言",
    notVerifiedWhy: "未驗證：{0}",
    waitingShort: "等待確認（{0}）",
    rebind: "重新綁定",
    rebindHow: "在這台電腦執行 agend web --code，輸入它顯示的登入碼。",
    rebindCode: "agend web --code 取得的登入碼",
    rebindPlaceholder: "XXXX-XXXX",
    rebindGo: "綁定",
    rebindWorking: "綁定中…",
    rebindRefused: "這組登入碼不能用。請重新執行 agend web --code 取得新碼。",
    rebindPaused: "錯誤次數太多，請稍候再試。",
    rebindUnconfirmed: "Fleet 無法確認這次登入。請用新的登入碼再試一次。",
    rebindNetwork: "連不上 Fleet，請再試一次。",
  },
});
const tn = (k, ...v) => t(`webauth.${k}`, ...v);
// The switch and "Only this computer" are changed in Settings on this computer — never over the public link (#2525 review).
const fixable = (reason) => reason === "disabled" || reason === "loopback_only";   // M-3278: its Settings card is reachable over the link too
const REASONS = ["disabled", "loopback_only", "no_account", "host_sign_in", "not_admin", "not_admin_session", "token_rotated", "public_link", "named_link_off", "quick_link_off", "not_session"];
// Until when: the time, with the day when it isn't today (an authorization lasts up to 48 h).
const clock = (ms) => {
  const d = new Date(ms), today = new Date().toDateString() === d.toDateString();
  return today ? timeText(d, { hour: "2-digit", minute: "2-digit" }, [])
    : dateTimeText(d, { weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }, []);
};
const mmss = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };

// One read per page load, shared by every line that shows it (the composer's, the session menu's): coming back to a chat
// reads nothing (#1374). It is read again only after an ask, and while a card is pending.
// An answer of any kind counts as this page's read (one that isn't a state hides the line); only a network failure lets a
// later mount try again. Signed out (401: the session ended, e.g. Not me), the line goes.
let shared = null, answered = false, inflight = null, signedOut = false;
// M-4312 (Prism #5043): a `live` reader hears every read of this page's status, not only its own — the composer's 📎 menu
// offers Send a secret once this page is verified, from whichever line verified it (Authorize under the composer polls
// in its own reader). Opt-in: the contact cards already tell each other (announceVerified) and read themselves once.
const listeners = new Set();
const tell = () => { for (const fn of [...listeners]) fn(signedOut ? null : shared); };
async function readStatus() {
  inflight ??= (async () => {
    try {
      const r = await fetch("/ui/authorization", { credentials: "same-origin" });
      answered = true;
      if (r.status === 401) { signedOut = true; shared = null; }
      const body = r.ok ? await r.json().catch(() => null) : null;
      if (body && typeof body.state === "string") shared = body;
      tell();
    } catch { /* the line stays as it was; a later mount may try again */ }
    finally { inflight = null; }
    return shared;
  })();
  return inflight;
}

// S-356 (S-344 F10): one 3 s read and one 1 s countdown for the whole page, however many lines show a pending card (the
// composer's, the session menu's, a contact card's), and neither while the tab is hidden; shown again, it reads at once.
const watchers = new Set();
let pollTimer = 0, tickTimer = 0;
const pageHidden = () => typeof document !== "undefined" && document.hidden === true;
const each = (fn) => { for (const w of [...watchers]) fn(w); };
const onShown = () => { if (!pageHidden()) { const n = Date.now(); each((w) => { w.tick(n); w.poll(); }); } };
function watchPending(w) {
  watchers.add(w);
  if (!pollTimer) {
    pollTimer = setInterval(() => { if (!pageHidden()) each((w) => w.poll()); }, 3000);
    tickTimer = setInterval(() => { if (!pageHidden()) { const n = Date.now(); each((w) => w.tick(n)); } }, 1000);
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onShown);
  }
  return () => {
    watchers.delete(w);
    if (watchers.size || !pollTimer) return;
    clearInterval(pollTimer); clearInterval(tickTimer); pollTimer = tickTimer = 0;
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onShown);
  };
}

/**
 * This browser's authorization, kept fresh while a card is pending (every 3 s, until it is decided or expires).
 * `live`: also take every other line's read of it (M-4312: the composer's 📎 menu, verified from the line under it).
 */
export function useWebAuthorization({ live = false } = {}) {
  const [st, setSt] = useState(shared), [notice, setNotice] = useState(null);
  const [deadline, setDeadline] = useState(0), [now, setNow] = useState(() => Date.now());
  const alive = useRef(true);
  const load = async () => {
    // §0.2 / §0.3: over the public link too — the server says whether this browser may be authorized there (its link's
    // option on) or why not. Guest authorization has its own status, never the admin verified state.
    const body = await readStatus();
    if (!alive.current) return;
    if (signedOut) { setSt(null); setNotice(null); return; }
    if (!body) return;
    setSt(body);
    if (body.state !== "pending") setNotice((n) => (n === tn("sent") ? null : n));           // "Sent —" was about the card
    if (body.state === "pending" && typeof body.expiresInMs === "number") setDeadline(Date.now() + body.expiresInMs);
  };
  useEffect(() => { alive.current = true; if (!answered) load(); return () => { alive.current = false; }; }, []);
  useEffect(() => {
    if (!live) return undefined;
    const heard = (v) => { if (alive.current) setSt(v); };
    listeners.add(heard);
    // Prism #5043: a read that ended between this render and now told nobody here — take the page's copy at once.
    if (answered) heard(signedOut ? null : shared);
    return () => { listeners.delete(heard); };
  }, []);
  useEffect(() => {
    if (!st || st.state !== "pending") return undefined;
    setNow(Date.now());
    return watchPending({ poll: () => load(), tick: setNow });
  }, [st && st.state]);
  // "Verified · until X" is read again at X (a page left open must not keep saying verified after it ends).
  useEffect(() => {
    if (!st || (st.state !== "verified" && st.state !== "guest-authorized") || typeof st.until !== "number") return undefined;
    const at = setTimeout(() => { resetWebAuthorization(); load(); }, Math.max(0, Math.min(st.until - Date.now() + 1000, 2 ** 31 - 1)));
    return () => clearTimeout(at);
  }, [st && st.state, st && st.until]);
  const ask = async () => {
    setNotice(null);
    let r = null, body = null;
    try { r = await fetch("/ui/authorization", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: "{}" }); body = await r.json(); } catch { body = null; }
    if (r && r.ok && body && body.ok) { setNotice(tn("sent")); setSt(shared = { state: "pending", expiresInMs: body.expiresInMs }); setDeadline(Date.now() + body.expiresInMs); return; }
    const refusal = body && body.refusal;
    if (refusal === "rate_limited") setNotice(tn("refusal_rate_limited", Math.max(1, Math.ceil((body.retryAfterMs || 0) / 60_000))));
    else if (refusal === "pending" || refusal === "dm_unavailable") setNotice(tn(`refusal_${refusal}`));
    else if (REASONS.includes(refusal)) setNotice(tn(`reason_${refusal}`));
    else setNotice(tn("refusal_other", String(refusal || (r && r.status) || "?")));
    load();
  };
  return { st, notice, ask, left: deadline - now };
}

/**
 * Forget the page's one read, so the next line that mounts reads again: Settings → Web calls it when it shows (a revoke
 * or a changed switch there changes what the line should say). Tests use it too: each case is its own page load.
 */
export function resetWebAuthorization() { shared = null; answered = false; inflight = null; signedOut = false; }

/** The line under the composer: verified, waiting, or "Not verified" with the button (or why not, with the fix). */
export function AuthorizeChip() {
  const a = useWebAuthorization();
  if (!a.st) return null;
  if (guestPage()) return html`<div class="webauth-chip">${guestLine(a)}</div>`;
  return html`<div class="webauth-chip" data-state=${a.st.state}>${body(a)}${a.notice ? html` <span class="note" role="status">${a.notice}</span>` : null}</div>`;
}

/**
 * The composer's row (#2215, the user's request, 2026-10-19): the same states as AuthorizeChip, each kept to a few words so
 * they share one row with the key hint. What a state would have said at length is in its tooltip and its accessible
 * name: when "Verified" ends, why it can't be authorized, the countdown's ask. A tap on "✓ Verified" shows when it
 * ends, and a tap on "Not verified" why it can't be authorized here (#2889; touch has no hover), in a bubble above the
 * composer, until the next tap, a tap or key elsewhere, or Escape. What pressing Authorize answered (sent, refused) is
 * said in the row itself, in the hint's place (#2216 review: a bubble left over the composer covered Attach and what was
 * being typed, with nothing to close it).
 */
export function ComposerAuth() {
  const a = useWebAuthorization();
  const [open, setOpen] = useState(false);
  const tip = useRef("wa-tip-" + Math.random().toString(36).slice(2, 8)), opener = useRef(null);
  useEffect(() => { setOpen(false); }, [a.st && a.st.state]);              // a new state closes the bubble
  // #2889: a tap, focus or key (Escape too) anywhere else closes it, even where a tapped button never takes focus (Safari);
  // on the button itself, its own handlers decide.
  useEffect(() => {
    if (!open) return undefined;
    const doc = globalThis.document, kinds = ["pointerdown", "focusin", "keydown"];
    const away = (e) => { if (!opener.current || !opener.current.contains(e.target)) setOpen(false); };
    for (const k of kinds) doc.addEventListener(k, away, true);
    return () => { for (const k of kinds) doc.removeEventListener(k, away, true); };
  }, [open]);
  // Above the whole composer, not over it (#2216): lifted by the composer's height, measured when it opens.
  const bubble = useRef(null);
  useLayoutEffect(() => {
    const el = bubble.current, row = el && el.parentElement && el.parentElement.closest(".composer-row");
    const composer = row && row.parentElement ? row.parentElement.querySelector(".composer") : null;
    if (!el || !open || !composer) { if (el) el.style.removeProperty("bottom"); return; }
    const lift = Math.max(0, Math.round(row.getBoundingClientRect().top - composer.getBoundingClientRect().top));
    el.style.setProperty("bottom", `calc(100% + ${lift + 4}px)`);
  }, [open]);
  if (guestPage()) return (a.st && guestLine(a)) || html`<span class="guest-note" data-composer-focus>${t("chat.guestNote")}</span>`;
  if (!a.st) return null;
  const st = a.st, id = tip.current;
  const said = a.notice ? html`<span class="webauth-notice" role="status">${a.notice}</span>` : null;
  // The words in the row, a button whose tap shows `text` in the bubble; `title` keeps the hover on a desk.
  const tipped = (cls, label, name, text) => html`<button type="button" class=${cls} ref=${opener} title=${text} aria-label=${name}
      aria-expanded=${open ? "true" : "false"} aria-controls=${id} onClick=${() => setOpen((v) => !v)} onBlur=${() => setOpen(false)}
      onKeyDown=${(e) => { if (e.key === "Escape" && open) { e.stopPropagation(); setOpen(false); } }}>${label}</button><span
      id=${id} ref=${bubble} class="webauth-tip" role="tooltip" hidden=${!open}>${text}</span>`;
  if (st.state === "verified") {
    const until = tn("verified", clock(st.until));
    return html`<span class="webauth-row" data-state="verified">${tipped("webauth-ok", `✓ ${tn("verifiedShort")}`, `✓ ${until}`, until)}${said}</span>`;
  }
  if (st.state === "pending") {
    const asks = tn("waiting", mmss(a.left));
    return html`<span class="webauth-row" data-state="pending"><span class="note" title=${a.notice ? `${asks} — ${a.notice}` : asks}>${tn("waitingShort", mmss(a.left))}</span>${said}</span>`;
  }
  if (st.reason === "not_authorized" || st.reason === "authorization_expired") {
    return html`<span class="webauth-row" data-state="none"><span class="note" aria-hidden="true">${tn("notVerified")} ·</span><button type="button" class="webauth-ask"
      title=${tn("authorizeWhy")} aria-label=${tn("authorizeWhy")} onClick=${a.ask}>${tn("authorizeShort")}</button>${said}</span>`;
  }
  const why = REASONS.includes(st.reason) ? tn(`reason_${st.reason}`) : tn("reason_other");
  return html`<span class="webauth-row" data-state="none">${tipped("webauth-why", tn("notVerified"), tn("notVerifiedWhy", why), why)}${fixable(st.reason)
    ? html` · <a href="/settings/access#webAuthority" title=${why}>${tn("settings")}</a>` : null}</span>`;
}

/**
 * AGEND-138: "Re-bind" — a browser whose host sign-in lost this computer's admin authority (a revocation, or the
 * authorization ran out) signs in again right here: run `agend web --code` on this computer, type the code, and the
 * page reloads as the new session. The code is the proof; there is deliberately no code-free button, because a request
 * from this computer (127.0.0.1, which a program on Windows reaching into WSL also is) doesn't say who is using it.
 */
export function Rebind() {
  const [open, setOpen] = useState(false), [code, setCode] = useState(""), [busy, setBusy] = useState(false), [msg, setMsg] = useState("");
  const submit = async (e) => {
    e.preventDefault();
    if (busy || !code.trim()) return;
    setBusy(true); setMsg("");
    try {
      const r = await fetch("/auth/login", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: code.trim() }) });
      if (r.ok) { resetWebAuthorization(); globalThis.location.reload(); return; }
      setMsg(tn(r.status === 429 ? "rebindPaused" : r.status >= 500 ? "rebindUnconfirmed" : "rebindRefused"));
    } catch { setMsg(tn("rebindNetwork")); }
    setBusy(false);
  };
  if (!open) return html`<button type="button" class="btn webauth-rebind" onClick=${() => setOpen(true)}>${tn("rebind")}</button>`;
  return html`<form class="webauth-rebind-form" onSubmit=${submit}>
    <p class="note">${tn("rebindHow")}</p>
    <div class="row"><div class="field webauth-rebind-field"><input type="text" class="webauth-rebind-code" value=${code} onInput=${(e) => setCode(e.target.value)} autocomplete="off" autocapitalize="characters" spellcheck=${false}
      aria-label=${tn("rebindCode")} placeholder=${tn("rebindPlaceholder")} disabled=${busy} /></div>
      <button type="submit" class="btn" disabled=${busy || !code.trim()}>${busy ? tn("rebindWorking") : tn("rebindGo")}</button></div>
    ${msg ? html`<p class="err" role="alert">${msg}</p>` : null}
  </form>`;
}

function guestLine(a) {
  const st = a.st;
  const notice = a.notice ? html`<span class="webauth-notice" role="status">${a.notice}</span>` : null;
  if (st.state === "guest-authorized")
    return html`<span class="webauth-row"><span class="webauth-ok">✓ ${tn("authorizedGuest", clock(st.until))}</span></span>`;
  if (st.state === "pending")
    return html`<span class="webauth-row"><span class="note">${tn("waitingShort", mmss(a.left))}</span>${notice}</span>`;
  if (st.reason !== "not_authorized" && st.reason !== "authorization_expired") return null;
  return html`<span class="webauth-row"><button type="button" class="webauth-ask" onClick=${a.ask} title=${tn("authorize")}>${tn("authorizeShort")}</button>${notice}</span>`;
}

function body(a) {
  const st = a.st;
  if (st.state === "verified") return html`<span class="webauth-ok">✓ ${tn("verified", clock(st.until))}</span>`;
  if (st.state === "pending") return html`<span class="note">${tn("waiting", mmss(a.left))}</span>`;
  if (st.reason === "not_authorized" || st.reason === "authorization_expired")
    return html`<span class="note">${tn("notVerified")} ·</span> <button type="button" class="btn btn-sm" onClick=${a.ask}>${tn("authorize")}</button>`;
  const why = REASONS.includes(st.reason) ? tn(`reason_${st.reason}`) : tn("reason_other");
  // The fix, where there is one the person can take here: the switch lives in Settings → Web.
  return html`<span class="note">${tn("notVerifiedWhy", why)}</span>${fixable(st.reason) ? html` <a href="/settings/access#webAuthority">${tn("settings")}</a>` : null}${st.reason === "host_sign_in" ? html` <${Rebind} />` : null}`;
}
