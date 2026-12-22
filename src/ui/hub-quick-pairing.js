import { TopNotice } from "/assets/top-notice.js";
import { stripText } from "/assets/strip-text.js";
import { hj } from "./hub-company-join-strings.js";
import { he } from "./hub-enrolment-code-strings.js";
import { html, useEffect, useRef, useState } from "/assets/app-html.js";
import { ErrorState, Skeleton } from "/assets/ui-states.js";
import { confirmDialog } from "/assets/ui-confirm.js";
import { Icon } from "/assets/ui-icons.js";
import { Menu } from "/assets/ui-menu.js";
import { lang } from "/assets/app-i18n.js";
import { compareGroups, hubClient, safeWebOrigin } from "./hub-client.js";
import { hq } from "./hub-quick-strings.js";
import { hr } from "./hub-read-strings.js";
import { linkHubCss } from "./hub-strings.js";
import { ho, linkHubOwnerCss } from "./hub-owner-strings.js";
import { dateTimeText } from "/assets/clock-text.js";
/** A member Settings reader opts into code rows only alongside this renderer. */
export const pairingNoticesV3 = true;

const reason = (r) => hq(r.code === "expired" ? "expired" : r.code === "conflict" ? "conflict" : r.code === "backpressure" ? "limit"
  : r.code === "denied" || r.code === "revoked" ? "denied" : r.code === "unavailable" || r.code === "unreachable" ? "unavailable" : "failed");
const time = (at) => { try { return dateTimeText(at, { dateStyle: "medium", timeStyle: "short" }, lang() === "zh-TW" ? "zh-TW" : "en"); } catch { return dateTimeText(at); } };

