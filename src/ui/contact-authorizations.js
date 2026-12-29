// M-3339 (A2): Fleet → Authorizations — requests from ClassicBot rooms to other agents, held for an approver (the contact
// authorization contract: src/contact-auth-types.ts; docs/design/classic-contact-authorizations.md). The server scopes
// the list (approvers and the source room's admins only; at most 50 a page, then a cursor) and decides who may decide.
// - Show: waiting (default) or all; one agent; one person (an exact identity, picked from a request — never a name search).
// - A request: who asked (the origin, through which agents), from which room to which agent, the verb and its message,
//   when it expires; Approve once / Decline when the reader may decide, with "also allow this contact" as a separate,
//   explicit choice. Approving forwards this one request once; "Forwarded" means delivered, not that the work is done.
// - ?ticket=<id> opens that request at the top (from a chat badge, Needs you or a Permissions history row).
// It reads again on the stream's contact-auth frame and when the page is shown again (no timer).
import { html, useEffect, useState } from "/assets/app-html.js";
import { register, lang, t } from "/assets/app-i18n.js";
import { appStore, useStore } from "/assets/app-store.js";
import { toast } from "/assets/ui-toast.js";
import { Skeleton, ErrorState, Empty } from "/assets/ui-states.js";
import { detailsPath } from "/assets/app-route.js";
import { labelOf } from "/assets/instance-nav.js";
import { ContactGrantEditor } from "./contact-grant-editor.js";
import { InfoTip } from "/assets/info-tip.js";
import { AuthorizeChip } from "/assets/web-authorize.js";
import { ca } from "./contact-auth-strings.js";
import { decideTicket, getTicket, listTickets, personKey, shortTicketId } from "./contact-auth-client.js";
import { dateTimeText } from "/assets/clock-text.js";
// M-3736 J (S-228): once the same-card host is installed, the page is its one card (request-contact-page.js).
import { sameCardState, sameCardUnknownCode } from "./request-contact-client.js";
import { RequestContactAuthorizations, SameCardUnknown } from "./request-contact-page.js";

// The Fleet tab's own label (panel-fleet.js reads fleet.<tab>).
register("fleet", { en: { authorizations: "Authorizations" }, "zh-TW": { authorizations: "授權" } });
// M-3770 2.5: a decision the update trial could not record. Kept here, beside its only reader (a cached strings file can't miss it).
register("contactAuthUpdate", { en: { updating: "AgEnD is updating. Press it again shortly to record your choice." }, "zh-TW": { updating: "AgEnD 正在更新，請稍後再按一次，才會記錄這次的選擇。" } });

const when = (iso) => { const d = new Date(iso); return Number.isFinite(d.getTime()) ? dateTimeText(d, { dateStyle: "medium", timeStyle: "short" }, []) : ""; };
/** The server's reason codes (ContactTicket.reason, ContactPermissions.originRestriction.reason). */
export const REASONS = new Set(["earlier-non-admin", "unknown-origin"]);
const TONE = { pending: "warn", approved: "ok", delivered: "ok", declined: "bad", expired: "muted", unknown: "bad" };
const stateOf = (s) => (Object.prototype.hasOwnProperty.call(TONE, s) ? s : "unknown");
const label = (p) => (p && (p.label || p.userId)) || "";
/** How long an application waits for a decision, from its server timestamps. */
const waitMinutes = (tk) => { const ms = Date.parse(tk.expiresAt) - Date.parse(tk.createdAt); return Number.isFinite(ms) && ms > 0 ? Math.round(ms / 60_000) : 0; };

