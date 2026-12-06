// M-4183 S-323 (design docs/design/hub-owner-management-in-fleet.md §6 "Layout"): the owner's view of this Fleet's shared
// agents in Settings → Hub, read over owner-manage-v1 through the slice-2 routes. This slice reads only: the heading's
// made-as line, each shared row's summary or state, and one open row's Who may ask, Recent questions, Intro and Rooms,
// each long list with Show more. S-324 (slice 3b): Allow someone to ask (people, teams and AD groups; search and a pasted
// list; 1/7/30/90 days) and Extend gather into one pending change with one Apply: a held Settings change (G2) that the
// owner confirms, then the list read again. Pause, remove and the rest come in slice 3c.
import { html, useEffect, useRef, useState } from "/assets/app-html.js";
import { appStore } from "/assets/app-store.js";
import { Icon } from "/assets/ui-icons.js";
import { clockFormat, dateTimeText } from "/assets/clock-text.js";
import { ow } from "./settings-hub-owner-strings.js";
import { confirmChat, pendingView } from "./hub-confirm-place.js";

/** The view pages the list follows at most (64 agents each): a Fleet shares far fewer, and the walk stays bounded. */
export const OWNER_VIEW_PAGES = 8;

/**
 * The owner's view for the heading and the rows: { state: "absent" } (an older client or host: today's section),
 * { state: "hub-too-old" }, { state: "ready", ownerName, canGrantGroups, summaries: Map<exposureId, summary> }, or
 * { state: "error", error } (the Hub unreachable, the owner no longer eligible…). Pages are followed up to the bound; a
 * view with pages left says `more: true`, and a shared row it doesn't list still opens its own detail (Prism #4871 r1).
 */
export async function readOwnerView(client) {
  if (!client || client.ownerManageV1 !== true || typeof client.ownerView !== "function") return { state: "absent" };
  const summaries = new Map();
  let cursor, first = null;
  for (let page = 0; page < OWNER_VIEW_PAGES; page++) {
    const r = await client.ownerView(cursor);
    // The route answers an older Hub as `state: "hub-too-old"`, or, when the Hub changed between the check and the read,
    // as the refusal `hub_too_old` (settings-api.ts hubMemberOwnerRoute): both say the Hub is too old.
    if (!r || r.ok !== true) return r?.error === "absent" ? { state: "absent" } : r?.error === "hub_too_old" ? { state: "hub-too-old" } : { state: "error", error: r?.error || "unavailable" };
    if (r.state !== "ready") return { state: r.state === "hub-too-old" ? "hub-too-old" : "error", error: "unavailable" };
    first ??= { ...r.value, groupRealm: r.groupRealm };
    for (const s of r.value.exposures) summaries.set(s.id, s);
    cursor = r.value.cursor;
    if (!cursor) break;
  }
  // S-324: the realm a group grant names (the paired owner's, from this Fleet's own route; the Hub's group rows carry none).
  return { state: "ready", ownerName: first.ownerName, canGrantGroups: first.canGrantGroups === true, groupRealm: typeof first.groupRealm === "string" && first.groupRealm ? first.groupRealm : null,
    summaries, more: !!cursor };
}

/** The heading line for the view's state (null: none). */
export function ownerHeadingLine(view) {
  if (!view) return null;
  if (view.state === "ready") return ow("madeAs", view.ownerName);
  if (view.state === "hub-too-old") return ow("hubTooOld");
  if (view.state === "error") return ow(view.error === "owner-ineligible" ? "ownerIneligible" : "unreachable");
  return null;
}

/** A shared row's collapsed line from its summary: a state, nobody yet, or how many may ask. */
export function ownerRowLine(summary) {
  if (!summary) return null;
  if (summary.state === "paused") return ow("paused");
  if (summary.state === "frozen") return ow("stoppedOnHub");
  if (summary.state !== "published") return null;
  return summary.grantCount === 0 ? ow("nobodyYet") : ow("summary", summary.grantCount);
}

