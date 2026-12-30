import { TopNotice } from "/assets/top-notice.js";
import { stripText } from "/assets/strip-text.js";
// #2233: signing a backend in from the dashboard — the dialog, the line every admin page shows while a sign-in runs,
// and the list Settings → Agents shows. Behind the session gate (/ui/js/); a guest's page never loads it.
//
// What the page is told comes from GET /ui/backend-login, as this session may see it (web-backend-login.ts): the
// session that started a sign-in gets its terminal link, access code and device code; every other admin page only that
// one runs, on which device, and may cancel it. The stream's `backend_login` event carries nothing — it only says to
// read again. Starting is two steps, as in chat: check (the server keeps what it found) and start (with its id).
import { openClaudeCredentials } from "./claude-credentials.js";
import { html, useEffect, useState, useRef } from "/assets/app-html.js";
import { t, register, lang, onLang } from "/assets/app-i18n.js";
import { appStore, createStore, useStore } from "/assets/app-store.js";
import { closeDialog, shellStore, showDialog } from "/assets/app-shell.js";
import { Dialog } from "/assets/ui-dialog.js";
import { confirmDialog } from "/assets/ui-confirm.js";
import { toast } from "/assets/ui-toast.js";
import { mountStructuredSignIns, shortUrl } from "./structured-signin.js";
import { Icon } from "/assets/ui-icons.js";
import { CliProductMark, cliLabel } from "./cli-picker.js";
import { identityText } from "./account-identity.js";
import { FIRST_RUN_BACKENDS, capsOf } from "./cli-caps.js";

