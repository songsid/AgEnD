// M-4183 S-323 (design docs/design/hub-owner-management-in-fleet.md §6 "Layout"): the owner's view of this Fleet's shared
// agents in Settings → Hub, read over owner-manage-v1 through the slice-2 routes. This slice reads only: the heading's
// made-as line, each shared row's summary or state, and one open row's Who may ask, Recent questions, Intro and Rooms,
// each long list with Show more. S-324 (slice 3b): Allow someone to ask (people, teams and AD groups; search and a pasted
// list; 1/7/30/90 days) and Extend gather into one pending change with one Apply: a held Settings change (G2) that the
// owner confirms, then the list read again. S-325 (slice 3c): the at-once actions (Remove and Remove from room with their
// confirms, Pause, findable off, the intro and the usage line), and Resume and findable on joining the pending change.
import { html, useEffect, useRef, useState } from "/assets/app-html.js";
import { appStore } from "/assets/app-store.js";
import { Icon } from "/assets/ui-icons.js";
import { clockFormat, dateTimeText } from "/assets/clock-text.js";
import { ow } from "./settings-hub-owner-strings.js";
import { confirmChat, pendingView } from "./hub-confirm-place.js";
import { PeoplePaste, pasteText } from "./hub-people-paste.js";
import { confirmDialog } from "/assets/ui-confirm.js";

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
// A date stays whole on a line (leader #4894): the formatted date's own spaces become no-break spaces; the templates are unchanged.
const dayText = (ms) => clockFormat({ year: "numeric", month: "short", day: "numeric" }).format(new Date(ms)).replace(/ /g, "\u00a0");
/** M-5597: a sentence with a day in it, the day in one piece: a line may break before it, never inside (Chinese breaks between any two characters). */
const withDay = (key, ms) => { const [before, after] = ow(key, "\n").split("\n"); return html`${before}<span class="shared-agent-day">${dayText(ms)}</span>${after}`; };
const readError = (error) => ow(error === "owner-ineligible" ? "ownerIneligible" : error === "hub_too_old" ? "hubTooOld" : "unreachable");

/** S-324: the durations offered (as the Hub page's picker ships), 7 preselected. */
export const OWNER_DAYS = [1, 7, 30, 90];
/** The held change's bound (owner-manage.ts OWNER_CHANGES_MAX): the picker never gathers more. */
export const OWNER_PENDING_MAX = 50;
const DAY = 86_400_000;
const daysText = (n) => n === 1 ? ow("dayOne") : ow("days", n);
let ids = 0;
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
/** The pending change's sentences: one "Allow …" per duration, then the extends, then Resume and findable on (S-325). */
export function pendingLines(pending, agentName) {
  const grants = pending.filter(p => p.kind === "grant"), extendCount = pending.filter(p => p.kind === "extend").length;
  const lines = [...new Set(grants.map(p => p.days))].sort((a, b) => a - b)
    .map(d => ow("pendingAllow", whoText(grants.filter(p => p.days === d)), agentName, daysText(d)));
  if (extendCount) lines.push(extendCount === 1 ? ow("pendingExtendOne") : ow("pendingExtend", extendCount));
  if (pending.some(p => p.kind === "resume")) lines.push(ow("pendingResume", agentName));
  if (pending.some(p => p.kind === "findable")) lines.push(ow("pendingFindable", agentName));
  return lines;
}
/** The durations an extend may take: those that end later than the grant does now. */
export function extendChoices(expiresAt, at = Date.now()) { return OWNER_DAYS.filter(d => at + d * DAY > expiresAt); }
/** The team-name hint the backend takes (≤ 64 UTF-16 units, owner-manage.ts `hint`): the name's start, whole characters.
 * The Hub's team search matches by prefix, so it still finds this team by its id; the card shows the Hub's full name. */
export function teamHint(name) {
  let out = "";
  for (const ch of String(name)) { if ((out + ch).length > 64) break; out += ch; }
  return out;
}
// An AD group's place, as the Hub's roles pages show it (hub-role-forms.js groupPath/pathText): the DN after its CN (the
// name is the line above), with a break allowed after each comma so a long path wraps inside its row (Lumen #4894).
const groupPath = (dn) => /^(?:\\.|[^,])+,(.*)$/.exec(dn || "")?.[1] ?? "";
const pathText = (path) => (String(path || "").match(/(?:\\.|[^,])+,?/g) || []).flatMap((part, i, all) => i < all.length - 1 ? [part, html`<wbr />`] : [part]);
/** A search row as a pending grant: its subject as the Hub's grant takes it, and what the page shows for it. */
function pickOf(kind, row, { groupRealm, nested }) {
  if (kind === "person") return { key: `p:${row.person.realm}/${row.person.objectId}`, subject: { kind: "person", person: { realm: row.person.realm, objectId: row.person.objectId } }, login: row.login, name: row.displayName || row.login };
  if (kind === "team") return { key: `t:${row.id}`, subject: { kind: "team", teamId: row.id }, label: teamHint(row.name), name: row.name };
  return { key: `g:${row.objectId}`, subject: { kind: "group", group: { realm: groupRealm, objectId: row.objectId }, dn: row.dn, ...(nested ? { includeNested: true } : {}) }, name: row.cn || row.dn, detail: row.dn };
}
const searchLine = (r) => r?.ok !== true ? readError(r?.error) : r.value.ok === false ? ow(r.value.reason === "limited" ? "searchLimited" : "unreachable")
  : r.value.resolved === null ? ow("searchOff") : null;

