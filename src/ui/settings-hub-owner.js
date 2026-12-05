// M-4183 S-323 (design docs/design/hub-owner-management-in-fleet.md §6 "Layout"): the owner's view of this Fleet's shared
// agents in Settings → Hub, read over owner-manage-v1 through the slice-2 routes. This slice reads only: the heading's
// made-as line, each shared row's summary or state, and one open row's Who may ask, Recent questions, Intro and Rooms,
// each long list with Show more. What the owner changes (allow, extend, pause, remove…) comes in slices 3b and 3c.
import { html, useEffect, useRef, useState } from "/assets/app-html.js";
import { Icon } from "/assets/ui-icons.js";
import { clockFormat, dateTimeText } from "/assets/clock-text.js";
import { ow } from "./settings-hub-owner-strings.js";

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
    first ??= r.value;
    for (const s of r.value.exposures) summaries.set(s.id, s);
    cursor = r.value.cursor;
    if (!cursor) break;
  }
  return { state: "ready", ownerName: first.ownerName, canGrantGroups: first.canGrantGroups === true, summaries, more: !!cursor };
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

/** One open row's sections, read when it opens. Keyed by the exposure and its revision: another row or a new revision of
 * the same exposure is another mount, whose unmount retires the old reads and Show more cursors (Prism #4871 r2). */
export function HubOwnerDetail({ client, exposureId }) {
  const [state, setState] = useState({ loading: true });
  const [more, setMore] = useState(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    Promise.all([client.ownerDetail(exposureId), client.ownerActivity(exposureId), client.ownerRooms(exposureId)]).then(([detail, activity, rooms]) => {
      if (!live.current) return;
      if (!detail || detail.ok !== true) { setState({ error: detail?.error || "unavailable" }); return; }
      setState({ grants: detail.value.grants, grantsCursor: detail.value.cursor ?? null, intro: detail.value.intro,
        activity: activity?.ok === true ? activity.value.activity : null, activityError: activity?.ok === true ? null : activity?.error || "unavailable",
        rooms: rooms?.ok === true ? rooms.value.rooms : null, roomsCursor: rooms?.ok === true ? rooms.value.cursor ?? null : null,
        roomsError: rooms?.ok === true ? null : rooms?.error || "unavailable" });
    }, () => { if (live.current) setState({ error: "unavailable" }); });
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
  if (state.loading) return html`<div class="shared-agent-detail" aria-busy="true"><p class="note">${ow("loading")}</p></div>`;
  if (state.error) return html`<div class="shared-agent-detail"><p class="note shared-agent-unreachable" role="status">${readError(state.error)}</p></div>`;
  // One failure line per open row (UX review): the first failed read in reading order says it; a later one adds no copy.
  const firstFailed = [["grants", state.grantsMoreError], ["recent", state.activityError], ["rooms", state.roomsError || state.roomsMoreError]].find(([, e]) => e);
  const failLine = (where) => firstFailed && firstFailed[0] === where ? html`<p class="note shared-agent-unreachable" role="status">${readError(firstFailed[1])}</p>` : null;
  const showMore = (list, cursor) => html`${failLine(list)}
    ${cursor ? html`<button type="button" class="btn btn-sm shared-agent-more" disabled=${more !== null} onClick=${() => next(list)}>${ow("more")}</button>` : null}`;
  return html`<div class="shared-agent-detail">
    <section class="shared-agent-section shared-agent-grants">
      <h5>${ow("whoMayAsk")}</h5>
      ${state.grants.length ? html`<ul class="shared-agent-list">${state.grants.map(g => html`<li key=${g.id} class=${`shared-agent-grant${g.expired ? " is-expired" : ""}`}>
        <span class="shared-agent-kind" aria-hidden="true"><${Icon} name=${KIND[g.subject.kind].icon} size=${14} /></span>
        <span class="shared-agent-grant-text">
          <span class="shared-agent-name">${g.subject.name}</span>
          <small class="shared-agent-meta"><span class="shared-agent-kind-label">${ow(KIND[g.subject.kind].key)}</span> · <span class="shared-agent-when">${g.expired ? ow("expired") : ow("until", dayText(g.expiresAt))}</span></small>
        </span>
      </li>`)}</ul>` : html`<p class="note">${ow("nobodyList")}</p>`}
      ${showMore("grants", state.grantsCursor)}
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