register("signin", {
  en: {
    title: "Connect an AI account: {0}",
    checking: "Checking whether your {0} account is connected…",
    confirmDevice: "This starts {0}'s own authorization on the AgEnD computer. You get a link and an authorization code here: finish on {0}'s official website.",
    confirmTerminal: "This starts {0}'s own authorization on the AgEnD computer and opens it as a terminal in your browser (only that authorization, no shell). You get the link and a one-time access code here.",
    stillSignedIn: "It is still connected: connecting again replaces that connection.",
    logoutFirst: "It disconnects first ({0}), then connects again.",
    publicNote: "Not at the AgEnD computer? A temporary public link opens the terminal from anywhere, for this authorization only.",
    go: "Connect",
    goPublic: "Use a temporary public link",
    cancel: "Cancel",
    close: "Close",
    starting: "Starting…",
    deviceStep: "Finish on the provider's official website: open this page and enter the authorization code:",
    linkStep: "Open this page to authorize on the provider's official website; if it gives you an authorization code, paste it into the authorization terminal:",
    terminalStep: "Open the authorization terminal and enter this access code there. It works once, for {0} minutes.",
    openTerminal: "Open the authorization terminal",
    accessCode: "Access code",
    code: "Authorization code",
    copy: "Copy",
    copied: "Copied",
    publicLink: "Public link: anyone with the link and the access code could use it — keep both to yourself.",
    loopback: "This terminal listens on the AgEnD computer's own address only. Open it on that computer, or set web_terminal.bind for your network.",
    waitingHint: "Waiting for the provider's authorization link…",
    signedIn: "Your {0} account is connected.",
    ended: "The authorization ended.",
    cancelSignIn: "Cancel connecting",
    cancelled: "Connecting cancelled.",
    cancelOther: "Cancel that connection and continue",
    busy: "Your {0} account is already being connected. Cancel that connection first, then try again.",
    running: "Connecting your {0} account (started on {1}).",
    open: "Open",
    expired: "That took too long — start again.",
    notHere: "Connecting an AI account is not available over the public link. Open the dashboard on the AgEnD computer, or use /login in your chat.",
    notAdmin: "Only a fleet admin signed in on the AgEnD computer or its network can connect an AI account.",
    notOffered: "A public link is not offered for this authorization.",
    failed: "That did not work.",
    listTitle: "AI accounts",
    browserRunning: "Connecting your {0} account on the AgEnD computer",
    consoleFallback: "Use console fallback",
    consoleFallbackNote: "Using the console takes the only terminal sign-in. Until it finishes or you cancel it, Grok and any other AI that connects through the terminal has to wait.",
    defaultAccount: "Default connection",
    listHint: "Connect AI accounts: each AI account connected on the AgEnD computer, and each credential profile an agent uses. Connecting finishes on the provider's official website.",
    stUsable: "connected",
    stNotSignedIn: "not connected",
    stNotInstalled: "not installed",
    stTooOld: "too old",
    stUnknown: "not checked",
    signIn: "Connect account",
    signInAgain: "Reconnect",
    onHost: "Connect on the AgEnD computer: {0}",
    install: "Install on the AgEnD computer: {0}",
    update: "Update on the AgEnD computer: {0}",
    profile: "{0} · profile {1}",
    profileUsage: "{0} · usage sign-in of {1}",
  },
  "zh-TW": {
    title: "連接 AI 帳號：{0}",
    checking: "正在確認 {0} 帳號是否已連接…",
    confirmDevice: "這會在 AgEnD 電腦上啟動 {0} 自己的授權流程。這裡會給你一個連結和授權碼，請前往 {0} 官方網站完成授權。",
    confirmTerminal: "這會在 AgEnD 電腦上啟動 {0} 自己的授權流程，並在瀏覽器以終端機開啟（只有這個授權流程，沒有 shell）。這裡會給你連結和一次性存取碼。",
    stillSignedIn: "目前仍是連接狀態：重新連接會取代原本的連接。",
    logoutFirst: "會先撤銷連接（{0}），再重新連接。",
    publicNote: "不在 AgEnD 電腦前？臨時公開連結可以從任何地方開啟終端機，只用於這次授權。",
    go: "連接",
    goPublic: "使用臨時公開連結",
    cancel: "取消",
    close: "關閉",
    starting: "啟動中…",
    deviceStep: "前往官方網站完成授權：開啟這個頁面，輸入授權碼：",
    linkStep: "開啟這個頁面，在官方網站完成授權；如果網站給你一組授權碼，請貼到授權終端機：",
    terminalStep: "開啟授權終端機，在那裡輸入這個存取碼。只能用一次，{0} 分鐘內有效。",
    openTerminal: "開啟授權終端機",
    accessCode: "存取碼",
    code: "授權碼",
    copy: "複製",
    copied: "已複製",
    publicLink: "公開連結：拿到連結和存取碼的人都能使用——兩者都只留給自己。",
    loopback: "這個終端機只在 AgEnD 電腦自己的位址上接聽。請在那台電腦上開啟，或為你的網路設定 web_terminal.bind。",
    waitingHint: "等待官方網站的授權連結…",
    signedIn: "{0} 帳號已連接。",
    ended: "授權流程已結束。",
    cancelSignIn: "取消連接",
    cancelled: "已取消連接。",
    cancelOther: "取消那個連接並繼續",
    busy: "正在連接 {0} 帳號。請先取消那個連接，再重試。",
    running: "正在連接 {0} 帳號（從 {1} 啟動）。",
    open: "開啟",
    expired: "等太久了——請重新開始。",
    notHere: "公開連結上不能連接 AI 帳號。請在 AgEnD 電腦上開啟儀表板，或在聊天裡用 /login。",
    notAdmin: "只有在 AgEnD 電腦或它的網路上登入的 Fleet 管理員，才能連接 AI 帳號。",
    notOffered: "這次授權不提供公開連結。",
    failed: "沒有成功。",
    listTitle: "AI 帳號",
    browserRunning: "正在 AgEnD 電腦連接 {0} 帳號",
    consoleFallback: "改用主控台備援",
    consoleFallbackNote: "改用主控台會佔用唯一的終端登入。在它完成或你取消之前，Grok 和其他走終端登入的 AI 都要等。",
    defaultAccount: "預設連接",
    listHint: "連接 AI 帳號：AgEnD 電腦上連接的每個 AI 帳號，以及 Agent 使用的每個憑證設定檔。連接時會前往供應商官方網站完成授權。",
    stUsable: "已連接",
    stNotSignedIn: "未連接",
    stNotInstalled: "未安裝",
    stTooOld: "版本太舊",
    stUnknown: "未檢查",
    signIn: "連接帳號",
    signInAgain: "重新連接",
    onHost: "在 AgEnD 電腦上連接：{0}",
    install: "在 AgEnD 電腦上安裝：{0}",
    update: "在 AgEnD 電腦上更新：{0}",
    profile: "{0} · 設定檔 {1}",
    profileUsage: "{0} · {1} 的用量登入",
  },
});
// M-3238 (the user): the device step as numbered steps with a big link and a big code, and the end as one headline and one
// plain line on which agents were reloaded (it was the chat's status lines, with their `backticks` and "instance").
register("signin", {
  en: {
    stepOpen: "Open sign-in page", deviceStepTitle: "Finish on the provider's official website", stepCode: "Enter this code on that page", stepPaste: "If the page gives you a code, paste it into the authorization terminal.",
    stepTerminal: "Open the authorization terminal", stepAccess: "Enter this access code there. It works once, for {0} minutes.",
    stepBack: "Come back here when you're done. This page updates by itself.", copyLink: "Copy link",
    doneReloading: "Reloading the agents that use this account…",
    doneReloaded: "Reloaded to use it: {0}.",
    doneReloadedCaption: "Reloaded to use this account:",
    donePendingCaption: "Still reloading (they come back on their own):",
    doneNone: "Ready: no agent uses it at the moment.",
    donePending: "Still reloading: {0}. They come back on their own.",
    doneFailed: "The agents that use it could not be reloaded automatically. If one does not answer, restart it from Fleet.",
    doneCleanup: "The sign-in program on this computer could not be confirmed closed.",
  },
  "zh-TW": {
    stepOpen: "開啟登入頁面", deviceStepTitle: "前往官方網站完成授權", stepCode: "在那個頁面輸入這組授權碼", stepPaste: "如果頁面給你一組授權碼，請貼到授權終端機。",
    stepTerminal: "開啟授權終端機", stepAccess: "在那裡輸入這個存取碼。只能用一次，{0} 分鐘內有效。",
    stepBack: "完成後回到這裡，這個畫面會自動更新。", copyLink: "複製連結",
    doneReloading: "正在重新載入使用這個帳號的 Agent…",
    doneReloaded: "已重新載入，改用這個帳號：{0}。",
    doneReloadedCaption: "已重新載入並改用這個帳號的 Agent：",
    donePendingCaption: "還在重新載入（會自己恢復）：",
    doneNone: "已就緒：目前沒有 Agent 使用它。",
    donePending: "還在重新載入：{0}。它們會自己恢復。",
    doneFailed: "無法自動重新載入使用它的 Agent。如果有 Agent 沒有回應，請到 Fleet 重新啟動它。",
    doneCleanup: "無法確認這台電腦上的登入程式已關閉。",
  },
});
const tn = (k, ...v) => t(`signin.${k}`, ...v);
// M-4298: `usage` — the profile's usage-only sign-in, never its agents' own.
const shownOf = (backend, profile, usage = false) => (profile ? tn(usage ? "profileUsage" : "profile", cliLabel(backend), usage && profile.startsWith("@default-") ? tn("defaultAccount") : profile) : cliLabel(backend));
/** An agent by the name the person sees (its display name). */
const agentLabel = (n) => { const it = (appStore.get().instances || []).find((i) => i && i.name === n); return (it && typeof it.display_name === "string" && it.display_name.trim()) || n; };
/**
 * M-3238 (the user; Argon's review): after a good sign-in — a check banner with the headline, then what bringing its agents
 * back did: the agents reloaded (or still reloading) as tags in one box, or one quiet line (reloading…, none, could not).
 */