// F (Lumen #4894), Prism #4894 r2: the pending change, the Apply in flight and its outcome outlive the open row while the
// page is open. One entry per client and exposure; every mount of that row (and its folded line) follows it.
const kept = new WeakMap();
function ownerEntry(client, id) {
  let m = kept.get(client); if (!m) kept.set(client, m = new Map());
  let e = m.get(id); if (!e) m.set(id, e = { items: [], applying: null, acting: null, notice: null, actionNotice: null, snapshot: null, fresh: 0, subs: new Set() });
  return e;
}
const setEntry = (e, patch) => { Object.assign(e, typeof patch === "function" ? patch(e) : patch); for (const f of [...e.subs]) f(); };
function useOwnerEntry(client, id) {
  const e = ownerEntry(client, id), [, tick] = useState(0);
  useEffect(() => { const f = () => tick(n => n + 1); e.subs.add(f); return () => { e.subs.delete(f); }; }, [e]);
  return e;
}
/** A folded row that still holds a pending change says so (Lumen #4894 F). */
export function OwnerRowPending({ client, exposureId }) {
  const n = useOwnerEntry(client, exposureId).items.length;
  return n ? html`<small class="shared-agent-row-pending">${n === 1 ? ow("pendingWaitingOne") : ow("pendingWaiting", n)}</small>` : null;
}
// The Hub replays an operation id's recorded result for 24 hours from when it ran (OWNER_REPLAY_MS, owner-manage-model.ts),
// never earlier than its first send from here. An exact resend is safe only well inside that: up to 23 hours after the
// first send, which leaves the held change's confirmation (at most 5 minutes) room. After that the item is not sent
// again; the person checks the list and removes it (Prism #4894 r2).
// The time since the first send is read on the wall clock and on the page's monotonic clock, which the kept entry shares
// (both live as long as the page). A wall clock set back keeps the wall reading short, and a suspended machine can keep
// the monotonic one short; so the two must agree within OWNER_CLOCK_AGREE_MS, or the time can't be established and the
// item is not sent again (Prism #4894 r3).
export const OWNER_RESEND_MS = 23 * 60 * 60_000;
export const OWNER_CLOCK_AGREE_MS = 5 * 60_000;
const clocks = () => ({ wall: Date.now(), mono: typeof globalThis.performance?.now === "function" ? globalThis.performance.now() : NaN });
const resendable = (p, at = clocks()) => {
  if (!p.uncertain) return true;
  const wall = at.wall - p.sentAt?.wall, mono = at.mono - p.sentAt?.mono;
  return Number.isFinite(wall) && Number.isFinite(mono) && Math.abs(wall - mono) <= OWNER_CLOCK_AGREE_MS && Math.max(wall, mono) < OWNER_RESEND_MS;
};
const rebuilt = (p) => ({ ...p, sent: undefined, sentAt: undefined, uncertain: false, operationId: operationId() });

// A pick joins the pending change (the same subject again takes the newer duration); an extend replaces that grant's.
// The change holds at most OWNER_PENDING_MAX items (Prism #4894 P3): what doesn't fit is not added, and is returned.
// An unconfirmed item is never replaced by a pick: the person removes it first (Prism #4894 r2).
function joinItems(e, items) {
  const refused = [];
  setEntry(e, s => {
    let next = s.items;
    for (const item of items) {
      const before = next.find(p => p.key === item.key);
      if (before?.uncertain) continue;
      if (!before && next.length >= OWNER_PENDING_MAX) { refused.push(item); continue; }
      next = [...next.filter(p => p.key !== item.key), { ...item, operationId: operationId() }];
    }
    return { items: next };
  });
  return refused;
}
// The pending items against the Hub's list as it is now. One not yet sent takes its fresh revision (with a new operation
// id); one the Hub no longer needs leaves: an extend whose grant is gone, a Resume once sharing runs, findable on once
// rooms find it (or while the Hub doesn't offer it). A sent one stays as sent (its replay).
function rebased(items, fresh) {
  if (!fresh || fresh.error) return items;
  const x = fresh.exposure;
  return items.flatMap(p => {
    if (p.sent) return [p];
    if (p.kind === "extend") {
      const g = fresh.grants.find(y => y.id === p.grantId);
      return !g ? (fresh.grantsCursor ? [p] : []) : g.revision === p.revision ? [p] : [{ ...p, revision: g.revision, operationId: operationId() }];
    }
    if (p.kind === "resume") return x.state !== "paused" ? [] : x.revision === p.revision && x.sharingEpoch === p.sharingEpoch ? [p]
      : [{ ...p, revision: x.revision, sharingEpoch: x.sharingEpoch, operationId: operationId() }];
    // Findable on: gone once rooms find it, or where the owner's own opt-out keeps it off; kept as it is through a Pause
    // (the Hub offers it again once sharing runs, and the read after the Resume rebases it: Prism #4899 r2).
    if (p.kind === "findable") return x.findable.on ? [] : !x.findable.available ? (x.state === "paused" ? [p] : [])
      : x.revision === p.exposureRevision && x.findable.revision === p.ifRevision ? [p]
      : [{ ...p, exposureRevision: x.revision, ifRevision: x.findable.revision, operationId: operationId() }];
    return [p];
  });
}
/** Prism #4899: the unsent extends a page of grants names take that page's revisions. While pages remain, one it doesn't
 * name stays (it may be on a later page); once `all` is the whole list, one whose grant is gone leaves (r2). */
function rebasedExtends(items, all, complete) {
  return items.flatMap(p => {
    if (p.kind !== "extend" || p.sent) return [p];
    const g = all.find(y => y.id === p.grantId);
    return !g ? (complete ? [] : [p]) : g.revision === p.revision ? [p] : [{ ...p, revision: g.revision, operationId: operationId() }];
  });
}
// S-325: what an at-once action's refusal says. Changed or gone on the Hub: changedElsewhere. No answer, or the link
// dropped: the change may have run, so notConfirmed. The owner's standing or the Hub: their own lines. Anything else
// was refused before it ran: notMade. Every one is followed by the row read again.
const actionText = (error) => error === "conflict" || error === "not-found" || error === "stale" ? ow("changedElsewhere")
  : error === "uncertain" || error === "unavailable" ? ow("notConfirmed")
  : error === "owner-ineligible" || error === "hub_too_old" || error === "absent" ? readError(error) : ow("notMade");
