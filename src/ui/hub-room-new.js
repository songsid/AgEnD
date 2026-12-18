import { personLink } from "./hub-person.js";
import { subjectText } from "./hub-subject-picker.js";
import {RoomPurposeField,purposeCount} from "./hub-room-purpose.js";
// Hub rooms, the New room dialog (docs/design/hub-rooms-ux.md section 6), opened from the list's 「＋ 新房間」 row (shown
// only to people who may start rooms). Name (required, at most 60 characters), members (people, teams, AD groups; I am
// always in, as the manager), agents (mine join at once; someone else's are invited and join when their owner agrees;
// a team's every member's agents can be invited), and the room assistant when the Hub offers one. 建立 creates the
// room, sends the invitations, and opens the room; the room's first lines (created, invited) are the server's.
// RoomPicker is the search-and-tags field, reused by Room settings (section 7).
import { html, useEffect, useRef, useState } from "/assets/app-html.js";
import { Dialog } from "/assets/ui-dialog.js";
import { hubClient } from "./hub-client.js";
import { hrq } from "./hub-room-owner-requests-strings.js";
import { hroom } from "./hub-room-strings.js";
import { hn, linkRoomsU2Css } from "./hub-room-new-strings.js";
import { PeoplePaste, pasteText } from "./hub-people-paste.js";
import { choiceText, roomPeopleKinds, roomPeopleText } from "./hub-people-choices.js";   // M-4147: its own module and words (Prism #4796: retained modules)

linkRoomsU2Css();

const personLabel = c => html`<span class="hub-room-person-label"><span class="hub-room-person-name" title=${c.name}>${personLink(c.id, c.name)}</span>${c.fromDirectory ? html`<small class="note">${pasteText("directory")}</small>` : null}${c.detail ? html`<small class="note hub-room-person-detail" title=${c.detail}>${c.detail}</small>` : null}</span>`;
const NAME_MAX = 60;
const SEARCH_DELAY_MS = 200;

/** One picked item's words: a person or agent by name, a team or AD group with its people, a team's agents. */
export function pickLabel(item) {
  if (item.kind === "team-agents") return hn("teamAgents", item.name);
  if ((item.kind === "team" || item.kind === "group") && Number.isFinite(item.people)) return item.people === 1 ? hn("withCountOne", item.name) : hn("withCount", item.name, item.people);
  return item.name;
}
const keyOf = (item) => `${item.kind}:${item.id}`;

/**
 * A search box over GET /hub/v1/rooms/candidates and the picked items as tags.
 * - kinds: the candidate kinds searched, e.g. ["person", "team", "group"] or ["agent", "team"]. In an agent picker, a team
 *   result stands for "invite every member's agents" (kind "team-agents").
 * - picked, onChange(next), exclude: keys ("kind:id") never offered, e.g. members already in the room.
 * - note: a refusal the owner shows under the field (the 100-person limit, a group the directory could not read).
 * A picked AD group is read first (client.roomGroup): its tag shows its head count, and a group the directory cannot
 * read whole is not added — the other picks stay.
 */