const KIND = { person: { icon: "user", key: "kindPerson" }, team: { icon: "team", key: "kindTeam" }, group: { icon: "org", key: "kindGroup" } };
/** The shipped stage words (Hub "Recent questions"): answered; on its way; anything else not answered. */
export function stageWord(stage) {
  return stage === "answered" ? ow("stageAnswered") : ["queued", "delivered", "consumed"].includes(stage) ? ow("stageWaiting") : ow("stageNot");
}
const dayText = (ms) => clockFormat({ year: "numeric", month: "short", day: "numeric" }).format(new Date(ms));
const readError = (error) => ow(error === "owner-ineligible" ? "ownerIneligible" : error === "hub_too_old" ? "hubTooOld" : "unreachable");

/** S-324: the durations offered (as the Hub page's picker ships), 7 preselected. */
export const OWNER_DAYS = [1, 7, 30, 90];
const DAY = 86_400_000;
const daysText = (n) => n === 1 ? ow("dayOne") : ow("days", n);
/** A fresh operation id (G10): a UUID even where crypto.randomUUID is missing (a plain-http page). */
export function operationId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") { try { return crypto.randomUUID(); } catch { /* below */ } }
  const b = new Uint8Array(16); crypto.getRandomValues(b); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
  const x = [...b].map(v => v.toString(16).padStart(2, "0")).join("");
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}
/** "2 people, 1 team and 1 AD group" (zh-TW: 、 throughout). */
function whoText(grants) {
  const n = (k) => grants.filter(p => p.subject.kind === k).length;
  const parts = [["person", "whoPersonOne", "whoPeople"], ["team", "whoTeamOne", "whoTeams"], ["group", "whoGroupOne", "whoGroups"]]
    .filter(([k]) => n(k)).map(([k, one, many]) => n(k) === 1 ? ow(one) : ow(many, n(k)));
  return parts.length < 2 ? parts.join("") : parts.slice(0, -1).join(ow("whoJoin")) + ow("whoLast") + parts.at(-1);
}
/** The pending bar's sentences: one "Allow …" per duration, then the extends. */
export function pendingLines(pending, agentName) {
  const grants = pending.filter(p => p.kind === "grant"), extendCount = pending.length - grants.length;
  const lines = [...new Set(grants.map(p => p.days))].sort((a, b) => a - b)
    .map(d => ow("pendingAllow", whoText(grants.filter(p => p.days === d)), agentName, daysText(d)));
  if (extendCount) lines.push(extendCount === 1 ? ow("pendingExtendOne") : ow("pendingExtend", extendCount));
  return lines;
}
/** A search row as a pending grant: its subject as the Hub's grant takes it, and what the page shows for it. */
function pickOf(kind, row, { groupRealm, nested }) {
  if (kind === "person") return { key: `p:${row.person.realm}/${row.person.objectId}`, subject: { kind: "person", person: { realm: row.person.realm, objectId: row.person.objectId } }, login: row.login, name: row.displayName || row.login };
  if (kind === "team") return { key: `t:${row.id}`, subject: { kind: "team", teamId: row.id }, label: row.name, name: row.name };
  return { key: `g:${row.objectId}`, subject: { kind: "group", group: { realm: groupRealm, objectId: row.objectId }, dn: row.dn, ...(nested ? { includeNested: true } : {}) }, name: row.cn || row.dn };
}
const searchLine = (r) => r?.ok !== true ? readError(r?.error) : r.value.ok === false ? ow(r.value.reason === "limited" ? "searchLimited" : "unreachable")
  : r.value.resolved === null ? ow("searchOff") : null;