/**
 * S-325: one at-once action (G2: narrowing, and the owner's own intro and usage line) on the row's entry, like Apply:
 * one at a time per row and never beside an Apply, so a folded row neither stops it nor starts a second. `run(key)`
 * sends it with `key`, a fresh operation id, as its Idempotency-Key (G10). Whatever the answer, the row is read again,
 * for every mount of it, and `onChanged` reads the owner view (the folded line) again. Resolves true when it ran.
 */
export async function actOwner(client, id, run, onChanged) {
  const e = ownerEntry(client, id);
  if (e.applying || e.acting) return false;
  setEntry(e, { acting: {}, actionNotice: null });
  let r;
  try { r = await run(operationId()); } catch { r = { ok: false, error: "uncertain" }; }
  const ok = r?.ok === true;
  let fresh;
  try { fresh = await readOwnerDetail(client, id); } catch { fresh = { error: "unavailable" }; }
  setEntry(e, s => ({ acting: null, actionNotice: ok ? null : { error: true, text: actionText(r?.error) }, snapshot: fresh, fresh: s.fresh + 1, items: rebased(s.items, fresh) }));
  try { onChanged?.(); } catch { /* the page's own failure */ }
  return ok;
}

/** Allow someone to ask: kind tabs, how long, a search (people also a pasted list), Add, and Done. */
function OwnerAddForm({ client, exposure, canGrantGroups, groupRealm, pending, onAdd, onDone, disabled }) {
  const [kind, setKind] = useState("person"), [q, setQ] = useState(""), [found, setFound] = useState(null), [busy, setBusy] = useState(false);
  const [days, setDays] = useState(7), [nested, setNested] = useState(false), [left, setLeft] = useState(0);
  const live = useRef(true), seq = useRef(0), id = useRef(`ownerAdd${++ids}`).current;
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
  // C (Lumen #4894): the Hub's own Paste a list — matched people ticked, one "Add N people"; the rest stay to check.
  const resolve = async (entries) => {
    let r; try { r = await client.ownerSearch(exposure.id, { exposureId: exposure.id, exposureRevision: exposure.revision, kind: "person", entries }); } catch { r = null; }
    if (live.current) setLeft(r?.ok === true && r.value?.remaining ? r.value.remaining : 0);
    if (r?.ok !== true) return { ok: false };
    if (r.value.ok === false) return { ok: false, reason: r.value.reason };
    return r.value.resolved === null ? { resolved: null } : { resolved: r.value.resolved };
  };
  const switchKind = (k) => { seq.current++; setBusy(false); setKind(k); setFound(null); setQ(""); setNested(false); setLeft(0); };
  const has = (key) => pending.some(p => p.key === key);
  const groupsOff = kind === "group" && (!canGrantGroups || !groupRealm);
  const addButton = (k, row, label) => { const key = pickOf(k, row, { groupRealm, nested }).key;
    return html`<button type="button" class="btn btn-sm shared-agent-add" disabled=${disabled || has(key)} aria-label=${`${has(key) ? ow("added") : ow("add")}: ${label}`}
      onClick=${() => onAdd([pickOf(k, row, { groupRealm, nested })], days)}>${has(key) ? ow("added") : ow("add")}</button>`; };
  const rows = found && found.r?.ok === true && found.r.value.ok === true ? found.r.value.people ?? found.r.value.teams ?? found.r.value.groups ?? null : null;
  return html`<section class="shared-agent-section shared-agent-add-form" aria-label=${ow("allow")}>
    <div class="seg-inline shared-agent-kinds" role="group" aria-label=${ow("allow")}>
      ${[["person", "kindPeople"], ["team", "kindTeams"], ["group", "kindGroups"]].map(([k, key]) => html`<button type="button" class=${`seg-item${kind === k ? " active" : ""}`} aria-pressed=${kind === k ? "true" : "false"} onClick=${() => switchKind(k)}>${ow(key)}</button>`)}
    </div>
    <div class="shared-agent-days-field">
      <span id=${`${id}Days`} class="shared-agent-days-label">${ow("daysLabel")}</span>
      <div class="seg-inline shared-agent-days" role="group" aria-labelledby=${`${id}Days`}>
        ${OWNER_DAYS.map(d => html`<button type="button" class=${`seg-item${days === d ? " active" : ""}`} aria-pressed=${days === d ? "true" : "false"} disabled=${disabled} onClick=${() => setDays(d)}>${daysText(d)}</button>`)}
      </div>
    </div>
    ${groupsOff ? html`<p class="note shared-agent-admin-only">${ow("groupsAdminOnly")}</p>` : html`
      <form class="shared-agent-search" onSubmit=${search}>
        <input type="search" autocomplete="off" spellcheck=${false} maxlength="64" aria-label=${ow(kind === "team" ? "searchTeams" : kind === "group" ? "searchGroups" : "searchPeople")}
          placeholder=${ow(kind === "team" ? "searchTeams" : kind === "group" ? "searchGroups" : "searchPeople")} value=${q} disabled=${disabled} onInput=${e => setQ(e.target.value)} />
        <button type="submit" class="btn btn-sm" disabled=${disabled || busy || !q.trim()}>${ow("search")}</button>
      </form>
      ${kind === "group" ? html`<label class="shared-agent-nested"><input type="checkbox" checked=${nested} disabled=${disabled} onChange=${e => setNested(e.target.checked)} /> ${ow("includeNested")}</label>` : null}
      ${found && searchLine(found.r) ? html`<p class="note shared-agent-unreachable" role="status">${searchLine(found.r)}</p>` : null}
      ${rows ? rows.length ? html`<ul class="shared-agent-list shared-agent-results">${rows.map(row => {
          const label = found.kind === "person" ? row.displayName || row.login : found.kind === "team" ? row.name : row.cn || row.dn;
          return html`<li key=${row.id || row.objectId || `${row.person?.realm}/${row.person?.objectId}`}>
            <span class="shared-agent-grant-text"><span class="shared-agent-name">${label}</span>
              <small class="shared-agent-meta">${found.kind === "person" ? row.login + (row.fromDirectory ? " · " + pasteText("directory") : "") : found.kind === "team" ? (row.people === 1 ? ow("teamPeopleOne") : ow("teamPeople", row.people)) : pathText(groupPath(row.dn))}</small></span>
            ${addButton(found.kind, row, label)}
          </li>`; })}</ul>` : html`<p class="note">${found.r.value.accountUnavailable ? pasteText("unavailable") : ow("searchNone")}</p>` : null}
      ${rows && found.r.value.truncated ? html`<p class="note">${ow("searchTruncated")}</p>` : null}
      ${kind === "person" ? html`<${PeoplePaste} resolve=${resolve} disabled=${disabled}
          view=${c => ({ id: `${c.person.realm}/${c.person.objectId}`, name: c.displayName || c.login, detail: c.login && c.login !== c.displayName ? c.login : "" })}
          already=${c => has(`p:${c.person.realm}/${c.person.objectId}`) ? pasteText("alreadyListed") : null}
          onAdd=${raws => onAdd(raws.map(c => pickOf("person", c, { groupRealm, nested: false })), days)} />
        ${left ? html`<p class="note">${ow("pasteRemaining", left)}</p>` : null}` : null}`}
    <button type="button" class="btn btn-sm shared-agent-done" onClick=${onDone}>${ow("done")}</button>
  </section>`;
}

