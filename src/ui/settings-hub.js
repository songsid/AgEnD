// AgEnD Hub P1, slice 3 (docs/design/hub-ui-client.md): Settings → Access & security → "Connect to a Hub", on a member
// fleet (the page's mark; never drawn or loaded while hub_member is off). The address and one-time code, then each
// pairing state as it is — waiting (the pairing fingerprint to compare, both confirmations), connected (the approved
// Hub key's fingerprint), the key changed (both keys, labelled; only pair again or disconnect), on hold (why) — then
// this fleet's own agents with a Share switch each, against the revision shown (a stale tab gets a conflict, never a
// silent widening). Everything goes through hubClient(); until slice 1 that is a stub, and the card says so.
import { html, useEffect, useRef, useState } from "/assets/app-html.js";
import { Skeleton, ErrorState } from "/assets/ui-states.js";
import { Icon } from "/assets/ui-icons.js";
import { confirmDialog } from "/assets/ui-confirm.js";
import { compareGroups, hubClient, safeWebOrigin, ADDRESS_HINT, CODE_HINT } from "./hub-client.js";
import { hw, linkHubCss } from "./hub-strings.js";
import { guidanceFor } from "./hub-provider-guidance.js";
import { AGENT_CHOICE } from "./hub-agent-copy.js";
import { hr } from "./hub-share-refused.js";
import { PairingNotices } from "./hub-quick-pairing.js";
import * as noticeViews from "./hub-quick-pairing.js";
import { appStore, useStore } from "/assets/app-store.js";
import { confirmPlace, pendingView } from "./hub-confirm-place.js";
import { hq } from "./hub-quick-strings.js";
import { hp } from "./hub-pairing-progress-strings.js";
import { hpf, pairingCodeState, pairingFailure } from "./hub-pairing-form-strings.js";
import { HubUpdateConsent } from "./settings-hub-updates.js";
import { HubAccountRecognition } from "./settings-hub-recognition.js";
import { timeText } from "/assets/clock-text.js";
import { HubOwnerDetail, OwnerRowPending, OwnerRowSharing, ownerHeadingLine, ownerRowLine, readOwnerView } from "./settings-hub-owner.js";
import { ow } from "./settings-hub-owner-strings.js";
import { AgentTest, useTestResults } from "./hub-test-question.js";

const CONNECT_ERRORS = { address: "errAddress", code: "errCode", busy: "errBusy", unreachable: "errUnreachable", refused: "errRefused" };
const HOLDS = new Set(["unknown_outcome", "expired", "unsaved", "refused", "revoked", "disconnected", "rejected"]);
const PUBLISH_ERRORS = { conflict: "errConflict", unsaved: "errUnsaved", not_paired: "errNotPaired", not_enforceable: "agentNotShareable",
  unknown_view: "agentNotShareable", limit: "errLimit", unavailable: "notAvailable" };
// The switcher may have cached hub-strings before this action existed. Its original Allow word is still available.
const allowOnHubLabel = () => { const label = hw("allowOnHub"); return label === "hub.allowOnHub" ? `${hw("allow")}…` : label; };

// A queued local confirmation describes one operation, not every later pairing or link state.
function waitingForPairing(msg, p) {
  const pending = msg?.pending;
  if (!pending) return true;
  if (pending.action === "connect") return p?.state === "unpaired";
  if (pending.action === "confirm") return p?.state === "pending" && p.localConfirmed === false && p.fingerprint?.digest === pending.fingerprint;
  return pending.action === "disconnect" && (p?.state === "paired" || p?.state === "held" && p.hold !== "disconnected")
    && p.binding === pending.binding && (p.hub?.hubId || p.hubId) === pending.hubId;
}

/** A fingerprint: its first 128 bits in groups people compare, the whole digest on request. */
function Fingerprint({ label, fp }) {
  const [full, setFull] = useState(false);
  const digest = fp && fp.digest ? String(fp.digest).toLowerCase() : "";
  return html`<div class="hub-fp">
    <span class="hub-fp-label">${label}</span>
    <code class="hub-fp-groups">${compareGroups(digest)}</code>
    ${digest.length > 32 ? html`<button type="button" class="btn btn-sm btn-link" aria-expanded=${full ? "true" : "false"} onClick=${() => setFull(!full)}>${hw(full ? "hideFull" : "showFull")}</button>` : null}
    ${full ? html`<code class="hub-fp-full">${digest}</code>` : null}
  </div>`;
}

