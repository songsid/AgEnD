// Hub rooms, invitations on the owner's side (docs/design/hub-rooms-ux.md section 8; seam 3 in hub-rooms-split.md).
// A room manager invited one of my shared agents; I agree (it joins the room) or decline. Two places show the same list:
// the Invitations page (the shell's sidebar row 「邀請」 with its count opens it) and the top of My shared agents. The list
// follows the rooms stream's invitation.changed, so an answer given in another tab, or an invitation that lapsed after
// 7 days, leaves both places at once.
import { html, useEffect, useRef, useState } from "/assets/app-html.js";
import { navigate } from "/assets/app-nav.js";
import { Empty } from "/assets/ui-states.js";
import { hubClient } from "./hub-client.js";
import { hi } from "./hub-invitations-strings.js";
import { hroom } from "./hub-room-strings.js";
import { linkRoomsU2Css } from "./hub-room-new-strings.js";
import { OwnerAgentRequestsList, OwnerAgentRequestSetting } from "./hub-room-owner-requests.js";

linkRoomsU2Css();

/** The pending invitations to my agents: { list (null while loading), error, reload, answer(id, accept) → Promise<boolean> }. */
export function useInvitations(client = hubClient()) {
  const [list, setList] = useState(null), [error, setError] = useState(false);
  const live = useRef(true), asked = useRef(0);
  const reload = async () => {
    const mine = ++asked.current;
    const r = await client.invitations();
    if (!live.current || mine !== asked.current) return;
    if (r?.ok && Array.isArray(r.invitations)) { setList(r.invitations.filter(valid)); setError(false); }
    else setError(true);
  };
  useEffect(() => {
    live.current = true; void reload();
    const off = client.subscribeRooms?.({ "invitation.changed": () => { void reload(); } }) ?? (() => {});
    return () => { live.current = false; off(); };
  }, [client]);
  const answer = async (invitationId, accept) => {
    const r = await (accept ? client.acceptInvitation(invitationId) : client.declineInvitation(invitationId));
    if (!live.current) return r;
    if (r?.ok) setList(old => old ? old.filter(x => x.id !== invitationId) : old);
    else if (r?.status === 404) { setList(old => old ? old.filter(x => x.id !== invitationId) : old); void reload(); }
    return r;
  };
  return { list, error, reload, answer };
}
const valid = (x) => x && typeof x.id === "string" && x.room && typeof x.room.name === "string" && x.agent && typeof x.agent.name === "string";

/**
 * The invitations themselves, each with 同意 / 不要. Nothing when there are none (My shared agents shows no empty box).
 * heading: the list's own 「邀請」 title — false where the page already says it (the invitations page's header).
 */
