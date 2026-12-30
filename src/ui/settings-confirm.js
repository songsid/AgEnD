// #1408 step 3 + #1423: a Settings write an admin has to confirm. Changing access lists, secrets, connections, public
// exposure or control-bearing instance settings answers 202 { result: "pending_confirmation", pending_change } instead
// of applying; a fleet admin confirms the redacted diff in chat (or on the host: `agend settings confirm <id>`).
//
// This module is the page's one record of those requests, whatever panel made them (Settings, Fleet's config, Chat's
// delete, New instance). It lives as long as the page (ES module state), not as long as a panel: a request keeps being
// followed after Settings unmounts, and the shell shows it in any panel (appStore.pendingChanges, app-shell.js).
//
// Following one is a passive read (GET /api/settings/pending/:id is on the #1374 passive list and the public link's
// manifest): one request at a time, every POLL_MS while anything is open, nothing while nothing is. The countdown is
// the server's remaining_ms against a monotonic clock, never the display timestamp.
import { appStore } from "/assets/app-store.js";

const POLL_MS = 2000;
const SHOW_DONE_MS = 4000;                       // an applied request stays on screen this long, then goes
const TERMINAL = new Set(["applied", "rejected", "expired", "stale", "failed"]);
// AGEND-118: why a request ended, for "Send again". Only these reasons can be sent again as they were. Not offered when
// settings moved on (settings_changed: the old content would go back over what changed), when the session or fleet that
// asked is gone (request_no_longer_current, fleet_stopped), or for a reason this page does not know.
const RESENDABLE = new Set(["withdrawn", "rejected", "expired", "not_found", "apply_failed"]);
const resendable = (view) => TERMINAL.has(view.state) && RESENDABLE.has(view.outcome && view.outcome.reason_code);
const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

