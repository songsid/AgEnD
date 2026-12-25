import { personLink } from "./hub-person.js";
import { hs } from "./hub-room-settings-strings.js";
import {rp} from "./hub-room-purpose.js";
import { hi } from "./hub-agent-intro.js";
// Hub rooms, the right-hand members panel (docs/design/hub-rooms-ux.md section 5): the people, the agents in presence
// order, the room assistant, who can see what, and (for a room manager) the way to Room settings. Clicking an agent
// opens a small card: @ it here, chat with it one-to-one (only when I may ask it), and, for a manager, remove it.
// The dots use the Fleet sidebar's colours (.dot ok / busy / warn / off), so a state reads the same in both.
// The shell owns the room's detail (and reads it again on member.changed); this panel applies presence.changed in place.
import { html, useEffect, useMemo, useRef, useState } from "/assets/app-html.js";
import { lang, register, t } from "/assets/app-i18n.js";
register("hubExternalMembers",{
  "en": {
    "externalRoom": "External agents allowed in this room"
  },
  "zh-TW": {
    "externalRoom": "這個房間允許的外部 Agent"
  }
});
import { hubClient } from "./hub-client.js";
import { hm } from "./hub-room-members-strings.js";
import { hroom } from "./hub-room-strings.js";
import { agentPictureSrc, collapse, headerCounts, presenceDot, presenceView, sortAgents } from "./hub-room-presence.js";
import { hn, linkRoomsU2Css } from "./hub-room-new-strings.js";
import { roomSource, RoomSourceMark } from "./hub-room-source.js";
import { firstCharacter } from "/assets/grapheme.js";

linkRoomsU2Css();

const AGENTS_SHOWN = 8;
/**
 * M-3533 M1 (docs/design/hub-office-visit.md §2.6): past this many people and agents together, the list is compact — a
 * summary line, a filter, one line a row, the people not online folded, the agents grouped by owner (folded). A smaller
 * room keeps today's list.
 */
export const COMPACT_OVER = 12;

/** M1: a member matches the filter by its name or (an agent) its owner's, ignoring case. */
export const memberMatches = (m, q) => { const s = String(q || "").trim().toLocaleLowerCase(); return !s || `${m.name || ""} ${m.owner?.name || ""}`.toLocaleLowerCase().includes(s); };

/**
 * M1: the agents by owner — keyed by the owner's id (two owners of one name are two groups), named by their name; my own
 * group first, then the owners by name in the viewer's language (a group does not move as its agents start and stop).
 * Within a group, the list's own order (presence).
 */