/** The page controls its own attempt only. The separate fleet-local proof is never performed by this component. */
export function QuickPairingGuide({ allowed = false, publishAllowed = false, onConnected = () => {} }) {
  const c = hubClient(), live = useRef(true), generation = useRef(0), reported = useRef(null);
  const [attempt, setAttempt] = useState(null), [loading, setLoading] = useState(true), [busy, setBusy] = useState(false);
  const [label, setLabel] = useState(""), [error, setError] = useState(null), [mismatch, setMismatch] = useState(false), [stopped, setStopped] = useState(false);
  const [copied, setCopied] = useState(null), [full, setFull] = useState(false);
  const load = async (id = null) => {
    const captured = generation.current, r = await c.quickPairing(id);
    if (!live.current || captured !== generation.current) return;
    setLoading(false);
    if (!r.ok) { if (r.code === "expired") { generation.current++; setAttempt(null); } setError(reason(r)); return; }
    setError(null); setAttempt(old => r.attempt ? { ...(old?.id === r.attempt.id ? old : {}), ...r.attempt, memberOrigin: r.memberOrigin } : null);
  };
  useEffect(() => { linkHubOwnerCss(); live.current = true; void load(); return () => { live.current = false; generation.current++; }; }, []);
  useEffect(() => { if (attempt?.connected && reported.current !== attempt.id) { reported.current = attempt.id; onConnected(); } }, [attempt?.connected, attempt?.id]);
  useEffect(() => {
    if (!attempt?.id || attempt.connected || mismatch || stopped) return;
    let pending = false;
    const timer = setInterval(() => { if (!document.hidden && !pending) { pending = true; void load(attempt.id).finally(() => { pending = false; }); } }, 2000);
    return () => clearInterval(timer);
  }, [attempt?.id, attempt?.connected, mismatch, stopped]);
  const create = async (event) => {
    event.preventDefault(); if (busy || !allowed || !label.trim()) return;
    const captured = ++generation.current; setBusy(true); setError(null); setMismatch(false); setStopped(false);
    const r = await c.createQuickPairing(label.trim());
    if (!live.current || captured !== generation.current) return;
    setBusy(false);
    if (!r.ok) { setError(reason(r)); return; }
    setAttempt({ id: r.pairingId, code: r.code, expiresAt: r.expiresAt, memberOrigin: r.memberOrigin, state: "offered", connected: false });
  };
  const stop = async (different = false) => {
    if (busy || !attempt?.id) return;
    if (different) setMismatch(true);
    const id = attempt.id, captured = ++generation.current; setBusy(true); setError(null);
    const r = await c.stopQuickPairing(id);
    if (!live.current || captured !== generation.current) return;
    setBusy(false);
    if (!r.ok) { setError(reason(r)); return; }
    setStopped(true); setAttempt(null);
  };
  const match = async () => {
    if (busy || mismatch || !attempt?.fingerprint) return;
    const id = attempt.id, fp = attempt.fingerprint, captured = generation.current; setBusy(true); setError(null);
    const r = await c.confirmPairing(id, fp);
    if (!live.current || captured !== generation.current) return;
    setBusy(false); if (!r.ok) { setError(reason(r)); return; }
    await load(id);
  };
  const copy = async (key, value) => { try { await navigator.clipboard.writeText(value); if (live.current) setCopied(key); } catch { /* text remains selectable */ } };
  // The Hub cannot observe the fleet-local button. Only its later claim proves that step completed; accepting
  // the code or confirming on the Hub alone does not. Connected still requires the pinned ready link below.
  if (loading) return html`<${Skeleton} variant="rows" lines=${2} />`;
  if (!allowed && !attempt && !error) return null;
  return html`<div data-quick-pairing="guide">
    ${error ? html`<${ErrorState} message=${error} onRetry=${() => load(attempt?.id)} />` : null}
    ${mismatch ? html`<p class="err" role="alert">${stopped ? hq("mismatchStop") : hq("compare")}</p>` : null}
    ${stopped ? html`<p class="note" role="status">${hq("stopped")}</p>` : null}
    ${!attempt ? allowed ? html`<form class="form" onSubmit=${create}><label class="field" for="quickFleetLabel"><span>${hq("label")}</span>
      <input id="quickFleetLabel" value=${label} maxLength="120" required placeholder=${hq("labelExample")} onInput=${e => setLabel(e.target.value)} />
      <small class="note">${hq("labelHint")} ${hq("privacy")}</small></label><div class="field-row"><button type="submit" class="btn btn-primary" disabled=${busy || !label.trim()}>${hq(stopped ? "again" : "start")}</button></div></form>` : null
      : attempt.connected ? html`<p class="note" role="status"><b>${hq("connected")}</b></p><h4>${hq("publish")}</h4><p class="note">${hq(publishAllowed ? "publishHint" : "publishNo")}</p>
        ${allowed ? html`<div class="field-row"><button type="button" class="btn" onClick=${() => { generation.current++; setAttempt(null); }}>${hq("another")}</button></div>` : null}`
      : html`<ol class="hub-steps"><li class=${attempt.state === "claimed" ? "done" : "now"}><div class="hub-step-body"><h4>${hq("localTitle")}</h4><p class="note">${hq("local")}</p>
        <span class="note">${hq("address")}</span><code class="hub-fp-full">${attempt.memberOrigin}</code>
        ${attempt.code ? html`<span class="note">${hq("code")}</span><code class="hub-fp-groups">${attempt.code}</code><button type="button" class="btn btn-sm" onClick=${() => copy("code", attempt.code)}>${hq(copied === "code" ? "copied" : "copy")}</button>` : html`<p class="note">${hq(attempt.state === "claimed" ? "claim" : "waiting")}</p>`}
        <p class="note">${hq("expires", time(attempt.expiresAt))}</p></div></li>
        <li class=${attempt.fingerprint ? "now" : ""}><div class="hub-step-body"><h4>${hq("compareTitle")}</h4><p class="note">${hq("compare")}</p>
          ${attempt.fingerprint ? html`<code class="hub-fp-groups">${compareGroups(attempt.fingerprint)}</code>
            <button type="button" class="btn btn-sm btn-ghost" aria-expanded=${full} onClick=${() => setFull(!full)}>${full ? "SHA-256 −" : "SHA-256 +"}</button>
            ${full ? html`<code class="hub-fp-full">${attempt.fingerprint}</code>` : null}
            ${attempt.ownerConfirmed ? html`<p class="note" role="status">${hq("claim")}</p>` : html`<div class="field-row"><button type="button" class="btn btn-primary" disabled=${busy || mismatch} onClick=${match}>${hq("match")}</button>
              <button type="button" class="btn" disabled=${busy} onClick=${() => stop(true)}>${hq("mismatch")}</button></div>`}` : null}
        </div></li></ol>`}
    ${attempt && !attempt.connected ? html`<div class="field-row"><button type="button" class="btn" disabled=${busy} onClick=${() => stop(false)}>${hq("stop")}</button></div>` : null}
  </div>`;
}