/** Extend one grant: only the durations that end later than it does now (the shortest preselected), the end it would
 * have, and Add; a grant already past every choice says so (E, Lumen #4894). */
function OwnerExtend({ grant, canGrantGroups, pending, onAdd, disabled }) {
  const choices = extendChoices(grant.expiresAt);
  const [days, setDays] = useState(choices[0] ?? null);
  if (grant.subject.kind === "group" && !canGrantGroups) return html`<p class="note shared-agent-admin-only">${ow("groupExtendAdminOnly")}</p>`;
  const key = `x:${grant.id}`, ok = days !== null && choices.includes(days);
  return html`<div class="shared-agent-extend" role="group" aria-label=${ow("extendFor", grant.subject.name)}>
    <div class="seg-inline shared-agent-days">${OWNER_DAYS.map(d => html`<button type="button" class=${`seg-item${days === d ? " active" : ""}`} aria-pressed=${days === d ? "true" : "false"}
      disabled=${disabled || !choices.includes(d)} onClick=${() => setDays(d)}>${daysText(d)}</button>`)}</div>
    <p class="note" role="status">${ok ? withDay("extendNote", Date.now() + days * DAY) : ow("notLonger")}</p>
    ${ok ? html`<button type="button" class="btn btn-sm shared-agent-add" disabled=${disabled || pending.some(p => p.key === key && (p.days === days || p.uncertain))} onClick=${() => onAdd(days)}>${ow("add")}</button>` : null}
  </div>`;
}

/** Where to confirm the held change (General's chat app, or the confirm card on this page). */
function confirmHere(id) {
  const chat = confirmChat(pendingView(appStore.get(), id));
  return chat ? ow("confirmChat", chat) : ow("confirmCard");
}
// A held change that ended with nothing run (turned down, withdrawn, expired before it ran, stale before it ran).
const NOT_RUN = new Set(["rejected", "withdrawn", "expired", "settings_changed", "request_no_longer_current"]);

/** One row's sections as the Hub has them now. */
function readOwnerDetail(client, id) {
  return Promise.all([client.ownerDetail(id), client.ownerActivity(id), client.ownerRooms(id)]).then(([detail, activity, rooms]) => {
    if (!detail || detail.ok !== true) return { error: detail?.error || "unavailable" };
    return { exposure: detail.value.exposure, grants: detail.value.grants, grantsCursor: detail.value.cursor ?? null, intro: detail.value.intro,
      activity: activity?.ok === true ? activity.value.activity : null, activityError: activity?.ok === true ? null : activity?.error || "unavailable",
      rooms: rooms?.ok === true ? rooms.value.rooms : null, roomsCursor: rooms?.ok === true ? rooms.value.cursor ?? null : null,
      roomsError: rooms?.ok === true ? null : rooms?.error || "unavailable" };
  }, () => ({ error: "unavailable" }));
}

// A group with nested members, or one replacing a grant that had them, carries the Hub's preview of who it changes
// (catalog.ts), which binds every grant on the agent: one such group per Apply, first in it (Prism #4894).
function previewedBy(grants) {
  const nestedBefore = (p) => grants.some(g => g.subject.kind === "group" && g.subject.includeNested && !g.expired && g.subject.group.objectId === p.subject.group.objectId);
  return (p) => p.kind === "grant" && p.subject.kind === "group" && (p.sent ? !!p.sent.input.previewDigest : !!p.subject.includeNested || nestedBefore(p));
}

/** Apply the row's pending change. It runs on the entry, not the mount: folding the row mid-way neither stops it nor
 * lets a reopened row start a second one, and the reopened row shows how it ended (Prism #4894 r2). */
