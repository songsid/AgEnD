// #2911 item 8: page share links on the dashboard. The preview panel's Share page action — a confirm dialog every time
// (what is shared, that it runs the page's own scripts, for how long), then the link shown once to copy — and, while that
// page is shared, "Shared until …" with Stop sharing; Settings → Access & security lists the open ones with Stop and
// Stop all. Design: #2911 issuecomment-6561078095 (approved).
// GET / POST /ui/page-share, DELETE /ui/page-share/<id|all> (web-api.ts): an admin session (directly or over the public
// link). The server reads the page itself from the chat history: the page only names the block.
import { html, useEffect, useRef, useState } from "/assets/app-html.js";
import { t, register } from "/assets/app-i18n.js";
import { appStore } from "/assets/app-store.js";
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
/** M-5822: bounded client waits so a slow tunnel start (30–60 s) succeeds and a hung/dropped socket never traps the dialog. */
export const PAGE_SHARE_TIMINGS = {
  postTimeoutMs: 75_000,
  postProbeMs: 5_000,
  pollIntervalMs: 1_000,
  pollReqTimeoutMs: 10_000,
  totalWaitMs: 90_000,
};
function jobQuery(block) {
  const p = new URLSearchParams({ instance: block.instance, boot: block.from.boot, id: String(block.from.id) });
  if (block.from.att) p.set("att", block.from.att); else p.set("fence", String(block.from.fence));
  return `/ui/page-share/job?${p.toString()}`;
}
function fetchWithTimeout(get, url, init, timeoutMs, externalCtl = null) {
  if (typeof AbortController !== "function") return get(url, init);
  const ctl = externalCtl || new AbortController();
  const abortError = () => {
    try { return new DOMException("Aborted", "AbortError"); } catch { const e = new Error("Aborted"); e.name = "AbortError"; return e; }
  };
  let timer = null;
  let onAbort = null;
  const aborted = new Promise((_, reject) => {
    if (ctl.signal.aborted) { reject(abortError()); return; }
    onAbort = () => reject(abortError());
    ctl.signal.addEventListener("abort", onAbort, { once: true });
  });
  timer = setTimeout(() => ctl.abort(), Math.max(1, timeoutMs));
  const req = Promise.resolve().then(() => get(url, { ...init, signal: ctl.signal }));
  // Prevent unhandled rejection if the underlying mock settles after abort won the race.
  req.catch(() => {});
  return Promise.race([req, aborted]).finally(() => {
    clearTimeout(timer);
    if (onAbort) ctl.signal.removeEventListener("abort", onAbort);
  });
}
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
    if (admin) { try { const r = await fetchWithTimeout(get, "/ui/page-share", { method: "GET", headers: JSON_HEADERS }, PAGE_SHARE_TIMINGS.pollReqTimeoutMs); notOffered = r.status === 403 || r.status === 404; d = r.ok ? await r.json() : null; } catch { d = null; } }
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
/** The open shares, read once per page (again after a failed read) and on every change (including SSE `page_shares`). */
export function usePageShares(get) {
  const [st, setSt] = useState(state);
  useEffect(() => {
    subs.add(setSt);
    if (!state.loaded || state.failed) refreshPageShares(get);
    const sub = appStore.get().streamOn;
    const off = typeof sub === "function" ? sub("page_shares", () => { void readAgain(get); }) : null;
    return () => { subs.delete(setSt); if (typeof off === "function") off(); };
  }, []);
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
export function PageShareDialog({ block, share = null, get = globalThis.fetch, timings: timingOverrides = null, onClose }) {
  const timings = timingOverrides ? { ...PAGE_SHARE_TIMINGS, ...timingOverrides } : PAGE_SHARE_TIMINGS;
  const [minutes, setMinutes] = useState(60);
  const [phase, setPhase] = useState("");       // "" | "creating" | "stopping"
  const [made, setMade] = useState(null);
  const [pickedShare, setPickedShare] = useState(null);
  const [error, setError] = useState("");
  const [notStopped, setNotStopped] = useState(false);
  const aliveRef = useRef(true);
  const activeAbortRef = useRef(null);
  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; activeAbortRef.current?.abort(); activeAbortRef.current = null; };
  }, []);
  const busy = phase !== "";
  const create = async () => {
    if (busy) return;
    setPhase("creating"); setError(""); setPickedShare(null);
    const deadline = Date.now() + timings.totalWaitMs;
    const body = JSON.stringify({ instance: block.instance, boot: block.from.boot, id: block.from.id,
      ...(block.from.att ? { att: block.from.att } : { fence: block.from.fence }), minutes });
    let jobId = null;
    let settled = false;

    // Step 1: POST /ui/page-share with X-Agend-Async: 1. A slow tunnel start answers 202 { pending, jobId } right away;
    // a warm tunnel or an older server answers 200 { share, url } directly. If the POST itself hangs in transit, a
    // parallel probe on GET /ui/page-share/job?... adopts the server-side job and aborts the hung POST.
    const postCtl = typeof AbortController === "function" ? new AbortController() : null;
    activeAbortRef.current = postCtl;
    let probeTimer = null;
    let adopted = null;
    let postDone = false;

    const probeOnce = async () => {
      if (postDone || !aliveRef.current || Date.now() >= deadline) return;
      try {
        const pr = await fetchWithTimeout(get, jobQuery(block), { method: "GET", headers: JSON_HEADERS }, Math.min(timings.pollReqTimeoutMs, Math.max(100, deadline - Date.now())));
        if (postDone || !aliveRef.current) return;
        const pd = await pr.json().catch(() => ({}));
        if (pr.status === 202 && pd && pd.pending && typeof pd.jobId === "string") {
          adopted = { kind: "job", jobId: pd.jobId };
          postCtl?.abort();
          return;
        }
        if (pr.ok && pd && (typeof pd.url === "string" || (pd.share && pd.alreadyShared))) {
          adopted = { kind: "done", r: pr, d: pd };
          postCtl?.abort();
          return;
        }
        if (pr.status === 404 && pd && pd.error === "not found") {
          // Older server without /ui/page-share/job: stop probing and let the sync POST finish.
          if (probeTimer) { clearInterval(probeTimer); probeTimer = null; }
          return;
        }
        if (pr.status !== 404 && pd && typeof pd.error === "string") {
          adopted = { kind: "done", r: pr, d: pd };
          postCtl?.abort();
        }
      } catch { /* probe failed; keep waiting for POST or next probe tick */ }
    };

    if (timings.postProbeMs > 0) {
      probeTimer = setInterval(() => { void probeOnce(); }, timings.postProbeMs);
    }

    try {
      const r = await fetchWithTimeout(get, "/ui/page-share", {
        method: "POST",
        headers: { ...JSON_HEADERS, "X-Agend-Async": "1" },
        body,
      }, Math.min(timings.postTimeoutMs, Math.max(100, deadline - Date.now())), postCtl);
      postDone = true;
      if (probeTimer) { clearInterval(probeTimer); probeTimer = null; }
      if (!aliveRef.current) return;
      if (adopted?.kind === "done") {
        const { r: ar, d: ad } = adopted;
        if (ar.ok && ad && typeof ad.url === "string") setMade(ad);
        else if (ar.ok && ad && ad.share && ad.alreadyShared) setPickedShare(ad.share);
        else setError(refusalText(ad));
        settled = true;
      } else {
        const d = await r.json().catch(() => ({}));
        if (r.status === 202 && d && d.pending && typeof d.jobId === "string") {
          jobId = d.jobId;
        } else if (r.ok && d && typeof d.url === "string") {
          setMade(d); settled = true;
        } else if (r.ok && d && d.share && d.alreadyShared) {
          setPickedShare(d.share); settled = true;
        } else if (d && typeof d.error === "string") {
          setError(refusalText(d)); settled = true;
        }
      }
    } catch {
      postDone = true;
      if (probeTimer) { clearInterval(probeTimer); probeTimer = null; }
      if (!aliveRef.current) return;
      if (adopted?.kind === "done") {
        const { r, d } = adopted;
        if (r.ok && d && typeof d.url === "string") setMade(d);
        else if (r.ok && d && d.share && d.alreadyShared) setPickedShare(d.share);
        else setError(refusalText(d));
        settled = true;
      } else if (adopted?.kind === "job") {
        jobId = adopted.jobId;
      }
    }

    // Step 2: Poll GET /ui/page-share/job/<jobId> (or by block if the POST response was lost), waking immediately on SSE `page_shares`.
    if (!settled && aliveRef.current) {
      let wakePoll = null;
      const sub = appStore.get().streamOn;
      const offSse = typeof sub === "function" ? sub("page_shares", () => { if (wakePoll) { const w = wakePoll; wakePoll = null; w(); } }) : null;
      let first = true;
      try {
        while (aliveRef.current && Date.now() < deadline) {
          if (!first) {
            await new Promise((resolve) => {
              const delay = Math.min(timings.pollIntervalMs, Math.max(0, deadline - Date.now()));
              const h = setTimeout(() => { wakePoll = null; resolve(); }, delay);
              wakePoll = () => { clearTimeout(h); resolve(); };
            });
            if (!aliveRef.current || Date.now() >= deadline) break;
          }
          first = false;
          const target = jobId ? `/ui/page-share/job/${jobId}` : jobQuery(block);
          const pollCtl = typeof AbortController === "function" ? new AbortController() : null;
          activeAbortRef.current = pollCtl;
          try {
            const r = await fetchWithTimeout(get, target, { method: "GET", headers: JSON_HEADERS }, Math.min(timings.pollReqTimeoutMs, Math.max(100, deadline - Date.now())), pollCtl);
            if (!aliveRef.current) return;
            const d = await r.json().catch(() => ({}));
            if (r.status === 202 && d && d.pending) {
              if (typeof d.jobId === "string") jobId = d.jobId;
              continue;
            }
            if (r.ok && d && typeof d.url === "string") { setMade(d); settled = true; break; }
            if (r.ok && d && d.share && d.alreadyShared) { setPickedShare(d.share); settled = true; break; }
            if (r.status === 404 && !jobId) break;
            if (d && typeof d.error === "string") { setError(refusalText(d)); settled = true; break; }
            if (!jobId) break;
          } catch {
            if (!jobId) break;
          }
        }
      } finally {
        if (typeof offSse === "function") offSse();
      }
    }

    if (!aliveRef.current) return;
    activeAbortRef.current = null;
    if (settled) {
      setPhase("");
      readAgain(get);
      return;
    }
    const refreshed = await Promise.race([readAgain(get), new Promise((resolve) => setTimeout(() => resolve(false), timings.pollReqTimeoutMs))]);
    if (!aliveRef.current) return;
    const found = refreshed ? shareOf(state.shares, block.instance, block.from) : null;
    if (found) setPickedShare(found);
    else setError(tp("failed"));
    setPhase("");
  };
  const stop = async (id) => {
    if (busy) return;
    setPhase("stopping"); setNotStopped(false);
    const ended = await stopShare(id, get);
    if (!aliveRef.current) return;
    setPhase("");
    if (!ended) { setNotStopped(true); return; }                 // still shared: the dialog stays, with Stop sharing to press again
    toast(tp("stopped")); onClose();
  };
  const copy = async () => { try { await navigator.clipboard.writeText(made.url); toast(tp("copied")); } catch { /* the link is on screen to copy by hand */ } };
  const open = made ? made.share : (phase === "creating" ? null : (pickedShare || share));
  const name = block.title || tp("untitled");
  const actions = open
    ? html`<button type="button" class="btn danger ps-stop" disabled=${busy} onClick=${() => stop(open.id)}>${phase === "stopping" ? tp("stopping") : tp("stop")}</button>
      <button type="button" class="btn" onClick=${onClose} disabled=${busy}>${tp("close")}</button>`
    : html`<button type="button" class="btn" onClick=${onClose} disabled=${busy}>${tp("cancel")}</button>
      <button type="button" class="btn btn-primary ps-create" onClick=${create} disabled=${busy}>${phase === "creating" ? tp("creating") : tp("create")}</button>`;
  return html`<${Dialog} title=${tp("title")} onClose=${onClose} busy=${busy} actions=${actions}>
    <div class="os ps">
      <p class="ps-what">${tp("what", name, block.sender || block.instance, whenLong(block.ts ? Date.parse(block.ts) : Date.now()))}</p>
      <p class="ps-runs"><strong>${tp("runs")}</strong></p>
      ${made ? html`<div class="os-made">
          <input class="input mono os-url ps-url" readonly value=${made.url} aria-label=${tp("copy")} onFocus=${(e) => e.target.select && e.target.select()} />
          <button type="button" class="btn btn-sm ps-copy" onClick=${copy}>${tp("copy")}</button>
          <p class="note">${tp("made", whenLong(made.share.expiresAt))}</p>
        </div>`
        : open ? html`<p class="note ps-now">${tp("nowShared", whenLong(open.expiresAt))}</p>${open.cdn ? html`<p class="note ps-cdn">${tp("cdn")}</p>` : null}`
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