export function RoomPicker({ client, kinds, picked, onChange, placeholder, label, id, exclude = [], fixed = null, note = "", searchHelp = null, alreadyLabel, paste = true } = {}) {
  const [unavailable, setUnavailable] = useState(false);
  const [q, setQ] = useState(""), [results, setResults] = useState(null), [failed, setFailed] = useState(false), [groupNote, setGroupNote] = useState("");
  const asked = useRef(0), timer = useRef(null), latest = useRef(picked), live = useRef(true);
  latest.current = picked;
  const agents = kinds.includes("agent");
  useEffect(() => { live.current = true; return () => { live.current = false; clearTimeout(timer.current); }; }, []);
  const leave = (event) => {
    // Null is ambiguous on touch/Safari; retain in-field pointer selection.
    if (!event.relatedTarget || event.currentTarget.contains(event.relatedTarget)) return;
    clearTimeout(timer.current); ++asked.current; setResults(null);
  };
  const search = (text) => {
    setUnavailable(false); setQ(text); clearTimeout(timer.current);
    const mine = ++asked.current;
    if (!text.trim()) { setResults(null); setFailed(false); return; }
    timer.current = setTimeout(async () => {
      const answers = await Promise.all(kinds.map(kind => client.roomCandidates(text.trim(), kind)));
      if (mine !== asked.current) return;
      if (answers.some(r => !r?.ok)) { setFailed(true); setResults(null); return; }
      setFailed(false);
      setUnavailable(answers.some(r => r.accountUnavailable));
      setResults(answers.flatMap(r => Array.isArray(r.candidates) ? r.candidates : [])
        .map(c => agents && c.kind === "team" ? { ...c, kind: "team-agents" } : c)
        .filter(c => c && typeof c.id === "string" && typeof c.name === "string"));
    }, SEARCH_DELAY_MS);
  };
  const taken = new Set([...exclude, ...picked.map(keyOf)]);
  const offer = (results ?? []).filter(c => !taken.has(keyOf(c)));
  const pick = async (item) => {
    setQ(""); setResults(null); setGroupNote("");
    if (item.kind !== "group" || typeof client.roomGroup !== "function") { onChange([...latest.current, item]); return; }
    const r = await client.roomGroup(item.id);
    if (!live.current || latest.current.some(x => keyOf(x) === keyOf(item))) return;
    if (!r?.ok) { setGroupNote(hn("groupUnavailable", item.name)); return; }
    onChange([...latest.current, { ...item, ...(typeof r.name === "string" && r.name ? { name: r.name } : {}), ...(Number.isSafeInteger(r.people) ? { people: r.people } : {}) }]);
  };
  return html`<div class="field hub-room-picker" onFocusOut=${leave}>
    <label for=${id}><span>${label}</span></label>
    <ul class="hub-room-tags">
      ${fixed}
      ${picked.map(item => html`<li class="tag" key=${keyOf(item)}>${pickLabel(item)}${item.kind === "group" ? html` <small class="note hub-kind-tag"><strong>${choiceText("adGroupTag")}</strong></small>` : null}${agents && item.kind === "agent" && !item.mine || item.kind === "team-agents" ? html` · ${hroom("invitePending")}` : null}
        <button type="button" class="chip-btn" aria-label=${hn("remove", pickLabel(item))} onClick=${() => onChange(picked.filter(x => keyOf(x) !== keyOf(item)))}>×</button></li>`)}
    </ul>
    <input id=${id} type="search" autocomplete="off" placeholder=${placeholder} value=${q} onInput=${(e) => search(e.target.value)} />
    ${failed ? html`<p class="note" role="alert">${hn("searchFailed")}</p>` : null}
    ${groupNote || note ? html`<p class="note hub-room-picker-note" role="alert">${groupNote || note}</p>` : null}
    ${results && unavailable ? html`<p class="note" role="status">${pasteText("unavailable")}</p>` : null}
    ${results && !failed ? offer.length ? html`<ul class="hub-room-results" role="listbox" aria-label=${label}>${offer.map(c => html`<li key=${keyOf(c)}>
        ${c.kind === "person" && c.id.includes("/") ? html`
          <div class="hub-room-person-choice">
            ${personLabel(c)}
            <button type="button" role="option" class="btn btn-sm hub-person-choose" aria-label=${subjectText("pick", [c.name, c.detail].filter(Boolean).join(", "))} onClick=${() => pick(c)}>${subjectText("choose")}</button>
          </div>` : html`<button type="button" role="option" class=${`hub-room-result${c.kind === "agent" ? " hub-room-result-agent" : ""}`} aria-label=${c.kind === "person" ? `${c.name}${c.detail ? `, ${c.detail}` : ""}` : c.kind === "agent" && !c.mine ? hrq("askOwnerLabel", c.owner?.name || "", c.name) : undefined} onClick=${() => { void pick(c); }}>${c.kind === "person" ? html`${personLabel(c)}` : c.kind === "agent" ? html`<span class="hub-room-agent-label"><span class="hub-room-agent-title">${c.name}${c.owner?.name ? html` <small class="note">${c.owner.name}</small>` : null}</span>${c.intro ? html`<small class="note hub-room-agent-intro" title=${c.intro}>${c.intro}</small>` : null}</span> ${!c.mine ? html`<span class="btn btn-sm hub-room-agent-action">${hrq("askOwner", c.owner?.name || "")}</span>` : null}` : c.kind === "group" ? html`<span class="hub-room-group-label" title=${c.name}>${pickLabel(c)} <small class="note hub-kind-tag"><strong>${choiceText("adGroupTag")}</strong></small></span>` : pickLabel(c)}${c.kind !== "agent" && c.intro ? html` <small class="note">${c.intro}</small>` : null}</button>`}</li>`)}</ul>`
      : unavailable ? null : html`<p class="note">${hn("noMatch")}</p>` : null}
    ${q.trim() ? searchHelp : null}
    ${/* M-3975: a pasted list of people, resolved by POST /hub/v1/rooms/candidates; the picked people join the tags like a search pick. */ ""}
    ${paste && kinds.includes("person") && typeof client.roomResolve === "function" ? html`<${PeoplePaste} resolve=${(entries) => client.roomResolve(entries)}
      view=${(c) => ({ id: c?.id || "", name: c?.name || "", detail: c?.detail || "" })}
      already=${(c) => taken.has(keyOf(c)) ? (alreadyLabel || true) : null} addWord="join"
      onAdd=${async (rows) => {
        // A place that writes at once (room settings, room creators) answers with what wasn't added; false means none was.
        const have = new Set([...exclude, ...latest.current.map(keyOf)]), fresh = rows.filter(r => !have.has(keyOf(r)));
        const out = await onChange([...latest.current, ...fresh]);
        return out === false ? { notAdded: fresh.map(r => ({ id: r.id, reason: pasteText("refusedRow") })) } : out; }} />` : null}
  </div>`;
}