async function applyOwner(client, id, { exposure, grants, onChanged }) {
  const e = ownerEntry(client, id), at = clocks();
  if (e.applying || e.acting || !exposure) return;
  const previewed = previewedBy(grants), ready = e.items.filter(p => resendable(p, at));
  if (!ready.length) return;
  // While the agent is paused, a Resume goes alone (S-325, Prism #4899): a group's preview and a team's or group's name
  // are refused by the Hub until sharing runs, so the other picks wait, rebased on the read after it, for the next Apply.
  const batch = exposure.state === "paused" ? ready.filter(p => p.kind === "resume") : [...ready.filter(previewed).slice(0, 1), ...ready.filter(p => !previewed(p))];
  if (!batch.length) return;
  const update = (fn) => setEntry(e, s => ({ items: fn(s.items) }));
  setEntry(e, { applying: {}, notice: null });
  let built = null;
  try {
    // Each item as sent. One sent before whose outcome is unknown goes again exactly as it was (its operation id, input
    // and digest), so the Hub replays it instead of running it again (Prism #4894).
    built = new Map();
    for (const p of batch) {
      if (p.sent) { built.set(p.key, p.sent); continue; }
      if (p.kind === "extend") { built.set(p.key, { kind: "extend", operationId: p.operationId, input: { grantId: p.grantId, revision: p.revision, days: p.days }, exposureId: exposure.id }); continue; }
      // S-325: Resume and findable on, each with the revisions it was picked against (rebased on every read).
      if (p.kind === "resume") { built.set(p.key, { kind: "resume", operationId: p.operationId, input: { exposureId: exposure.id, revision: p.revision, sharingEpoch: p.sharingEpoch } }); continue; }
      if (p.kind === "findable") { built.set(p.key, { kind: "findable", operationId: p.operationId, input: { exposureId: exposure.id, exposureRevision: p.exposureRevision, ifRevision: p.ifRevision } }); continue; }
      const input = { exposureId: exposure.id, exposureRevision: exposure.revision, subject: p.subject, days: p.days, ...(p.login ? { login: p.login } : {}) };
      if (previewed(p)) {
        const preview = await client.ownerGrantPreview(exposure.id, { exposureId: exposure.id, exposureRevision: exposure.revision, subject: p.subject, days: p.days });
        if (preview?.ok !== true || typeof preview.value?.digest !== "string") { setEntry(e, { notice: { error: true, text: readError(preview?.error) } }); built = null; return; }
        input.previewDigest = preview.value.digest;
      }
      built.set(p.key, { kind: "grant", operationId: p.operationId, input, ...(p.label ? { label: p.label } : {}) });
    }
    // Kept as sent before it goes, with when it first went (the resend bound).
    update(list => list.map(p => built.has(p.key) ? { ...p, sent: built.get(p.key), sentAt: p.sentAt ?? at } : p));
    const label = built.size === 1 ? ow("heldLabelOne", exposure.displayName) : ow("heldLabel", exposure.displayName, built.size);
    const r = await client.ownerApply([...built.values()], { label, onPending: (pid) => setEntry(e, { applying: { id: pid } }) });
    // Each item by what is known of it. Applied leaves. Sent for the first time and refused (its own error, or the whole
    // change refused before anything was held): built again with a new id. Otherwise it may have run, so it stays as
    // sent, unconfirmed, until an applied answer for its operation id or the person removes it. Any refusal of a resend,
    // the whole change's or this item's (the Fleet's own `stale` before the Hub is asked, a Hub check ahead of its replay
    // lookup), says nothing of the first send (Prism #4894 r2, r3).
    const receipts = Array.isArray(r?.items) ? new Map(r.items.map(i => [i.operationId, i])) : null;
    const notRun = !receipts && r?.ok !== true && r?.error !== "uncertain" && (r?.error !== "not-applied" || NOT_RUN.has(r?.reason) || r?.state === "rejected");
    update(list => list.flatMap(p => {
      const sent = built.get(p.key); if (!sent || p.sent !== sent) return [p];
      const o = receipts ? receipts.get(sent.operationId) : undefined;
      if (o?.ok) return [];
      if (!p.uncertain && (o !== undefined ? o.error !== "uncertain" : !receipts && notRun)) return [rebuilt(p)];
      return [{ ...p, uncertain: true }];
    }));
    const notice = receipts && (r.items.some(i => !i.ok) || r?.ok !== true) ? { error: true, text: ow("partial") }
      : r?.ok === true ? null
      : r?.error === "conflict" || r?.detail === "conflict" ? { error: true, text: ow("changedElsewhere") }
      : r?.error === "uncertain" || (r?.error === "not-applied" && !notRun) ? { error: true, text: ow("notConfirmed") }
      : r?.error === "not-applied" ? null   // turned down, withdrawn or expired: its card said so
      : { error: true, text: readError(r?.detail ?? r?.error) };
    setEntry(e, { notice });
    // The Hub's list as it is now, for every mount of the row; the items not yet sent are rebased on it.
    const fresh = await readOwnerDetail(client, id);
    setEntry(e, s => ({ snapshot: fresh, fresh: s.fresh + 1, items: rebased(s.items, fresh) }));
    onChanged?.();
  } catch {
    if (built) update(list => list.map(p => p.sent && built.get(p.key) === p.sent ? { ...p, uncertain: true } : p));
    setEntry(e, { notice: { error: true, text: ow("notConfirmed") } });
  } finally { setEntry(e, { applying: null }); }
}

/** A pending item's name in the list: the subject, "Extend access for …", or what Resume and findable on do. */
const pickName = (p) => p.kind === "extend" ? ow("extendFor", p.name) : p.kind === "resume" ? ow("resume") : p.kind === "findable" ? ow("findable") : p.name;
const graphemes = (text) => typeof Intl !== "undefined" && Intl.Segmenter ? [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(String(text))].length : [...String(text)].length;
/** The intro, as the Hub shows it, and (S-325) Edit: one line, up to 50 characters (the Hub's own bound), Save at once.
 * A saved intro closes the field; a refused one keeps what was typed, under the row's notice. With no intro on the Hub
 * (it answers null for an empty one), the owner can still write the first (Prism #4899). */