function SignedIn({ login }) {
  const r = login.recovery, back = r ? [...(r.woken || []), ...(r.restarted || [])] : [], pending = r ? r.pending || [] : [];
  const list = !r || r.failed ? null : pending.length ? ["donePendingCaption", pending] : back.length ? ["doneReloadedCaption", back] : null;
  return html`<div class="signin-done-banner" role="status"><${Icon} name="check" size=${18} /><span class="signin-headline">${tn("signedIn", shownOf(login.backend, login.profile, login.usage === true))}</span></div>
    ${list ? html`<div class="signin-recovery-box" data-recovery="known"><span class="note">${tn(list[0])}</span>
        <div class="chips">${list[1].map((n) => html`<span key=${n} class="tag" title=${n}>${agentLabel(n)}</span>`)}</div></div>`
      : html`<p class=${r && r.failed ? "s-info signin-after" : "note signin-after"} data-recovery=${r ? "known" : "pending"}>${!r ? tn("doneReloading") : r.failed ? tn("doneFailed") : tn("doneNone")}</p>`}
    ${login.cleanupFailed ? html`<p class="s-info signin-after">${tn("doneCleanup")}</p>` : null}`;
}

/** What this page knows: the current sign-in as this session may see it, and Settings' list. */
export const signInStore = createStore({ loaded: false, login: null, targets: [], structured: null });

let reading = null, again = false;
/**
 * Read GET /ui/backend-login (one read at a time). Asked again while one is on its way (an event that came after it was
 * sent): one more read follows it, so the last change is never missed (#2262 review).
 */
export function refreshSignIn() {
  if (reading) { again = true; return reading; }
  reading = Promise.all([
    fetch("/ui/backend-login", { cache: "no-store" }).then(r => r.ok ? r.json() : null).catch(() => null),
    fetch("/ui/browser-backend-signins", { cache: "no-store" }).then(r => r.ok ? r.json() : null).catch(() => null),
  ]).then(([b, structured]) => {
    if (b) signInStore.set({ loaded: true, login: b.login || null, targets: Array.isArray(b.targets) ? b.targets : [] });
    signInStore.set({ structured: structured && Array.isArray(structured.selected) && Array.isArray(structured.pending) ? structured : null }); return b;
  })
    .catch(() => null)
    .finally(() => { reading = null; if (again) { again = false; void refreshSignIn(); } });
  return reading;
}

let installed = false;
/** Once per admin page: listen for `backend_login`, read once, and show the line while a sign-in runs. */
export function installSignIn() {
  if (installed || !signInOffered()) return;
  installed = true;
  const on = appStore.get().streamOn;
  if (typeof on === "function") on("backend_login", () => { void refreshSignIn(); });
  void refreshSignIn().then(() => {
    // A navigation hint from the installer, never authority to start a CLI or cancel another writer.
    const backends = installerSignInBackends(typeof location === "undefined" ? "" : location.search);
    if (backends && signInStore.get().structured) showDialog(BrowserSignInDialog, { backends });
  });
  shellStore.set({ banner: SignInLine });
}

export function installerSignInBackends(search) {
  const csv = new URLSearchParams(search).get("backend_signins");
  if (!csv || csv.length > 100) return null;
  const ids = csv.split(",");
  return ids.length <= FIRST_RUN_BACKENDS.length && ids.every(b => FIRST_RUN_BACKENDS.includes(b)) ? [...new Set(ids)] : null;
}

/**
 * #3212: which backends' NAMED accounts the dashboard signs in with the structured controls (Sign in → open the page → paste the code), as the default account is.
 * The registry's `host.structuredSignIn.named` (a login screen checked under a relocated home with these controls; cli-caps.js: `structuredNamedSignIn`); another backend's named account keeps the older
 * dialog, which says what to run on the machine (or, where the host signs it in from the dashboard, runs it in the web terminal).
 */