/** Allow someone to ask: kind tabs, a search (people also a pasted list), the durations and Add. */
function OwnerAddForm({ client, exposure, canGrantGroups, groupRealm, pending, onAdd, disabled }) {
  const [kind, setKind] = useState("person"), [q, setQ] = useState(""), [found, setFound] = useState(null), [busy, setBusy] = useState(false);
  const [days, setDays] = useState(7), [nested, setNested] = useState(false), [pasting, setPasting] = useState(false), [paste, setPaste] = useState(""), [resolved, setResolved] = useState(null);
  const live = useRef(true), seq = useRef(0);
  useEffect(() => () => { live.current = false; }, []);
  const ask = async (body) => {
    const n = ++seq.current; setBusy(true);
    try { const r = await client.ownerSearch(exposure.id, { exposureId: exposure.id, exposureRevision: exposure.revision, ...body }); return live.current && n === seq.current ? r : undefined; }
    catch { return live.current && n === seq.current ? { ok: false, error: "unavailable" } : undefined; }
    finally { if (live.current && n === seq.current) setBusy(false); }
  };
  const search = async (event) => {
    event?.preventDefault?.();
    const text = q.trim(); if (!text || busy) return;
    const r = await ask({ kind, q: text }); if (r === undefined) return;
    setFound({ kind, r });
  };
  const find = async () => {
    const entries = paste.split(/\r?\n/).map(s => s.trim()).filter(Boolean).slice(0, 50);
    if (!entries.length || busy) return;
    const r = await ask({ kind: "person", entries }); if (r !== undefined) setResolved(r);
  };
  const switchKind = (k) => { seq.current++; setBusy(false); setKind(k); setFound(null); setQ(""); setNested(false); setPasting(false); setResolved(null); };
  const has = (key) => pending.some(p => p.key === key);
  const add = (k, row) => onAdd(pickOf(k, row, { groupRealm, nested }), days);
  const groupsOff = kind === "group" && (!canGrantGroups || !groupRealm);
  const addButton = (k, row, label) => { const key = pickOf(k, row, { groupRealm, nested }).key;
    return html`<button type="button" class="btn btn-sm shared-agent-add" disabled=${disabled || has(key)} aria-label=${`${has(key) ? ow("added") : ow("add")}: ${label}`} onClick=${() => add(k, row)}>${has(key) ? ow("added") : ow("add")}</button>`; };
  const rows = found && found.r?.ok === true && found.r.value.ok === true ? found.r.value.people ?? found.r.value.teams ?? found.r.value.groups ?? null : null;
  return html`<section class="shared-agent-section shared-agent-add-form" aria-label=${ow("allow")}>
    <div class="seg-inline shared-agent-kinds" role="group" aria-label=${ow("allow")}>
      ${[["person", "kindPeople"], ["team", "kindTeams"], ["group", "kindGroups"]].map(([k, key]) => html`<button type="button" class=${`seg-item${kind === k ? " active" : ""}`} aria-pressed=${kind === k ? "true" : "false"} onClick=${() => switchKind(k)}>${ow(key)}</button>`)}
    </div>
    ${groupsOff ? html`<p class="note shared-agent-admin-only">${ow("groupsAdminOnly")}</p>` : html`
      <form class="shared-agent-search" onSubmit=${search}>
        <input type="search" autocomplete="off" spellcheck=${false} maxlength="64" aria-label=${ow(kind === "team" ? "searchTeams" : kind === "group" ? "searchGroups" : "searchPeople")}
          placeholder=${ow(kind === "team" ? "searchTeams" : kind === "group" ? "searchGroups" : "searchPeople")} value=${q} disabled=${disabled} onInput=${e => setQ(e.target.value)} />
        <button type="submit" class="btn btn-sm" disabled=${disabled || busy || !q.trim()}>${ow("search")}</button>
      </form>
      ${found && searchLine(found.r) ? html`<p class="note shared-agent-unreachable" role="status">${searchLine(found.r)}</p>` : null}
      ${rows ? rows.length ? html`<ul class="shared-agent-list shared-agent-results">${rows.map(row => {
          const label = found.kind === "person" ? row.displayName || row.login : found.kind === "team" ? row.name : row.cn || row.dn;
          return html`<li key=${row.id || row.objectId || `${row.person?.realm}/${row.person?.objectId}`}>
            <span class="shared-agent-grant-text"><span class="shared-agent-name">${label}</span>
              <small class="shared-agent-meta">${found.kind === "person" ? row.login : found.kind === "team" ? (row.people === 1 ? ow("teamPeopleOne") : ow("teamPeople", row.people)) : row.dn}</small></span>
            ${addButton(found.kind, row, label)}
          </li>`; })}</ul>` : html`<p class="note">${ow("searchNone")}</p>` : null}
      ${rows && found.r.value.truncated ? html`<p class="note">${ow("searchTruncated")}</p>` : null}
      ${kind === "group" ? html`<label class="shared-agent-nested"><input type="checkbox" checked=${nested} disabled=${disabled} onChange=${e => setNested(e.target.checked)} /> ${ow("includeNested")}</label>` : null}
      ${kind === "person" ? pasting ? html`<div class="shared-agent-paste">
          <label class="field"><span>${ow("paste")}</span><textarea rows="4" spellcheck=${false} value=${paste} disabled=${disabled} onInput=${e => setPaste(e.target.value)}></textarea></label>
          <small class="note">${ow("pasteHint")}</small>
          <button type="button" class="btn btn-sm" disabled=${disabled || busy || !paste.trim()} onClick=${find}>${ow("pasteFind")}</button>
          ${resolved && searchLine(resolved) ? html`<p class="note shared-agent-unreachable" role="status">${searchLine(resolved)}</p>` : null}
          ${resolved?.ok === true && Array.isArray(resolved.value.resolved) ? html`<ul class="shared-agent-list shared-agent-resolved">${resolved.value.resolved.map((e, i) => html`<li key=${i}>
            ${e.match === "none" || !e.candidates.length ? html`<span class="shared-agent-name">${ow("matchNone", e.entry)}</span>`
              : e.match === "choose" || e.candidates.length > 1 ? html`<span class="shared-agent-name">${ow("matchChoose", e.entry)}</span>
                <ul class="shared-agent-list">${e.candidates.map(c => html`<li key=${`${c.person.realm}/${c.person.objectId}`}><span class="shared-agent-name">${c.displayName}</span><small class="shared-agent-meta">${c.login}</small>${addButton("person", c, c.displayName)}</li>`)}</ul>`
              : html`<span class="shared-agent-name">${e.candidates[0].displayName}</span><small class="shared-agent-meta">${e.candidates[0].login}</small>${addButton("person", e.candidates[0], e.candidates[0].displayName)}`}
          </li>`)}</ul>` : null}
          ${resolved?.ok === true && resolved.value.remaining ? html`<p class="note">${ow("pasteRemaining", resolved.value.remaining)}</p>` : null}
        </div>` : html`<button type="button" class="btn btn-sm shared-agent-paste-open" disabled=${disabled} onClick=${() => setPasting(true)}>${ow("paste")}</button>` : null}`}
    <div class="seg-inline shared-agent-days" role="group" aria-label=${ow("allow")}>
      ${OWNER_DAYS.map(d => html`<button type="button" class=${`seg-item${days === d ? " active" : ""}`} aria-pressed=${days === d ? "true" : "false"} disabled=${disabled} onClick=${() => setDays(d)}>${daysText(d)}</button>`)}
    </div>
  </section>`;
}

