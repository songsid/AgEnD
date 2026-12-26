// Sign-in page logic. Loaded from /assets/signin.js.
//
// Two jobs: (1) when the page is what a gated URL answered with because the browser sent no cookie
// (a SameSite=Strict cookie is not sent on a navigation that came from a chat app), probe the session
// from *here* — a same-site request does carry the cookie — and carry on to the page that was asked
// for; (2) otherwise take the one-time code and exchange it. A browser that signed in before with a code from
// /web (a returning device, #1570) is also offered "Send me a new code": the server sends it privately to the
// person who received that earlier code — the page never learns who that is.
(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const T = {
    en: {
      signout_unsaved: "Signed out for now, but the change could not be saved: a restart may bring the session back. This page cannot repair session storage.",
      checking: "Checking your session…", title: "Sign in to AgEnD", lead: "Enter the 6-digit code from your authenticator app, or an 8-character device sign-in code, to sign in.",
      label: "Authenticator or device sign-in code", submit: "Sign in", working: "Signing in…",
      hint: "Enter a 6-digit authenticator code or paste an 8-character device sign-in code",
      nobot: "No chat bot?", nobot_body: "Ask the operator to run agend web --code on the AgEnD computer.",
      safe: "Page looks wrong after signing in?", safe_body: "Your custom CSS may be hiding something. Add ?safe=1 to the end of the address to load the page without it, then fix it or turn it off in Settings → Look.",
      refused: "The code is invalid or no longer works. Send /web in General, then press a sign-in button for a new code.",
      // #3270: the code in the opened link did not work (expired, used, or the fleet restarted). It is never put back in the box.
      autofail: "The automatic sign-in did not work — its code has expired or was already used. To sign in again on this computer, run agend web in a terminal: it opens a new sign-in link.",
      unconfirmed: "Sign-in could not be confirmed. Get a new code and try again; if it keeps failing, contact the operator.",
      paused: "Too many wrong codes — sign-in is paused for a few minutes.",
      network: "Could not reach AgEnD. Check the connection and try again.",
      resend: "Send me a new code", resent: "A new code was sent to you privately in chat. Enter it above.",
      resend_wait: "A code was asked for a moment ago — wait a little and try again.",
      resend_refused: "A new code could not be sent. Ask for one with /web.",
      // #2910 D5: a web-only fleet (no chat connection): there is no /web to send — the code comes from the AgEnD computer.
      hint_web: "On the AgEnD computer, run agend web --code to get a sign-in code.",
      refused_web: "The code is invalid or no longer works. Run agend web --code on the AgEnD computer for a new one.",
      resend_refused_web: "A new code could not be sent. Run agend web --code on the AgEnD computer for one.",
      // S-117 story 1: on this computer (a loopback address) — sign in again here, never "send /web" (no chat may be
      // connected yet). A Windows browser here is a WSL install's: its desktop shortcut opens the page with a new code.
      hint_local: "On this computer, run agend web in a terminal: it opens the sign-in page and shows a new device sign-in code.",
      hint_local_win: "On this computer, open the \u201cAgEnD 儀表板\u201d shortcut on the desktop: it opens the sign-in page with a new device sign-in code. Or run agend web in a WSL terminal.",
      refused_local: "The code is invalid or no longer works. On this computer, run agend web in a terminal for a new one.",
      refused_local_win: "The code is invalid or no longer works. On this computer, open the \u201cAgEnD 儀表板\u201d shortcut on the desktop for a new one.",
      autofail_local_win: "The automatic sign-in did not work — its code has expired or was already used. To sign in again on this computer, open the \u201cAgEnD 儀表板\u201d shortcut on the desktop, or run agend web in a WSL terminal.",
      // #3008: through the link "Allow connections from outside" opened — the authenticator app's code (the leader's wording).
      label_outside: "Authenticator code", lead_outside: "Open your authenticator app and enter the 6-digit code for AgEnD.",
      hint_outside: "Lost your phone? On the AgEnD computer, choose \u201cSet up again\u201d.",
      refused_outside: "That code didn't work. Check that your phone's clock is right and try the newest code.",
      paused_outside: "Too many wrong codes. Try again in {duration}.",
      totp_refused: "Code not accepted. Try the next code.",
      totp_help: "Sign-in may be limited. If the code is right, use an 8-character code or a signed-in device.",
      unavailable: "Authenticator sign-in is not available here. Paste an 8-character device sign-in code, or use a device you have signed in from before.",
      invalid: "Enter a 6-digit authenticator code or an 8-character device sign-in code.",
      pause_for: "Sign-in is paused. Please wait {duration}, then try again.", pause_button: "Sign-in paused", ready_again: "You can try signing in again.",
      // M-3251 (the user): easiest first — the link /web opens, a fixed one, a private network last. Never "the computer's
      // local network address": the dashboard answers on 127.0.0.1 only. A fleet with no chat (`_web`): its own ways.
      reach_title: "How do I open AgEnD on my phone?", reach_lead: "Easiest first:",
      reach_temp: "Temporary link: send /web in General and choose 🌐 Other device. The link and a sign-in code come to you privately.",
      reach_fixed: "Fixed link: set a fixed public hostname in Settings → Access & security. /web then opens the same address every time, so it can stay on your home screen.",
      reach_private: "Private network, such as Tailscale: share the dashboard on it from the AgEnD computer, open that address on your phone, and sign in with a code from /web. On its own, the dashboard answers only on the AgEnD computer.",
      reach_temp_web: "From outside: on the AgEnD computer, open Settings → Access & security → Owner verification, set up an authenticator app and turn on Allow connections from outside. Sign in on your phone with the app's 6-digit code.",
      reach_fixed_web: "Fixed link: set a fixed public hostname in Settings → Access & security, so that link keeps the same address.",
      reach_private_web: "Private network, such as Tailscale: share the dashboard on it from the AgEnD computer, open that address on your phone, and sign in with a code from agend web --code on the AgEnD computer.",
      minutes: "{0} minutes", minute: "1 minute", hours: "{0} hours", hour: "1 hour",
      // #3061: sign in with another device — an 8-character code shown here, approved on a device that is already signed in.
      another: "Sign in with another device", dev_title: "Sign in with another device",
      dev_lead: "On a device that is already signed in to AgEnD as the owner, open Settings → Access & security, choose Add device under Devices & sign-in, and enter this code.",
      dev_waiting: "Waiting for approval… Expires in {time}.", dev_approved: "Approved — signing in…",
      dev_expired: "This code has expired.", dev_denied: "This request was denied.", dev_new: "Get a new code", dev_back: "Back",
      dev_busy: "Too many devices are waiting right now. Try again in a moment.", dev_limited: "Too many codes asked for. Try again in {duration}.",
      dev_unavailable: "Signing in with another device isn't available here.", dev_failed: "Could not get a code. Check the connection and try again.",
      dev_lost: "Could not reach AgEnD. Still trying…",
      dev_qr: "Or scan this QR code with a device that is already signed in as the owner. It holds this page's address and the code above, nothing else.",
    },
    "zh-TW": {
      signout_unsaved: "暫時登出了，但變更沒能儲存：重新啟動後這個工作階段可能會回來。這個頁面無法修復工作階段的儲存問題。",
      checking: "正在確認登入狀態…", title: "登入 AgEnD", lead: "填入驗證器 App 的 6 位數驗證碼，或 8 字元的裝置登入碼，即可登入。",
      label: "驗證碼或裝置登入碼", submit: "登入", working: "登入中…",
      hint: "可輸入 6 位數驗證碼，或貼上 8 字元裝置登入碼",
      nobot: "沒有聊天 bot？", nobot_body: "請管理員在 AgEnD 電腦執行 agend web --code。",
      safe: "登入後畫面不對勁？", safe_body: "可能是你的自訂 CSS 把東西藏起來了。在網址最後加上 ?safe=1，就會不套用它地載入；再到「設定 → 外觀」修正或關閉。",
      refused: "裝置登入碼無效或已失效。請在 General 傳 /web，再按登入按鈕取新碼。",
      autofail: "自動登入沒有成功：這個連結的裝置登入碼已過期或已用過。在這台電腦重新登入：在終端機執行 agend web，它會開啟新的登入連結。",
      unconfirmed: "登入暫時無法確認。請重新取碼再試；若仍失敗，請聯絡管理員。",
      paused: "錯誤次數過多，登入暫停幾分鐘。",
      network: "連不上 AgEnD，請檢查連線後再試。",
      resend: "傳一組新的裝置登入碼給我", resent: "新的裝置登入碼已私訊給你，請在上方輸入。",
      resend_wait: "剛剛才要過裝置登入碼，請稍候再試。",
      resend_refused: "無法傳送新的裝置登入碼。請用 /web 再要一個。",
      hint_web: "在 AgEnD 電腦上執行 agend web --code 取得裝置登入碼。",
      refused_web: "裝置登入碼無效或已失效。請在 AgEnD 電腦上執行 agend web --code 取得新碼。",
      resend_refused_web: "無法傳送新的裝置登入碼。請在 AgEnD 電腦上執行 agend web --code 取得。",
      hint_local: "在這台電腦重新登入：在終端機執行 agend web，它會開啟登入頁並顯示新的裝置登入碼。",
      hint_local_win: "在這台電腦重新登入：點桌面上的「AgEnD 儀表板」捷徑，它會開啟登入頁並帶上新的裝置登入碼；或在 WSL 終端機執行 agend web。",
      refused_local: "裝置登入碼無效或已失效。請在這台電腦的終端機執行 agend web 取得新的裝置登入碼。",
      refused_local_win: "裝置登入碼無效或已失效。請點桌面上的「AgEnD 儀表板」捷徑取得新的裝置登入碼。",
      autofail_local_win: "自動登入沒有成功：這個連結的裝置登入碼已過期或已用過。在這台電腦重新登入：點桌面上的「AgEnD 儀表板」捷徑；或在 WSL 終端機執行 agend web。",
      label_outside: "6 位數驗證碼（驗證器 App）", lead_outside: "打開驗證器 App，輸入 AgEnD 的 6 位數驗證碼。",
      hint_outside: "手機遺失？請在 AgEnD 電腦上選「重新設定」。",
      refused_outside: "驗證碼不對。請確認手機時間正確，並輸入最新的驗證碼。",
      paused_outside: "錯誤次數太多，請 {duration} 後再試。",
      totp_refused: "驗證碼未通過；若剛換碼，請等下一組再試。",
      totp_help: "驗證碼正確也可能暫時受限。請改貼 8 字元裝置登入碼，或使用先前登入過的裝置。",
      unavailable: "這裡無法使用驗證器 App 登入。請貼上 8 字元裝置登入碼，或使用先前登入過的裝置。",
      invalid: "請輸入 6 位數驗證碼或 8 字元裝置登入碼。",
      pause_for: "登入已暫停，請等 {duration}後再試。", pause_button: "暫時無法登入", ready_again: "可以再次嘗試登入。",
      reach_title: "如何在手機開啟 AgEnD？", reach_lead: "由簡單到進階：",
      reach_temp: "臨時連結：在 General 傳 /web，選「🌐 其他裝置登入」。連結和裝置登入碼會私訊給你。",
      reach_fixed: "固定連結：在「設定 → 存取與安全」填好固定公開網域。之後 /web 每次都開同一個網址，可以加到手機主畫面。",
      reach_private: "私人網路（如 Tailscale）：在 AgEnD 電腦上把儀表板分享到這個網路，手機開啟那個網址，再用 /web 取得的裝置登入碼登入。儀表板本身只在 AgEnD 電腦上回應。",
      reach_temp_web: "從外面連線：在 AgEnD 電腦開啟「設定 → 存取與安全 → 擁有者驗證」，設定驗證器 App 並開啟「允許從外面連線」。手機上用 App 的 6 位數驗證碼登入。",
      reach_fixed_web: "固定連結：在「設定 → 存取與安全」填好固定公開網域，那個連結的網址就不會變。",
      reach_private_web: "私人網路（如 Tailscale）：在 AgEnD 電腦上把儀表板分享到這個網路，手機開啟那個網址，再用在 AgEnD 電腦執行 agend web --code 取得的裝置登入碼登入。",
      minutes: "{0} 分鐘", minute: "1 分鐘", hours: "{0} 小時", hour: "1 小時",
      another: "使用其他裝置登入", dev_title: "使用其他裝置登入",
      dev_lead: "在已登入且已驗證擁有者的裝置上，開啟「設定 → 存取與安全」，在「裝置與登入」選「新增裝置」，輸入這組裝置登入碼。",
      dev_waiting: "等待核准中… {time} 後失效。", dev_approved: "已核准，登入中…",
      dev_expired: "這組裝置登入碼已失效。", dev_denied: "這個請求已被拒絕。", dev_new: "取得新的裝置登入碼", dev_back: "返回",
      dev_busy: "目前等待核准的裝置太多，請稍後再試。", dev_limited: "要求裝置登入碼的次數太多，請 {duration} 後再試。",
      dev_unavailable: "這裡無法使用其他裝置登入。", dev_failed: "無法取得裝置登入碼。請檢查連線後再試。",
      dev_lost: "連不上 AgEnD，仍在重試…",
      dev_qr: "也可以用已登入且已驗證擁有者的裝置掃描這個 QR Code。裡面只有這個頁面的網址和上面的裝置登入碼，沒有其他東西。",
    },
  };
  const lang = /^zh/i.test(navigator.language || "") ? "zh-TW" : "en";
  // #2910 D5: the server marks a web-only fleet's page (<body data-web-only="1">): its own words where it has them.
  const webOnly = !!document.body && document.body.getAttribute("data-web-only") === "1";
  // #3008: …and one served through the link "Allow connections from outside" opened (<body data-outside="1">): signing in
  // is the authenticator app's code, posted to /auth/totp.
  const outside = webOnly && document.body.getAttribute("data-outside") === "1";
  // #3061: …and one on this computer's own listener (<body data-device-login="1">, never the public link) offers "Sign in
  // with another device".
  const deviceLogin = webOnly && !outside && document.body.getAttribute("data-device-login") === "1";
  // #3061 (P2b): …and, when `web.login_qr` is on (<body data-login-qr="1">), it also draws the QR code of the approve link.
  const loginQr = deviceLogin && document.body.getAttribute("data-login-qr") === "1";
  // Reserve the gated action while the form is still hidden, so ending the session read does not resize the card.
  if (deviceLogin) $("another").hidden = false;
  // S-117 story 1: a chat fleet whose chat is not connected yet (<body data-no-chat="1">) has the web-only words too —
  // never "send /web" — and nothing else of a web-only fleet's (no authenticator or other-device sign-in from that).
  const noChat = webOnly || (!!document.body && document.body.getAttribute("data-no-chat") === "1");
  // S-117 story 1: this computer (a loopback address) has its own words first — sign in again here; a Windows browser
  // here (a WSL install) is pointed at its desktop shortcut. Only words change: the page issues nothing itself (D3).
  const local = !outside && /^(localhost|127(\.\d{1,3}){3}|\[?::1\]?)$/i.test((typeof location !== "undefined" && location.hostname) || "");
  const win = local && /Windows/i.test((typeof navigator !== "undefined" && navigator.userAgent) || "");
  const deviceText = (k) => (win && (T[lang][`${k}_local_win`] || T.en[`${k}_local_win`]))
    || (local && (T[lang][`${k}_local`] || T.en[`${k}_local`])) || (noChat && (T[lang][`${k}_web`] || T.en[`${k}_web`])) || T[lang][k] || T.en[k] || k;
  // Input routing is by the complete code, on every surface; device-code recovery retains its existing local/chat words.
  const t = (k) => ["lead", "label", "hint"].includes(k) ? T[lang][k] : (outside && (T[lang][`${k}_outside`] || T.en[`${k}_outside`])) || deviceText(k);
  function paint(node, text) {
    if (!node) return;
    if (typeof node.replaceChildren !== "function") { node.textContent = text; return; }
    const terms = lang === "zh-TW" ? /(6 位數驗證碼|8 字元裝置登入碼|使用先前登入過的裝置|驗證器 App|驗證器|驗證碼|同一個網路|自動登入|每組|立即|直接|核准)/g : /(6-digit|8-character)/g;
    const parts = text.split(terms);
    if (parts.length === 1) { node.textContent = text; return; }
    node.replaceChildren(...parts.map((part, i) => {
      if (i % 2 === 0) return part;
      const span = document.createElement("span"); span.className = "signin-term"; span.textContent = part; return span;
    }));
  }
  /** A wait as words: "15 minutes" / 「15 分鐘」, "2 hours" / 「2 小時」 (rounded up). */
  const duration = (ms) => {
    const minutes = Math.max(1, Math.ceil(ms / 60000));
    if (minutes < 60) return minutes === 1 ? t("minute") : t("minutes").replace("{0}", String(minutes));
    const hours = Math.ceil(minutes / 60);
    return hours === 1 ? t("hour") : t("hours").replace("{0}", String(hours));
  };
  // …and no "No chat bot?" help: the hint above already is it.
  if (noChat || local) document.querySelectorAll("details.help").forEach((d) => { if (d.querySelector && d.querySelector('[data-i18n="nobot"]')) d.hidden = true; });
  document.documentElement.lang = lang === "zh-TW" ? "zh-Hant" : "en";
  $("checking").setAttribute?.("aria-label", t("checking"));
  // Also repairs an old cached HTML shell’s numeric/short field constraints.
  $("code").setAttribute("inputmode", "text"); $("code").setAttribute("maxlength", "32"); $("code").setAttribute("placeholder", "");
  $("code").removeAttribute?.("pattern");

  // #3270: `agend web` opens this page on this computer as /signin#code=XXXX-XXXX. A fragment is never sent to the server, a
  // log or a Referer; it is read here and taken out of the address bar and the history entry BEFORE anything else runs —
  // before any request this script makes — so it cannot be copied, bookmarked or shared from the address bar. It is
  // cleared wherever the page is (a link pasted from the terminal must not leave a code behind), but it is only ever
  // exchanged on this computer's own loopback name: a page reached by any other name never spends it on its own. It is
  // also only exchanged on a fresh navigation by a browser with no session yet (below) — a reload or a history entry that
  // still carried a code must not sign a different session in over the one the person has.
  const LOOPBACK_NAMES = /^(localhost|127\.0\.0\.1|::1|\[::1\])$/i;
  let fragmentCode = null;
  try {
    const params = new URLSearchParams(String(location.hash || "").replace(/^#/, ""));
    if (params.has("code")) {
      const raw = params.get("code") || "";
      history.replaceState(null, "", location.pathname + location.search);
      if (/^[A-Za-z0-9]{4}-?[A-Za-z0-9]{4}$/.test(raw)) fragmentCode = raw;
    }
  } catch { /* nothing to clean */ }
  let freshNavigation = true;
  try {
    const nav = typeof performance === "object" && performance && typeof performance.getEntriesByType === "function" ? performance.getEntriesByType("navigation")[0] : null;
    if (nav && nav.type && nav.type !== "navigate") freshNavigation = false;
  } catch { /* no navigation timing: treat as fresh */ }
  const autoCode = fragmentCode && freshNavigation && !outside && LOOPBACK_NAMES.test(location.hostname || "") ? fragmentCode : null;

  // An old dashboard link carries `?token=`. It is not a credential any more (the server ignored it and
  // answered with this page), but it is still the fleet's token: take it out of the address bar and
  // the history entry at once, so it is not copied, bookmarked or shared from here.
  try {
    const here = new URL(location.href);
    if (here.searchParams.has("token")) {
      here.searchParams.delete("token");
      history.replaceState(null, "", here.pathname + here.search + here.hash);
    }
  } catch { /* nothing to clean */ }
  // The command in the "No chat bot?" help is a <code> that never breaks across lines (a break inside "--code" reads as
  // two dashes and a word, alpha.2 sweep); the text around it is text.
  const CMD = /agend web(?: --code)?/;
  const paintCmd = (el, text) => {
    if (!el) return;
    const m = CMD.exec(text);
    if (!m || typeof el.replaceChildren !== "function") { paint(el, text); return; }
    const code = document.createElement("code");
    code.textContent = m[0];
    el.replaceChildren(text.slice(0, m.index), code, text.slice(m.index + m[0].length));
  };
  document.querySelectorAll("[data-i18n]").forEach((el) => paintCmd(el, t(el.getAttribute("data-i18n"))));

  // How a phone gets here (M-3251: the link /web opens, a fixed one, a private network last; a fleet with no chat, its own).
  // New help is optional: new JS still works with cached HTML (an older page's three items: Wi-Fi, private, outside), and
  // old JS leaves it hidden.
  if ($("reachHelp")) {
    const items = $("reachTemp") ? [["reachTemp", "reach_temp"], ["reachFixed", "reach_fixed"], ["reachPrivate", "reach_private"]]
      : [["reachWifi", "reach_temp"], ["reachPrivate", "reach_fixed"], ["reachOutside", "reach_private"]];
    for (const [id, key] of [["reachTitle", "reach_title"], ["reachLead", "reach_lead"], ...items]) paintCmd($(id), t(key));
    $("reachHelp").hidden = false;
  }

  // An old deep link, /ui#instance=<name> (#1408 §3): the fragment never reaches the server, and the sign-in page is
  // served at the URL that was asked for, so it is still in location.hash here. Exactly that one form becomes the new
  // path /ui/chat/<name>; any other fragment is dropped. The name is held to the same rule as the server's.
  function legacyChatTarget(pathname, hash) {
    if (pathname !== "/ui") return null;
    const m = /^#instance=([^&#]*)$/.exec(hash || "");
    if (!m) return null;
    let name;
    try { name = decodeURIComponent(m[1]); } catch { return null; }
    if (!name || name.length > 128 || /[/\\\u0000-\u001f\u007f]/.test(name) || name === "." || name.includes("..")) return null;
    return "/ui/chat/" + encodeURIComponent(name);
  }

  // Where to go afterwards: only the app's pages, never an arbitrary URL.
  function nextTarget() {
    let candidate = new URLSearchParams(location.search).get("next");
    if (!candidate && location.pathname !== "/signin") {
      const legacy = legacyChatTarget(location.pathname, location.hash);
      if (legacy) return legacy;
      candidate = location.pathname + location.search;
    }
    try {
      const u = new URL(candidate || "/ui", location.origin);
      u.searchParams.delete("token");
      const path = u.pathname;
      if (u.origin === location.origin && /^\/(ui|view|settings)(\/|$)/.test(path) && !candidate.includes("\\")) return path + u.search;
    } catch { /* fall through */ }
    return "/ui";
  }

  const BOUNCE_KEY = "agend_signin_bounce";
  function recentlyBounced() {
    try { return Date.now() - Number(sessionStorage.getItem(BOUNCE_KEY) || 0) < 10000; } catch { return false; }
  }
  function markBounce() { try { sessionStorage.setItem(BOUNCE_KEY, String(Date.now())); } catch { /* private mode */ } }
  function clearBounce() { try { sessionStorage.removeItem(BOUNCE_KEY); } catch { /* private mode */ } }

  function showForm() {
    $("checking").hidden = true;
    $("form").hidden = false;
    // Nobody is signed in here: unsent text an earlier page set aside (page-reload.js ASIDE_PREFIX) can go back to no one.
    // Only now — while the session is still being checked, it may be that person's.
    try { for (const k of Object.keys(localStorage)) if (k.startsWith("agend.aside.v1.")) localStorage.removeItem(k); } catch { /* storage blocked: nothing was kept */ }
    // A sign-out the server could not make durable says so here, once (agend-auth.js signOut).
    try {
      const note = sessionStorage.getItem("agend_signout_note");
      if (note) { sessionStorage.removeItem("agend_signout_note"); $("msg").textContent = note.startsWith("Signed out for now, but the change could not be saved") ? t("signout_unsaved") : note; }
    } catch { /* private mode */ }
    $("code").focus();
    offerResend();
  }

  // Only a returning device gets the button; the answer is a boolean and asking has no side effect. Never from outside
  // (#3008): the code there is the app's, nothing is sent.
  async function offerResend() {
    if (outside) return;
    try {
      const r = await fetch("/auth/device", { credentials: "same-origin", cache: "no-store" });
      if (r.ok && (await r.json()).returning === true) $("resend").hidden = false;
    } catch { /* no button */ }
  }

  $("resend").addEventListener("click", async () => {
    const button = $("resend");
    const msg = $("msg");
    msg.textContent = "";
    msg.classList?.remove("ok");
    button.disabled = true;
    try {
      const r = await fetch("/auth/request-code", {
        method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: "{}",
      });
      if (r.status === 202) { msg.classList?.add("ok"); msg.textContent = t("resent"); $("code").focus(); }
      else if (r.status === 429) msg.textContent = t("resend_wait");
      else { msg.textContent = t("resend_refused"); if (r.status === 401) button.hidden = true; }
    } catch {
      msg.textContent = t("network");
    }
    button.disabled = false;
  });

  // ── #3061: sign in with another device ──
  // POST /auth/device-login → the code to show (and an HttpOnly cookie that is this browser's request); then POST
  // /auth/device-login/poll every couple of seconds until a signed-in owner has approved it (the poll that finds it
  // approved is what signs this browser in, so nothing is handed over by the approving device), denied it, or it ran out.
  // Never a GET: asking and polling both change state, and a preview must not.
  const DEV_POLL_MS = 2000;
  let dev = null;
  // One call at a time, in the order they were asked for. Every one of the three answers may carry a Set-Cookie for the
  // request's cookie (asking sets it, cancelling and a poll that finds it spent clear it), and the browser applies a cookie when
  // the answer ARRIVES, not when this page chose to ask. So a stale call's late answer would replace or expire the cookie of the
  // attempt that came after it (Back, then a new attempt, while the first attempt's create or cancel was still on the wire):
  // the new attempt would poll with the wrong request, or none, and read "expired" after its owner had approved it. Each call
  // therefore starts only when the one before it has finished: answered, or given up on after DEV_CALL_MS by aborting it. A response
  // that has not arrived when its call is aborted is dropped by the browser, its Set-Cookie never processed; one whose headers had
  // already arrived has applied its cookie before the next call is sent. Either way a call carries, and leaves behind, what the last
  // one left. (An aborted request may still have been handled by the server; at worst that leaves an unused request that expires on
  // its own.) `mine`: the attempt a create or poll belongs to; one that was stopped before its turn comes is not sent at all.
  const DEV_CALL_MS = 15000;
  let devTurn = Promise.resolve();
  function devCall(path, mine) {
    const run = async () => {
      if (mine && mine.stopped) return null;
      const ctl = typeof AbortController === "function" ? new AbortController() : null;
      const timer = ctl ? setTimeout(() => ctl.abort(), DEV_CALL_MS) : 0;
      try {
        const r = await fetch(`/auth/device-login${path}`, { method: "POST", credentials: "same-origin", cache: "no-store", headers: { "Content-Type": "application/json" }, body: "{}", ...(ctl ? { signal: ctl.signal } : {}) });
        let body = null;
        try { body = await r.json(); } catch { /* no body, or not JSON */ }
        return { r, body };
      } finally { clearTimeout(timer); }
    };
    const call = devTurn.then(run);
    devTurn = call.then(() => undefined, () => undefined);
    return call;
  }
  const clock = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
  function devStop() {
    hideQr();
    if ($("devLoading")) $("devLoading").hidden = true;
    if (!dev) return;
    dev.stopped = true;
    clearTimeout(dev.poll); clearInterval(dev.tick);
    dev = null;
  }
  function devSay(text, bad, spent) {
    $("devStatus").textContent = text;
    $("devStatus").classList?.[bad ? "add" : "remove"]("bad");
    $("devCode").classList?.[spent ? "add" : "remove"]("spent");
  }
  function devEnded(text, bad) {
    devStop();
    devSay(text, bad, true);
    $("devNew").hidden = false;
    hideQr();
  }
  // ── #3061 (P2b): the approve link as a QR code ──
  // The link is THIS page's own address plus the code on screen — /settings/access?approve=XXXX-XXXX — and nothing else: no
  // request id, no cookie, no token (the request's poll cookie is HttpOnly and never leaves this browser). A device that
  // opens it has to be signed in as the verified owner to do anything with it, and what it opens is the same "Add device"
  // dialog with the code filled in: the person still presses Continue, sees who is asking, and presses Allow. A sign-in page
  // reached as localhost cannot be opened from another device, so no code is drawn there.
  const reachableFromElsewhere = () => !/^(localhost|.*\.localhost|127(\.\d{1,3}){3}|\[?::1\]?)$/i.test(location.hostname);
  function hideQr() { if (!loginQr) return; $("devQr").hidden = true; $("devQrSvg").replaceChildren(); }
  async function showQr(code, mine) {
    if (!loginQr || !reachableFromElsewhere()) return;
    let make;
    try { const m = await import("/assets/qrcode.module.js"); make = m.default || m.qrcode; } catch { return; }
    if (dev !== mine || mine.stopped) return;                  // this request ended, or a newer one began, while the encoder loaded
    const qr = make(0, "M");
    qr.addData(`${location.origin}/settings/access?approve=${encodeURIComponent(code)}`);
    qr.make();
    const n = qr.getModuleCount(), size = n + 8;
    let d = "";
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + 4} ${r + 4}h1v1h-1z`;
    const NS = "http://www.w3.org/2000/svg", svg = $("devQrSvg");
    svg.setAttribute("viewBox", `0 0 ${size} ${size}`);
    const back = document.createElementNS(NS, "rect"), dark = document.createElementNS(NS, "path");
    back.setAttribute("width", String(size)); back.setAttribute("height", String(size)); back.setAttribute("fill", "#fff");
    dark.setAttribute("d", d); dark.setAttribute("fill", "#000");
    svg.replaceChildren(back, dark);
    $("devQr").hidden = false;
  }
  async function devStart() {
    retireEntries();
    devStop();
    $("form").hidden = true; $("device").hidden = false; $("devNew").hidden = true;
    hideQr();
    $("devCode").textContent = "";
    if ($("devLoading")) { $("devLoading").hidden = false; $("devLoading").setAttribute?.("aria-label", t("dev_title")); }
    devSay("", false, true);
    const mine = { stopped: false, poll: 0, tick: 0, deadline: 0, lost: 0 };
    dev = mine;
    let made;
    try { made = await devCall("", mine); } catch { if (!mine.stopped) devEnded(t("dev_failed"), true); return; }
    if (mine.stopped || !made) return;
    if ($("devLoading")) $("devLoading").hidden = true;
    const { r, body } = made;
    if (!r.ok || !body || typeof body.code !== "string") {
      if (r.status === 429) {
        let wait = Number(r.headers.get("Retry-After")) * 1000;
        if (Number.isFinite(body && body.retryAfterMs)) wait = body.retryAfterMs;
        devEnded(t("dev_limited").replace("{duration}", duration(Number.isFinite(wait) && wait > 0 ? wait : 60000)), true);
      } else devEnded(r.status === 503 ? t("dev_busy") : r.status === 404 ? t("dev_unavailable") : t("dev_failed"), true);
      return;
    }
    $("devCode").textContent = body.code;
    $("devCode").classList?.remove("spent");
    showQr(body.code, mine);
    // The countdown runs on this browser's own clock from when the code arrived (the server's is the authority: its poll
    // says `expired` when it is).
    mine.deadline = Date.now() + (Number.isFinite(body.ttlMs) && body.ttlMs > 0 ? body.ttlMs : 300000);
    const waiting = () => devSay(t("dev_waiting").replace("{time}", clock(mine.deadline - Date.now())), false, false);
    waiting();
    mine.tick = setInterval(() => { if (!mine.stopped && !mine.approved) waiting(); }, 1000);
    const again = () => { if (!mine.stopped) mine.poll = setTimeout(ask, DEV_POLL_MS); };
    const ask = async () => {
      let asked = null;
      try { asked = await devCall("/poll", mine); } catch { /* below */ }
      if (mine.stopped) return;
      const p = asked && asked.r, state = asked && asked.body && asked.body.state;
      if (state === "approved" && p && p.ok) {
        mine.approved = true;
        devSay(t("dev_approved"), false, false);
        clearBounce(); location.replace(nextTarget());
        return;
      }
      if (p && p.status === 404) { devEnded(t("dev_unavailable"), true); return; }          // closed while waiting (e.g. web authorization turned off)
      if (state === "denied") { devEnded(t("dev_denied"), true); return; }
      if (state === "expired") { devEnded(t("dev_expired"), true); return; }
      if (state === "pending") { mine.lost = 0; again(); return; }
      // The network, or an answer that is none of these: keep trying — the server ends the request when it is time —
      // but say so after a few, and stop waiting once the code's own time is well past.
      if (Date.now() > mine.deadline + 15000) { devEnded(t("dev_expired"), true); return; }
      if (++mine.lost >= 3) devSay(t("dev_lost"), true, false);
      again();
    };
    again();
  }
  async function devBack() {
    const mine = dev;
    devStop();
    $("device").hidden = true; $("form").hidden = false;
    $("code").focus();
    // Queued behind a create or poll of this attempt that is still on the wire (it needs the cookie that call sets), and ahead of
    // whatever the person asks for next: a new attempt never starts while this one's cancel is still out.
    if (mine && !mine.approved) { try { await devCall("/cancel"); } catch { /* it expires by itself */ } }
  }
  if (deviceLogin) {
    $("another").addEventListener("click", () => { devStart(); });
    $("devNew").addEventListener("click", () => { devStart(); });
    $("devBack").addEventListener("click", () => { devBack(); });
  }

  async function probe() {
    // A second bounce inside ten seconds means the cookie is valid but not being sent on the
    // navigation; going round again would loop, so stop and let the person type a code.
    if (recentlyBounced()) return false;
    try {
      // Signed out, this answers 401 — and the browser logs that request in red in DevTools. That is expected: the
      // probe asks "is there a session?", and no is a normal answer here (decided against reshaping the auth API).
      const r = await fetch("/auth/session", { credentials: "same-origin", cache: "no-store" });
      // M-5444: no sign-in here any more: a chat copy it left (chat-copy.js DB_NAME) can't be read by anyone, and goes.
      if (r.status === 401) { try { window.indexedDB?.deleteDatabase("agend-chat-copy"); } catch { /* storage refused */ } }
      // M-5491: and how its last chat looked (first-look.js KEY): a session can end without a sign-out, with no page open that would delete it.
      if (r.status === 401) { try { localStorage.removeItem("agend_first_look"); } catch { /* storage refused */ } }
      return r.ok;
    } catch { return false; }
  }

  // What a refused POST /auth/login says (the form's and the fragment's exchange alike): 429 and 5xx are not a wrong code.
  const failureText = (status) => (status === 429 ? deviceText("paused") : status >= 500 ? deviceText("unconfirmed") : deviceText("refused"));

  // #3270: the exchange of the code `agend web` put in the fragment. Resolves null once the browser is on its way into the
  // app, else the words for why not — the form then shows them, so an expired or used code never leaves a blank page. The
  // code itself is never shown or put in the box: whatever it was, it is spent or useless now.
  async function autoSignIn(code) {
    $("checking").textContent = t("working");
    try {
      const r = await fetch("/auth/login", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      if (r.ok) { clearBounce(); location.replace(nextTarget()); return null; }
      return r.status === 429 || r.status >= 500 ? failureText(r.status) : t("autofail");
    } catch {
      return t("network");
    }
  }

  // S-118: one complete value chooses one existing route. Never strip a letter/dash into a TOTP.
  function codeValue() {
    const raw = $("code").value.trim();
    if (/^[0-9]{6}$/.test(raw)) return { path: "/auth/totp", code: raw, wait: /^[2-7]{6}$/.test(raw) };
    if (/^(?:[A-Z2-7]{8}|[A-Z2-7]{4}-[A-Z2-7]{4})$/i.test(raw)) return { path: "/auth/login", code: raw.replace("-", "").toUpperCase(), wait: false };
    return null;
  }
  const autoAttempts = new Set(), activeEntries = new Map();
  let entryTimer = 0, pauseTimer = 0, pausedUntil = 0, entryVersion = 0, latestEntry = null;
  let composing = false, pasteInput = false, entryStopped = false, signedIn = false, observedValue = "";
  const entryKey = (value) => value ? `${value.path}:${value.code}` : `invalid:${$("code").value}`;
  function cancelEntryTimer() { clearTimeout(entryTimer); entryTimer = 0; }
  function retireEntries() {
    cancelEntryTimer(); entryVersion++; latestEntry = null;
    for (const attempt of activeEntries.values()) attempt.controller?.abort();
    activeEntries.clear();
  }
  function entryCurrent(mine) {
    return !entryStopped && !signedIn && !$("form").hidden && mine === latestEntry && mine.version === entryVersion && entryKey(codeValue()) === mine.key;
  }
  function entryMessage(text, hint = "") {
    paint($("msg"), text); $("msg").classList?.remove("ok");
    if ($("authHint")) { paint($("authHint"), hint); $("authHint").hidden = !hint; }
    else if (hint) paint($("msg"), `${text} ${hint}`); // cached HTML still gets the complete recovery guidance
  }
  function entryButton() {
    const paused = pausedUntil > Date.now();
    $("go").disabled = paused || !!(latestEntry && activeEntries.get(latestEntry.key) === latestEntry);
    $("go").textContent = paused ? t("pause_button") : $("go").disabled ? t("working") : t("submit");
  }
  async function submitEntry(manual = false) {
    cancelEntryTimer();
    if (entryStopped || signedIn || $("form").hidden || composing || pausedUntil > Date.now()) return;
    const value = codeValue();
    if (!value) { if (manual) entryMessage(t("invalid")); return; }
    const key = entryKey(value);
    if (activeEntries.has(key) || (!manual && autoAttempts.has(key))) return;
    // Explicit submit may be the first observation of the value (autofill or an old HTML form).
    if (observedValue !== key) { retireEntries(); observedValue = key; }
    autoAttempts.add(key);
    const mine = { key, version: entryVersion, controller: typeof AbortController === "function" ? new AbortController() : null };
    latestEntry = mine; activeEntries.set(key, mine); entryMessage(""); entryButton();
    try {
      const r = await fetch(value.path, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: value.code }), ...(mine.controller ? { signal: mine.controller.signal } : {}) });
      if (!entryCurrent(mine)) return;
      if (r.ok) { signedIn = true; cancelEntryTimer(); clearTimeout(pauseTimer); clearBounce(); location.replace(nextTarget()); return; }
      if (r.status === 429) {
        let wait = Number(r.headers.get("Retry-After")) * 1000;
        try { const body = await r.json(); if (Number.isFinite(body?.retryAfterMs) && body.retryAfterMs > 0) wait = body.retryAfterMs; } catch { /* use the header */ }
        if (!entryCurrent(mine)) return;
        wait = Number.isFinite(wait) && wait > 0 ? wait : 60000;
        pausedUntil = Date.now() + wait;
        entryMessage(t("pause_for").replace("{duration}", duration(wait))); $("msg").classList?.add("ok");
        clearTimeout(pauseTimer);
        pauseTimer = setTimeout(() => {
          if (entryStopped || signedIn) return;
          pausedUntil = 0; entryMessage(t("ready_again")); $("msg").classList?.add("ok"); entryButton();
        }, wait);
      } else if (value.path === "/auth/totp" && r.status === 404) entryMessage(t("unavailable"));
      else if (value.path === "/auth/totp" && r.status === 401) entryMessage(t("totp_refused"), t("totp_help"));
      else entryMessage(failureText(r.status));
    } catch {
      if (entryCurrent(mine)) entryMessage(t("network"));
    } finally {
      if (activeEntries.get(key) === mine) activeEntries.delete(key);
      if (entryCurrent(mine)) { entryButton(); if (!(pausedUntil > Date.now())) $("code").select(); }
    }
  }
  function entryInput(event = {}) {
    cancelEntryTimer();
    const value = codeValue(), key = entryKey(value);
    if (key !== observedValue) { retireEntries(); observedValue = key; if (!(pausedUntil > Date.now())) entryMessage(""); entryButton(); }
    const pasted = pasteInput || event.inputType === "insertFromPaste"; pasteInput = false;
    if (entryStopped || signedIn || $("form").hidden || composing || event.isComposing || pausedUntil > Date.now() || !value) return;
    if (!pasted && value.wait) entryTimer = setTimeout(() => { submitEntry(); }, 800);
    else void submitEntry();
  }
  $("code").addEventListener("keydown", cancelEntryTimer);
  $("code").addEventListener("paste", () => { cancelEntryTimer(); pasteInput = true; Promise.resolve().then(() => { pasteInput = false; }); });
  $("code").addEventListener("input", entryInput);
  $("code").addEventListener("compositionstart", () => { composing = true; cancelEntryTimer(); });
  $("code").addEventListener("compositionend", () => { composing = false; entryInput(); });
  $("form").addEventListener("submit", (event) => { event.preventDefault(); return submitEntry(true); });
  globalThis.addEventListener?.("pagehide", () => { entryStopped = true; retireEntries(); clearTimeout(pauseTimer); });

  (async () => {
    // Someone who already has a session is simply let in: the code in the link is not exchanged over it (it stays unspent
    // and, being from a link, short-lived anyway).
    if (await probe()) { markBounce(); location.replace(nextTarget()); return; }
    let failure = null;
    if (autoCode) {
      failure = await autoSignIn(autoCode);
      if (failure === null) return;
    }
    showForm();
    if (failure) $("msg").textContent = failure;
  })();
})();
