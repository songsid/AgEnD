import { updateNeedOf } from "./needs-read.js";
// M-2738 (#3332): updating AgEnD from the web — the app-wide line (a new version for admins, the update's progress in
// every open tab, its failure, and the reload a tab still on the old version needs) and the one confirmation, shared by
// the line, Settings → Advanced's "Version and update" card and /update typed in a chat. The update is the server's:
// POST /ui/update/start runs what chat /update runs; the page reads GET /ui/update. Nothing here names a host command.
// An older server (no /ui/update) answers 404: nothing is shown.
import { html, useEffect, useState } from "./app-html.js";
import { register, t } from "./app-i18n.js";
import { appStore, createStore, useStore } from "./app-store.js";
import { confirmDialog } from "./ui-confirm.js";
import { Dialog } from "./ui-dialog.js";
import { TopNotice } from "./top-notice.js";
import { Icon } from "./ui-icons.js";
import { toast } from "./ui-toast.js";
import { quietReload, reloadPage } from "./page-reload.js";
import { everyShown } from "./idle-work.js";
// M-3770 1.4: the one update card (a module of its own: the module-skew rule).
import { PickTimeHost, cardLine, updateAttention } from "./update-card-ui.js";
import { navStore } from "./app-nav.js";

register("update", {
  en: {
    available: "AgEnD v{0} is available (current v{1})", availableSub: "{0} · only admins see this", now: "Update now", later: "Later",
    channel_latest: "Stable", channel_beta: "Preview", channel_alpha: "Alpha preview",
    same_latest: "the same stable line", same_beta: "the same preview line", same_alpha: "the same alpha preview line",
    confirmTitle: "Update AgEnD?", confirmGo: "Update and restart",
    confirmBody: "This installs v{0} ({1}), then restarts AgEnD. Every Agent stops briefly and comes back on its own.",
    stage_preparing: "Preparing the update to {0}…", stage_downloading: "Downloading and installing {0}…",
    stage_installed: "{0} is installed — restarting AgEnD…", stage_starting: "Starting AgEnD {0}…", theNewVersion: "the new version",
    step: "Step {0} of 4 · {1} s elapsed", stepHint: "AgEnD restarts when it is done; Agents stop briefly.", closeOk: "Closing this page does not affect the update.",
    failed_network: "Update failed: the update source could not be reached.", failed_permission: "Update failed: no permission to install the new version.",
    failed_other: "Update failed: the update did not finish.", unchanged: "AgEnD is still on v{0}. Nothing was changed.",
    afterInstall: "The new version may be installed, but AgEnD did not finish restarting.", retry: "Try again", fullLog: "See the full log",
    logTitle: "Update log", logEmpty: "No update log yet.", logCause: "What the updater said", cardTitle: "AgEnD update",
    current: "AgEnD is up to date (v{0}).", updated: "AgEnD is updated to v{0}", reloadSub: "Reload this tab to use the new version.", reload: "Reload",
    dismiss: "Dismiss", adminOnly: "Only a fleet admin can update AgEnD.", running: "An update is already running.",
    upToDate: "AgEnD v{0} is up to date.", stableOnly: "v{0} (stable) is available. Updating from the web stays on this install's line.",
    failedToStart: "The update could not be started: {0}", startedToast: "Update started.",
    hubAvailable: "{0} recommends AgEnD v{1} (current v{2})", hubSub: "Some Hub features need it. Only admins see this.",
    hubLine: "the version {0} recommends", recChanged: "The Hub's recommended version changed. Look at the banner again.",
    hubAsked: "the version {0} ({1}) asked for", requestGone: "This update request is no longer waiting.",
    goingBack: "Going back to {0}…", goBackFailed: "Going back did not finish.",
    wentBack: "AgEnD went back to v{0}.", wentBackSub: "Its data is as it was just before v{1} was installed.", wentBackReload: "Reload this tab to use v{0}.",
    goBackRolledBackSub: "AgEnD is back on v{0}, as it was before you chose Go back. Nothing was changed.",
  },
  "zh-TW": {
    available: "AgEnD v{0} 已推出（目前 v{1}）", availableSub: "{0} · 只有管理員看得到", now: "立即更新", later: "稍後",
    channel_latest: "穩定版", channel_beta: "預覽版", channel_alpha: "Alpha 預覽版",
    same_latest: "同為穩定版", same_beta: "同為預覽版", same_alpha: "同為 Alpha 預覽版",
    confirmTitle: "更新 AgEnD？", confirmGo: "更新並重新啟動",
    confirmBody: "會安裝 v{0}（{1}），然後重新啟動 AgEnD。所有 Agent 會短暫停下，之後自動回來。",
    stage_preparing: "正在準備更新到 {0}…", stage_downloading: "正在下載及安裝 {0}…",
    stage_installed: "已安裝 {0}，正在重新啟動 AgEnD…", stage_starting: "正在啟動 AgEnD {0}…", theNewVersion: "新版",
    step: "第 {0}／4 步 · 已經過 {1} 秒", stepHint: "完成後 AgEnD 會重新啟動，Agent 會短暫停下。", closeOk: "關掉這頁不影響更新。",
    failed_network: "更新失敗：連不上更新來源。", failed_permission: "更新失敗：沒有權限安裝新版。",
    failed_other: "更新失敗：更新沒有完成。", unchanged: "AgEnD 仍是 v{0}，沒有任何變更。",
    afterInstall: "新版可能已經安裝，但 AgEnD 沒能完成重新啟動。", retry: "再試一次", fullLog: "看完整紀錄",
    logTitle: "更新紀錄", logEmpty: "還沒有更新紀錄。", logCause: "更新程式回報的原因", cardTitle: "AgEnD 更新",
    current: "AgEnD 已是最新版（v{0}）。", updated: "AgEnD 已更新到 v{0}", reloadSub: "重新載入這個分頁即可使用新版。", reload: "重新載入",
    dismiss: "關閉", adminOnly: "只有 Fleet 管理員可以更新 AgEnD。", running: "已經有一個更新在進行中。",
    upToDate: "AgEnD v{0} 已是最新版。", stableOnly: "v{0}（穩定版）已推出。網頁更新會留在這個安裝的版本線。",
    failedToStart: "無法開始更新：{0}", startedToast: "已開始更新。",
    hubAvailable: "{0} 建議更新到 AgEnD v{1}（目前 v{2}）", hubSub: "部分 Hub 功能需要這個版本。只有管理員看得到。",
    hubLine: "{0} 建議的版本", recChanged: "Hub 建議的版本已變更，請再看一次橫幅。",
    hubAsked: "{0}（{1}）要求的版本", requestGone: "這個更新要求已經不在等待中。",
    goingBack: "正在退回 {0}…", goBackFailed: "退回沒有完成。",
    wentBack: "AgEnD 已退回 v{0}。", wentBackSub: "資料已回到安裝 v{1} 之前的樣子。", wentBackReload: "重新載入這個分頁即可使用 v{0}。",
    goBackRolledBackSub: "AgEnD 已回到 v{0}，和你選擇退回之前一樣，沒有任何變更。",
  },
});