/** Extend one grant: the durations, the end it would have, and Add (only when that is later than today's end). */
function OwnerExtend({ grant, canGrantGroups, pending, onAdd, disabled }) {
  const [days, setDays] = useState(7);
  if (grant.subject.kind === "group" && !canGrantGroups) return html`<p class="note shared-agent-admin-only">${ow("groupExtendAdminOnly")}</p>`;
  const ends = Date.now() + days * DAY, longer = ends > grant.expiresAt, key = `x:${grant.id}`;
  return html`<div class="shared-agent-extend" role="group" aria-label=${ow("extendFor", grant.subject.name)}>
    <div class="seg-inline shared-agent-days">${OWNER_DAYS.map(d => html`<button type="button" class=${`seg-item${days === d ? " active" : ""}`} aria-pressed=${days === d ? "true" : "false"} disabled=${disabled} onClick=${() => setDays(d)}>${daysText(d)}</button>`)}</div>
    <p class="note" role="status">${longer ? ow("extendNote", dayText(ends)) : ow("notLonger")}</p>
    <button type="button" class="btn btn-sm shared-agent-add" disabled=${disabled || !longer || pending.some(p => p.key === key && p.days === days)} onClick=${() => onAdd(days)}>${ow("add")}</button>
  </div>`;
}

/** Where to confirm the held change (General's chat app, or the confirm card on this page). */
function confirmHere(id) {
  const chat = confirmChat(pendingView(appStore.get(), id));
  return chat ? ow("confirmChat", chat) : ow("confirmCard");
}

/** One open row's sections, read when it opens. Keyed by the exposure and its revision: another row or a new revision of
 * the same exposure is another mount, whose unmount retires the old reads and Show more cursors (Prism #4871 r2). S-324:
 * the add form, Extend and the pending bar; `onChanged` reads the owner view again after an Apply. */