export const hubConnectEmbedV1 = true;
export function HubConnectCard({ embedded = false, onPairing, labels = {}, prefill = null, restarting = false, verifyFirst = false } = {}) {
  const client = hubClient();
  const [pairing, setPairing] = useState(null);
  const [readError, setReadError] = useState(false);
  const [form, setForm] = useState({ address: "", code: "" });
  // M-2921: a pairing code typed in the one Hub input arrives here (filled in, never submitted).
  useEffect(() => { if (prefill?.code) setForm(f => ({ address: prefill.address || f.address, code: prefill.code })); }, [prefill?.code, prefill?.address]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const live = useRef(true);
  const generation = useRef(0), activePending = useRef(null);
  const pendingMessage = (action, shown, result, token) => {
    const pending = { action, fingerprint: shown?.fingerprint?.digest, binding: shown?.binding, hubId: shown?.hub?.hubId || shown?.hubId };
    activePending.current = pending;
    setMsg({ error: false, text: hw("waitingConfirm"), pending });
    if (!result.settled?.then) return; // An older client still clears its hint when the projection advances.
    const current = () => live.current && generation.current === token && activePending.current === pending;
    const finish = async outcome => {
      if (!current()) return;
      let next;
      try { next = await client.pairing(); } catch { /* unknown result, never a retry/success claim */ }
      if (!current()) return;
      if (next) setPairing(next);
      activePending.current = null;
      // #3840: a confirmed connect that failed names the handler's own reason (a wrong code, an unreachable Hub, …).
      const specific = action === "connect" && outcome?.state === "failed" ? pairingFailure(outcome) : null;
      const text = !next || !["applied", "failed", "expired", "rejected", "stale"].includes(outcome?.state) ? hp("unknown")
        : outcome.state === "applied" || !waitingForPairing({ pending }, next) ? null
        : specific ? specific
        : action === "connect" && next.state === "unpaired" && ["failed", "expired"].includes(outcome.state) ? hp("connectFailed") : hp("notApplied");
      setMsg(old => old?.pending === pending ? text ? { error: true, text } : null : old);
    };
    void Promise.resolve(result.settled).then(finish, () => finish(null));
  };
  useEffect(() => {
    if (msg?.pending && !waitingForPairing(msg, pairing)) {
      if (activePending.current === msg.pending) activePending.current = null;
      setMsg(null);
    }
  }, [msg, pairing]);
  const readPairing = () => {
    setReadError(false);
    return client.pairing().then((p) => { if (live.current) setPairing(p); }, () => { if (live.current) setReadError(true); });
  };
  useEffect(() => {
    linkHubCss();
    live.current = true;
    const releaseNotices = noticeViews.pairingNoticesV3 === true && typeof client.usePairingNoticeVersion === "function"
      ? client.usePairingNoticeVersion(3) : () => {};
    readPairing();
    const off = client.subscribe((p) => { if (live.current) setPairing(p); });
    return () => { live.current = false; generation.current++; activePending.current = null; off(); if (typeof releaseNotices === "function") releaseNotices(); };
  }, []);
  const act = async (fn) => {
    if (busy) return;
    const token = ++generation.current; activePending.current = null;
    setBusy(true); setMsg(null);
    try { await fn(token); } catch { if (live.current && token === generation.current) setMsg({ error: true, text: hw("errFailed") }); }
    finally { if (live.current) setBusy(false); }
  };
  const connect = () => act(async token => {
    const r = await client.connect({ address: form.address.trim(), code: form.code.trim() });
    if (!live.current) return;
    if (r.ok) { setPairing(r.pairing); setForm({ address: "", code: "" }); if (r.pendingConfirmation) pendingMessage("connect", null, r, token); }
    else setMsg({ error: true, text: hw(CONNECT_ERRORS[r.error] || "errFailed") });
  });
  // S-1496: the connection card's own button (Revoke) asks in its own words; Reconnect and the older card keep "Disconnect".
  const disconnect = (name, own = null) => act(async token => {
    const shown = pairing;                                  // #3115 r2: the pairing on screen now, before the dialog
    if (!(await confirmDialog({ message: own?.disconnectAsk?.(name) || hw("disconnectAsk", name), confirmLabel: own?.disconnectAsk && own.disconnect || hw("disconnect"), danger: true }))) return;
    const r = await client.disconnect(shown);
    if (!live.current) return;
    if (!r.ok) { setMsg({ error: true, text: hw("errUnsaved") }); return; }
    setPairing(await client.pairing());
    if (r.pendingConfirmation) { pendingMessage("disconnect", shown, r, token); return; }
    if (r.remote === "pending") setMsg({ error: false, text: hw("disconnectPending") });
  });
  const cancel = () => act(async () => { const p = await client.cancel(); if (live.current) setPairing(p); });

  useEffect(() => { if (pairing) onPairing?.(pairing); }, [pairing]);
  const p = pairing;
  let body = null;
  if (!p) body = readError ? html`<${ErrorState} message=${hw("errFailed")} onRetry=${readPairing} />` : html`<${Skeleton} variant="form" lines=${4} />`;
  else if (p.state === "unpaired" && verifyFirst) body = null;   // #6243: the card above says who may connect, and how
  else if (p.state === "unpaired") {
    // #3840: the code's real shape (the server's 12 hex) before any confirmation; a join code is pointed up to the one box.
    const codeState = pairingCodeState(form.code), addressOk = ADDRESS_HINT.test(form.address.trim()), codeOk = codeState === "ok" && CODE_HINT.test(form.code.trim());
    body = html`<form class="form hub-connect" onSubmit=${(e) => { e.preventDefault(); if (addressOk && codeOk) connect(); }}>
      <label class="field"><span>${hw("address")}</span><input id="hubAddress" type="url" inputmode="url" autocomplete="off" spellcheck=${false}
        placeholder=${hw("addressPh")} value=${form.address} onInput=${(e) => { const v = e.target.value; setForm((f) => ({ ...f, address: v })); }} /><small class="note">${hpf("addressHint")}</small></label>
      <label class="field"><span>${hw("code")}</span><input id="hubCode" autocomplete="one-time-code" spellcheck=${false} autocapitalize="characters"
        value=${form.code} onInput=${(e) => { const v = e.target.value; setForm((f) => ({ ...f, code: v })); }} />
        ${codeState === "join" || codeState === "shape" ? html`<small class="note hub-code-shape" role="status">${hpf(codeState === "join" ? "joinCode" : "codeShape")}</small>` : null}</label>
      <div class="field-row"><button type="submit" class="btn btn-primary" disabled=${busy || !addressOk || !codeOk}>${embedded ? labels.pair : hw("connect")}</button></div>
    </form>`;
  } else if (p.state === "pending") {
    const step = (ok, key) => html`<li class=${ok ? "is-done" : ""}><${Icon} name=${ok ? "check" : "clock"} size=${14} /><span>${hw(key)}</span><small>${hw(ok ? "done" : "waiting")}</small></li>`;
    body = html`<div class="hub-state hub-pending" role="status">
      <h4>${hw("pendingTitle")}</h4>
      <p class="hub-origin"><code>${p.memberOrigin}</code></p>
      <${Fingerprint} label=${hw("pairingFp")} fp=${p.fingerprint} />
      <p class="note">${hw("pendingCompare")}</p>
      ${p.localConfirmed === false && client.confirmFingerprint && !verifyFirst ? html`<div class="field-row"><button type="button" class="btn btn-primary hub-local-confirm" disabled=${busy}
          onClick=${() => act(async token => { const r = await client.confirmFingerprint(p.fingerprint.digest); if (!live.current) return;
            if (r.ok) { setPairing(r.pairing); if (r.pendingConfirmation) pendingMessage("confirm", p, r, token); }
            else setMsg({ error: true, text: hw(r.error === "expired" ? "hold_expired" : r.error === "conflict" ? "errConflict" : "errUnsaved") }); })}>${hw("localMatch")}</button></div>`
        : p.localConfirmed === true ? html`<p class="note hub-local-confirmed">${hw("localConfirmed")}</p>` : null}
      ${p.ownerConfirmed === null && p.adminApproved === null
        // S3c: the member cannot see the Hub's progress — the two steps as instructions, no marks.
        ? html`<p class="hub-steps-lead">${hq("remoteSteps")}</p>
          <ul class="hub-steps hub-steps-unknown"><li><span>${hq("ownerStep")}</span></li><li><span>${hq("policyStep")}</span></li></ul>
          <p class="note">${hw("hubProgressHidden")}</p>`
        : html`<p class="hub-steps-lead">${hw("pendingSteps")}</p>
          <ul class="hub-steps">${step(p.ownerConfirmed, "ownerStep")}${step(p.adminApproved, "adminStep")}</ul>`}
      ${Number.isFinite(p.expiresAt) ? html`<p class="note">${hw("expires", timeText(p.expiresAt))}</p>` : null}
      <div class="field-row"><button type="button" class="btn" disabled=${busy} onClick=${cancel}>${hw("cancel")}</button></div>
    </div>`;
  } else if (p.state === "paired") {
    const origin = safeWebOrigin(p), name = p.hub.name || p.hub.memberOrigin;
    body = embedded ? html`<details class="s-ui-disclosure hub-connection-settings"><summary>${labels.settings}</summary><div class="s-disclosure-body form">
      <${Fingerprint} label=${hw("hubKeyFp")} fp=${p.hub.fingerprint} />
      <div class="field-row"><button type="button" class="btn btn-danger" disabled=${busy} onClick=${() => disconnect(name, labels)}>${labels.disconnect || hw("disconnect")}</button></div>
      ${labels.disconnectLine ? html`<p class="note hub-end-line" data-line="revokeLine">${labels.disconnectLine}</p>` : null}
    </div></details>` : html`<div class="hub-state hub-paired">
      <h4>${hw("pairedTitle", name)} <span class=${`hub-link ${p.link === "online" ? "is-online" : "is-offline"}`}>${hw(p.link === "online" ? "online" : "offline")}</span></h4>
      <p class="hub-origin"><code>${p.hub.memberOrigin}</code></p>
      <${Fingerprint} label=${hw("hubKeyFp")} fp=${p.hub.fingerprint} />
      <div class="field-row">
        ${origin ? html`<a class="btn" href=${origin} target="_blank" rel="noopener noreferrer">${hw("openHub")}<${Icon} name="external" size=${14} /></a>` : null}
        <button type="button" class="btn btn-danger" disabled=${busy} onClick=${() => disconnect(name)}>${hw("disconnect")}</button>
      </div>
    </div>`;
    // An older Hub may close without an authentication status. Recovery is offered conditionally, never inferred.
    // M-3887 S3: not while the Hub has said it restarts for an update — a planned restart needs no Reconnect.
    if (p.link === "offline" && !restarting) body = html`${body}<div class="hub-reconnect-help" role="note">
      <p class="note">${hw("offlineRecovery") === "hub.offlineRecovery" ? hw("offline") : hw("offlineRecovery")}</p>
      <button type="button" class="btn hub-repair" disabled=${busy} onClick=${() => disconnect(name)}>${hw("repair")}</button>
    </div>`;
  } else if (p.state === "key_changed") {
    const name = p.hub.name || p.hub.memberOrigin;
    body = html`<div class="hub-state hub-key-changed" role="alert">
      <h4><${Icon} name="alert" size=${16} /> ${hw("keyTitle")}</h4>
      <p>${hw("keyLead")}</p>
      <${Fingerprint} label=${hw("keyApproved")} fp=${p.hub.fingerprint} />
      <${Fingerprint} label=${hw("keyOffered")} fp=${p.offered} />
      <div class="field-row">
        <button type="button" class="btn" disabled=${busy} onClick=${() => act(async () => { const shown = pairing; await client.disconnect(shown); if (live.current) setPairing(await client.pairing()); })}>${hw("repair")}</button>
        <button type="button" class="btn btn-danger" disabled=${busy} onClick=${() => disconnect(name)}>${hw("disconnect")}</button>
      </div>
    </div>`;
  } else if (p.state === "held" && p.hold === "unavailable") {
    // An older host (404): one line, no form and no fake hold.
    body = html`<p class="note hub-unavailable">${hw("notAvailable")}</p>`;
  } else if (p.state === "held") {
    body = html`<div class="hub-state hub-held" role="alert">
      <h4><${Icon} name="pause" size=${16} /> ${hw("heldTitle")}</h4>
      <p>${p.hold === "rejected" && hw("hold_rejected") === "hub.hold_rejected" ? hw("hold_refused") : hw(HOLDS.has(p.hold) ? `hold_${p.hold}` : "hold_other")}</p>
      ${p.memberOrigin ? html`<p class="hub-origin"><code>${p.memberOrigin}</code></p>` : null}
      <div class="field-row">${p.binding && ["rejected", "revoked"].includes(p.hold)
        ? html`<button type="button" class="btn hub-repair" disabled=${busy} onClick=${() => disconnect(p.memberOrigin)}>${hw("repair")}</button>`
        : html`<button type="button" class="btn" disabled=${busy} onClick=${cancel}>${hw(p.hold === "disconnected" ? "startOver" : "holdClear")}</button>`}</div>
    </div>`;
  }
  const Frame = embedded ? "div" : "section";
  return html`<${Frame} class=${embedded ? "form s-hub-connect" : "card s-hub-connect"} id="hub-connect">
    ${!embedded ? html`<h3>${hw("title")}</h3><p class="note">${hw("lead")}</p>` : null}
    ${client.stub ? html`<p class="note hub-preview" role="note">${hw("preview")}</p>` : null}
    ${body}
    ${p?.state === "paired" && client.pairingNotices?.().length ? html`<${PairingNotices} key=${p.binding} memberNotices=${client.pairingNotices()} memberOrigin=${safeWebOrigin(p)}
      reviewMember=${client.noticeReviewAvailable?.() ? id => client.reviewPairingNotice(id, p) : null} />` : null}
    ${msg && waitingForPairing(msg, p) ? html`<p class=${msg.error ? "err" : "note"} role=${msg.error ? "alert" : "status"}>${msg.text}</p>` : null}
    ${p && p.state === "paired" ? html`<${HubExposures} key=${`${p.binding}|${p.hub.hubId}|${p.hub.fingerprint?.digest}|${safeWebOrigin(p)}`} client=${client} pairing=${p} />` : null}
    ${/* M-3145 (versions spec §4.1): under Shared agents, the owner's switch for updates started by this Hub's administrator. */ ""}
    ${p && p.state === "paired" ? html`<${HubUpdateConsent} client=${client} hubName=${p.hub.name || p.hub.memberOrigin || ""} />` : null}
    ${/* M-5947: whether agents are told that a question comes from the account that connected this Fleet. */ ""}
    ${p && p.state === "paired" && !client.stub ? html`<${HubAccountRecognition} pairingKey=${`${p.binding}|${p.link}`} />` : null}
  </${Frame}>`;
}

/**
 * This fleet's own agents, each private unless shared — against the revision the page shows. P1 shares the agent
 * itself (docs/design/hub-representative-agent.md): switching on sends AGENT_CHOICE for the owner's confirmation; a row
 * shared under the older restricted mode says so and offers "Share again" (a new, confirmed revision).
 */
function HubExposures({ client, pairing }) {
  const store = useStore(appStore);
  const [rows, setRows] = useState(null);
  const [contactChoices, setContactChoices] = useState({});
  const [readError, setReadError] = useState(false);
  const [busy, setBusy] = useState(null);
  const [msg, setMsg] = useState(null);
  const live = useRef(true), seq = useRef(0), polling = useRef(false), busyRef = useRef(null);
  // M-4183 S-323: the owner's view over owner-manage-v1 (heading line, each shared row's summary), read on mount and when
  // the link comes back online, never on every pairing tick (each read is a Hub round trip). One row open at a time.
  const [ownerView, setOwnerView] = useState(null);
  const [open, setOpen] = useState(null);
  const ownerSeq = useRef(0);
  const loadOwner = () => {
    const n = ++ownerSeq.current;
    return readOwnerView(client).then(v => { if (live.current && n === ownerSeq.current) setOwnerView(v); },
      () => { if (live.current && n === ownerSeq.current) setOwnerView({ state: "error", error: "unavailable" }); });
  };
  // Offline retires the read in flight (Prism #4871 r1: a late answer put Details back); coming back starts one new read.
  useEffect(() => {
    if (pairing?.link !== "offline") { loadOwner(); return; }
    ownerSeq.current++;
    setOwnerView(v => v && v.state !== "absent" ? { state: "error", error: "unavailable" } : v);
  }, [pairing?.link]);
  const owned = ownerView && ownerView.state !== "absent";
  // Only the newest read lands (a slower older answer never overwrites a newer one). A background read (below) keeps the
  // rows it has on a failure instead of turning the list into an error.
  const load = (background = false) => {
    const n = ++seq.current; if (!background) setReadError(false);
    return client.exposures().then((r) => { if (live.current && n === seq.current) { setRows(r); setReadError(false);
      setContactChoices(current => Object.fromEntries(Object.entries(current).filter(([agent]) => !r.some(row => row.agent === agent && row.state === "published")))); } },
      () => { if (live.current && n === seq.current && !background) setReadError(true); });
  };
  useEffect(() => { live.current = true; load(); return () => { live.current = false; }; }, []);
  // M-4208: the agent page's Hub card links here at its row (#hub-agent-<name>). Once the rows are drawn, that row is
  // brought into view and, when it is shared, its Details open (they show once the owner view is read).
  const arrived = useRef(false);
  useEffect(() => {
    if (arrived.current || !rows) return;
    arrived.current = true;
    let agent = "";
    try { agent = typeof location !== "undefined" && location.hash.startsWith("#hub-agent-") ? decodeURIComponent(location.hash.slice(11)) : ""; } catch { agent = ""; }
    const row = agent ? rows.find(r => r && r.agent === agent) : null;
    if (!row) return;
    if (row.state === "published") setOpen(row.agent);
    setTimeout(() => { if (live.current) document.getElementById(`hub-agent-${row.agent}`)?.scrollIntoView?.({ block: "start" }); }, 0);
  }, [rows]);
  // The owner view follows the shared rows: a newly shared agent or a new revision reads it again (Prism #4871 r1); a poll
  // that changes nothing reads nothing, and the first rows don't (the mount read covers them).
  const sharedKey = rows ? rows.filter(r => r.state === "published" && !r.pending).map(r => `${r.exposureId}:${r.revision}`).sort().join(",") : null;
  const lastSharedKey = useRef(null);
  useEffect(() => {
    const before = lastSharedKey.current; lastSharedKey.current = sharedKey;
    if (before === null || pairing?.link === "offline") return;   // the effect runs only when the key changed
    if (ownerView && ownerView.state === "absent") return;
    loadOwner();
  }, [sharedKey]);
  // M-3007 (Prism #3763 r1): a share the Hub refuses (or later accepts) changes the rows with no action on this page, so
  // they are read again on the card's own visible pairing poll: each poll hands this list a new `pairing` (no second
  // subscription). One read per tick at most, none while one is in flight or a switch is being saved. This component is
  // keyed by the binding, so a different connection never sees them, and an unmounted one reads nothing.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (!live.current || polling.current || busyRef.current) return;
    polling.current = true; load(true).finally(() => { polling.current = false; });
  }, [pairing]);
  const toggle = async (row, on, contactLimit = contactChoices[row.agent] ?? (row.contactLimit !== false)) => {
    if (busy) return;
    setBusy(row.agent); busyRef.current = row.agent; setMsg(null);
    try {
      const r = await client.setExposed(row.agent, on, row.revision, on ? { ...AGENT_CHOICE, contactLimit } : null);
      if (!live.current) return;
      if (!r.ok) { setMsg({ error: true, text: hw(PUBLISH_ERRORS[r.error] || "errUnsaved") }); if (r.error === "conflict") await load(); return; }
      if (!on && r.remote === "pending") setMsg({ error: false, text: hw("withdrawPending") });
      if (r.pending) {
        const pending = { agent: row.agent, revision: row.revision, on, id: r.pending.id || null };
        setMsg({ error: false, text: hw("pendingSent"), pending });
        const settled = () => { if (live.current) { setMsg(current => current?.pending === pending ? null : current); load(); } };
        if (r.settled?.then) r.settled.then(settled, settled);
      }
      await load();
    } catch { if (live.current) setMsg({ error: true, text: hw("errUnsaved") }); }
    finally { busyRef.current = null; if (live.current) setBusy(null); }
  };
  // An older client's settled promise may be absent: the matching saved projection also retires the old hint.
  useEffect(() => {
    if (!msg?.pending) return;
    const row = rows?.find(row => row.agent === msg.pending.agent);
    if (row && !row.pending && row.revision > msg.pending.revision && (row.state === "published") === msg.pending.on)
      setMsg(current => current === msg ? null : current);
  }, [rows, msg]);
  // S-324 (Prism #4894 r4): whether THIS row renders the owner's Details (the owner view and the share list load apart and
  // can disagree, first load included): only such a row has the local add path, so only it drops the Hub page link.
  const ownerDetail = (row) => ownerView?.state === "ready" && row.state === "published" && !row.pending
    && !!(ownerRowLine(ownerView.summaries.get(row.exposureId)) || (ownerView.more && !ownerView.summaries.has(row.exposureId)));
  const addsHere = (row) => ownerDetail(row) && typeof client.ownerApply === "function" && typeof client.ownerSearch === "function";
  // M-5527: no Hub question reaches this agent (ACP, Windows Runtime): its row offers nothing that speaks of people asking it.
  const cannotAnswer = (row) => row.reason === "cannot_answer_acp" || row.reason === "cannot_answer_windows";
  // M-4208 (design §3, "Freeze and Withdraw"): a share stopped on the Hub (the owner summary says frozen) shows the Share
  // switch off with "Sharing stopped on the Hub" under it; there is no second button and no Hub-page link. Turning the
  // switch on is the ordinary confirmed publish at the row's revision, a new revision that lifts the stop on the Hub
  // (catalog.ts); a frozen revision's grants never carry (lapse-carry.ts), so the owner chooses who may ask again. Its
  // Details stay read-only (S-325), and its "ask only when needed" choice waits for that publish like an unshared row's.
  // #5946: a row the Hub doesn't list yet was shared a moment ago: its first test is about to start.
  const testOf = (row) => ownerDetail(row) ? ownerView.summaries.get(row.exposureId)?.test : null;
  useTestResults(ownerView?.state === "ready" ? (rows || []).filter(row => row.state === "published" && !row.pending)
    .map(row => ownerView.summaries.has(row.exposureId) ? ownerView.summaries.get(row.exposureId).test : { state: "none" }) : [], loadOwner);
  const stoppedOnHub = (row) => row.state === "published" && ownerView?.state === "ready" && ownerView.summaries.get(row.exposureId)?.state === "frozen";
  return html`<div class="hub-exposures">
    <h4>${hw("sharedTitle")}</h4>
    <p class="note">${hw("agentLead")}</p>
    <p class="note">${hw("classicRoomLead")}</p>
    ${owned && ownerHeadingLine(ownerView) ? html`<p class=${`note shared-agent-heading${ownerView.state === "error" ? " shared-agent-unreachable" : ""}`} role=${ownerView.state === "error" ? "status" : null}>${ownerHeadingLine(ownerView)}</p>` : null}
    ${/* S-325: what Pause keeps, once under the heading (design §6), where the rows offer it. */ ""}
    ${ownerView?.state === "ready" && typeof client.ownerPause === "function" ? html`<p class="note shared-agent-pause-note">${ow("pauseNote")}</p>` : null}
    ${readError ? html`<${ErrorState} message=${hw("errFailed")} onRetry=${load} />` : !rows ? html`<${Skeleton} variant="rows" lines=${3} />` : null}
    ${["contactLimitNotice", "sharingPolicyNotice"].map(notice => rows?.some(row => row[notice]) ? html`<div key=${notice} class="note hub-contact-notice" role="status">
      <p>${hw(notice)}</p>
      <button type="button" class="btn btn-sm" disabled=${busy !== null} onClick=${async () => {
        setBusy("notice");
        try { if (!(await (notice === "sharingPolicyNotice" ? client.acknowledgeSharingPolicyNotice() : client.acknowledgeContactLimitNotice()))) throw Error(); await load(); }
        catch { if (live.current) setMsg({ error: true, text: hw("errUnsaved") }); }
        finally { if (live.current) setBusy(null); }
      }}>${hw("contactNoticeDone")}</button>
    </div>` : null)}
    ${rows && !rows.length ? html`<p class="note">${hw("noAgents")}</p>` : null}
    ${rows && rows.length ? html`<ul class="hub-exposure-list">${rows.map((row) => (stopped => html`<li key=${row.agent} id=${`hub-agent-${row.agent}`} class=${`hub-exposure${row.state === "published" && !stopped && !cannotAnswer(row) ? " is-shared" : ""}`}>
      <label class="hub-exposure-main">
        <input class="s-ui-toggle" type="checkbox" role="switch" checked=${row.state === "published" && row.reason !== "hub_refused" && !stopped} aria-label=${hw("share", row.display)}
          disabled=${busy !== null || !!row.pending || row.reason === "hub_refused" || (row.state !== "published" && !row.enforceable)}
          onChange=${(e) => toggle(row, e.target.checked)} />
        <span class="hub-exposure-name">${row.display}${row.kind==="classic-room"?html` <span class="tag">${hw("classicRoomTag")}</span>`:null}${row.display !== row.agent ? html` <small><code>${row.agent}</code></small>` : null}</span>
      </label>
      ${cannotAnswer(row) ? null : html`<label class="check hub-contact-limit">
        <input type="checkbox" checked=${contactChoices[row.agent] ?? (row.contactLimit !== false)}
          disabled=${busy !== null || !!row.pending || row.reason === "hub_refused"}
          onChange=${e => {
            const on = e.target.checked;
            if (row.state === "published" && !stopped) toggle(row, true, on);
            else setContactChoices(current => ({ ...current, [row.agent]: on }));
          }} />
        <span>${hw("contactLimit")}</span>
      </label>
      <small class="note hub-contact-hint">${hw("contactLimitHint")}</small>`}
      ${row.pending ? html`<small class="hub-exposure-why hub-exposure-pending">${hw("waitingConfirm")}</small>`
        : row.state === "frozen" || stopped ? html`<small class="hub-exposure-why hub-exposure-stopped">${hw("frozen")}<span class="note"> ${ow("stoppedNote")}</span></small>`
        : cannotAnswer(row) ? html`<small class=${`hub-exposure-why hub-exposure-cannot${row.state === "published" ? " is-warn" : ""}`}>${hw((row.state === "published" ? "sharedCannot" : "cannotShare") + (row.reason === "cannot_answer_acp" ? "Acp" : "Windows"))}</small>`
        : !row.enforceable && row.state !== "published" ? html`<small class="hub-exposure-why">${hw(row.reason === "delivery_unavailable" ? "agentDeliveryUnavailable" : "agentNotShareable")}</small>`
        : row.reason === "hub_refused" ? html`<small class="hub-exposure-why hub-exposure-refused">${hr("note")}
            <button type="button" class="btn btn-sm" disabled=${busy !== null} onClick=${() => toggle(row, false)}>${hr("withdraw")}</button></small>`
        : row.reason === "republish_required" || row.reason === "share_lapsed" ? html`<small class="hub-exposure-why hub-exposure-republish">${hw(row.reason === "share_lapsed" ? "shareLapsed" : "republishRequired")}
            <button type="button" class="btn btn-sm" disabled=${busy !== null} onClick=${() => toggle(row, true)}>${hw("shareAgain")}</button></small>`
        : row.policy && row.policy.dataView === AGENT_CHOICE.dataViewId ? html`<small class="hub-exposure-why">${hw("agentShared")}</small>`
        : row.policy ? html`<small class="hub-exposure-why">${hw("policy", row.policy.dataView, row.policy.tools.join(", ") || "—")}</small>` : null}
      ${!row.enforceable && row.state !== "frozen" && guidanceFor(row.reason)
        ? html`<small class="hub-exposure-why hub-provider-guidance">${hw(guidanceFor(row.reason))}</small>` : null}
      ${ownerDetail(row) ? html`<div class="shared-agent-row">
        ${!stopped && ownerRowLine(ownerView.summaries.get(row.exposureId)) ? html`<small class="shared-agent-summary">${ownerRowLine(ownerView.summaries.get(row.exposureId))}</small>` : null}
        <span class="shared-agent-row-end">${open !== row.agent ? html`<${OwnerRowPending} client=${client} exposureId=${row.exposureId} />` : null}
        <${OwnerRowSharing} client=${client} exposureId=${row.exposureId} summary=${ownerView.summaries.get(row.exposureId)} open=${open === row.agent}
          onOpen=${() => setOpen(row.agent)} onChanged=${loadOwner} />
        <button type="button" class="btn btn-sm shared-agent-toggle" aria-expanded=${open === row.agent ? "true" : "false"} aria-controls=${`hub-owner-${row.agent}`}
          aria-label=${ow(open === row.agent ? "hideDetailsFor" : "detailsFor", row.display)} onClick=${() => setOpen(current => current === row.agent ? null : row.agent)}>${ow(open === row.agent ? "hideDetails" : "details")}</button></span>
      </div>
      ${testOf(row) ? html`<${AgentTest} test=${testOf(row)} name=${row.display} start=${typeof client.ownerTest === "function" ? () => client.ownerTest(row.exposureId) : undefined} changed=${loadOwner} />` : null}
      ${open === row.agent ? html`<div id=${`hub-owner-${row.agent}`}><${HubOwnerDetail} key=${`${row.exposureId}:${row.revision}`} client=${client} exposureId=${row.exposureId} canAdd=${!cannotAnswer(row)}
        canGrantGroups=${ownerView.canGrantGroups === true} groupRealm=${ownerView.groupRealm ?? null} onChanged=${loadOwner} /></div>` : null}` : null}
      ${/* One way to allow someone per row (Lumen #4894): the Hub page link only where this page can't add people itself. */ ""}
      ${row.state === "published" && row.reason !== "hub_refused" && !row.pending && /^[a-f0-9-]{36}$/.test(row.exposureId || "") && safeWebOrigin(pairing)
        && !addsHere(row) && !stopped && !cannotAnswer(row)
        ? html`<div class="field-row"><a class="btn btn-sm" href=${`${safeWebOrigin(pairing)}/ui/hub/exposures?agent=${encodeURIComponent(row.exposureId)}&grant=1`} target="_blank" rel="noopener noreferrer">${allowOnHubLabel()}</a></div>` : null}
    </li>`)(stoppedOnHub(row)))}</ul>` : null}
    ${msg ? html`<p class=${msg.error ? "err" : "note"} role=${msg.error ? "alert" : "status"}>${msg.pending ? confirmPlace("share", pendingView(store, msg.pending.id)) : msg.text}</p>` : null}
  </div>`;
}