/** One named account's sign-in controls on this host (the same endpoint as the default account's, addressed by `?backend=&profile=`). */
export const profileSignInEndpoint = (backend, profile, usage = false) => `/ui/browser-backend-signins?backend=${encodeURIComponent(backend)}&profile=${encodeURIComponent(profile)}${usage ? "&usage=1" : ""}`;

/** Open the dialog for one login (a backend's default one, or a credential profile): the same dialog for both. */
export function openSignIn({ backend, profile, method, machine, subscription = false }) {
  if(backend === "claude-code" && !machine && !subscription)return openClaudeCredentials({backend,profile,initial:method||"subscription",continueSubscription:()=>openSignIn({backend,profile,subscription:true})});
  const caps = capsOf(backend);
  if (caps?.structuredSignIn && (!profile || caps.structuredNamedSignIn)) showDialog(BrowserSignInDialog, { backend, ...(profile ? { profile } : {}) });
  else showDialog(SignInDialog, { backend, ...(profile ? { profile } : {}) });
}

/**
 * M-4298: sign in a setup-token profile's usage-only Claude login (its own folder; the agents are not touched). M-4464: with the same controls as adding an account
 * (open Claude's page, paste the code back), not the web-terminal window and its temporary public link.
 */
export function openUsageSignIn(profile) { showDialog(BrowserSignInDialog, { backend: "claude-code", profile, usage: true }); }

/** Open the dialog on the running sign-in (its starter's view, or the cancel-only one). */
function openRunning(login) { showDialog(SignInDialog, { backend: login.backend, ...(login.profile ? { profile: login.profile, ...(login.usage === true ? { usage: true } : {}) } : {}), resume: true }); }

async function post(path, body) {
  try {
    const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    let json = null; try { json = await res.json(); } catch { /* none */ }
    return { ok: res.ok, status: res.status, body: json };
  } catch { return { ok: false, status: 0, body: null }; }
}

const errorText = (code) => (code === "confirm_expired" ? tn("expired") : code === "tunnel_not_offered" ? tn("notOffered")
  : code === "sign_in_not_over_public_link" ? tn("notHere") : code === "sign_in_needs_a_local_admin" ? tn("notAdmin") : tn("failed"));
/**
 * #2233: Sign in was never offered on the public link's page. M-3278 (decision 7933bf90): it is for the link's admin session
 * now, as on the local dashboard; a guest's page over the link still never shows it (the server refuses anyone but an admin).
 */
export const signInOffered = () => !(typeof document !== "undefined" && document.body && document.body.dataset.publicLink === "1" && document.body.dataset.tier === "guest");
const loopbackHost = (h) => h === "localhost" || h === "::1" || h === "[::1]" || /^127\./.test(h);