function OwnerIntro({ intro, editable, busy, onSave }) {
  const [text, setText] = useState(null), live = useRef(true);
  useEffect(() => () => { live.current = false; }, []);
  const n = text === null ? 0 : graphemes(text.trim());
  const save = async (ev) => { ev?.preventDefault?.(); if (busy || n > 50) return; if (await onSave(text) && live.current) setText(null); };
  return html`<section class="shared-agent-section shared-agent-intro">
    <h5>${ow("intro")}</h5>
    ${intro.by === "default" ? html`<p class="note">${ow("introDefault")}</p>` : null}
    ${text === null ? html`${intro.text ? html`<p class="shared-agent-intro-text">${intro.text}</p>` : html`<p class="note shared-agent-intro-none">${ow("introNone")}</p>`}
      ${editable ? html`<button type="button" class="btn btn-sm shared-agent-intro-edit" disabled=${busy} onClick=${() => setText(intro.text)}>${ow("introEdit")}</button>` : null}`
    : html`<form class="shared-agent-intro-form" onSubmit=${save}>
      <input type="text" aria-label=${ow("intro")} value=${text} disabled=${busy} aria-invalid=${n > 50 ? "true" : null} onInput=${ev => setText(ev.target.value)} />
      <small class="note">${ow("introHint")} ${ow("introCount", n)}</small>
      <div class="field-row"><button type="submit" class="btn btn-primary btn-sm" disabled=${busy || n > 50 || text.trim() === intro.text}>${ow("introSave")}</button>
        <button type="button" class="btn btn-sm" disabled=${busy} onClick=${() => setText(null)}>${ow("introCancel")}</button></div>
    </form>`}
  </section>`;
}

/**
 * S-325: Pause sharing and Resume sharing on a shared row's folded line (design §6; what Pause keeps is said once under
 * the heading). Pause runs at once. Resume widens who can reach the agent again, so it joins the row's pending change
 * (G2) and the row opens to its Apply. A refused Pause says why here while the row is folded.
 */
export function OwnerRowSharing({ client, exposureId, summary, open = false, onOpen, onChanged }) {
  const e = useOwnerEntry(client, exposureId);
  if (!summary || typeof client.ownerPause !== "function" || typeof client.ownerApply !== "function") return null;
  const busy = e.applying !== null || e.acting !== null;
  const notice = !open && e.actionNotice ? html`<small class="err shared-agent-row-notice" role="alert">${e.actionNotice.text}</small>` : null;
  if (summary.state === "published") return html`${notice}<button type="button" class="btn btn-sm shared-agent-pause" aria-label=${ow("pauseFor", summary.displayName)} disabled=${busy}
    onClick=${() => actOwner(client, exposureId, key => client.ownerPause(exposureId, { revision: summary.revision, sharingEpoch: summary.sharingEpoch }, key), onChanged)}>${ow("pause")}</button>`;
  if (summary.state !== "paused") return notice;
  const queued = e.items.some(p => p.kind === "resume");
  const resume = () => {
    if (joinItems(e, [{ key: "r", kind: "resume", revision: summary.revision, sharingEpoch: summary.sharingEpoch }]).length) setEntry(e, { notice: { error: true, text: ow("tooMany", OWNER_PENDING_MAX) } });
    onOpen?.();
  };
  return html`${notice}<button type="button" class="btn btn-sm shared-agent-resume" aria-label=${ow("resumeFor", summary.displayName)} disabled=${busy || queued} onClick=${resume}>${ow("resume")}</button>`;
}

/** One open row's sections, read when it opens. Keyed by the exposure and its revision: another row or a new revision of
 * the same exposure is another mount, whose unmount retires the old reads and Show more cursors (Prism #4871 r2). S-324:
 * the add form, Extend and the pending change; `onChanged` reads the owner view again after an Apply. */