const ACTIVE = new Set(["preparing", "downloading", "installed", "stopping", "starting"]);
const STEP = { preparing: 1, downloading: 2, installed: 3, stopping: 3, starting: 4 };
/** Per-viewer conveniences (a private window may refuse them: then nothing is remembered, nothing breaks). */
function remembered(key) { try { return localStorage.getItem(key); } catch { return null; } }
function remember(key, value) { try { localStorage.setItem(key, value); } catch { /* this page only */ } }
const LATER_KEY = "agend_update_later", DISMISSED_KEY = "agend_update_dismissed";
// M-3140: Later on the Hub's line hides it for a day ("<hubId>:<revision>@<ms>"); new advice shows at once.
const LATER_HUB_KEY = "agend_update_later_hub", LATER_HUB_MS = 24 * 60 * 60 * 1000;

/**
 * `info`: GET /ui/update's answer (null: none — an older server, a guest, signed out). `loadedVersion`: the version this
 * tab was loaded on (the first answer's): a later answer naming another one means this tab runs the old page.
 */
export const updateStore = createStore({ info: null, loadedVersion: null, skew: 0, starting: false, later: remembered(LATER_KEY),
  dismissed: remembered(DISMISSED_KEY), reloadDismissed: null, log: null, laterHub: remembered(LATER_HUB_KEY), cardOpen: false, cardAsking: false });
// #4487 review P2: AgEnD's own update item (a failure, or can't update here) counts in Needs you like any other — its badge,
// the tab's and the page's count and empty state read it from appStore (app-shell.js needsCount; panel-needs.js).
updateStore.subscribe(st => {
  const kind = updateAttention(st?.info);
  const updateRow = kind ? updateNeedOf(st.info, kind) : null;
  if (JSON.stringify(appStore.get().updateRow ?? null) !== JSON.stringify(updateRow))
    appStore.set({ updateNeeds: kind ? 1 : 0, updateRow });
});

