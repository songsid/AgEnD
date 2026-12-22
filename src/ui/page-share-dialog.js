// #2911 item 8: page share links on the dashboard. The preview panel's Share page action — a confirm dialog every time
// (what is shared, that it runs the page's own scripts, for how long), then the link shown once to copy — and, while that
// page is shared, "Shared until …" with Stop sharing; Settings → Access & security lists the open ones with Stop and
// Stop all. Design: #2911 issuecomment-6561078095 (approved).
// GET / POST /ui/page-share, DELETE /ui/page-share/<id|all> (web-api.ts): an admin session (directly or over the public
// link). The server reads the page itself from the chat history: the page only names the block.
import { html, useEffect, useState } from "/assets/app-html.js";
import { t, register } from "/assets/app-i18n.js";
import { Dialog } from "/assets/ui-dialog.js";
import { toast } from "/assets/ui-toast.js";
import { clockFormat } from "/assets/clock-text.js";

import { tunnelText } from "./share-tunnel.js";
import { DURATIONS, tp } from "/assets/page-share-strings.js";
export { DURATIONS } from "/assets/page-share-strings.js";
// M-5208: a Stop or a list read that failed. Here, not in the shared page-share-strings.js: a tab open across an update keeps that one.
register("pshareFail", {
  en: { stop: "The link couldn't be stopped. Try again.", stopAll: "The links couldn't be stopped. Try again.", load: "The share links couldn't be loaded." },
  "zh-TW": { stop: "無法停止這個分享連結，請再試一次。", stopAll: "無法停止這些分享連結，請再試一次。", load: "無法載入分享連結。" },
});
const JSON_HEADERS = { "Content-Type": "application/json" };
const when = (ms) => { try { return clockFormat({ hour: "2-digit", minute: "2-digit" }, undefined).format(new Date(ms)); } catch { return ""; } };
/** The end of a share for the bar: the time today, with the day when it is not today (a share may last 24 h). */
const until = (ms) => { const d = new Date(ms), now = new Date(); return d.toDateString() === now.toDateString() ? when(ms) : whenLong(ms); };
const whenLong = (ms) => { try { return clockFormat({ month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }, undefined).format(new Date(ms)); } catch { return ""; } };

/** What a refusal says (the host's `error` and `reason`). */
export function refusalText(d) {
  const e = d && d.error;
  if (e === "tunnel") return d.reason === "rate-limited" ? tp("e_rate") : tunnelText(d.reason);
  return ["disabled", "duration", "too_many", "too_large", "page_gone", "message_gone", "not_an_agent_page"].includes(e) ? tp(`e_${e}`) : tp("failed");
}

// ── The open page shares, one read for the page (an admin's; anyone else gets null) ──
// `listed`: the host has answered with the list; `failed`: the last read did not, so `shares` is the last known list (M-5208).
let state = { loaded: false, listed: false, failed: false, canShare: false, enabled: false, cdn: false, shares: [] };
const RETRY_MS = 30_000;
const subs = new Set();
let reading = null, expiry = null;
function set(next) { state = next; for (const fn of [...subs]) { try { fn(state); } catch { /* one listener's error stops no other */ } } }
/**
 * Read the open shares again (after a change; at the soonest end). `get`: fetch. Resolves to whether the host answered
 * with the list. M-5208: a read that fails proves nothing ended, so the shares known stay, except those `ended` names
 * (the host said they ended); only a session that is no admin's, or a fleet that never offered them, has none.
 */