export function InvitationsList({ client = hubClient(), heading = true, emptyState = false, scope } = {}) {
  // M-4052 (Sentinel's M-4048 #9): on the Invitations page (emptyState), once every list offered here has read empty,
  // say so and offer the way back to the chats: a bare title read as "still loading". Loading, a failed read (with its
  // own retry) and a populated list keep their states; My shared agents (no emptyState) stays quiet when there are none.
  const owner = client.ownerRequestsLive?.() === true;
  const [states, setStates] = useState({});
  const report = (key) => (state) => setStates(old => old[key] === state ? old : { ...old, [key]: state });
  const allEmpty = emptyState && states.legacy === "empty" && (!owner || states.owner === "empty");
  return html`<${OwnerAgentRequestsList} client=${client} heading=${heading} onState=${report("owner")} /><${LegacyInvitationsList} client=${client} heading=${heading} onState=${report("legacy")} />
    ${allEmpty ? html`<div class="hub-invitations-empty" role="status"><${Empty} icon="inbox" title=${hi("none")} action=${html`<a class="btn btn-primary"
      href="/ui/hub" data-invitations="back-to-chats" onClick=${(e) => { if (e.metaKey || e.ctrlKey) return; e.preventDefault(); navigate("/ui/hub"); }}>${hi("backToChats")}</a>`} /></div>` : null}
    ${owner && scope ? html`<${OwnerAgentRequestSetting} client=${client} scope=${scope} />` : null}`;
}
function LegacyInvitationsList({ client, heading, onState }) {   // onOpenRoom: not used — the owner is not a member of the inviting room
  const { list, error, reload, answer } = useInvitations(client);
  const [busy, setBusy] = useState(null), [note, setNote] = useState(null), inflight = useRef(false);
  // A failed read wins over an older list (Prism on #4687): rows already read stay, but never "none" and never without Retry.
  const state = error ? "error" : !list ? "loading" : list.length ? "some" : "empty";
  useEffect(() => { onState?.(state); }, [state]);
  const failed = error ? html`<p class="note hub-invitations-error" role="alert">${hi("loadFailed")} <button type="button" class="btn btn-link" onClick=${() => { void reload(); }}>${hi("retry")}</button></p>` : null;
  if (!list?.length) return failed || (note ? html`<p class="note" role="status">${note.text}</p>` : null);
  const act = async (item, accept) => {
    if (inflight.current) return; // one answer at a time, even before the disabled buttons are drawn
    inflight.current = true; setBusy(item.id); setNote(null);
    const r = await answer(item.id, accept);
    inflight.current = false; setBusy(null);
    if (!r?.ok) setNote({ id: item.id, text: r?.status === 404 ? hi("gone") : hi("failed") });
  };
  return html`<section class="hub-invitations" aria-label=${hi("invitations")}>
    ${heading ? html`<h3>${hi("invitations")}</h3>` : null}
    ${list.map(item => html`<article class="hub-invitation" key=${item.id}>
      <p>${hroom("inviteLead", item.by?.name || "", item.agent.name, item.room.name)}</p>
      <small class="note">${Number(item.room.people) === 1 ? hi("leadOne") : hroom("inviteHint", Number(item.room.people) || 0)}</small>
      <small class="note">${hi("readsRecent")}</small>
      ${note?.id === item.id ? html`<p class="note" role="alert">${note.text}</p>` : null}
      <div class="field-row">
        <button type="button" class="btn btn-primary" disabled=${busy !== null} onClick=${() => act(item, true)}>${hroom("agree")}</button>
        <button type="button" class="btn" disabled=${busy !== null} onClick=${() => act(item, false)}>${hroom("decline")}</button>
      </div>
    </article>`)}
    ${note && !list.some(x => x.id === note.id) ? html`<p class="note" role="status">${note.text}</p>` : null}
    ${failed}
  </section>`;
}

/**
 * 「在這些房間裡」 on one of my shared agents' pages (section 8): the rooms it was let into, each with 退出這個房間.
 * Nothing when it is in none. Follows member.changed / room.changed for those rooms, and invitation.changed (an accepted
 * invitation adds a room). onRooms(count): after each read of the agent's rooms (0 included) and after a Leave, so the
 * page can say 「在 N 個房間裡」 from this one read.
 */
/** readOnly (M-4225, the Hub owner page): the list only; leaving a room is not one of that page's owner actions. */
export function AgentRoomsSection({ client = hubClient(), exposureId, onRooms, readOnly = false } = {}) {
  const [rooms, setRooms] = useState(null), [busy, setBusy] = useState(null), [failed, setFailed] = useState(null);
  const live = useRef(true), asked = useRef(0), told = useRef(onRooms);
  told.current = onRooms;
  useEffect(() => { if (rooms) told.current?.(rooms.length); }, [rooms]);   // each read (a new list) and each Leave
  const reload = async () => {
    const mine = ++asked.current;
    const r = await client.agentRooms(exposureId);
    if (live.current && mine === asked.current && r?.ok && Array.isArray(r.rooms)) setRooms(r.rooms.filter(x => x && typeof x.id === "string"));
  };
  useEffect(() => {
    live.current = true; void reload();
    const again = () => { void reload(); };
    const off = client.subscribeRooms?.({ "invitation.changed": again, "member.changed": again, "room.changed": again }) ?? (() => {});
    return () => { live.current = false; off(); };
  }, [client, exposureId]);
  if (!rooms?.length) return null;
  const leave = async (room) => {
    setBusy(room.id); setFailed(null);
    const r = await client.removeRoomMember(room.id, room.memberId || exposureId);
    if (!live.current) return;
    setBusy(null);
    if (r?.ok) setRooms(old => old.filter(x => x.id !== room.id)); else setFailed(room.id);
  };
  return html`<section class="hub-agent-rooms"><h4>${hroom("inTheseRooms")}</h4>
    <ul>${rooms.map(room => html`<li key=${room.id} data-room=${room.id}><span>${hi("roomPeople", room.name, Number(room.people) || 0)}</span>
      ${readOnly ? null : html`<button type="button" class="btn btn-link" disabled=${busy !== null} onClick=${() => { void leave(room); }}>${hroom("leaveThisRoom")}</button>`}
      ${failed === room.id ? html`<p class="note" role="alert">${hi("leaveFailed")}</p>` : null}</li>`)}</ul>
  </section>`;
}