function Notice({ notice, admin = false, memberOrigin = null, after = () => {}, onReview = null }) {
  const [busy, setBusy] = useState(false), [errorKey, setErrorKey] = useState(null);
  const live = useRef(true); useEffect(() => () => { live.current = false; }, []);
  const revoke = async () => {
    if (busy || notice.revoked) return;
    if (!(await confirmDialog({ message: hq("revokeAsk", notice.label), confirmLabel: hq("revoke"), danger: true })) || !live.current) return;
    setBusy(true); setErrorKey(null); const c = hubClient();
    const r = await (admin ? c.revokeFleet(notice.fleetId) : c.revokeOwnFleet(notice.fleetId, notice.generation));
    if (!live.current) return;
    setBusy(false); if (!r.ok) setErrorKey("revokeFailed"); else after();
  };
  const review = async () => {
    if (busy || !onReview) return;
    setBusy(true); setErrorKey(null);
    let ok = false;
    try { ok = (await onReview(notice.id))?.ok === true; } catch { /* keep the notice prominent on failure */ }
    if (live.current) { setBusy(false); if (!ok) setErrorKey("reviewFailed"); }
  };
  const reviewButton = onReview && !notice.reviewed
    ? html`<button type="button" class="btn btn-sm" disabled=${busy} onClick=${review}>${hq("markReviewed")}</button>` : null;
  let href = null;
  if (memberOrigin) { try { const origin = new URL(memberOrigin); if (origin.protocol === "https:") href = `${origin.origin}/ui/hub?view=notices&securityNotice=${encodeURIComponent(notice.id)}`; } catch { /* no link */ } }
  return html`<div data-pairing-notice=${notice.id}>
    <p class="hub-notice-heading"><b>${hq("notice", notice.label)}</b>
      ${notice.reviewed ? html`<span class="contact-pill ok">${hq("reviewed")}</span>` : null}</p>
    <p class="note">${notice.source === "code" ? he("byCode") : notice.source === "manual" ? hj("manualApproved") : hq("approved")} ${time(notice.at)}</p>
    <p class="note">${hq("fleetId")} <code class="hub-fp-full">${notice.fleetId}</code></p>
    <p class="note">${hq("revokeHint")}</p>
    ${/* M-3217 (the user, beta.6): the link to the Hub is the notice's action button, in the same row as the in-place Revoke
        (it was a bare link styled as a button, flush under the text); the notice is a column with even gaps (hub.css). */ ""}
    ${notice.revoked ? html`<span class="tag">${hq("revoked")}</span>` : null}
    ${!notice.revoked || reviewButton ? html`<div class="field-row hub-notice-actions">
      ${notice.revoked ? null : href
        ? html`<a class="btn btn-primary" target="_blank" rel="noopener noreferrer" href=${href}>${hq("review")}<${Icon} name="external" size=${14} /></a>`
        : html`<button type="button" class="btn btn-danger" disabled=${busy} onClick=${revoke}>${hq("revoke")}</button>`}
      ${reviewButton}
    </div>` : null}
    ${errorKey ? html`<p class="err" role="alert">${hq(errorKey)}</p>` : null}</div>`;
}

/**
 * M-5221: the ⋯ menu on a member's own Fleet row (My agents), with the administrator list's shape.
 * Narrowing remains available when current connect permission is denied or unknown.
 */