/** One request: what it is, who asked, and — for its approver, while it waits — the decision. */
export function TicketCard({ ticket, onChange, onPerson, focus = false }) {
  const [busy, setBusy] = useState(false);
  const [grantOpen, setGrantOpen] = useState(false);
  const { instances } = useStore(appStore);
  const agentLabel = (name) => labelOf((instances || []).find((i) => i.name === name) || { name });
  const personLabel = label;
  const tk = ticket, st = stateOf(tk.state);
  const decide = async (decision, grant, audience) => {
    if (busy) return false;
    setBusy(true);
    const r = await decideTicket(tk.id, { revision: tk.revision, decision, ...(grant ? { grant } : {}), ...(audience ? { roomGrant: { audience, ruleRevision: tk.room.ruleRevision } } : {}) });
    setBusy(false);
    if (r.ok) { if (grant || audience) toast(ca("grantSaved"), true); onChange?.(r.data); return true; }
    if (r.code === "already-decided" || r.code === "expired" || r.code === "conflict") {
      toast(ca("alreadyDecided"), false);
      const again = await getTicket(tk.id);
      if (again.ok) onChange?.(again.data);
      return false;
    }
    toast(r.code === "updating" ? t("contactAuthUpdate.updating") : ca(r.code === "verification-required" ? "verifyFirst" : r.code === "forbidden" ? "forbidden" : r.code === "unavailable" ? "unavailable" : "decideFailed"), false);
  };
  const people = tk.room?.participants?.map(x => x.person) || tk.origin?.people || [];
  const grantable = ["human", "mixed"].includes(tk.origin?.kind) && people.length > 0 && people.length <= 16;
  // M-3385: when it was decided; or, while it waits, how long it waits and that nothing is forwarded after that.
  const endsText = tk.decidedAt ? ca("decided", when(tk.decidedAt), personLabel(tk.decidedBy))
    : tk.room && st === "pending" ? ca("roomPending", when(tk.expiresAt))
    : st === "pending" && waitMinutes(tk) ? ca("expiresPending", when(tk.expiresAt), waitMinutes(tk)) : ca("expires", when(tk.expiresAt));
  const originText = tk.room ? (people.length ? "" : ca("unproven")) : tk.origin?.kind === "unknown" ? ca("origin_unknown") : tk.origin?.kind === "mixed" ? ca("origin_mixed") : "";
  return html`<article class=${`card contact-ticket${st === "pending" || focus ? " lbar" : ""}${focus ? " focus" : ""}`} data-ticket=${tk.id} data-state=${st}>
    <div class="contact-ticket-head"><strong>${ca("ticketTitle")}</strong><code class="contact-ticket-id" title=${tk.id}>#${shortTicketId(tk.id)}</code>
      <span class="tag contact-ticket-verb">${ca(`verb_${tk.verb}`)}</span><span class=${`tag contact-ticket-state${TONE[st] === "warn" ? " warn" : TONE[st] === "ok" ? " s-state ok" : TONE[st] === "bad" ? " s-state bad" : ""}`}>${ca(`state_${st}`)}</span></div>
    <div class="contact-ticket-meta">
      <div class="contact-ticket-route"><span>${ca("from", "")}</span><span class="contact-agent-chip" title=${tk.source}>${agentLabel(tk.room?.policyRoom?.source ?? tk.source)}</span>
        <span>→ ${ca("to", "")}</span><span class="contact-agent-chip" title=${tk.target}>${agentLabel(tk.target)}</span></div>
      <div class="contact-ticket-origin">${people.map((p, i) => html`<button type="button" class="link-btn" title=${ca("filterPerson", personLabel(p))}
          onClick=${() => onPerson?.(p)}>${personLabel(p)}${tk.room ? " (" + p.platform + " · " + p.userId + ")" : ""}${tk.room?.participants?.[i]?.receivedAt ? " · " + ca("received", new Date(tk.room.participants[i].receivedAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZoneName: "short" })) : ""}</button>`)}${originText ? html`<span class="tag warn">${originText}</span>` : null}
        ${!tk.room && tk.origin?.chain?.length ? html`<span class="contact-hop-chain"><span>${ca("via", "")}</span>${tk.origin.chain.map((name, i) => html`${i ? html`<span aria-hidden="true">→</span>` : null}<span class="contact-hop" title=${name}>${agentLabel(name)}</span>`)}</span>` : null}</div>
    </div>
    ${tk.message ? html`<div class="contact-ticket-message-box"><p class="contact-ticket-label">${ca("messageLabel")}</p><pre class="contact-ticket-message">${tk.message}</pre></div>` : null}
    <div class="contact-ticket-foot">
      <div class="contact-ticket-times"><span class="contact-time-item" title=${ca("created", when(tk.createdAt))}>${ca("created", when(tk.createdAt))}</span>
        <span class=${`contact-time-item${!tk.decidedAt && st === "pending" && waitMinutes(tk) ? " contact-time-wait" : ""}`} title=${endsText}>${endsText}</span></div>
      ${st === "delivered" ? html`<p class="note">${ca("deliveryNote")}</p>` : null}
      ${REASONS.has(tk.reason) ? html`<p class="note contact-reason" data-reason=${tk.reason}>${ca(`request_reason_${tk.reason}`, agentLabel(tk.source))}${st === "pending" ? html`${lang() === "zh-TW" ? "" : " "}${ca("requestRecoveryNote", agentLabel(tk.source))}` : null}</p>` : null}
    </div>
    ${tk.grantIds?.length ? html`<p><a class="st-link" href=${`${detailsPath(tk.target)}?cat=permissions`}>${ca("grantView")}</a></p>` : null}
    ${tk.canDecide && st === "pending" ? html`<div class="contact-decide">
      ${/* M-3385 (the user, 11-20: easy to read but too long): one short visible line; what an approval means onward is in its ⓘ. */ ""}
      <p class="note contact-decided-note">${ca("decidedNote")} <${InfoTip} text=${ca("decidedNoteMore")} label=${ca("decidedNoteAbout")} /></p>
      <div class="contact-decide-controls"><button type="button" class="btn btn-sm btn-primary" disabled=${busy} onClick=${() => void decide("approve-once")}>${ca("approveOnce")}</button>
        ${tk.room ? people.length ? html`
          <button type="button" class="btn btn-sm" disabled=${busy} onClick=${() => void decide("approve-once", null, "people")}>${people.length === 1 ? ca("named", personLabel(people[0])) : ca("listed")}</button>
          <button type="button" class="btn btn-sm" disabled=${busy} onClick=${() => void decide("approve-once", null, "everyone")}>${ca("everyone")}</button>` : null : html`<button type="button" class="btn btn-sm" disabled=${busy || !grantable} onClick=${() => setGrantOpen(true)}>${ca(people.length > 1 ? "allowPeople" : "allowPerson")}</button>`}
        <button type="button" class="btn btn-sm danger" disabled=${busy} onClick=${() => void decide("decline")}>${ca("decline")}</button></div>
      ${tk.room ? people.length ? html`<p class="note">${ca("roomSave", agentLabel(tk.target))}</p>` : null : !grantable ? html`<p class="note">${ca("grantUnknown")}</p>` : null}
      ${grantOpen && grantable ? html`<${ContactGrantEditor} key=${`${tk.id}:${tk.revision}`} people=${people} source=${agentLabel(tk.source)} target=${agentLabel(tk.target)} verb=${tk.verb}
        onClose=${() => setGrantOpen(false)} onSave=${choice => decide("approve-once", { expiresAt: choice.expiresAt, remainingUses: choice.remainingUses, personKeys: choice.personKeys })} />` : null}
    </div>` : null}
  </article>`;
}