/** Props: client, onClose(), onOpenRoom(roomId), assistant (whether the Hub offers the room assistant; read from the list when not given). */
export function NewRoomDialog({ client = hubClient(), onClose, onOpenRoom, assistant, purposeSupported=false } = {}) {
  const [purpose,setPurpose]=useState("");
  const [name, setName] = useState(""), [people, setPeople] = useState([]), [agents, setAgents] = useState([]), [withAssistant, setWithAssistant] = useState(false);
  const [offered, setOffered] = useState(assistant === true), [busy, setBusy] = useState(false), [error, setError] = useState(""), [peopleNote, setPeopleNote] = useState("");
  const nameRef = useRef(null), sent = useRef(false);
  useEffect(() => {
    if (typeof assistant === "boolean") { setOffered(assistant); return; }
    let live = true;
    void client.roomList().then(r => { if (live) setOffered(r?.ok === true && r.me?.assistant === true); });
    return () => { live = false; };
  }, [client, assistant]);
  const create = async () => {
    if (sent.current || purposeSupported&&purposeCount(purpose)>200) return;
    const title = name.trim();
    if (!title) { setError(hroom("nameRequired")); nameRef.current?.focus(); return; }
    if ([...title].length > NAME_MAX) { setError(hn("nameTooLong")); nameRef.current?.focus(); return; }
    sent.current = true; setBusy(true); setError(""); setPeopleNote("");
    const ids = (kind, from = people) => from.filter(x => x.kind === kind).map(x => x.id);
    const r = await client.createRoom({ name: title, ...(purposeSupported?{purpose}:{}), people: ids("person"), teams: ids("team"), groups: ids("group"),
      agents: agents.filter(x => x.kind === "agent" && x.mine).map(x => x.id), assistant: offered && withAssistant });
    const roomId = r?.ok ? r.room?.id : null;
    if (!roomId) {
      sent.current = false; setBusy(false);
      // Nothing was created. Too many people: say how many, keep every pick. A group the directory could not read:
      // drop that group only.
      const group = r?.status === 503 && r.code === "group-unavailable" ? people.find(x => x.kind === "group" && x.id === r.group) : null;
      if (r?.status === 409 && r.code === "people-limit" && Number.isSafeInteger(r.people)) setPeopleNote(roomPeopleText(client).limit(r.people, r.limit ?? 100));
      else if (group) { setPeople(people.filter(x => x !== group)); setPeopleNote(hn("groupUnavailable", group.name)); }
      else setError(hn("createFailed"));
      return;
    }
    const others = agents.filter(x => x.kind === "agent" && !x.mine).map(x => x.id), teams = agents.filter(x => x.kind === "team-agents").map(x => x.id);
    // The room exists now: invitations are best effort, and the room's own list shows what was sent.
    if (others.length) await client.inviteToRoom(roomId, { agents: others });
    for (const team of teams) await client.inviteToRoom(roomId, { team });
    onOpenRoom?.(roomId); onClose?.();
  };
  const me = html`<li class="tag hub-room-me">${hroom("roleYou")} · ${hroom("roleManager")}</li>`;
  return html`<${Dialog} title=${hroom("newRoomTitle")} onClose=${() => onClose?.()} busy=${busy} cls="hub-room-new"
    actions=${html`<button type="button" class="btn" disabled=${busy} onClick=${() => onClose?.()}>${hroom("cancel")}</button>
      <button type="button" class="btn btn-primary" disabled=${busy||purposeSupported&&purposeCount(purpose)>200} onClick=${() => { void create(); }}>${hroom("create")}</button>`}>
    <form class="form" onSubmit=${(e) => { e.preventDefault(); void create(); }}>
      <label class="field"><span>${hroom("name")}</span>
        <input id="hubRoomName" ref=${nameRef} maxlength=${NAME_MAX} autocomplete="off" placeholder=${hroom("namePlaceholder")} value=${name}
          aria-invalid=${error === hroom("nameRequired") || error === hn("nameTooLong") ? "true" : "false"} onInput=${(e) => { setName(e.target.value); if (error) setError(""); }} /></label>
      ${purposeSupported?html`<${RoomPurposeField} value=${purpose} onValue=${setPurpose} disabled=${busy} />`:null}
      ${error ? html`<p class="note hub-room-new-error" role="alert">${error}</p>` : null}
      <${RoomPicker} client=${client} id="hubRoomPeople" alreadyLabel=${pasteText("alreadyListed")} kinds=${roomPeopleKinds(client)} label=${hroom("members")} placeholder=${roomPeopleText(client).placeholder}
        picked=${people} onChange=${(next) => { setPeople(next); setPeopleNote(""); }} fixed=${me} note=${peopleNote} />
      <${RoomPicker} client=${client} id="hubRoomAgents" kinds=${["agent", "team"]} label=${hn("agents")} placeholder=${hroom("addAgents")}
        picked=${agents} onChange=${setAgents} />
      ${offered ? html`<label class="check"><input id="hubRoomAssistant" class="s-ui-toggle" type="checkbox" role="switch" checked=${withAssistant}
        onChange=${(e) => setWithAssistant(e.target.checked)} /><span>${hroom("addAssistant")}</span></label>` : null}
    </form>
  </${Dialog}>`;
}