/** Semver "a > b" (major.minor.patch, then a release over its prereleases, then prerelease identifiers) — the server's rule. */
export function newerVersion(a, b) {
  const parse = (v) => { const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(v || "")); return m ? { core: [+m[1], +m[2], +m[3]], pre: m[4] ? m[4].split(".") : null } : null; };
  const x = parse(a), y = parse(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i] > y.core[i];
  if (!x.pre || !y.pre) return !x.pre && !!y.pre;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i], q = y.pre[i];
    if (p === undefined) return false; if (q === undefined) return true;
    const pn = /^\d+$/.test(p), qn = /^\d+$/.test(q);
    if (pn && qn) { if (+p !== +q) return +p > +q; } else if (pn !== qn) return !pn; else if (p !== q) return p > q;
  }
  return false;
}

/**
 * M-3140: the Hub's advice this admin should be shown, or null. One banner (spec §3.3): when the install's own update
 * already reaches the advised version, today's line says it; the Hub's line only when its version is the higher need.
 */
export function hubNeed(info) {
  const rec = info && info.admin ? info.hubRecommendation : null;
  if (!rec || typeof rec.version !== "string" || !newerVersion(rec.version, info.current)) return null;
  const offer = info.offer;
  if (offer && offer.installable && !newerVersion(rec.version, offer.version)) return null;
  return rec;
}
function hubLaterActive(laterHub, rec, now = Date.now()) {
  const m = /^(.*)@(\d+)$/.exec(laterHub || "");
  return !!m && m[1] === `${rec.hubId}:${rec.revision}` && now - Number(m[2]) < LATER_HUB_MS && now >= Number(m[2]);
}

export function updateActive(info) { return !!(info && info.progress && ACTIVE.has(info.progress.stage)); }

// A poll or manual check can return an already dismissed failure. Remember only IDs
// dismissed during that read, so a response reporting a different attempt still applies.
const pendingReads = new Set();
async function trackRead(read) {
  const dismissed = new Set();
  pendingReads.add(dismissed);
  try { return await read(dismissed); }
  finally { pendingReads.delete(dismissed); }
}

/** Ask the server; a failed read keeps what was known (the server may be restarting). */
export async function refreshUpdate() {
  return trackRead(refresh);
}
async function refresh(dismissed) {
  let r;
  try { r = await fetch("/ui/update", { cache: "no-store" }); } catch { return null; }
  if (!r.ok) {
    if (r.status === 401 || r.status === 403 || r.status === 404) updateStore.set({ info: null });
    return null;
  }
  let body = null;
  try { body = await r.json(); } catch { return null; }
  if (!body || typeof body !== "object" || typeof body.current !== "string") return null;
  const s = updateStore.get();
  if (dismissed.has(body.card?.failureId)) return s.info;
  updateStore.set({ info: body, loadedVersion: s.loadedVersion || body.current, skew: typeof body.now === "number" ? Date.now() - body.now : 0 });
  return body;
}

/** POST /ui/update/check: look now. The answer replaces what was known. */
export async function checkUpdateNow(loginPath = false) {
  return trackRead(dismissed => check(loginPath, dismissed));
}
async function check(loginPath, dismissed) {
  let r;
  try { r = await fetch("/ui/update/check", { method: "POST", headers: { "Content-Type": "application/json" }, body: loginPath ? JSON.stringify({ loginPath: true }) : "{}" }); } catch { return { ok: false, status: 0 }; }
  let body = null;
  try { body = await r.json(); } catch { body = null; }
  if (dismissed.has(body?.card?.failureId)) body = updateStore.get().info;
  else if (r.ok && body && typeof body.current === "string") updateStore.set({ info: body });
  return { ok: r.ok, status: r.status, body };
}

function channelWord(channel) { return t(`update.channel_${channel === "alpha" || channel === "latest" ? channel : "beta"}`); }
function sameLine(channel) { return t(`update.same_${channel === "alpha" || channel === "latest" ? channel : "beta"}`); }

/** The one confirmation (the leader's D1: the admin's own, no General card), then the start. From the line, Settings or /update. */
export async function openUpdateDialog() { return startUpdate(null); }
/**
 * M-3967: `/update` in a web chat: a fresh check, then the update card itself in a dialog — the top line's own words and
 * buttons (Update now asks once, naming who works), as `/update` shows it in Discord and Telegram. A server without the
 * card, or nothing the card shows, keeps the old question (which says up to date, running, or admin only).
 */