export function refreshPageShares(get = globalThis.fetch, ended = () => false) {
  if (reading) return reading;
  reading = (async () => {
    const auth = globalThis.AgendAuth;
    const admin = !!(auth && typeof auth.canWrite === "function" && (await Promise.resolve(auth.canWrite()).catch(() => false)) === true);
    const over = !admin && typeof auth?.sessionEnded === "function" && auth.sessionEnded() === true;
    let d = null, notOffered = false;
    if (admin) { try { const r = await get("/ui/page-share", { method: "GET", headers: JSON_HEADERS }); notOffered = r.status === 403 || r.status === 404; d = r.ok ? await r.json() : null; } catch { d = null; } }
    const read = !!d && Array.isArray(d.shares);
    if (read) set({ loaded: true, listed: true, failed: false, canShare: d.enabled !== false, enabled: d.enabled !== false, cdn: d.cdn === true, shares: d.shares });
    else if (over || (admin && (state.listed || !notOffered))) set({ ...state, loaded: true, failed: true, shares: state.shares.filter((s) => !ended(s)) });
    else set({ loaded: true, listed: false, failed: false, canShare: false, enabled: false, cdn: false, shares: [] });
    const shares = state.shares;
    // Read again when the soonest one ends, so its "Shared until" goes without a reload; after a failed read, in a while.
    if (expiry) clearTimeout(expiry);
    expiry = null;
    const soonest = Math.min(...shares.map((s) => s.expiresAt));
    if (Number.isFinite(soonest) && !over) expiry = setTimeout(() => { expiry = null; refreshPageShares(get); }, state.failed ? RETRY_MS : Math.max(1000, soonest - Date.now() + 1000));
    return read;
  })().finally(() => { reading = null; });
  return reading;
}
/** A read begun after a change: one already under way may still answer with the list from before it. */
async function readAgain(get, ended) {
  while (reading) await reading;
  return refreshPageShares(get, ended);
}
/** The open shares, read once per page (again after a failed read) and on every change. */
export function usePageShares(get) {
  const [st, setSt] = useState(state);
  useEffect(() => { subs.add(setSt); if (!state.loaded || state.failed) refreshPageShares(get); return () => { subs.delete(setSt); }; }, []);
  return st;
}
/** The open share of a block `from` ({ boot, id, fence | att }) in `instance`, or null. */
export function shareOf(shares, instance, from) {
  if (!from) return null;
  return shares.find((s) => s.instance === instance && s.from && s.from.boot === from.boot && s.from.id === from.id
    && (from.att ? s.from.att === from.att : s.from.fence === from.fence)) || null;
}

/**
 * End a share (or "all"); resolves to whether it ended (M-5208). Only the host says so: it answers how many it ended, or
 * that the share is not open any more, or — its answer lost on the way — the list read next no longer has it.
 */
async function stopShare(id, get = globalThis.fetch) {
  const named = (s) => id === "all" || s.id === id;
  let ended = false;
  try {
    const r = await get(`/ui/page-share/${id}`, { method: "DELETE", headers: JSON_HEADERS });
    const d = await r.json();
    ended = r.ok ? d.revoked > 0 : r.status === 404 && d.error === "not_found";
  } catch { /* the list says */ }
  const read = await readAgain(get, (s) => ended && named(s));
  return ended || (read && !state.shares.some(named));
}

/**
 * The confirm dialog: what is shared (its title, whose reply, when), that it runs the page's own scripts, for how long;
 * Share makes the link and shows it once. With `share` (this page is already shared): when it ends, and Stop sharing.
 * `block`: { instance, from: {boot, id, fence | att}, title, sender, ts }.
 */
export function PageShareDialog({ block, share = null, get = globalThis.fetch, onClose }) {
  const [minutes, setMinutes] = useState(60);
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState(null);
  const [error, setError] = useState("");
  const [notStopped, setNotStopped] = useState(false);
  const create = async () => {
    setBusy(true); setError("");
    try {
      const r = await get("/ui/page-share", { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ instance: block.instance, boot: block.from.boot, id: block.from.id,
        ...(block.from.att ? { att: block.from.att } : { fence: block.from.fence }), minutes }) });
      const d = await r.json().catch(() => ({}));
      if (r.ok && d && typeof d.url === "string") setMade(d); else setError(refusalText(d));
    } catch { setError(tp("failed")); }
    setBusy(false);
    readAgain(get);
  };
  const stop = async (id) => {
    setBusy(true); setNotStopped(false);
    const ended = await stopShare(id, get);
    setBusy(false);
    if (!ended) { setNotStopped(true); return; }                 // still shared: the dialog stays, with Stop sharing to press again
    toast(tp("stopped")); onClose();
  };
  const copy = async () => { try { await navigator.clipboard.writeText(made.url); toast(tp("copied")); } catch { /* the link is on screen to copy by hand */ } };
  const open = made ? made.share : share;
  const name = block.title || tp("untitled");
  const actions = made || share
    ? html`<button type="button" class="btn danger ps-stop" disabled=${busy} onClick=${() => stop(open.id)}>${busy ? tp("stopping") : tp("stop")}</button>
      <button type="button" class="btn" onClick=${onClose} disabled=${busy}>${tp("close")}</button>`
    : html`<button type="button" class="btn" onClick=${onClose} disabled=${busy}>${tp("cancel")}</button>
      <button type="button" class="btn btn-primary ps-create" onClick=${create} disabled=${busy}>${busy ? tp("creating") : tp("create")}</button>`;
  return html`<${Dialog} title=${tp("title")} onClose=${onClose} busy=${busy} actions=${actions}>
    <div class="os ps">
      <p class="ps-what">${tp("what", name, block.sender || block.instance, whenLong(block.ts ? Date.parse(block.ts) : Date.now()))}</p>
      <p class="ps-runs"><strong>${tp("runs")}</strong></p>
      ${made ? html`<div class="os-made">
          <input class="input mono os-url ps-url" readonly value=${made.url} aria-label=${tp("copy")} onFocus=${(e) => e.target.select && e.target.select()} />
          <button type="button" class="btn btn-sm ps-copy" onClick=${copy}>${tp("copy")}</button>
          <p class="note">${tp("made", whenLong(made.share.expiresAt))}</p>
        </div>`
        : share ? html`<p class="note ps-now">${tp("nowShared", whenLong(share.expiresAt))}</p>${share.cdn ? html`<p class="note ps-cdn">${tp("cdn")}</p>` : null}`
        : html`<p class="muted">${tp("snapshot")}</p>
          ${state.cdn ? html`<p class="note ps-cdn">${tp("cdn")}</p>` : null}
          <label class="field"><span>${tp("how")}</span>
            <select class="tb-select ps-how" value=${String(minutes)} onChange=${(e) => setMinutes(Number(e.target.value))} disabled=${busy}>
              ${DURATIONS.map(([k, m]) => html`<option key=${k} value=${String(m)}>${tp(k)}</option>`)}
            </select></label>`}
      ${error ? html`<p class="err os-err ps-err" role="alert">${error}</p>` : null}
      ${notStopped && open ? html`<p class="err os-err ps-not-stopped" role="alert">${t("pshareFail.stop")}</p>` : null}
    </div>
  <//>`;
}