const ticketFromSearch = () => { try { const v = new URLSearchParams(location.search).get("ticket"); return v && /^[A-Za-z0-9_-]{1,64}$/.test(v) ? v : null; } catch { return null; } };

/**
 * Fleet → Authorizations: the same-card page where its host is installed, today's where it is not (404). Not known (a
 * refusal or a failure): why, and Try again — never today's less-scoped page instead.
 */
export function ContactAuthorizations() {
  const [host, setHost] = useState(null);
  const ask = () => { setHost(null); void sameCardState().then((s) => setHost(s)); };
  useEffect(() => { let live = true; void sameCardState().then((s) => { if (live) setHost(s); }); return () => { live = false; }; }, []);
  if (host === null) return html`<div class="contact-auth-page"><${Skeleton} variant="cards" lines=${2} label=${ca("loading")} /></div>`;
  return host === "on" ? html`<${RequestContactAuthorizations} />` : host === "off" ? html`<${LegacyContactAuthorizations} />`
    : html`<div class="contact-auth-page"><${SameCardUnknown} code=${sameCardUnknownCode()} onRetry=${ask} /></div>`;
}

function LegacyContactAuthorizations() {
  const { instances } = useStore(appStore);
  const [status, setStatus] = useState("pending");
  const [agent, setAgent] = useState("");
  const [person, setPerson] = useState(null);
  const [page, setPage] = useState({ loading: true, items: [], next: null });
  const [focus, setFocus] = useState(null);
  const focusId = ticketFromSearch();
  const filters = { ...(status === "pending" ? { status: "pending" } : {}), ...(agent ? { agent } : {}), ...(person ? { person: personKey(person) } : {}) };
  const read = async (cursor) => {
    const r = await listTickets({ ...filters, ...(cursor ? { cursor } : {}) });
    if (!r.ok) { setPage((p) => ({ ...p, loading: false, error: r.code })); return; }
    setPage((p) => ({ loading: false, items: cursor ? [...p.items, ...r.data.items] : r.data.items, next: r.data.nextCursor }));
  };
  const readFocus = async () => { if (!focusId) return; const r = await getTicket(focusId); setFocus(r.ok ? r.data : null); };
  const key = JSON.stringify(filters);
  useEffect(() => {
    setPage({ loading: true, items: [], next: null });
    void read(); void readFocus();
    const sub = appStore.get().streamOn;
    const off = typeof sub === "function" ? sub("contact-auth", () => { void read(); void readFocus(); }) : null;
    const onShow = () => { if (document.visibilityState === "visible") { void read(); void readFocus(); } };
    document.addEventListener("visibilitychange", onShow);
    return () => { if (typeof off === "function") off(); document.removeEventListener("visibilitychange", onShow); };
  }, [key, focusId]);
  const replace = (tk) => { setPage((p) => ({ ...p, items: p.items.map((x) => (x.id === tk.id ? tk : x)) })); if (focus && focus.id === tk.id) setFocus(tk); };
  const names = (instances || []).map((i) => i.name).filter(Boolean).sort();
  const list = page.items.filter((x) => !focus || x.id !== focus.id);
  return html`<div class="contact-auth-page">
    <p class="s-page-lead">${ca("pageLead")}</p>
    <div class="us-bar-top contact-filters">
      <div class="seg-inline" role="group" aria-label=${ca("filterStatus")}>${["pending", "all"].map((s) => html`<button key=${s} type="button" class=${`btn btn-sm${status === s ? " btn-primary" : ""}`}
          aria-pressed=${status === s ? "true" : "false"} onClick=${() => setStatus(s)}>${ca(`filter_${s}`)}</button>`)}</div>
      <label class="us-group contact-agent-filter"><span>${ca("filterAgent")}</span><select value=${agent} onChange=${(e) => setAgent(e.currentTarget.value)}>
        <option value="">${ca("filterAny")}</option>${names.map((n) => html`<option key=${n} value=${n}>${labelOf((instances || []).find((i) => i.name === n))}</option>`)}</select></label>
      ${person ? html`<span class="chip contact-person-filter"><span>${ca("filterPerson", label(person))}</span><button type="button" class="chip-x" aria-label=${ca("filterPersonClear")} title=${ca("filterPersonClear")} onClick=${() => setPerson(null)}>×</button></span>` : null}
    </div>
    ${focus ? html`<${TicketCard} ticket=${focus} focus=${true} onChange=${replace} onPerson=${setPerson} />` : null}
    ${page.loading ? html`<${Skeleton} variant="cards" lines=${2} label=${ca("loading")} />`
      : page.error && !page.items.length ? (page.error === "verification-required" ? html`<div class="contact-verify"><p class="note">${ca("verifyFirst")}</p><${AuthorizeChip} />
          <button type="button" class="btn btn-sm" onClick=${() => void read()}>${ca("retry")}</button></div>`
        : page.error === "forbidden" ? html`<p class="note">${ca("forbidden")}</p>` : html`<${ErrorState} message=${ca(page.error === "unavailable" ? "unavailable" : "loadFailed")} onRetry=${() => void read()} />`)
      : !list.length && !focus ? html`<${Empty} icon="key" title=${ca(status === "pending" ? "emptyPending" : "empty")} hint=${ca("emptyHint")} action=${status === "pending" ? html`<button type="button" class="btn btn-sm" onClick=${() => setStatus("all")}>${ca("viewAll")}</button>` : null} />`
      : html`<div class="contact-ticket-list">${list.map((tk) => html`<${TicketCard} key=${tk.id} ticket=${tk} onChange=${replace} onPerson=${setPerson} />`)}</div>`}
    ${page.next ? html`<div class="field-row"><button type="button" class="btn btn-sm" onClick=${() => void read(page.next)}>${ca("more")}</button></div>` : null}
  </div>`;
}