function CopyButton({ value, label, small = false }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => { try { await navigator.clipboard.writeText(value); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { toast(value); } };
  return html`<button type="button" class=${`btn${small ? " btn-sm" : ""} signin-copy`} onClick=${copy}><${Icon} name="copy" size=${14} /><span>${copied ? tn("copied") : label}</span></button>`;
}


/** The starter's view of a running sign-in: the device link and code, or the terminal and its access code. */
function Running({ login }) {
  const { hint, terminal, accessCode } = login;
  const away = terminal && terminal.loopback && typeof location !== "undefined" && !loopbackHost(location.hostname);
  // M-3238 (the user; Argon's review): the step circles; a short primary 「開啟登入頁面」 beside Copy link, the page's address
  // a quiet note under them; the code with Copy in one box; "come back here" a quiet status line — as the account dialog's
  // cards draw it. The terminal the same way.
  let url = null;
  if (hint) { try { url = new URL(hint.url); } catch { url = null; } }
  const step = (title, body) => html`<li><div class="signin-step-body"><span class="signin-step-title">${title}</span>${body}</div></li>`;
  const codeBox = (label, value) => html`<div class="signin-code-box"><code class="signin-code" aria-label=${`${label} ${value}`}>${value}</code><${CopyButton} value=${value} label=${tn("copy")} small=${true} /></div>`;
  return html`<div class="signin-run">
    ${hint ? html`<ol class="signin-steps">
      ${step(tn("deviceStepTitle"), hint.linkable && url ? html`<div class="signin-linkrow"><a data-trust="navigation" class="btn btn-primary signin-open" href=${hint.url} target="_blank" rel="noopener noreferrer">${tn("stepOpen")}<${Icon} name="external" size=${14} /></a><${CopyButton} value=${hint.url} label=${tn("copyLink")} /></div>
          <span class="note mono signin-url">${url ? shortUrl(url) : hint.url}</span>`
        : html`<div class="signin-code-box"><code class="signin-value">${hint.url}</code><${CopyButton} value=${hint.url} label=${tn("copyLink")} small=${true} /></div>`)}
      ${hint.code ? step(tn("stepCode"), codeBox(tn("code"), hint.code)) : step(tn("stepPaste"), null)}</ol>
      ${terminal ? null : html`<p class="s-info signin-back" role="status">${tn("stepBack")}</p>`}` : null}
    ${terminal ? html`<ol class="signin-steps">
      ${step(tn("stepTerminal"), html`<div class="signin-linkrow"><a data-trust="navigation" class="btn btn-primary signin-open" href=${terminal.url} target="_blank" rel="noopener noreferrer">${tn("openTerminal")}<${Icon} name="external" size=${14} /></a></div>`)}
      ${accessCode ? step(tn("stepAccess", terminal.ttlMinutes), codeBox(tn("accessCode"), accessCode)) : null}</ol>
      <p class="s-info signin-back" role="status">${tn("stepBack")}</p>
      ${terminal.public ? html`<p class="signin-note">${tn("publicLink")}</p>` : null}
      ${away ? html`<p class="signin-note">${tn("loopback")}</p>` : null}` : null}
    ${!hint && !terminal ? html`<p class="signin-note">${tn("waitingHint")}</p>` : null}
  </div>`;
}

/**
 * The Sign in dialog of Settings → Accounts, for the default account and (with `profile`, #3212) for a named account on this host: one press of Sign in, the
 * provider's page, the code pasted back. The title says which account (`Sign in to Claude Code · CHY` / `· Default sign-in`) and the two look the same, so the cards
 * leave out what only the first-install page needs (see `dialog` in structured-signin.js); the console fallback is a line of small text at the bottom. A named
 * account's sign-in lives as long as this dialog: closing it (Close, ×, Esc, or the fallback) ends the sign-in THIS dialog started — by its run id, never one another session or
 * tab started — so none of its own is left running to refuse Remove or Sign out.
 * `backends` (the installer's `?backend_signins=` list) is the setup page's own list, drawn as it was.
 * Shared pieces only: Dialog, `.btn`, `.note`, the in-app confirmation (ui-confirm.js).
 */
export function BrowserSignInDialog({ backend, profile, usage = false, backends, onClose }) {
  const root = useRef(null), close = onClose || closeDialog, cardsRef = useRef(null);
  const [running, setRunning] = useState(false);   // M-3238: a sign-in of this account runs: its Cancel is in the footer
  // The id of the run THIS dialog started (a named account's): closing the dialog ends exactly that run — never one another session or another tab started.
  const run = useRef(null);
  const endpoint = profile ? profileSignInEndpoint(backend, profile, usage) : "/ui/browser-backend-signins";
  const single = !backends;
  useEffect(() => {
    let cards, last = "";
    const seen = new Set();   // M-4274: the CLIs this dialog has seen selected
    // Ridge #3321 S01: "Sign in again" asks in the dashboard's own confirmation (its title names the CLI), not the browser's.
    const ask = (message, cli) => confirmDialog({ title: t("signin.reloginTitle", cli), message, confirmLabel: t("signin.reloginGo") });
    cards = mountStructuredSignIns(root.current, { endpoint, lang, ask, dashboard: true, codeHint: b => !!capsOf(b)?.codeHint, ...(single ? { dialog: true, focus: backend, footerCancel: true } : {}), started: id => { run.current = id; },
      // The dialog was closed while its start was still in flight and the server made the run after all: nobody sees it, so it is ended here — by its id, so no other run is touched.
      abandoned: id => { if (profile || single) void post(endpoint, { operation: "cancel", id }).then(() => refreshSignIn()); }, changed: next => {
      // M-4274: opening this dialog selects its CLI(s); each one, once the server has it, is never added again by a later poll that lacks it
      // (dismissed in Needs you meanwhile). One not yet seen is asked for again (a first add that failed).
      if (!profile) {
        const wanted = backends || [backend];
        for (const b of wanted) if (next.selected.includes(b)) seen.add(b);
        const missing = wanted.filter(b => !seen.has(b));
        if (missing.length) void cards.addBackends(missing);
      }
      if (single) { const l = next.login && next.login.backend === backend ? next.login : null; setRunning(!!l && l.phase !== "done" && !(l.phase === "failed" && l.reason)); }
      const signature = JSON.stringify([next.login, next.pending]);
      if (signature !== last) { last = signature; void refreshSignIn(); }
    } });
    cardsRef.current = cards;
    const unlisten = onLang(() => cards.relabel());
    return () => {
      unlisten(); cards.dispose();
      // AGEND-203: the default account's too (single dialog) — a sign-in left running behind a closed dialog held this backend's window until its ten minutes were up. The installer's
      // multi-backend list keeps its runs: that page is where they are meant to continue.
      if ((profile || single) && run.current) void post(endpoint, { operation: "cancel", id: run.current }).then(() => refreshSignIn());   // that run only; nothing to end once it is over: the server answers with what is there
    };
  }, [backend, profile, usage, backends]);
  const fallback = async (chosen = backend) => {
    // Awaited: the older dialog opens only once the sign-in is ended and the host's login window is free, so its Sign in cannot meet "another sign-in is running". A named
    // account's: only the run this dialog started is ended (none started here: nothing to end, and one another tab runs is left alone); the default account's, as before.
    const own = profile ? run.current : null;
    if (!profile || own) {
      // AGEND-215: with no run id of its own, only a run on the backend this dialog is for (the one chosen) — never whichever structured run another backend has.
      const result = await post(endpoint, own ? { operation: "cancel", id: own } : { operation: "cancel", ...(profile ? {} : { backend: chosen }) });
      if (!result.ok) { toast(tn("failed")); return; }
      run.current = null;   // ended here: closing this dialog has nothing left to end
    }
    showDialog(SignInDialog, { backend: chosen, ...(profile && chosen === backend ? { profile } : {}) });
  };
  const actions = html`<div class="signin-browser-actions">
    ${single && running ? html`<button type="button" class="btn danger" onClick=${() => cardsRef.current && cardsRef.current.cancel()}>${tn("cancelSignIn")}</button><span class="dlg-spacer"></span>` : null}
    ${backends ? backends.filter(b => capsOf(b)?.chatSignIn).map(b => html`<button type="button" class="btn" onClick=${() => fallback(b)}>${b} · ${tn("consoleFallback")}</button>`) : null}
    <button type="button" class="btn" onClick=${close}>${tn("close")}</button></div>`;
  const account = backend ? (usage && profile ? shownOf(backend, profile, true) : `${cliLabel(backend)} · ${profile || tn("defaultAccount")}`) : "";
  // M-4464: the usage sign-in has no terminal fallback (that window signs the account's own login in, not its usage folder).
  const terminalFallback = single && !usage && capsOf(backend)?.chatSignIn;
  return html`<${Dialog} title=${backends ? tn("listTitle") : tn("title", account)} onClose=${close} actions=${actions}>
    <div class=${`signin-browser${single ? " is-single" : ""}`} ref=${root}></div>
    ${terminalFallback ? html`<p class="note"><button type="button" class="btn btn-sm btn-ghost" onClick=${() => fallback(backend)}>${tn("consoleFallback")}</button></p>` : null}
    ${terminalFallback ? html`<p class="note" data-signin-console-note>${tn("consoleFallbackNote")}</p>` : null}
  </${Dialog}>`;
}

export function SignInDialog({ backend, profile, usage = false, resume = false, onClose }) {
  const s = useStore(signInStore);
  const [step, setStep] = useState(resume ? { kind: "login" } : { kind: "checking" });
  const [busy, setBusy] = useState(false);
  const shown = shownOf(backend, profile, usage);
  const dismiss = onClose || closeDialog;
  const check = () => {
    setStep({ kind: "checking" });
    return post("/ui/backend-login/check", { backend, ...(profile ? { profile, ...(usage ? { usage: true } : {}) } : {}) }).then((r) => {
      if (gone.current) return;
      if (r.body && r.body.confirm) setStep({ kind: "confirm", confirm: r.body.confirm });
      else setStep({ kind: "message", text: (r.body && (r.body.message || (r.body.error && errorText(r.body.error)))) || tn("failed"),
        ...(r.body && r.body.busy && typeof r.body.busy.backend === "string" ? { busy: r.body.busy.backend } : {}) });
    });
  };
  const gone = useRef(false);
  useEffect(() => {
    if (resume) return undefined;
    gone.current = false;
    void check();
    return () => { gone.current = true; };
  }, []);
  const login = s.login;
  const close = () => {
    if (step.kind === "login" && login && login.mine && login.phase === "running" && login.terminal && login.accessCode) {
      // #3321 review: for the sign-in this dialog was showing, and only if the server finds it still that run, still this session's, its terminal still unopened —
      // not "whatever is running", which a page that read two seconds ago can no longer know. A run that is gone or replaced is left alone.
      void post("/ui/backend-login/cancel", { run: login.id, ifUnopened: true }).then(() => refreshSignIn());
    }
    dismiss();
  };
  const live = step.kind === "login" && login && login.phase === "running";
  // While a running sign-in is on screen and the stream is down, read it every 2 s (a page without the stream still sees it
  // move), skipped while the tab is hidden. S-356 (S-344 F11): on the stream, each change is pushed (`backend_login`,
  // installSignIn): no poll, and one read when the stream comes back for what it missed.
  const { connection } = useStore(appStore, (a) => ({ connection: a.connection }));
  const pushed = connection === "live";
  useEffect(() => {
    if (!live) return undefined;
    if (pushed) { void refreshSignIn(); return undefined; }
    const h = setInterval(() => { if (!(typeof document !== "undefined" && document.hidden === true)) void refreshSignIn(); }, 2000);
    return () => clearInterval(h);
  }, [live, pushed]);
  const start = async (tunnel) => {
    setBusy(true); setStep({ kind: "starting" });
    const r = await post("/ui/backend-login/start", { confirm: step.confirm.id, ...(tunnel ? { tunnel: true } : {}) });
    setBusy(false);
    if (r.body && r.body.login) { signInStore.set({ login: r.body.login }); setStep({ kind: "login" }); return; }
    setStep({ kind: "message", text: (r.body && (r.body.message || (r.body.error && errorText(r.body.error)))) || tn("failed"),
      ...(r.body && r.body.busy && typeof r.body.busy.backend === "string" ? { busy: r.body.busy.backend } : {}) });
  };
  // AGEND-203: a start refused because another sign-in runs offers to end THAT one (by its backend), then asks again — no chat command to type.
  const cancelOther = async () => {
    setBusy(true);
    await post("/ui/backend-login/cancel", { backend: step.busy });
    setBusy(false);
    void refreshSignIn();
    await check();
  };
  // AGEND-215: the sign-in THIS dialog shows — by its own backend. Two sign-ins can run at once (structured Claude Code beside a terminal Grok); a body without one ends
  // whichever the server finds first, which is not necessarily the one on screen. (Without a sign-in on screen there is no backend: this dialog's own.)
  const cancelRun = async () => {
    setBusy(true);
    const r = await post("/ui/backend-login/cancel", { backend: (login && login.backend) || backend });
    setBusy(false);
    toast((r.body && r.body.message) || tn("cancelled"));
    void refreshSignIn();
    dismiss();
  };
  let body, actions;
  if (step.kind === "checking" || step.kind === "starting") {
    body = html`<p role="status">${step.kind === "checking" ? tn("checking", shown) : tn("starting")}</p>`;
    actions = html`<button type="button" class="btn" disabled=${busy} onClick=${close}>${tn("cancel")}</button>`;
  } else if (step.kind === "confirm") {
    const c = step.confirm;
    body = html`<p>${c.deviceAuth ? tn("confirmDevice", shown) : tn("confirmTerminal", shown)}</p>
      ${c.tokenPresent ? html`<p>${tn("stillSignedIn")}</p>` : null}
      ${c.logoutFirst ? html`<p>${tn("logoutFirst", c.logoutFirst)}</p>` : null}
      ${c.publicLink ? html`<p class="signin-note">${tn("publicNote")}</p>` : null}`;
    actions = html`<button type="button" class="btn" onClick=${close}>${tn("cancel")}</button>
      ${c.publicLink ? html`<button type="button" class="btn" onClick=${() => start(true)}>${tn("goPublic")}</button>` : null}
      <button type="button" class="btn btn-primary" onClick=${() => start(false)}>${tn("go")}</button>`;
  } else if (step.kind === "message") {
    // A refusal because another sign-in runs is worded here, in the page's language (the server's sentence follows ITS language, not this browser's).
    body = html`<p class="signin-message">${step.busy ? tn("busy", shownOf(step.busy)) : step.text}</p>`;
    actions = step.busy
      ? html`<button type="button" class="btn" disabled=${busy} onClick=${close}>${tn("close")}</button>
        <button type="button" class="btn btn-danger" disabled=${busy} onClick=${cancelOther}>${tn("cancelOther")}</button>`
      : html`<button type="button" class="btn btn-primary" onClick=${close}>${tn("close")}</button>`;
  } else if (!login) {
    body = html`<p class="signin-note">${tn("ended")}</p>`;
    actions = html`<button type="button" class="btn btn-primary" onClick=${close}>${tn("close")}</button>`;
  } else if (!login.mine) {
    body = html`<p>${login.phase === "running" ? tn("running", shownOf(login.backend, login.profile, login.usage === true), login.startedOn) : tn("ended")}</p>`;
    actions = html`<button type="button" class="btn" onClick=${close}>${tn("close")}</button>
      ${login.phase === "running" ? html`<button type="button" class="btn btn-danger" disabled=${busy} onClick=${cancelRun}>${tn("cancelSignIn")}</button>` : null}`;
  } else {
    const lines = Array.isArray(login.lines) ? login.lines : [];
    // M-3238: a good sign-in is one headline and one plain line on its agents (`recovery`); the chat's status lines are shown
    // only for one that did not succeed (they say why), or from an older server that sends no `recovery`.
    const structuredEnd = login.ok && Object.hasOwn(login, "recovery");
    body = html`${login.phase === "running" ? html`<${Running} login=${login} />`
        : structuredEnd ? html`<${SignedIn} login=${login} />`
        : html`<p role="status" class=${login.ok ? "signin-ok" : "signin-message"}>${login.ok ? tn("signedIn", shownOf(login.backend, login.profile, login.usage === true)) : tn("ended")}</p>`}
      ${lines.length && !structuredEnd ? html`<ul class="signin-lines">${lines.map((l, i) => html`<li key=${i}>${l}</li>`)}</ul>` : null}`;
    // M-3238 (Argon): Cancel connecting a quiet danger button on the footer's left, Close on its right; at the end, Close alone.
    actions = login.phase === "running"
      ? html`<button type="button" class="btn danger" disabled=${busy} onClick=${cancelRun}>${tn("cancelSignIn")}</button><span class="dlg-spacer"></span><button type="button" class="btn" onClick=${close}>${tn("close")}</button>`
      : html`<button type="button" class=${structuredEnd ? "btn btn-primary" : "btn"} onClick=${close}>${tn("close")}</button>`;
  }
  return html`<${Dialog} title=${tn("title", shown)} onClose=${close} busy=${busy} actions=${actions}>${body}</${Dialog}>`;
}

/** The line every admin page shows while a sign-in runs (the shell's banner slot). */
export function SignInLine() {
  const { login, structured } = useStore(signInStore);
  const active = structured?.login;
  if ((!login || login.phase !== "running") && active && active.phase !== "done" && !(active.phase === "failed" && active.reason)) {
    return html`<${TopNotice} cls="conn op-line signin-line" summary=${stripText("browserRunning", cliLabel(active.backend))} actions=${html`<button type="button" class="btn btn-sm" onClick=${() => openSignIn({ backend: active.backend })}>${tn("open")}</button>`}><span>${tn("browserRunning", cliLabel(active.backend))}</span></${TopNotice}>`;
  }
  if (!login || login.phase !== "running") return null;
  return html`<${TopNotice} cls="conn op-line signin-line" summary=${stripText("running", cliLabel(login.backend))} actions=${html`<button type="button" class="btn btn-sm" onClick=${() => openRunning(login)}>${tn("open")}</button>`}><span>${tn("running", shownOf(login.backend, login.profile, login.usage === true), login.startedOn)}</span></${TopNotice}>`;
}

/** Which account a Claude Code sign-in is (masked e-mail and plan, as the host's own `claude auth status` said). An older server sends none: then nothing is shown. */
const accountOf = (target) => identityText(target?.identity);
const STATE_KEY = { usable: "stUsable", not_signed_in: "stNotSignedIn", not_installed: "stNotInstalled", too_old: "stTooOld", unknown: "stUnknown" };

register("signin", {
  en: {
    hostTitle: "CLI sign-ins", hostHint: "Accounts used by CLIs on the AgEnD computer.",
    hostBadge: "AgEnD computer", hostProfile: "Credential profile: {0}", hostLoading: "Reading CLI sign-ins…", hostEmpty: "No CLI sign-ins were reported on the AgEnD computer.",
    installHelp: "Installation instructions", updateHelp: "Update instructions", hostHelp: "Sign-in instructions",
    commandHint: "Use Sign in on this page, or send /login in chat.",
  },
  "zh-TW": {
    hostTitle: "CLI 登入", hostHint: "AgEnD 電腦上各個 CLI 使用的帳號。",
    hostBadge: "AgEnD 電腦", hostProfile: "憑證設定檔：{0}", hostLoading: "正在讀取 CLI 登入狀態…", hostEmpty: "AgEnD 電腦尚未回報 CLI 登入項目。",
    installHelp: "安裝說明", updateHelp: "更新說明", hostHelp: "登入說明",
    commandHint: "請用這一頁的「登入」，或在聊天傳 /login。",
  },
});

/** Settings → Agents: existing host sign-in actions, with commands disclosed only when needed. */
export function SignInList() {
  const { targets, loaded, login, structured } = useStore(signInStore);
  // Public-link authority remains unchanged: this page neither reads nor offers host sign-in there.
  const offered = signInOffered();
  useEffect(() => { if (offered) void refreshSignIn(); }, []);
  if (!offered) return null;
  const active = structured?.login;
  const running = (login && login.phase === "running") || (active && active.phase !== "done" && !(active.phase === "failed" && active.reason));
  return html`<section class="s-group signin-list s-auth-section" aria-label=${tn("hostTitle")}>
    <header class="s-auth-section-head"><div><h3>${tn("hostTitle")}</h3><p>${tn("hostHint")}</p></div><span class="s-auth-host-badge">${tn("hostBadge")}</span></header>
    ${!loaded ? html`<p class="note" role="status">${tn("hostLoading")}</p>` : !targets.length ? html`<p class="note">${tn("hostEmpty")}</p>` : html`<div class="s-host-cli-list">${targets.map((x) => {
      const commands = [["install", x.install], ["update", x.update], ["onHost", x.hostCommand]].filter(([, value]) => value);
      return html`<div key=${`${x.backend}:${x.profile || ""}`} class="s-row s-host-cli-row" data-backend=${x.backend}>
        <div class="s-host-cli-identity"><${CliProductMark} id=${x.backend} size=${24} /><div><strong class="s-name">${cliLabel(x.backend)}</strong>${x.profile ? html`<small>${tn("hostProfile", x.profile)}</small>` : null}${accountOf(x) ? html`<small class="s-host-cli-account" data-account=${x.profile || "default"}>${accountOf(x)}</small>` : null}</div></div>
        <span class=${`tag s-auth-state is-${x.state || "unknown"}`}>${tn(STATE_KEY[x.state] || "stUnknown")}</span>
        ${x.signIn ? html`<span class="s-actions"><button type="button" class=${x.state === "not_signed_in" ? "btn btn-sm btn-primary" : "btn btn-sm"} disabled=${!!running}
          onClick=${() => openSignIn(x)}>${x.state === "usable" ? tn("signInAgain") : tn("signIn")}</button></span>` : null}
        ${commands.length ? html`<details class="s-host-cli-help" data-inline-help=${x.signIn ? "false" : "true"}><summary>${tn(x.install ? "installHelp" : x.update ? "updateHelp" : "hostHelp")}</summary><div><p class="note">${tn("commandHint")}</p>${commands.map(([kind, command]) => html`<p class="s-host-cli-command"><code>${tn(kind, command)}</code></p>`)}</div></details>` : null}
      </div>`;
    })}</div>`}
  </section>`;
}

// Ridge #3321 S01: "Sign in again" — the dashboard's confirmation, titled with the CLI it is for.
register("signin", {
  en: { reloginTitle: "Reconnect {0}", reloginGo: "Reconnect" },
  "zh-TW": { reloginTitle: "重新連接 {0}", reloginGo: "重新連接" },
});