/** Settings → Access & security: the shared pages, with Stop and Stop all. */
export function PageSharesCard({ get = globalThis.fetch }) {
  const st = usePageShares(get);
  const [busy, setBusy] = useState(false);
  const [failedId, setFailedId] = useState("");
  if (!st.loaded || !st.failed && !st.canShare && !st.shares.length) return null;     // not kept on this fleet, or not this session's
  const stop = async (id) => { setBusy(true); setFailedId(""); const ended = await stopShare(id, get); setBusy(false); if (!ended) setFailedId(id); };
  const retry = async () => { setBusy(true); await readAgain(get); setBusy(false); };
  const notStopped = failedId === "all" ? st.shares.length > 0 : st.shares.some((s) => s.id === failedId);
  return html`<section class="card os-card ps-card"><h3>${tp("cardTitle")}</h3>
    <p class="note">${st.enabled || !st.listed ? tp("cardHint") : tp("e_disabled")}</p>
    ${notStopped || st.failed ? html`<div class="os-fail">
      ${notStopped ? html`<p class="err ps-not-stopped" role="alert">${t(failedId === "all" ? "pshareFail.stopAll" : "pshareFail.stop")}</p>` : null}
      ${st.failed ? html`<div class="os-row os-unread" role="alert"><span class="os-what err">${t("pshareFail.load")}</span>
        <button type="button" class="btn btn-sm" disabled=${busy} onClick=${retry}>${t("app.retry")}</button></div>` : null}</div>` : null}
    ${!st.shares.length ? st.failed ? null : html`<p class="muted os-none">${tp("none")}</p>` : html`<div class="os-list">
      <ul class="os-rows">${st.shares.map((s) => html`<li key=${s.id} class="os-row">
        <span class="os-what"><strong>${s.title || tp("untitled")}</strong>
          <span class="muted"> · ${tp("from", s.instance)} · ${tp("ends", whenLong(s.expiresAt))}</span></span>
        <button type="button" class="btn btn-sm" disabled=${busy} onClick=${() => stop(s.id)}>${tp("stop")}</button>
      </li>`)}</ul>
      ${st.shares.length > 1 ? html`<button type="button" class="btn btn-sm danger os-all" disabled=${busy} onClick=${() => stop("all")}>${tp("stopAll")}</button>` : null}
    </div>`}
  </section>`;
}

/** The panel's action: Share page, or "Shared until …" when this block is shared. `block` as PageShareDialog's. */
export function PageShareButton({ block, Icon }) {
  const st = usePageShares();
  const [open, setOpen] = useState(false);
  if (!block || !st.canShare) return null;
  const share = shareOf(st.shares, block.instance, block.from);
  return html`<button type="button" class=${`btn btn-sm ${share ? "pv-fb-shared on" : "pv-fb-share"}`} title=${tp(share ? "sharedTitle" : "shareTitle")} onClick=${() => setOpen(true)}>
      <${Icon} name="globe" size=${14} /><span class="lbl">${share ? tp("shared", until(share.expiresAt)) : tp("share")}</span></button>
    ${open ? html`<${PageShareDialog} block=${block} share=${share} onClose=${() => setOpen(false)} />` : null}`;
}