export function byOwner(agents, locale = undefined) {
  const groups = new Map();
  for (const m of agents) {
    const key = String(m.owner?.id || `name:${m.owner?.name || ""}`);
    if (!groups.has(key)) groups.set(key, { key, owner: String(m.owner?.name || ""), mine: m.owner?.mine === true, agents: [] });
    groups.get(key).agents.push(m);
  }
  return [...groups.values()].sort((a, b) => (Number(b.mine) - Number(a.mine)) || a.owner.localeCompare(b.owner, locale) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/** M1: people in a stable order — me first, then by name in the viewer's language, the member id breaking a tie. */
export function peopleOrder(people, meId, locale = undefined) {
  return [...people].sort((a, b) => (Number(b.id === meId) - Number(a.id === meId)) || String(a.name || "").localeCompare(String(b.name || ""), locale)
    || (String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0));
}

/**
 * The dot class and words for one member, from the shared rooms presence mapping (hub-room-presence.js: reason codes,
 * known notes in the viewer's language, the same online count as the list). Only two things are this panel's own: a
 * person added before their first Hub sign-in (they see the room when they first sign in), and the assistant's idle
 * row reading 「待命 · Hub 提供」.
 */
export function memberStatus(m) {
  if (m.kind === "person" && m.signedIn === false) return { dot: "off", text: hn("neverSignedIn") };
  const v = presenceView(m);
  const word = m.kind === "assistant" && v.word === "stIdle" ? hroom("assistantIdleHub") : hroom(v.word);
  const note = v.noteKey ? hroom(v.noteKey) : v.noteText;
  // M-3137 (versions spec §2.4): an agent whose Fleet needs an AgEnD update says whom to ask, not only whose it is.
  return { dot: presenceDot(v.dot), text: note ? `${word} · ${note}` : word, ...(v.word === "needsUpdate" ? { update: true } : {}) };
}

const LUM = (hex) => { const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
const RATIO = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
const INK_DARK = "#111111", INK_LIGHT = "#ffffff";
const GRAPHEME = typeof Intl !== "undefined" && typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;
/** Exactly one grapheme (one emoji, with its modifiers and joiners), else "": a longer label never fills a 20 px disc. */
function oneGrapheme(text) {
  const parts = GRAPHEME ? [...GRAPHEME.segment(text)] : Array.from(text);
  return parts.length === 1 ? text : "";
}

/**
 * M-3533 R2a: an agent's avatar as its owner's Fleet shows it — its persona emoji, else its initial — on its identity
 * colour (the room detail's `look`, from the owner's catalog), else on the default tint. An emoji label longer than one
 * character (the catalog allows 64 bytes) is not drawn: the initial instead. Text on the colour is whichever of the two
 * inks actually painted (#111111, white) has the higher contrast on it.
 */
export function agentAvatar(m) {
  const color = typeof m?.look?.color === "string" && /^#[0-9a-f]{6}$/i.test(m.look.color) ? m.look.color.toLowerCase() : null;
  const emoji = typeof m?.look?.emoji === "string" ? oneGrapheme(m.look.emoji.trim()) : "";
  const lum = color ? LUM(color) : null;
  return { color, text: emoji || firstCharacter(m?.name || "") || "?", emoji: !!emoji, ink: lum === null ? null : (RATIO(lum, LUM(INK_LIGHT)) >= RATIO(lum, LUM(INK_DARK)) ? INK_LIGHT : INK_DARK) };
}
/**
 * The avatar in the row (the emoji or initial drawn from `data-av`, so the row's text is still the name alone), in the
 * slot M-3256's source badge had: every agent row's badge was the same logo, so the avatar now says "an agent" (people's
 * rows have none) and the source is said by the row's title, its accessible name and the agent's card (the design check).
 */
function AgentAvatar({ m, roomId = null }) {
  // R2b: the disc its owner's sidebar shows, filling the circle as there (instance-nav.js .av img); one that fails to load
  // gives the R2a avatar back.
  const src = agentPictureSrc(roomId, m?.id, "disc", m?.look?.disc), [broken, setBroken] = useState(null);
  const elRef = useRef(null);
  const showPic = !!(src && broken !== src);
  const a = showPic ? null : agentAvatar(m);
  const color = a?.color || null, ink = a?.ink || null;
  // The colour goes in through the CSSOM (no style attribute: the dashboard's CSP, web-csp-1300).
  useEffect(() => {
    const el = elRef.current;
    if (!el?.style) return;
    if (color) { el.style.setProperty("--av", color); el.style.setProperty("--av-ink", ink); }
    else { el.style.removeProperty("--av"); el.style.removeProperty("--av-ink"); }
  }, [showPic, color, ink]);
  if (showPic) return html`<span class="hub-agent-av pic" aria-hidden="true"><img src=${src} alt="" loading="lazy" decoding="async" onError=${() => setBroken(src)} /></span>`;
  return html`<span class=${`hub-agent-av${a.emoji ? " emoji" : ""}${a.color ? "" : " neutral"}`} aria-hidden="true" data-av=${a.text} ref=${elRef}></span>`;
}

/** 「林小華的 Agent」, but 「Alex 的 Agent」: a name ending in a Latin letter or digit takes a space before 的 (Lumen). */
export function ownerAgent(name) {
  return hm(/[A-Za-z0-9]$/.test(name) ? "ownerAgentLatin" : "ownerAgent", name);
}

/**
 * The panel, in the right rail of a group room. Props (one mount line in the shell):
 * - client;
 * - roomId;
 * - detail: the shell's own GET /hub/v1/rooms/:id answer { room, me: { id?, role }, members, settings, invited }. The
 *   shell reads it again on member.changed, so it is not read here. Only presence.changed is applied here, in place,
 *   until the next detail;
 * - onMention(member): puts 「@name 」 in the composer;
 * - onOpenChat(member): opens the one-to-one, offered only for an agent whose member row says `canAsk`;
 * - onSettings();
 * - compact (M1): true / false for that list whatever the size; absent, a room over COMPACT_OVER gets the compact one;
 * - purposeCard (M-4170): the page shows the purpose card (with its own "Add a purpose"), so no second one here; a set
 *   purpose is still shown.
 */
export function RoomMembersPanel({ client = hubClient(), roomId, detail, onMention, onOpenChat, onSettings, onAddAgents, compact: force = undefined, focus = null, purposeCard = false, livePresence = false } = {}) {
  const [presence, setPresence] = useState({}), [open, setOpen] = useState(null), [expanded, setExpanded] = useState(false);
  // M-3565: `focus` ({ id, n }: a message's agent name pressed): that agent's card open, its owner's group unfolded, in view.
  useEffect(() => {
    if (!focus || !focus.id) return;
    // Always in view: no filter left hiding it, the list unfolded past its first rows (#4389 review); then its card.
    setQ(""); setExpanded(true); setOpen(focus.id);
    const t = setTimeout(() => { try { document.querySelector(`.hub-room-members [data-member="${CSS.escape(focus.id)}"]`)?.scrollIntoView({ block: "nearest" }); } catch { /* none */ } }, 0);
    return () => clearTimeout(t);
  }, [focus && focus.n]);
  const [busy, setBusy] = useState(false), [failed, setFailed] = useState(false), [gone, setGone] = useState({}), [q, setQ] = useState("");
  const memberByIdRef = useRef(new Map());
  useEffect(() => {
    setPresence((old) => (Object.keys(old).length ? {} : old));
    setGone((old) => (Object.keys(old).length ? {} : old));
  }, [detail]);
  useEffect(() => {
    if (livePresence) return () => {};
    return client.subscribeRooms?.({
      // The whole state each time: presence, its reason code and note. One the event omits is cleared (undefined), so a
      // stale reason or note never outlives the presence it came with. Deduplicate unchanged/unknown presence events (M-4849 W2-10).
      "presence.changed": (e) => {
        if (e?.roomId !== roomId || typeof e.memberId !== "string") return;
        const base = memberByIdRef.current.get(e.memberId);
        if (!base) return;
        const nextP = e.presence, nextR = e.presenceReason ?? undefined, nextN = e.presenceNote ?? undefined;
        setPresence((old) => {
          const cur = old[e.memberId] || base;
          if (cur.presence === nextP && (cur.presenceReason ?? undefined) === nextR && (cur.presenceNote ?? undefined) === nextN) return old;
          return { ...old, [e.memberId]: { presence: nextP, presenceReason: nextR, presenceNote: nextN } };
        });
      },
    }) ?? (() => {});
  }, [client, roomId, livePresence]);
  const locale = lang();
  const derived = useMemo(() => {
    const byId = new Map();
    if (Array.isArray(detail?.members)) for (const m of detail.members) if (m && typeof m.id === "string") byId.set(m.id, m);
    memberByIdRef.current = byId;
    if (!detail || !Array.isArray(detail.members)) return null;
    const role = detail.me?.role === "manager" ? "manager" : "member";
    const meId = detail.me?.id;
    const members = detail.members.filter(m => m && !gone[m.id]).map(m => presence[m.id] ? { ...m, ...presence[m.id] } : m);
    const personRank = (m) => m.id === meId ? 0 : m.presence === "online" ? 1 : 2;
    const people = members.filter(m => m.kind === "person").sort((a, b) => personRank(a) - personRank(b));
    const external = members.filter(m => m.kind === "external");
    const agents = sortAgents(members), heads = headerCounts(members);
    const assistant = members.find(m => m.kind === "assistant");
    const orderedPeople = peopleOrder(people, meId, locale);
    const onlinePeople = [], offlinePeople = [];
    for (const m of orderedPeople) {
      if (m.id === meId || m.presence === "online") onlinePeople.push(m);
      else offlinePeople.push(m);
    }
    const owners = byOwner(agents, locale);
    return { role, meId, members, people, external, agents, heads, assistant, onlinePeople, offlinePeople, owners };
  }, [detail, presence, gone, locale]);
  if (!derived) return html`<aside class="hub-room-members" aria-busy="true"></aside>`;
  const { meId, people, external, agents, heads, assistant, onlinePeople, offlinePeople, owners } = derived;
  const manager = derived.role === "manager";
  const fold = collapse(agents, AGENTS_SHOWN), shown = expanded ? agents : fold.shown;
  const remove = async (m) => {
    setBusy(true); setFailed(false);
    const r = await client.removeRoomMember(roomId, m.id);
    setBusy(false);
    if (r?.ok) { setOpen(null); setGone(old => ({ ...old, [m.id]: true })); }   // the shell reads the room again on member.changed
    else setFailed(true);
  };
  // `compact` true / false: that list whatever the room's size (the classic list's own tests); by default, by size.
  const compact = typeof force === "boolean" ? force : people.length + agents.length > COMPACT_OVER;
  // An agent's second line names whose it is beside its state (「處理中 · 林小華的 Agent」), always shown, not only on hover.
  // M1: in a compact list a row is one line — the name, its state — and the owner and introduction move into its card.
  const row = (m, extra = null, preStatus = null, preSource = null) => {
    const v = preStatus || memberStatus(m), owner = !compact && (m.kind === "agent" || m.kind === "later") && m.owner?.name ? (v.update ? hm("askOwner", m.owner.name) : ownerAgent(m.owner.name)) : "";
    // R2a: an agent's avatar takes the source mark's slot (the source in the row's title, accessible name and card). The
    // room assistant has the sidebar's 「Hub 助理」 disc (its first character, "H"), so the column lines up.
    const agentRow = m.kind === "agent" || m.kind === "later";
    const mark = agentRow ? html`<${AgentAvatar} m=${m} roomId=${roomId} />` : m.kind === "assistant" ? html`<${AgentAvatar} m=${{ name: hroom("hubAssistant") }} />` : html`<${RoomSourceMark} source=${preSource || roomSource(m)} decorative=${true} />`;
    return html`<span class="hub-member-name">${mark}${m.kind === "person" ? personLink(m.id, m.name, roomId) : m.name}${extra}</span><span class="hub-member-state"><span class=${`dot ${v.dot}`} aria-hidden="true"></span><span>${v.text}</span>${owner ? html`<span class="hub-member-owner">${"\u00a0"}· ${owner}</span>` : null}</span>${!compact&&(m.intro||m.kind==="assistant")?html`<small class="note">${m.kind==="assistant"?hi("assistant"):m.intro}</small>`:null}`;
  };
  const person = (m) => html`<li class="hub-member" key=${m.id}>${row(m, html`${m.id === meId ? html` <span class="tag">${hroom("roleYou")}</span>` : null}${m.role === "manager" ? html` <span class="tag">${hroom("roleManager")}</span>` : null}`)}</li>`;
  const agentItem = (m) => {
    const st = memberStatus(m), src = roomSource(m), srcLabel = src?.label || "";
    return html`<li class="hub-member hub-member-agent" key=${m.id} data-member=${m.id}>
        <button type="button" class="hub-member-open" title=${srcLabel} aria-label=${`${m.name}. ${st.text}. ${srcLabel}`} aria-expanded=${open === m.id} onClick=${() => { setFailed(false); setOpen(open === m.id ? null : m.id); }}>${row(m, null, st, src)}</button>
        ${open === m.id ? html`<div class="hub-member-card" role="group" aria-label=${m.name}>
          <strong>${m.name}</strong>${m.intro?html`<p class="note">${m.intro}</p>`:null}${m.owner?.name ? html`<small class="note">${hm("ownerOf", m.owner.name)}</small>` : null}
          <small class="note hub-source-explanation">${srcLabel}</small>
          <small class="note">${st.text}</small>
          <div class="field-row">
            <button type="button" class="btn" onClick=${() => { setOpen(null); onMention?.(m); }}>${hroom("mentionHere")}</button>
            ${m.canAsk === true ? html`<button type="button" class="btn" onClick=${() => { setOpen(null); onOpenChat?.(m); }}>${hroom("chatOneToOne")}</button>` : null}
            ${manager ? html`<button type="button" class="btn btn-danger" disabled=${busy} onClick=${() => remove(m)}>${hroom("removeFromRoom")}</button>` : null}
          </div>
          ${failed ? html`<p class="note" role="alert">${hm("removeFailed")}</p>` : null}
        </div>` : null}
      </li>`;
  };
  // M1: the compact list (§2.6) — the summary, the filter, who is online, the rest folded; the agents by owner, folded.
  // A filter opens every group with a match and shows only the matches; the summary keeps the room's counts, and the two
  // headings say how many match of how many (the leader, #4366: clear that the list is filtered).
  const compactList = () => {
    const filtering = !!q.trim();
    const on = filtering ? onlinePeople.filter((m) => memberMatches(m, q)) : onlinePeople;
    const off = filtering ? offlinePeople.filter((m) => memberMatches(m, q)) : offlinePeople;
    const groups = filtering ? owners.map((g) => ({ ...g, shown: g.agents.filter((m) => memberMatches(m, q)) })).filter((g) => g.shown.length)
      : owners.map((g) => ({ ...g, shown: g.agents }));
    return html`<p class="note hub-members-sum">${hm("summary", people.length, onlinePeople.length, agents.length, owners.length)}</p>
    <input class="hub-members-filter" type="search" value=${q} placeholder=${hm("filter")} aria-label=${hm("filterLabel")} onInput=${(e) => setQ(e.target.value)} />
    ${filtering && !on.length && !off.length && !groups.length ? html`<p class="note hub-members-none" role="status">${hm("noMatch")}</p>` : null}
    <section class="hub-members-people"><h4>${filtering ? hm("membersMatch", on.length + off.length, people.length) : heads.member}</h4>
      ${on.length ? html`<ul>${on.map(person)}</ul>` : null}
      ${off.length ? html`<details class="hub-member-group hub-members-offline" open=${filtering}><summary>${hm("notOnline", off.length)}</summary><ul>${off.map(person)}</ul></details>` : null}
    </section>
    ${agents.length ? html`<section><h4>${filtering ? hm("agentsMatch", groups.reduce((n, g) => n + g.shown.length, 0), agents.length) : heads.agent}</h4>
      ${groups.map((g) => html`<details class="hub-member-group hub-members-owner" key=${g.key} open=${filtering || (!!focus && g.agents.some((a) => a.id === focus.id))}><summary>${hm("ownerGroup", g.owner || hm("noOwner"), filtering ? g.shown.length : g.agents.length)}</summary><ul>${g.shown.map(agentItem)}</ul></details>`)}
    </section>` : null}`;
  };
  const purposeAction = manager && !purposeCard && client.roomPurposeV1 === true && typeof detail.room?.purpose === "string"
    ? html`<button type="button" class="btn btn-link hub-room-purpose-edit" onClick=${() => onSettings?.()}>${rp(detail.room.purpose ? "edit" : "add")}</button>`
    : null;
  return html`<aside class=${`hub-room-members${compact ? " compact" : ""}`}>
    ${detail.room?.purpose ? html`<section class="hub-room-purpose-panel"><h4>${rp("title")}</h4><p>${detail.room.purpose}</p>${purposeAction}</section>` : purposeAction}
    ${external.length?html`<section><h4>${t("hubExternalMembers.externalRoom")}</h4><ul>${external.map(a=>html`<li key=${a.id}>${[a.name,a.owner?.name].filter(Boolean).join(" · ")}</li>`)}</ul></section>`:null}
    ${compact ? compactList() : html`<section><h4>${heads.member}</h4>
      <ul>${people.map(person)}</ul>
    </section>
    ${agents.length||external.length ? null : html`<section class="hub-room-no-agents"><h4>${hm("agents")}</h4><p class="note">${!manager && detail.settings?.membersCanAddOwnAgents === true ? hs("noAgentsMember") : hm("noAgents")}</p></section>`}
    ${agents.length ? html`<section><h4>${heads.agent}</h4>
      <ul>${shown.map(agentItem)}</ul>
      ${fold.rest ? html`<button type="button" class="btn btn-link hub-members-more" onClick=${() => setExpanded(!expanded)}>${expanded ? hm("fewer") : hroom("moreN", fold.rest)}</button>` : null}
    </section>` : null}`}
    ${assistant ? html`<section><ul><li class="hub-member hub-member-assistant">${row({ ...assistant, name: hroom("roomAssistant") })}</li></ul></section>` : null}
    <section class="hub-room-who"><h4>${hroom("whoSees")}</h4><p class="note">${hroom("whoSeesRoom")}</p></section>
    ${!manager && detail.settings?.membersCanAddOwnAgents === true && detail.room?.archived !== true && typeof client.roomOwnAgentCandidates === "function" ? html`<button type="button" class="btn btn-link hub-room-own-agents-link" onClick=${() => onAddAgents?.()}>${hs("addOwnAgents")}</button>` : null}
    ${manager ? html`<button type="button" class="btn btn-link hub-room-settings-link" onClick=${() => onSettings?.()}>${hroom("roomSettings")}</button>` : null}
  </aside>`;
}