export async function openUpdateCard() {
  let info = updateStore.get().info;
  if (!info) info = await refreshUpdate();
  if (!info || !info.admin) { toast(t("update.adminOnly"), false); return { ok: false }; }
  await checkUpdateNow();
  info = updateStore.get().info || info;
  if (info.card === undefined || !cardLine(info, { Line, busy: false, deps: cardDeps, full: true })) return startUpdate(null);
  updateStore.set({ cardOpen: true });
  return { ok: true };
}
/** M-3140: the same confirmation and start, pinned to the Hub's recommended version (the server re-reads its own advice). */
export async function openHubUpdateDialog() { return startUpdate("hub"); }

/**
 * M-3145 (versions spec §4.4; M-3144 #3963): Update now on an owner's notice about an update this Hub's administrator
 * asked for. The notice is not the authority: the page rereads the Fleet's own copy of the request
 * (GET /api/settings/hub/fleet-updates/:id), asks the same question naming that version, and starts it by the
 * request's id — never a version (`hubRequestId`). Waiting or expired only (an expired one starts as a new local update).
 */
export async function openHubRequestedUpdate({ requestId, hubName = "", requestedBy = "" } = {}) {
  let info = updateStore.get().info;
  if (!info) info = await refreshUpdate();
  if (!info || !info.admin) { toast(t("update.adminOnly"), false); return { ok: false }; }
  if (updateActive(info)) { toast(t("update.running")); return { ok: false }; }
  let req = null;
  try { const r = await fetch(`/api/settings/hub/fleet-updates/${encodeURIComponent(String(requestId || ""))}`, { cache: "no-store" }); if (r.ok) req = await r.json(); } catch { req = null; }
  if (!req || (req.state !== "waiting" && req.state !== "expired") || typeof req.version !== "string") { toast(t("update.requestGone"), false); return { ok: false }; }
  const yes = await confirmDialog({ title: t("update.confirmTitle"), confirmLabel: t("update.confirmGo"),
    message: t("update.confirmBody", req.version, t("update.hubAsked", requestedBy, hubName)) });
  if (!yes) return { ok: false };
  return postStart({ hubRequestId: req.id || requestId });
}

async function startUpdate(kind) {
  let info = updateStore.get().info;
  if (!info) info = await refreshUpdate();
  if (!info || !info.admin) { toast(t("update.adminOnly"), false); return { ok: false }; }
  if (updateActive(info)) { toast(t("update.running")); return { ok: false }; }
  const rec = kind === "hub" ? hubNeed(info) : null;
  if (kind === "hub" && !rec) { toast(t("update.recChanged"), false); return { ok: false }; }
  const offer = info.offer;
  if (!rec) {
    if (!offer) { toast(t("update.upToDate", info.current)); return { ok: false }; }
    if (!offer.installable) { toast(t("update.stableOnly", offer.version), false); return { ok: false }; }
  }
  const yes = await confirmDialog({ title: t("update.confirmTitle"), confirmLabel: t("update.confirmGo"),
    message: rec ? t("update.confirmBody", rec.version, t("update.hubLine", rec.hubName)) : t("update.confirmBody", offer.version, sameLine(offer.channel)) });
  if (!yes) return { ok: false };
  return postStart(rec ? { recommended: { version: rec.version, revision: rec.revision } } : {});
}