export function OwnedFleetRevoke({ fleet, onRevoked }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState(false);
  const live = useRef(true); useEffect(() => () => { live.current = false; }, []);
  if (!Number.isSafeInteger(fleet.generation) || fleet.status === "revoked") return null;
  const revoke = async () => {
    if (busy) return;
    if (!(await confirmDialog({ message: hq("revokeAsk", fleet.label || fleet.id), confirmLabel: hq("revoke"), danger: true })) || !live.current) return;
    setBusy(true); setError(false);
    const r = await hubClient().revokeOwnFleet(fleet.id, fleet.generation);
    if (!live.current) return;
    setBusy(false); if (r.ok) onRevoked(); else setError(true);
  };
  return html`${error ? html`<small class="err" role="alert">${hq("revokeFailed")}</small>` : null}
    <${Menu} label=${ho("rowMenu", fleet.label || fleet.id)} disabled=${busy}
      items=${[{ key: "revoke", label: hq("revoke"), icon: "trash", danger: true, onSelect: () => { void revoke(); } }]} />`;
}
export function PairingNotices({ admin = false, memberNotices = null, memberOrigin = null, empty = null, canReview = false, reviewMember = null, pendingOnly = false }) {
  const c = hubClient(), live = useRef(true), epoch = useRef(0), acked = useRef(new Set());
  const [noticeError, setNoticeError] = useState(null);
  const [notices, setNotices] = useState(memberNotices || []);
  const [historyOpen, setHistoryOpen] = useState(false), [historyCount, setHistoryCount] = useState(99);
  const [confirmedReviews, setConfirmedReviews] = useState(() => new Set());
  const openedDeepLink = useRef(null);
  const performReview = memberNotices ? reviewMember : canReview && typeof c.reviewPairingNotice === "function" ? id => c.reviewPairingNotice(id) : null;
  const onReview = performReview ? async id => {
    const mine = epoch.current;
    const result = await performReview(id);
    if (result?.ok && live.current && mine === epoch.current) {
      setConfirmedReviews(previous => new Set([...previous, id]));
    }
    return result;
  } : null;
  const load = async () => {
    const mine = epoch.current;
    let r; try { r = await (c.pairingNoticesV3 === true ? c.pairingNotices(3) : c.pairingNotices()); } catch { r = { ok: false, code: "unreachable" }; }
    if (live.current && mine === epoch.current) {
      if (r.ok) { setNotices(r.notices || []); setNoticeError(null); }
      else { setNotices([]); setNoticeError(r.code === "backpressure" ? "busy" : "noticesUnavailable"); }
    }
    return r;
  };
  useEffect(() => {
    live.current = true; const mine = ++epoch.current;
    const current = () => live.current && mine === epoch.current;
    if (memberNotices) { setNotices(memberNotices); setNoticeError(null); return () => { live.current = false; epoch.current++; }; }
    let off = () => {}, timer = null, reading = false;
    const later = (fn, r = {}) => {
      const seconds = Number(r.retryAfter); clearTimeout(timer);
      timer = setTimeout(() => { if (current()) void fn(); },
        (Number.isFinite(seconds) && seconds > 0 ? Math.max(1, Math.min(300, seconds)) : 10) * 1000);
    };
    const recover = async () => {
      if (!current() || reading) return;
      off(); reading = true;
      const r = await load(); reading = false;
      if (!current()) return;
      if (r.ok) { setNoticeError("noticesRetry"); later(subscribe); }
      else later(recover, r);
    };
    const subscribe = () => {
      if (!current()) return;
      const receive = rows => { if (current()) { setNotices(rows); setNoticeError(null); } },
        closed = () => { if (current()) { setNoticeError("noticesRetry"); void recover(); } };
      off(); off = c.pairingNoticesV3 === true ? c.subscribePairingNotices(receive, closed, 3) : c.subscribePairingNotices(receive, closed);
    };
    if (c.pairingNoticeSnapshotV1 === true) subscribe();
    else void load().then(r => { if (current()) { if (r.ok) subscribe(); else later(recover, r); } });
    return () => { live.current = false; epoch.current++; clearTimeout(timer); off(); };
  }, [memberNotices]);
  const requested = new URLSearchParams(location.search).get("securityNotice");
  const isReviewed = n => n.reviewed === true || confirmedReviews.has(n.id);
  const requestedNotice = notices.find(n => n.id === requested);
  const target = requestedNotice && !isReviewed(requestedNotice) ? requestedNotice : notices.find(n => !isReviewed(n));
  const older = notices.filter(n => n !== target && n !== requestedNotice);
  if (requestedNotice && requestedNotice !== target) older.unshift(requestedNotice);
  useEffect(() => {
    if (!requestedNotice || openedDeepLink.current === requested) return;
    openedDeepLink.current = requested;
    if (isReviewed(requestedNotice)) setHistoryOpen(true);
  }, [requestedNotice, requested]);

  useEffect(() => {
    if (memberNotices || !target && !historyOpen) return;
    let cancelled = false;
    // A collapsed history is not shown. Bound rendering and ACK fan-out even at the 1024-record retention cap.
    void (async () => { for (const n of [...(target ? [target] : []), ...(historyOpen ? older.slice(0, historyCount) : [])]) {
      if (cancelled || !live.current) return;
      if (acked.current.has(n.id)) continue;
      acked.current.add(n.id);
      try { if (!(await c.acknowledgePairingNotice(n.id)).ok) acked.current.delete(n.id); }
      catch { acked.current.delete(n.id); }
    } })();
    return () => { cancelled = true; };
  }, [notices, target, memberNotices, historyOpen, historyCount]);
  // `empty`: what a page of its own shows with no notice (the Hub's Notices page, cid-hub-shell-parity); elsewhere nothing.
  if (!notices.length && !noticeError) return empty;
  // M-4348: the card above every Fleet page shows only while a notice waits for review; the history stays in Settings → Hub
  // and on the Hub's Notices page. Every hook above still runs, so a new notice brings the card back at once.
  if (pendingOnly && !target && !noticeError) return empty;
  const historyLabel = hq("noticeHistory");
  const status = noticeError ? html`<p class="note" role="status" data-notices="retrying">${hr(noticeError)}</p>` : null;
  const card = html`<aside class="card hub-security-notices" aria-label=${hq("notices")}><h3>${hq("notices")}</h3>${status}
    ${target ? html`<${Notice} key=${target.id} notice=${target} admin=${admin} memberOrigin=${memberOrigin} after=${load} onReview=${onReview} />` : null}
    ${older.length ? html`<details open=${historyOpen} onToggle=${e => setHistoryOpen(e.currentTarget.open)}><summary>${historyLabel === "hubQuick.noticeHistory" ? hq("previous") : historyLabel} (${older.length})</summary>
      ${older.slice(0, historyCount).map(n => html`<${Notice} key=${n.id} notice=${isReviewed(n) ? { ...n, reviewed: true } : n} admin=${admin} memberOrigin=${memberOrigin} after=${load} onReview=${onReview} />`)}
      ${historyCount < older.length ? html`<button type="button" class="btn btn-sm" onClick=${() => setHistoryCount(n => n + 100)}>${hq("more")}</button>` : null}</details>` : null}
  </aside>`;
  if (!pendingOnly || !target || noticeError) return card;
  const source = target.source === "manual" ? "manual-pair" : target.source === "code" ? "code" : "quick";
  return html`<${TopNotice} key=${target.id} cls="conn hub-pairing-line" summary=${stripText(source)}>${card}</${TopNotice}>`;
}

/** Same private, visible-only member poll as the switcher; no notice payload enters the fleet-wide SSE/guest stream. */
export function MemberPairingNotices() {
  const c = hubClient(), [pairing, setPairing] = useState(null), [rows, setRows] = useState([]);
  useEffect(() => {
    linkHubCss();   // M-3217: the notice's layout is the Hub stylesheet's (the switcher links it too, but may not be there)
    if (!c.member || typeof c.pairingNotices !== "function") return;
    let live = true;
    const update = p => { if (live) { setPairing(p); setRows(c.pairingNotices()); } };
    void c.pairing().then(update, () => {});
    const off = c.subscribe(update); return () => { live = false; off(); };
  }, []);
  const origin = safeWebOrigin(pairing);
  return origin && rows.length ? html`<${PairingNotices} key=${pairing.binding} memberNotices=${rows} memberOrigin=${origin} pendingOnly=${true}
    reviewMember=${c.noticeReviewAvailable?.() ? id => c.reviewPairingNotice(id, pairing) : null} />` : null;
}