export function HubOwnerDetail({ client, exposureId, canGrantGroups = false, groupRealm = null, canAdd = true, onChanged }) {
  const [state, setState] = useState({ loading: true });
  const [more, setMore] = useState(null);
  const e = useOwnerEntry(client, exposureId), pending = e.items, applying = e.applying, notice = e.notice, acting = e.acting;
  const [adding, setAdding] = useState(false), [extending, setExtending] = useState(null);
  const live = useRef(true), loads = useRef(0), seen = useRef(e.fresh);
  const writes = typeof client.ownerApply === "function" && typeof client.ownerSearch === "function";
  const atOnce = typeof client.ownerRevoke === "function";   // S-325: this page's client has the at-once writes
  const update = (fn) => setEntry(e, s => ({ items: fn(s.items) }));
  const setNotice = (n) => setEntry(e, { notice: n });
  const load = () => {
    const n = ++loads.current;
    // S-325: the pending items are rebased on every read of the row (a Resume picked from the folded line included).
    return readOwnerDetail(client, exposureId).then(s => { if (live.current && n === loads.current) { setState(s); if (!s.error) setEntry(e, v => ({ items: rebased(v.items, s) })); } });
  };
  useEffect(() => {
    live.current = true;
    load();
    return () => { live.current = false; };
  }, [exposureId]);
  // An Apply settled, from this mount or an earlier one of the row: its read is the list now.
  useEffect(() => { if (e.fresh !== seen.current && e.snapshot) { seen.current = e.fresh; loads.current++; setState(e.snapshot); } });
  // Show more: the next page below the rows already shown; one at a time per list.
  // Prism #4899: a page answered after a newer read of the row (an action's or an Apply's) belongs to the list that read
  // replaced, so it never lands; a page of grants rebases the unsent extends it names (their fresh revisions).
  const next = async (list) => {
    if (more) return;
    setMore(list);
    const n = loads.current;
    try {
      const r = list === "grants" ? await client.ownerGrants(exposureId, state.grantsCursor) : await client.ownerRooms(exposureId, state.roomsCursor);
      if (!live.current || n !== loads.current) return;
      if (r?.ok !== true) { setState(s => ({ ...s, [`${list}MoreError`]: r?.error || "unavailable" })); return; }
      setState(s => list === "grants" ? { ...s, grants: [...s.grants, ...r.value.grants], grantsCursor: r.value.cursor ?? null, grantsMoreError: null }
        : { ...s, rooms: [...s.rooms, ...r.value.rooms], roomsCursor: r.value.cursor ?? null, roomsMoreError: null });
      if (list === "grants") setEntry(e, v => ({ items: rebasedExtends(v.items, [...state.grants, ...r.value.grants], !r.value.cursor) }));
    } finally { if (live.current) setMore(null); }
  };
  // A pick joins the pending change (joinItems); what doesn't fit is not added, and the page says so.
  const join = (items) => {
    const refused = joinItems(e, items);
    setNotice(refused.length ? { error: true, text: ow("tooMany", OWNER_PENDING_MAX) } : null);
    return refused;
  };
  const addGrants = (picks, days) => {
    const refused = join(picks.map(p => ({ ...p, kind: "grant", days })));
    return refused.length ? { notAdded: refused.map(r => ({ id: r.key.slice(2), reason: ow("tooMany", OWNER_PENDING_MAX) })) } : {};
  };
  const addExtend = (g, days) => { setExtending(null); join([{ key: `x:${g.id}`, kind: "extend", grantId: g.id, revision: g.revision, name: g.subject.name,
    ...(g.subject.kind === "person" && g.subject.login ? { login: g.subject.login } : {}), days }]); };
  const previewed = previewedBy(state.grants || []), ready = pending.filter(p => resendable(p));
  const waiting = ready.filter(previewed).slice(1);
  // Paused: only a Resume can apply now; the other picks wait for the Apply after it (Prism #4899).
  const pausedNow = state.exposure?.state === "paused", resumeReady = ready.some(p => p.kind === "resume");
  const heldBack = pausedNow ? ready.filter(p => p.kind !== "resume").length : 0;
  const apply = () => applyOwner(client, exposureId, { exposure: state.exposure, grants: state.grants || [], onChanged });
  if (state.loading) return html`<div class="shared-agent-detail" aria-busy="true"><p class="note">${ow("loading")}</p></div>`;
  if (state.error) return html`<div class="shared-agent-detail"><p class="s-info shared-agent-unreachable" role="status">${readError(state.error)}</p></div>`;
  // G (Lumen #4894): one failure line per open row, the shared info block at its top; while it shows, nothing is changed.
  const failed = [state.grantsMoreError, state.activityError, state.roomsError, state.roomsMoreError].find(Boolean);
  const showMore = (list, cursor) => cursor ? html`<button type="button" class="btn btn-sm shared-agent-more" disabled=${more !== null} onClick=${() => next(list)}>${ow("more")}</button>` : null;
  // Adding and extending need a shared agent; a paused one still applies its Resume, and still narrows (S-325).
  const x = state.exposure, running = x?.state === "published" || x?.state === "paused";
  const editable = writes && x?.state === "published", manageable = writes && running, narrows = atOnce && running;
  const busy = applying !== null || acting !== null || !!failed;
  const act = (run) => actOwner(client, exposureId, run, onChanged);
  // Remove and Remove from room end access now: each asks first (design §6), then runs at once.
  const removeGrant = async (g) => {
    if (!(await confirmDialog({ message: ow("removeAsk", g.subject.name), confirmLabel: ow("remove"), danger: true }))) return;
    await act(key => client.ownerRevoke(exposureId, g.id, g.revision, key));
  };
  const removeRoom = async (r) => {
    if (!(await confirmDialog({ message: ow("removeFromRoomAsk", x.displayName, r.name), confirmLabel: ow("removeFromRoom"), danger: true }))) return;
    await act(key => client.ownerRoomRemove(exposureId, r.id, key));
  };
  // Findable: on joins the pending change (it widens who can reach the agent, G2); off runs at once, or, while only the
  // pick is pending, takes the pick back. Where the Hub doesn't offer it (paused, the owner's opt-out), it refuses both
  // ways, so the switch waits, whatever the stored value (Prism #4899).
  const findableItem = pending.find(p => p.kind === "findable");
  const setFindable = (on) => {
    if (on) { join([{ key: "f", kind: "findable", exposureRevision: x.revision, ifRevision: x.findable.revision }]); return; }
    if (findableItem && !x.findable.on) { update(list => list.filter(p => p.key !== "f")); return; }
    act(key => client.ownerFindableOff(exposureId, { exposureRevision: x.revision, ifRevision: x.findable.revision }, key));
  };

  return html`<div class="shared-agent-detail">
    ${failed ? html`<p class="s-info shared-agent-unreachable" role="status">${readError(failed)}</p>` : null}
    ${e.actionNotice ? html`<p class="err shared-agent-action-notice" role="alert">${e.actionNotice.text}</p>` : null}
    <section class="shared-agent-section shared-agent-grants">
      <h5>${ow("whoMayAsk")}</h5>
      ${state.grants.length ? html`<ul class="shared-agent-list">${state.grants.map(g => html`<li key=${g.id} class=${`shared-agent-grant${g.expired ? " is-expired" : ""}`}>
        <span class="shared-agent-kind" aria-hidden="true"><${Icon} name=${KIND[g.subject.kind].icon} size=${14} /></span>
        <span class="shared-agent-grant-text">
          <span class="shared-agent-name">${g.subject.name}</span>
          <small class="shared-agent-meta"><span class="shared-agent-kind-label">${ow(KIND[g.subject.kind].key)}</span> · <span class="shared-agent-when">${g.expired ? ow("expired") : withDay("until", g.expiresAt)}</span></small>
          ${extending === g.id ? html`<${OwnerExtend} grant=${g} canGrantGroups=${canGrantGroups} pending=${pending} disabled=${busy} onAdd=${(days) => addExtend(g, days)} />` : null}
        </span>
        ${(editable && !g.expired) || narrows ? html`<span class="shared-agent-grant-actions">
          ${editable && !g.expired ? html`<button type="button" class="btn btn-sm shared-agent-extend-toggle" aria-expanded=${extending === g.id ? "true" : "false"} aria-label=${ow("extendFor", g.subject.name)}
            disabled=${busy} onClick=${() => setExtending(v => v === g.id ? null : g.id)}>${ow("extend")}</button>` : null}
          ${narrows ? html`<button type="button" class="btn btn-sm shared-agent-remove" aria-label=${ow("removeFor", g.subject.name)} disabled=${busy}
            onClick=${() => removeGrant(g)}>${ow("remove")}</button>` : null}
        </span>` : null}
      </li>`)}</ul>` : html`<p class="note">${ow("nobodyList")}</p>`}
      ${showMore("grants", state.grantsCursor)}
      ${editable && canAdd ? adding ? html`<${OwnerAddForm} client=${client} exposure=${state.exposure} canGrantGroups=${canGrantGroups} groupRealm=${groupRealm} pending=${pending} disabled=${busy}
          onAdd=${addGrants} onDone=${() => setAdding(false)} />`
        : html`<button type="button" class="btn btn-sm shared-agent-allow" disabled=${busy} onClick=${() => setAdding(true)}>${ow("allow")}</button>` : null}
      ${pending.length || notice ? html`<div class="shared-agent-pending" role="region" aria-label=${ow("picked")}>
        ${pending.length ? html`<h6>${ow("picked")}</h6>
        <ul class="shared-agent-list shared-agent-picked">${pending.map(p => html`<li key=${p.key}>
          <span class="shared-agent-grant-text"><span class="shared-agent-name">${pickName(p)}</span>
            ${p.detail ? html`<small class="shared-agent-meta">${pathText(groupPath(p.detail))}</small>` : null}
            ${!p.detail && p.login && p.login !== p.name ? html`<small class="shared-agent-meta">${p.login}</small>` : null}${p.days ? html`<small class="shared-agent-when">${daysText(p.days)}</small>` : null}
            ${p.uncertain ? html`<small class="shared-agent-unconfirmed">${ow("uncertainTag")}</small>` : null}</span>
          <button type="button" class="chip-btn" disabled=${applying !== null} aria-label=${ow("unpick", pickName(p))} onClick=${() => update(list => list.filter(x => x.key !== p.key))}>×</button>
        </li>`)}</ul>
        ${pending.some(p => p.uncertain && resendable(p)) ? html`<p class="note shared-agent-unconfirmed-note">${ow("uncertainItem")}</p>` : null}
        ${pending.some(p => p.uncertain && !resendable(p)) ? html`<p class="note shared-agent-unconfirmed-note">${ow("uncertainOld")}</p>` : null}
        ${state.exposure ? pendingLines(pending, state.exposure.displayName).map((line, i) => html`<p key=${i} class="shared-agent-pending-line">${line}</p>`) : null}
        ${waiting.length && !pausedNow ? html`<p class="note shared-agent-split">${ow("previewSplit", waiting.length)}</p>` : null}
        ${heldBack ? html`<p class="note shared-agent-resume-first">${ow(resumeReady ? "resumeFirst" : "pausedWait")}</p>` : null}` : null}
        ${notice ? html`<p class=${notice.error ? "err" : "note"} role=${notice.error ? "alert" : "status"}>${notice.text}</p>` : null}
        ${applying?.id ? html`<p class="note shared-agent-confirm-place" role="status">${confirmHere(applying.id)}</p>` : null}
        ${pending.length ? html`<div class="field-row shared-agent-pending-actions">
          <button type="button" class="btn btn-primary btn-sm" disabled=${busy || !manageable || !ready.length || (pausedNow && !resumeReady)} onClick=${apply}>${ow("apply")}</button>
          <button type="button" class="btn btn-sm" disabled=${applying !== null} onClick=${() => { update(() => []); setNotice(null); }}>${ow("discard")}</button>
        </div>` : null}
      </div>` : null}
    </section>
    <section class="shared-agent-section shared-agent-recent">
      <h5>${ow("recent")}</h5>
      ${state.activityError ? null
        : state.activity.length ? html`<ul class="shared-agent-list">${state.activity.map((a, i) => html`<li key=${i}>
          <span class="shared-agent-name">${a.askerName}</span><small class="shared-agent-when">${dateTimeText(a.askedAt, { dateStyle: "medium", timeStyle: "short" })}</small>
          <small class="shared-agent-stage">${stageWord(a.stage)}</small>
        </li>`)}</ul>` : html`<p class="note">${ow("recentNone")}</p>`}
    </section>
    ${state.intro || narrows ? html`<${OwnerIntro} key=${x?.revision} intro=${state.intro ?? { text: "", by: null }} editable=${narrows} busy=${busy}
      onSave=${(text) => act(key => client.ownerIntro(exposureId, x.revision, text, key))} />` : null}
    ${x ? html`<section class="shared-agent-section shared-agent-settings">
      <h5>${ow("settings")}</h5>
      <label class="check shared-agent-setting shared-agent-usage"><input class="s-ui-toggle" type="checkbox" role="switch" checked=${x.quotaVisible === true}
        disabled=${busy || !narrows} onChange=${ev => act(key => client.ownerQuota(exposureId, x.revision, ev.target.checked, key))} /> <span>${ow("showUsage")}</span></label>
      <label class="check shared-agent-setting shared-agent-findable"><input class="s-ui-toggle" type="checkbox" role="switch" checked=${x.findable.on || !!findableItem}
        disabled=${busy || !narrows || !x.findable.available || (!x.findable.on && !manageable) || !!findableItem?.uncertain} onChange=${ev => setFindable(ev.target.checked)} /> <span>${ow("findable")}</span></label>
      ${!x.findable.available ? html`<small class="note shared-agent-findable-why">${ow(x.state === "paused" ? "findablePaused" : "findableOptOut")}</small>` : null}
    </section>` : null}
    <section class="shared-agent-section shared-agent-rooms">
      <h5>${ow("rooms")}</h5>
      ${state.roomsError ? null
        : state.rooms.length ? html`<ul class="shared-agent-list">${state.rooms.map(r => html`<li key=${r.id}><span class="shared-agent-name">${r.name}</span>
          ${narrows ? html`<button type="button" class="btn btn-sm shared-agent-room-remove" aria-label=${ow("removeFromRoomFor", r.name)} disabled=${busy}
            onClick=${() => removeRoom(r)}>${ow("removeFromRoom")}</button>` : null}</li>`)}</ul>`
        : html`<p class="note">${ow("roomsNone")}</p>`}
      ${state.rooms ? showMore("rooms", state.roomsCursor) : null}
    </section>
  </div>`;
}