/** A key for one request, reused by every retry of it: a retry with the same key and body is the same request. */
export function newKey(prefix = "k") {
  return typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** fetch → { ok, status, body } (body null when it is not JSON). A network failure throws, as fetch does. */
export async function api(path, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  const r = await fetch(path, { ...opts, headers });
  let body = null;
  try { body = await r.json(); } catch { /* not JSON */ }
  return { ok: r.ok, status: r.status, body };
}

/** A request id we can follow: a non-empty string (the server's are 32 hex characters). */
const usableId = (v) => typeof v === "string" && v.length > 0;
/** #2170: a held request its own web-verified account confirmed (the server's answer says so): applying, no wait for chat. */
export function selfConfirmed(view) {
  return !!view && !!view.confirmation && view.confirmation.kind === "web";
}
/** The 202 that means "waiting for an admin", not "done". */
export function isPendingResponse(res) {
  return !!res && res.status === 202 && !!res.body && res.body.result === "pending_confirmation" && !!res.body.pending_change
    && usableId(res.body.pending_change.id);
}
/**
 * A 202 whose body cannot be read, or that says pending_confirmation without a request to follow: the server may hold
 * a request we cannot see. It is not done and not refused — unknown; the caller keeps the key to ask again with it.
 */
function isUnreadableAccept(res) {
  return !!res && res.status === 202 && (!res.body || typeof res.body !== "object"
    || (res.body.result === "pending_confirmation" && !(res.body.pending_change && usableId(res.body.pending_change.id))));
}

const tracked = new Map();                       // id → { view, at, label, waiters, done }
// Requests seen decided on this page, kept after their card is dismissed: an older read that still says "pending"
// (a reload's list answered late) must not bring one back (#1453 review).
const finals = new Map();                        // id → its decided view
let timer = null, polling = false;

function publish() {
  const views = [...tracked.values()].map(({ view, at, label, retry, displaySummary, displayOutcome }) => ({
      ...view,
      label: label || null,
      // Display only: the server owns the diff, confirmation digest and execution.
      summary: displaySummary ? displaySummary(view) : view.summary,
      outcomeNote: displayOutcome && view.state === "applied" ? () => displayOutcome(view.outcome?.result) : null,
      // Monotonic: when the server's countdown reaches zero on this page's clock.
      deadline: at + Math.max(0, Number(view.remaining_ms) || 0),
      withdraw: view.can_withdraw && view.state === "pending" ? () => withdraw(view.id) : null,
      // #2868: this browser may confirm it itself now (the server's read says so; it checks again on the click).
      applyNow: view.can_self_confirm && view.state === "pending" ? () => applyNow(view.id) : null,
      // alpha.6 #2c (hmsg-468cc290): a web-only fleet's own page may confirm it with the authenticator's code.
      confirmWithCode: view.totp === "ready" && view.state === "pending" ? (code) => confirmWithCode(view.id, code) : null,
      totpNotSetUp: view.totp === "not_set_up" && view.state === "pending",
      // Over a link (the leader's ruling (b)): no code here — confirm it in the host computer's own browser, or in General.
      onHost: view.totp === "on_host" && view.state === "pending",
      // AGEND-122: the owner turned on "Only the AgEnD computer can authorize": only the AgEnD computer's own browser confirms.
      hostOnly: view.totp === "host_only" && view.state === "pending",
      dismiss: TERMINAL.has(view.state) ? () => forget(view.id) : null,
      // AGEND-118: a request that ended without applying can be sent again (the same write, a new confirmation).
      retry: retry && resendable(view) ? () => resend(view.id) : null,
    }));
  appStore.set({ pendingChanges: views.filter(view => view.presentation !== "hub-join"),
    hubJoinChanges: views.filter(view => view.presentation === "hub-join") });
}

function forget(id) {
  const e = tracked.get(id);
  if (!e) return;
  if (e.doneTimer) clearTimeout(e.doneTimer);
  tracked.delete(id);
  publish();
}

/**
 * Every read of a request (a poll, Withdraw's answer, the 202 itself) takes a number when it is sent; only an answer
 * newer than the last one applied may change the view, and a decided request never goes back to undecided — so an
 * older "pending" that arrives after Withdraw's "rejected" cannot bring it back (#1453 review).
 */
function ticket(e) { return ++e.issued; }
function update(view, token) {
  const e = tracked.get(view.id);
  if (!e) return;
  if (token !== undefined && token < e.applied) return;
  if (e.done && !TERMINAL.has(view.state)) return;
  if (token !== undefined) e.applied = token;
  e.view = view; e.at = now();
  if (TERMINAL.has(view.state) && !e.done) {
    e.done = true;
    finals.set(view.id, view);
    for (const resolve of e.waiters.splice(0)) resolve(view);
    // A request that applied goes away by itself (and needs no way to be sent again); one that did not stays until it is
    // dismissed, so it is read.
    if (view.state === "applied") { e.retry = null; e.doneTimer = setTimeout(() => forget(view.id), SHOW_DONE_MS); }
  }
  publish();
}

function schedule() {
  if (timer || polling) return;
  if (![...tracked.values()].some(e => !e.done)) return;
  timer = setTimeout(poll, POLL_MS);
}

async function poll() {
  timer = null;
  polling = true;
  try {
    for (const e of [...tracked.values()]) {
      if (e.done) continue;
      let res;
      const token = ticket(e);
      try { res = await api(`/api/settings/pending/${encodeURIComponent(e.view.id)}`); } catch { continue; }   // offline: next round
      if (res.ok && res.body && res.body.id === e.view.id) update(res.body, token);
      // 404: no longer this session's, or aged out of the store. Either way it will not apply now.
      else if (res.status === 404) update({ ...e.view, state: "expired", can_withdraw: false,
        outcome: { state: "expired", reason_code: "not_found", message: "" } }, token);
    }
  } finally { polling = false; schedule(); }
}

/**
 * Follow a pending request until it is decided. Resolves with its final view (applied, rejected, expired, stale or
 * failed). The same id twice is followed once.
 */
export function track(view, label, retry, displaySummary, displayOutcome) {
  if (finals.has(view.id) && !tracked.has(view.id)) return Promise.resolve(finals.get(view.id));   // decided and dismissed
  // `retry`: a function that sends the same write again (confirmedWrite makes one only for a write its caller marked
  // `resendable`). Also never kept for a request the server marks `section: "secret"` — a second line of defence, not the rule.
  const again = typeof retry === "function" && view.section !== "secret" ? retry : null;
  let e = tracked.get(view.id);
  if (!e) { e = { view, at: now(), label, displaySummary, retry: again, waiters: [], done: false, issued: 0, applied: 0 }; tracked.set(view.id, e); }
  else { if (label && !e.label) e.label = label; if (again && !e.retry) e.retry = again; }
  if (typeof displaySummary === "function") e.displaySummary = displaySummary;
  if (typeof displayOutcome === "function") e.displayOutcome = displayOutcome;
  if (e.done && (e.displaySummary || e.displayOutcome)) {
    // Discovery may have settled this request before its original response arrives. Publish only its new copy;
    // update() still rejects the older pending view, without changing the decided state, digest or deadline.
    publish();
  }
  const settled = e.done ? Promise.resolve(e.view) : new Promise((resolve) => e.waiters.push(resolve));
  update(view, ticket(e));
  schedule();
  return settled;
}

/** Withdraw a request nobody has decided yet. The view it answers with is the truth (decided meanwhile, or not). */
export async function withdraw(id) {
  const e = tracked.get(id);
  if (!e) return false;
  const token = ticket(e);
  let res;
  try { res = await api(`/api/settings/pending/${encodeURIComponent(id)}`, { method: "DELETE" }); } catch { return false; }
  if (res.ok && res.body && res.body.id === id) { update(res.body, token); return true; }
  return false;
}

/**
 * #2868: "Apply now" — confirm this session's own pending request from this browser (#2170's rule, asked again by the
 * server). Its answer is followed like any other; a refusal (no longer allowed here) leaves it waiting and is { ok: false }.
 */
export async function applyNow(id) {
  const e = tracked.get(id);
  if (!e) return { ok: false };
  const token = ticket(e);
  let res;
  try { res = await api(`/api/settings/pending/${encodeURIComponent(id)}/confirm`, { method: "POST", body: "{}" }); } catch { return { ok: false }; }
  if (isPendingResponse(res) && res.body.pending_change.id === id) { update(res.body.pending_change, token); schedule(); return { ok: true }; }
  // Refused (403: not allowed here any more): read it again, so "Apply now" goes until the server offers it again.
  if (e.view.can_self_confirm) update({ ...e.view, can_self_confirm: false }, token);
  return { ok: false, status: res.status };
}

/**
 * alpha.6 feedback #2c (the user's decision hmsg-468cc290): confirm a pending change on this computer's own page with the
 * owner's authenticator code. The server checks the code (each time step once, the fleet-wide wrong-code limit) and asks
 * again at execution. { ok } or why not: "wrong", "paused" (retryAfterMs), "not_here" (this page can no longer), "unavailable".
 */
export async function confirmWithCode(id, code) {
  const e = tracked.get(id);
  if (!e) return { ok: false, error: "not_here" };
  const token = ticket(e);
  let res;
  try { res = await api(`/api/settings/pending/${encodeURIComponent(id)}/confirm-totp`, { method: "POST", body: JSON.stringify({ code: String(code || "").replace(/\s+/g, ""), digest: String(e.view.confirm_digest || "") }) }); }
  catch { return { ok: false, error: "unavailable" }; }
  if (isPendingResponse(res) && res.body.pending_change.id === id) { update(res.body.pending_change, token); schedule(); return { ok: true }; }
  if (res.status === 401 && res.body && res.body.error === "wrong_code") return { ok: false, error: "wrong" };
  if (res.status === 429) return { ok: false, error: "paused", retryAfterMs: Number(res.body && res.body.retryAfterMs) || null };
  // The change is not the one this page showed (#3352 security review, point 2): read it again; the code was not used.
  if (res.status === 409 && res.body && res.body.error === "confirmation_changed") return { ok: false, error: "changed" };
  if (res.status === 403) { if (e.view.totp) update({ ...e.view, totp: undefined }, token); return { ok: false, error: "not_here" }; }
  return { ok: false, error: "unavailable" };
}

/** This session's requests still open on the server (after a reload): followed like new ones. */
export async function attach() {
  let res;
  try { res = await api("/api/settings/pending"); } catch { return; }
  if (!res.ok || !Array.isArray(res.body)) return;
  for (const view of res.body) if (view && view.id && !TERMINAL.has(view.state)) track(view);
}

/**
 * A write that may need confirmation. A 202 pending_confirmation is followed until decided and answered as the write
 * itself would have been: applied → { ok: true, body: what the write answered }, anything else → { ok: false } with
 * the reason. An accepted answer that cannot be read is { ok: false, ambiguous: true } (see isUnreadableAccept); a
 * network failure throws. Every other answer is returned as it is. `key` is the request's Idempotency-Key: pass the same one to
 * retry the same request. `onPending(id, view)` is told when it starts waiting — or, held and confirmed by its own
 * web-verified account (selfConfirmed(view), #2170), applying.
 * `displaySummary(view)` describes a known write in the page's language; it changes only the local card, never the server diff or digest.
 * `displayOutcome(result)` adds a local note to the applied card.
 */
export async function confirmedWrite(path, { method = "POST", body, key = newKey("w"), label, headers, onPending, resendable = false, displaySummary, displayOutcome } = {}) {
  // The payload and headers as handed off now: a later change to the caller's objects is not what "the same write" sends again.
  const payload = body === undefined ? undefined : JSON.stringify(body), sent = { ...(headers || {}) };
  const res = await api(path, { method, headers: { ...sent, "Idempotency-Key": key }, body: payload });
  if (isUnreadableAccept(res)) return { ok: false, status: 202, ambiguous: true, body: { error: "unreadable_confirmation_response" } };
  if (!isPendingResponse(res)) return res;
  if (onPending) onPending(res.body.pending_change.id, res.body.pending_change);
  // Only a caller that says its body holds nothing sensitive (`resendable: true`) gets a way to send it again: the body is
  // otherwise not kept past this call. Nothing is inferred from the server's `section` (an Add bot request, which carries
  // a raw token, is not marked "secret" there).
  const final = await track(res.body.pending_change, label, resendable === true ? resendOf(path, { method, payload, label, headers: sent }) : undefined, displaySummary, displayOutcome);
  return outcomeResponse(final);
}

/**
 * AGEND-118: send the same write again from its card (withdrawn, expired, turned down…; see RESENDABLE). Only a write whose
 * caller passed `resendable: true` has one: that is the caller saying its body holds nothing sensitive, and it is the only
 * thing that decides it — not the server's `section`, which does not mark every request that carries a secret.
 * It is a new request with a key of its own, asking for a new confirmation like any other; its card replaces this one.
 * { ok: true } when the server took it (held for confirmation, or applied outright); { ok: false } when it refused it (the
 * card says so and the person makes the change again in Settings); { ok: false, uncertain: true } when it may have
 * arrived and the answer is lost or unreadable: the next press sends the same key, so it asks about the same request and
 * can never make a second one. Nothing is followed here to the end: the new card does that.
 */
export async function resend(id) {
  const e = tracked.get(id);
  if (!e || !e.retry || !resendable(e.view)) return { ok: false };
  if (e.resending) return { ok: false };
  e.resending = true;
  let sent;
  try { sent = await e.retry(); } catch { sent = { ok: false, uncertain: true }; } finally { e.resending = false; }
  if (!sent || !sent.ok) return { ok: false, uncertain: !!(sent && sent.uncertain) };
  forget(id);
  return { ok: true };
}

/**
 * The write again, for resend(): the payload and headers as they were handed off, with a key of its own. The key is made
 * once and kept while the outcome is not known (no answer, an accepted answer that cannot be read, a server error): the
 * server finds that key again, applying or decided, and answers with that request instead of starting another. A definite
 * answer (held, applied, refused) ends it; the next resend from the card it made has a key of its own.
 */
function resendOf(path, { method, payload, label, headers }) {
  let held = null;
  return async () => {
    const key = held ??= newKey("w");
    let res;
    try { res = await api(path, { method, headers: { ...headers, "Idempotency-Key": key }, body: payload }); }
    catch { return { ok: false, uncertain: true }; }
    if (isUnreadableAccept(res) || res.status >= 500) return { ok: false, uncertain: true };
    held = null;
    if (!isPendingResponse(res)) return { ok: res.ok };      // applied outright (no confirmation needed any more), or refused
    track(res.body.pending_change, label, resendOf(path, { method, payload, label, headers }));
    return { ok: true };
  };
}

/** A decided request as the write's own answer. */
export function outcomeResponse(view) {
  if (view.state === "applied") return { ok: true, status: 200, body: (view.outcome && view.outcome.result) || {}, confirmed: view };
  const base = (view.outcome && (view.outcome.message || view.outcome.reason_code)) || view.state;
  // S-35: a failed apply says why (the store bounds and sanitizes the reason).
  const reason = view.outcome && view.outcome.detail ? `${base} (${view.outcome.detail})` : base;
  return { ok: false, status: 409, body: { error: reason, pending_state: view.state }, confirmed: view };
}

/** For tests: forget everything and stop following. */
export function resetConfirmations() {
  for (const e of tracked.values()) if (e.doneTimer) clearTimeout(e.doneTimer);
  tracked.clear(); finals.clear();
  if (timer) { clearTimeout(timer); timer = null; }
  appStore.set({ pendingChanges: [], hubJoinChanges: [] });
}