export function HubOwnerDetail({ client, exposureId, canGrantGroups = false, groupRealm = null, onChanged }) {
  const [state, setState] = useState({ loading: true });
  const [more, setMore] = useState(null);
  const [pending, setPending] = useState([]), [adding, setAdding] = useState(false), [extending, setExtending] = useState(null);
  const [applying, setApplying] = useState(null), [notice, setNotice] = useState(null);
  const live = useRef(true), loads = useRef(0);
  const writes = typeof client.ownerApply === "function" && typeof client.ownerSearch === "function";
  const load = () => {
    const n = ++loads.current;
    return Promise.all([client.ownerDetail(exposureId), client.ownerActivity(exposureId), client.ownerRooms(exposureId)]).then(([detail, activity, rooms]) => {
      if (!live.current || n !== loads.current) return null;
      if (!detail || detail.ok !== true) { setState({ error: detail?.error || "unavailable" }); return null; }
      setState({ exposure: detail.value.exposure, grants: detail.value.grants, grantsCursor: detail.value.cursor ?? null, intro: detail.value.intro,
        activity: activity?.ok === true ? activity.value.activity : null, activityError: activity?.ok === true ? null : activity?.error || "unavailable",
        rooms: rooms?.ok === true ? rooms.value.rooms : null, roomsCursor: rooms?.ok === true ? rooms.value.cursor ?? null : null,
        roomsError: rooms?.ok === true ? null : rooms?.error || "unavailable" });
      return detail.value;
    }, () => { if (live.current && n === loads.current) setState({ error: "unavailable" }); return null; });
  };
  useEffect(() => {
    live.current = true;
    load();
    return () => { live.current = false; };
  }, [exposureId]);
  // Show more: the next page below the rows already shown; one at a time per list.
  const next = async (list) => {
    if (more) return;
    setMore(list);
    try {
      const r = list === "grants" ? await client.ownerGrants(exposureId, state.grantsCursor) : await client.ownerRooms(exposureId, state.roomsCursor);
      if (!live.current) return;
      if (r?.ok !== true) { setState(s => ({ ...s, [`${list}MoreError`]: r?.error || "unavailable" })); return; }
      setState(s => list === "grants" ? { ...s, grants: [...s.grants, ...r.value.grants], grantsCursor: r.value.cursor ?? null, grantsMoreError: null }
        : { ...s, rooms: [...s.rooms, ...r.value.rooms], roomsCursor: r.value.cursor ?? null, roomsMoreError: null });
    } finally { if (live.current) setMore(null); }
  };
  // A pick joins the pending change (the same subject again takes the newer duration); an extend replaces that grant's.
  const addGrant = (pick, days) => { setNotice(null); setPending(list => [...list.filter(p => p.key !== pick.key), { ...pick, kind: "grant", days, operationId: operationId() }]); };
  const addExtend = (g, days) => { setNotice(null); setExtending(null);
    setPending(list => [...list.filter(p => p.key !== `x:${g.id}`), { key: `x:${g.id}`, kind: "extend", grantId: g.id, revision: g.revision, name: g.subject.name, days, operationId: operationId() }]); };
  const apply = async () => {
    if (applying || !pending.length || !state.exposure) return;
    const exposure = state.exposure, batch = pending;
    setApplying({}); setNotice(null);
    try {
      // A group with nested members, or one that replaces a grant that had them, carries the Hub's preview of who it
      // changes (catalog.ts); those go first, before the batch's other grants change the set the preview describes.
      const nestedBefore = (p) => state.grants.some(g => g.subject.kind === "group" && g.subject.includeNested && !g.expired && g.subject.group.objectId === p.subject.group.objectId);
      const ordered = [...batch.filter(p => p.kind === "grant" && p.subject.kind === "group" && (p.subject.includeNested || nestedBefore(p))), ...batch];
      const items = [];
      for (const p of [...new Set(ordered)]) {
        if (p.kind === "extend") { items.push({ kind: "extend", operationId: p.operationId, input: { grantId: p.grantId, revision: p.revision, days: p.days }, exposureId: exposure.id }); continue; }
        const input = { exposureId: exposure.id, exposureRevision: exposure.revision, subject: p.subject, days: p.days, ...(p.login ? { login: p.login } : {}) };
        if (p.subject.kind === "group" && (p.subject.includeNested || nestedBefore(p))) {
          const preview = await client.ownerGrantPreview(exposure.id, { exposureId: exposure.id, exposureRevision: exposure.revision, subject: p.subject, days: p.days });
          if (!live.current) return;
          if (preview?.ok !== true || typeof preview.value?.digest !== "string") { setNotice({ error: true, text: readError(preview?.error) }); return; }
          input.previewDigest = preview.value.digest;
        }
        items.push({ kind: "grant", operationId: p.operationId, input, ...(p.label ? { label: p.label } : {}) });
      }
      const r = await client.ownerApply(items, { label: ow("apply"), onPending: (id) => { if (live.current) setApplying({ id }); } });
      if (!live.current) return;
      if (r?.ok === true) {
        // Applied items leave the pending change. A failed one stays for "Apply the rest again": with its operation id when
        // a replay is safe (not sent, or its answer lost), with a new one when the Hub refused it.
        const outcome = new Map(r.items.map(i => [i.operationId, i]));
        const left = batch.flatMap(p => { const o = outcome.get(p.operationId); return !o || o.ok ? [] : [o.retryable || o.error === "stale" || o.error === "uncertain" ? p : { ...p, operationId: operationId() }]; });
        setPending(left);
        if (r.partial) setNotice({ error: true, text: ow("partial") });
      } else if (r?.error === "conflict" || r?.detail === "conflict") setNotice({ error: true, text: ow("changedElsewhere") });
      else if (r?.error === "uncertain") setNotice({ error: true, text: ow("notConfirmed") });
      else if (r?.error === "not-applied" && !r.detail) { /* turned down, expired or withdrawn: its card said so; the change stays to apply again */ }
      else setNotice({ error: true, text: readError(r?.detail ?? r?.error) });
      // The Hub's list as it is now, and fresher revisions for the extends still pending (a grant gone leaves them).
      const fresh = await load();
      if (!live.current) return;
      if (fresh) setPending(list => list.flatMap(p => { if (p.kind !== "extend") return [p]; const g = fresh.grants.find(x => x.id === p.grantId);
        return !g ? (fresh.cursor ? [p] : []) : g.revision === p.revision ? [p] : [{ ...p, revision: g.revision, operationId: operationId() }]; }));
      onChanged?.();
    } catch { if (live.current) setNotice({ error: true, text: ow("notConfirmed") }); }
    finally { if (live.current) setApplying(null); }
  };
  if (state.loading) return html`<div class="shared-agent-detail" aria-busy="true"><p class="note">${ow("loading")}</p></div>`;
  if (state.error) return html`<div class="shared-agent-detail"><p class="note shared-agent-unreachable" role="status">${readError(state.error)}</p></div>`;
  // One failure line per open row (UX review): the first failed read in reading order says it; a later one adds no copy.
  const firstFailed = [["grants", state.grantsMoreError], ["recent", state.activityError], ["rooms", state.roomsError || state.roomsMoreError]].find(([, e]) => e);
  const failLine = (where) => firstFailed && firstFailed[0] === where ? html`<p class="note shared-agent-unreachable" role="status">${readError(firstFailed[1])}</p>` : null;
  const showMore = (list, cursor) => html`${failLine(list)}
    ${cursor ? html`<button type="button" class="btn btn-sm shared-agent-more" disabled=${more !== null} onClick=${() => next(list)}>${ow("more")}</button>` : null}`;
  const editable = writes && state.exposure?.state === "published", busy = applying !== null;
  return html`<div class="shared-agent-detail">
    <section class="shared-agent-section shared-agent-grants">
      <h5>${ow("whoMayAsk")}</h5>
      ${state.grants.length ? html`<ul class="shared-agent-list">${state.grants.map(g => html`<li key=${g.id} class=${`shared-agent-grant${g.expired ? " is-expired" : ""}`}>
        <span class="shared-agent-kind" aria-hidden="true"><${Icon} name=${KIND[g.subject.kind].icon} size=${14} /></span>
        <span class="shared-agent-grant-text">
          <span class="shared-agent-name">${g.subject.name}</span>
          <small class="shared-agent-meta"><span class="shared-agent-kind-label">${ow(KIND[g.subject.kind].key)}</span> · <span class="shared-agent-when">${g.expired ? ow("expired") : ow("until", dayText(g.expiresAt))}</span></small>
          ${extending === g.id ? html`<${OwnerExtend} grant=${g} canGrantGroups=${canGrantGroups} pending=${pending} disabled=${busy} onAdd=${(days) => addExtend(g, days)} />` : null}
        </span>
        ${editable && !g.expired ? html`<button type="button" class="btn btn-sm shared-agent-extend-toggle" aria-expanded=${extending === g.id ? "true" : "false"} aria-label=${ow("extendFor", g.subject.name)}
          disabled=${busy} onClick=${() => setExtending(x => x === g.id ? null : g.id)}>${ow("extend")}</button>` : null}
      </li>`)}</ul>` : html`<p class="note">${ow("nobodyList")}</p>`}
      ${showMore("grants", state.grantsCursor)}
      ${editable ? adding ? html`<${OwnerAddForm} client=${client} exposure=${state.exposure} canGrantGroups=${canGrantGroups} groupRealm=${groupRealm} pending=${pending} disabled=${busy} onAdd=${addGrant} />`
        : html`<button type="button" class="btn btn-sm shared-agent-allow" disabled=${busy} onClick=${() => setAdding(true)}>${ow("allow")}</button>` : null}
      ${pending.length || notice ? html`<div class="shared-agent-pending" role="region" aria-label=${ow("picked")}>
        ${pending.length ? html`<h6>${ow("picked")}</h6>
        <ul class="shared-agent-list shared-agent-picked">${pending.map(p => html`<li key=${p.key}>
          <span class="shared-agent-name">${p.kind === "extend" ? ow("extendFor", p.name) : p.name}</span><small class="shared-agent-when">${daysText(p.days)}</small>
          <button type="button" class="chip-btn" disabled=${busy} aria-label=${ow("unpick", p.name)} onClick=${() => setPending(list => list.filter(x => x.key !== p.key))}>×</button>
        </li>`)}</ul>
        ${pendingLines(pending, state.exposure.displayName).map((line, i) => html`<p key=${i} class="shared-agent-pending-line">${line}</p>`)}` : null}
        ${notice ? html`<p class=${notice.error ? "err" : "note"} role=${notice.error ? "alert" : "status"}>${notice.text}</p>` : null}
        ${applying?.id ? html`<p class="note" role="status">${confirmHere(applying.id)}</p>` : null}
        ${pending.length ? html`<div class="field-row shared-agent-pending-actions">
          <button type="button" class="btn btn-primary btn-sm" disabled=${busy} onClick=${apply}>${ow("apply")}</button>
          <button type="button" class="btn btn-sm" disabled=${busy} onClick=${() => { setPending([]); setNotice(null); }}>${ow("discard")}</button>
        </div>` : null}
      </div>` : null}
    </section>
    <section class="shared-agent-section shared-agent-recent">
      <h5>${ow("recent")}</h5>
      ${state.activityError ? failLine("recent")
        : state.activity.length ? html`<ul class="shared-agent-list">${state.activity.map((a, i) => html`<li key=${i}>
          <span class="shared-agent-name">${a.askerName}</span><small class="shared-agent-when">${dateTimeText(a.askedAt, { dateStyle: "medium", timeStyle: "short" })}</small>
          <small class="shared-agent-stage">${stageWord(a.stage)}</small>
        </li>`)}</ul>` : html`<p class="note">${ow("recentNone")}</p>`}
    </section>
    ${state.intro ? html`<section class="shared-agent-section shared-agent-intro">
      <h5>${ow("intro")}</h5>
      ${state.intro.by === "default" ? html`<p class="note">${ow("introDefault")}</p>` : null}
      <p class="shared-agent-intro-text">${state.intro.text}</p>
    </section>` : null}
    <section class="shared-agent-section shared-agent-rooms">
      <h5>${ow("rooms")}</h5>
      ${state.roomsError ? failLine("rooms")
        : state.rooms.length ? html`<ul class="shared-agent-list">${state.rooms.map(r => html`<li key=${r.id}><span class="shared-agent-name">${r.name}</span></li>`)}</ul>`
        : html`<p class="note">${ow("roomsNone")}</p>`}
      ${state.rooms ? showMore("rooms", state.roomsCursor) : null}
    </section>
  </div>`;
}