/** The start itself, after the one question: what the update is pinned to (`extra`), the progress or why not. */
async function postStart(extra) {
  updateStore.set({ starting: true });
  const key = `update-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  let res = null, body = null;
  try {
    res = await fetch("/ui/update/start", { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": key }, body: JSON.stringify({ confirm: "update-agend", ...extra }) });
    try { body = await res.json(); } catch { body = null; }
  } catch { res = null; }
  updateStore.set({ starting: false });
  if (res && (res.status === 202 || (res.status === 409 && body && body.error === "update_running"))) {
    if (res.status === 202) toast(t("update.startedToast"));
    await refreshUpdate();
    return { ok: true };
  }
  if (body && body.error === "recommendation_changed") toast(t("update.recChanged"), false);
  else toast(t("update.failedToStart", (body && body.error) || (res ? String(res.status) : "network")), false);
  await refreshUpdate();
  return { ok: false };
}

/** Polls while mounted: every 2 s during an update (and while the server is away in one), else once a minute. */
function usePolling() {
  const { info, starting } = useStore(updateStore);
  const fast = starting || updateActive(info);
  useEffect(() => {
    let stopped = false, timer = null;
    const tick = async () => { if (stopped) return; await refreshUpdate(); if (!stopped) timer = setTimeout(tick, fast ? 2000 : 60_000); };
    timer = setTimeout(tick, fast ? 2000 : 0);
    const onShow = () => { if (document.visibilityState === "visible") { clearTimeout(timer); tick(); } };
    document.addEventListener("visibilitychange", onShow);
    return () => { stopped = true; clearTimeout(timer); document.removeEventListener("visibilitychange", onShow); };
  }, [fast]);
}

register("updateSummary", {
  "en": {
    available: "Update available · {0}",
    short: "Update available",
    manual: "Update available · Install manually",
    restart: "Update available · Restart manually",
    waiting: "Waiting for idle agents to update",
    scheduled: "Update scheduled for {0}",
    hub: "Hub recommends {0}",
    preparing: "Preparing update · Restart follows",
    downloading: "Installing · Restart follows",
    installed: "Installed · Restarting AgEnD",
    starting: "Starting AgEnD {0}",
    startingShort: "Starting AgEnD",
    goingBack: "Restoring {0}",
    current: "AgEnD is up to date",
    unchanged: "Update failed · Version unchanged",
    afterInstall: "Update failed · Restart incomplete",
    back: "Restored {0} · Reload",
    backShort: "Restored · Reload",
    restored: "Restored {0}",
    unknown: "Go back failed · Check the log",
    rolledBack: "Go back failed · Version unchanged",
    updated: "Updated to {0} · Reload",
    updatedShort: "Updated · Reload",
  },
  "zh-TW": {
    available: "可更新至 {0}",
    short: "有可用更新",
    manual: "有新版，請手動更新",
    restart: "有新版，更新後請手動重啟",
    waiting: "等 Agent 閒置後更新",
    scheduled: "已排定 {0} 更新",
    hub: "Hub 建議更新至 {0}",
    preparing: "正在準備更新，完成後會重啟",
    downloading: "正在安裝，完成後會重啟",
    installed: "已安裝，正在重啟 AgEnD",
    starting: "正在啟動 AgEnD {0}",
    startingShort: "正在啟動 AgEnD",
    goingBack: "正在退回 {0}",
    current: "AgEnD 已是最新版",
    unchanged: "更新失敗，版本未變",
    afterInstall: "更新失敗，未完成重啟",
    back: "已退回 {0}，請重新載入",
    backShort: "已退回，請重新載入",
    restored: "已退回 {0}",
    unknown: "退回失敗，請查看紀錄",
    rolledBack: "退回失敗，版本未變",
    updated: "已更新至 {0}，請重新載入",
    updatedShort: "已更新，請重新載入",
  },
});

function Line({ tone, icon, spinner, title, sub = [], children, progress, summary, narrow }) {
  const mark = spinner ? html`<span class="update-spinner" aria-hidden="true"></span>`
    : icon ? html`<span class="update-icon"><${Icon} name=${icon} size=${18} /></span>` : null;
  const bar = progress ? html`<div class="update-bar" role="progressbar" aria-valuemin="0" aria-valuemax="4" aria-valuenow=${progress}><span class=${`update-fill s${progress}`}></span></div>` : null;
  const actions = children ? html`<div class=${`update-actions${!summary && mark ? " indent" : ""}`}>${children}</div>` : null;
  const words = html`<div class="update-text">
    ${!summary && mark}
    <div class="update-words"><div class="update-title">${title}</div>
      ${sub.filter(Boolean).map(s => html`<div class="update-sub">${s}</div>`)}
      ${!summary && bar}
    </div>
  </div>`;
  const cls = `conn update-line${tone ? " " + tone : ""}`;
  const role = tone === "bad" ? "alert" : "status";
  // /update opens the complete card. Answered cards have their own Change control on phones.
  if (!summary) return html`<div data-trust="status" class=${cls} role=${role}>${words}${actions}</div>`;
  return html`<${TopNotice} cls=${cls} role=${role} summary=${summary} narrow=${narrow}
    mark=${mark} progress=${bar} actions=${actions}>${words}</${TopNotice}>`;
}
function Dismiss({ onClick }) {
  return html`<button type="button" class="btn btn-sm update-x" aria-label=${t("update.dismiss")} title=${t("update.dismiss")} onClick=${onClick}><${Icon} name="close" size=${16} /></button>`;
}

/** The updater's own words, on request (never on the line itself). */
/** The last update's log (the line's See the full log; an owner's rolled-back notice). */
export async function openUpdateLog() { return openLog(); }
async function openLog() {
  let body = null;
  try { const r = await fetch("/ui/update/log", { cache: "no-store" }); if (r.ok) body = await r.json(); } catch { body = null; }
  updateStore.set({ log: { text: body && typeof body.text === "string" ? body.text : "", error: body && typeof body.error === "string" ? body.error : "" } });
}
function LogDialog() {
  const { log } = useStore(updateStore);
  if (!log) return null;
  const close = () => updateStore.set({ log: null });
  return html`<${Dialog} title=${t("update.logTitle")} wide onClose=${close}
    actions=${html`<button type="button" class="btn btn-primary" onClick=${close}>${t("app.close")}</button>`}>
    ${log.error ? html`<p class="update-log-cause"><strong>${t("update.logCause")}</strong><br />${log.error}</p>` : null}
    ${log.text ? html`<pre class="update-log">${log.text}</pre>` : html`<p class="muted">${t("update.logEmpty")}</p>`}
  </${Dialog}>`;
}

/** M-3967: the card opened by a web chat's /update. It closes by itself once the card has nothing to show (updating, done). */
function CardDialog() {
  const s = useStore(updateStore);
  const line = s.cardOpen && s.info ? cardLine(s.info, { Line, busy: s.starting, deps: dialogDeps, full: true }) : null;
  useEffect(() => { if (s.cardOpen && !line && !s.cardAsking) updateStore.set({ cardOpen: false }); }, [s.cardOpen, !line]);
  if (!s.cardOpen || !line || s.cardAsking) return null;
  const close = () => updateStore.set({ cardOpen: false });
  return html`<${Dialog} title=${t("update.cardTitle")} wide onClose=${close}
    actions=${html`<button type="button" class="btn" onClick=${close}>${t("app.close")}</button>`}>
    <div class="update-card-dialog">${line}</div>
  </${Dialog}>`;
}

/** The app-wide line. Admins see the offer, the progress and its failure; any signed-in tab on an old version, the reload. */
/**
 * S-277 (beta.36): phone width, the same breakpoint as agent-sheet.js's usePhone (not imported: agent-sheet imports
 * app-shell, which imports this module).
 */
const PHONE_QUERY = "(max-width: 899px), (pointer: coarse) and (max-height: 500px) and (max-width: 1023px)";
function usePhoneWidth() {
  const read = () => typeof matchMedia === "function" && matchMedia(PHONE_QUERY).matches;
  const [on, setOn] = useState(read);
  useEffect(() => {
    if (typeof matchMedia !== "function") return undefined;
    const mq = matchMedia(PHONE_QUERY), changed = () => setOn(mq.matches);
    changed(); mq.addEventListener?.("change", changed);
    return () => mq.removeEventListener?.("change", changed);
  }, []);
  return on;
}
/** Is version `a` older than `b`? x.y.z numerically, then a prerelease before its release, then the prerelease's parts. */
export function isOlderVersion(a, b) {
  const parse = (v) => { const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(String(v || "")); return m ? { n: [+m[1], +m[2], +m[3]], pre: m[4] ? m[4].split(".") : [] } : null; };
  const x = parse(a), y = parse(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x.n[i] !== y.n[i]) return x.n[i] < y.n[i];
  if (!x.pre.length || !y.pre.length) return x.pre.length > 0 && y.pre.length === 0;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i], q = y.pre[i];
    if (p === undefined) return true;
    if (q === undefined) return false;
    if (p === q) continue;
    const pn = /^\d+$/.test(p), qn = /^\d+$/.test(q);
    if (pn && qn) return +p < +q;
    if (pn !== qn) return pn;
    return p < q;
  }
  return false;
}
export function UpdateLine() {
  usePolling();
  const s = useStore(updateStore);
  const phone = usePhoneWidth();
  const nav = useStore(navStore);
  const [, tick] = useState(0);
  const info = s.info;
  const active = updateActive(info);
  useEffect(() => { if (!active) return undefined; return everyShown(() => tick((n) => n + 1), 1000); }, [active]);
  // M-4381 PR2: a tab on an older version than AgEnD now can't be trusted. The line below offers Reload; while the tab
  // is hidden and the page idle (nothing unsent, no dialog, no one typing) it reloads by itself, and says so after.
  // Dismissing the line puts off the button only: the page still runs the older code, so the quiet reload stays.
  // #5160 review: a fleet that went back to an older version stays a Reload the person chooses (its line says it went
  // back); only a newer one reloads quietly, with "Updated to the latest version."
  const newer = info && s.loadedVersion && info.current !== s.loadedVersion && !isOlderVersion(info.current, s.loadedVersion) ? info.current : null;
  useEffect(() => {
    const doc = globalThis.document;
    if (!newer || !doc?.addEventListener) return undefined;
    const go = () => { if (doc.hidden) quietReload("version"); };
    go();
    doc.addEventListener("visibilitychange", go);
    return () => doc.removeEventListener("visibilitychange", go);
  }, [newer]);
  if (!info) return html`<${LogDialog} /><${CardDialog} />`;
  const p = info.progress;
  const brief = (key, value) => t(`updateSummary.${key}`, value);
  let line = null;
  // S-329: how the last web Go back ended, after the restart (the boot keeps which attempt; the journal says how). Went
  // back is everyone's (it replaces "updated" on the reload line); a Go back that didn't finish is an admin's.
  const gb = info.goBackResult && s.dismissed !== `go-back:${info.goBackResult.startedAt}` ? info.goBackResult : null;
  const stale = !!s.loadedVersion && info.current !== s.loadedVersion;
  const dismissGoBack = () => { const k = `go-back:${gb.startedAt}`; remember(DISMISSED_KEY, k); updateStore.set({ dismissed: k, ...(stale ? { reloadDismissed: info.current } : {}) }); };
  if (gb && !active && gb.outcome === "went-back" && gb.version === info.current) {
    line = html`<${Line} tone="ok" icon="check" summary=${brief(stale ? "back" : "restored", gb.version)} narrow=${stale && brief("backShort")}
      title=${t("update.wentBack", gb.version)}
      sub=${[...(gb.installed ? [t("update.wentBackSub", gb.version, gb.installed)] : []), ...(stale ? [t("update.wentBackReload", gb.version)] : [])]}>
      ${stale ? html`<button type="button" class="btn btn-sm btn-primary" onClick=${() => void reloadPage()}>${t("update.reload")}</button>` : null}
      <${Dismiss} onClick=${dismissGoBack} /></${Line}>`;
  } else if (gb && !active && info.admin && (gb.outcome === "rolled-back" || gb.outcome === "unknown")) {
    // The fallback (no outcome in the journal) says nothing about what changed: the log does.
    line = html`<${Line} tone="bad" icon="alert" summary=${brief(gb.outcome === "rolled-back" ? "rolledBack" : "unknown")}
      title=${t("update.goBackFailed")}
      sub=${gb.outcome === "rolled-back" ? [t("update.goBackRolledBackSub", info.current)] : []}>
      <button type="button" class="btn btn-sm" onClick=${openLog}>${t("update.fullLog")}</button>
      <${Dismiss} onClick=${dismissGoBack} /></${Line}>`;
  } else if (s.loadedVersion && info.current !== s.loadedVersion && s.reloadDismissed !== info.current) {
    // Prism #4897 P2-2: a fleet now on an OLDER version than this tab loaded went back (a Go back to a version without
    // S-329 says nothing of it): never "updated".
    const back = isOlderVersion(info.current, s.loadedVersion);
    line = html`<${Line} tone="ok" icon="check" summary=${brief(back ? "back" : "updated", info.current)} narrow=${brief(back ? "backShort" : "updatedShort")}
      title=${t(back ? "update.wentBack" : "update.updated", info.current)} sub=${[back ? t("update.wentBackReload", info.current) : t("update.reloadSub")]}>
      <button type="button" class="btn btn-sm btn-primary" onClick=${() => void reloadPage()}>${t("update.reload")}</button>
      <${Dismiss} onClick=${() => updateStore.set({ reloadDismissed: info.current })} /></${Line}>`;
  } else if (!info.admin) {
    line = null;
  } else if (active) {
    const v = p.version ? `v${p.version}` : t("update.theNewVersion");
    const key = p.stage === "stopping" ? "installed" : p.stage;
    const elapsed = Math.max(0, Math.floor((Date.now() - s.skew - p.started_at) / 1000));
    // S-327: a Go back's progress says so (its version is the one it returns to); an update's stage strings are unchanged.
    line = html`<${Line} spinner summary=${brief(p.kind === "go-back" ? "goingBack" : key, v)} narrow=${key === "starting" && p.kind !== "go-back" && brief("startingShort")}
      title=${p.kind === "go-back" ? t("update.goingBack", v) : t(`update.stage_${key}`, v)} progress=${STEP[p.stage]}
      sub=${[t("update.step", STEP[p.stage], elapsed), t("update.stepHint"), t("update.closeOk")]} />`;
  } else if (p && p.stage === "failed" && s.dismissed !== String(p.started_at)) {
    const early = !p.failed_stage || p.failed_stage === "preparing" || p.failed_stage === "downloading";
    const goBack = p.kind === "go-back", retry = !goBack && info.offer && info.offer.installable;
    line = html`<${Line} tone="bad" icon="alert" summary=${brief(goBack ? "unknown" : early ? "unchanged" : "afterInstall")}
      title=${goBack ? t("update.goBackFailed") : t(`update.failed_${p.cause || "other"}`)}
      sub=${[early ? t("update.unchanged", info.current) : t("update.afterInstall")]}>
      ${retry ? html`<button type="button" class="btn btn-sm btn-primary" onClick=${openUpdateDialog}>${t("update.retry")}</button>` : null}
      <button type="button" class="btn btn-sm" onClick=${openLog}>${t("update.fullLog")}</button>
      <${Dismiss} onClick=${() => { remember(DISMISSED_KEY, String(p.started_at)); updateStore.set({ dismissed: String(p.started_at) }); }} /></${Line}>`;
  } else if (p && p.stage === "complete" && p.web && s.dismissed !== String(p.started_at)) {
    line = html`<${Line} tone="ok" icon="check" summary=${brief("current")}
      title=${t("update.current", info.current)}>
      <${Dismiss} onClick=${() => { remember(DISMISSED_KEY, String(p.started_at)); updateStore.set({ dismissed: String(p.started_at) }); }} /></${Line}>`;
  } else if (hubNeed(info) && !hubLaterActive(s.laterHub, hubNeed(info))) {
    // M-3140 (spec §3.3): who is asking, then today's buttons — Update now pinned to the advised version.
    const rec = hubNeed(info);
    line = html`<${Line} summary=${brief("hub", rec.version)} narrow=${brief("short")}
      title=${t("update.hubAvailable", rec.hubName, rec.version, info.current)} sub=${[t("update.hubSub")]}>
      <button type="button" class="btn btn-sm btn-primary" disabled=${s.starting} onClick=${() => { void openHubUpdateDialog(); }}>${t("update.now")}</button>
      <button type="button" class="btn btn-sm" onClick=${() => { const v = `${rec.hubId}:${rec.revision}@${Date.now()}`; remember(LATER_HUB_KEY, v); updateStore.set({ laterHub: v }); }}>${t("update.later")}</button></${Line}>`;
  } else if (info.card !== undefined) {
    // M-3770 1.4: a server with the update card — its line (offered, waiting for idle, scheduled, can't), never the
    // per-browser Later below (Not now is the server's, for the whole fleet).
    // The leader (S-237): Settings has the card's own controls; the top line would say it twice there.
    line = nav.route && nav.route.panel === "settings" ? null : cardLine(info, { Line, busy: s.starting, deps: cardDeps, brief, phone });
  } else if (info.offer && info.offer.installable && s.later !== info.offer.version && !hubNeed(info)) {
    const o = info.offer;
    line = html`<${Line} summary=${brief("available", o.version)} narrow=${brief("short")}
      title=${t("update.available", o.version, info.current)} sub=${[t("update.availableSub", channelWord(o.channel))]}>
      <button type="button" class="btn btn-sm btn-primary" disabled=${s.starting} onClick=${openUpdateDialog}>${t("update.now")}</button>
      <button type="button" class="btn btn-sm" onClick=${() => { remember(LATER_KEY, o.version); updateStore.set({ later: o.version }); }}>${t("update.later")}</button></${Line}>`;
  }
  // S-277: on a phone, the /update card (or its question) fills the screen; the top line's own buttons would show twice.
  if (phone && (s.cardOpen || s.cardAsking)) line = null;
  return html`${line}<${LogDialog} /><${CardDialog} /><${PickTimeHost} />`;
}
/** M-3770 1.4: what update-card-ui.js needs from this module, passed in (it never imports this one). */
export const cardDeps = {
  dismissed: id => { for (const ids of pendingReads) ids.add(id); },
  refresh: () => refreshUpdate(), setInfo: (info) => updateStore.set({ info }), getInfo: () => updateStore.get().info,
  setStarting: (starting) => updateStore.set({ starting }) };
/** M-3967: the card's dialog steps aside while its own question (Update now, Pick a time) is open, and comes back after a Cancel. */
const dialogDeps = { ...cardDeps, asking: (open, answered = false) => updateStore.set(open ? { cardAsking: true } : { cardAsking: false, ...(answered ? { cardOpen: false } : {}) }) };
