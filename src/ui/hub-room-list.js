import { closedChatText } from "./hub-closed-chat-strings.js";
import { hi } from "./hub-agent-intro.js";
import {hp} from "./hub-personal-agent-strings.js";
// M-3092 (Hub rooms, track U): the Hub's conversation list, drawn as the Fleet chat draws its roster — the same row
// (`li.v-li > a.inst.v-inst`: avatar with its status dot, the name line and the second line), the same section head
// (`inst-head > side-label`, its count) and the same count badge (`nav-count`). docs/design/hub-rooms-ux.md §2:
// - two groups: 「房間」 (rooms: a square avatar with the name's first character, "3 人 · 12 個 Agent") and 「Agent」
//   (chats with one agent: a round avatar with the agent's presence dot, its owner's name; 「Hub 助理」 last, "Hub 提供");
// - unread first, then by the last message; archived ones last in their group; an unread @ to me is marked;
// - a list from a Hub without rooms yet (`limited`: today's chats) shows no dot and no unread — that Hub has neither;
// - S-145: 「最愛」 first, as the Fleet sidebar's favourites (#1664): starred from the row's menu, in the order starred or
//   moved (Edit), taken out of their own group; the same words, menu and marks (hub-room-favorites.js keeps them).
// Words: hub-room-strings.js (namespace hubRoom; #3850's flat keys).
import { html, useEffect, useLayoutEffect, useRef, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
// M-4523: a namespace (an older composer a tab kept has neither export: no mark, and the list still links).
import * as roomComposer from "./hub-room-composer.js";
import { firstCharacter, MAX_FAVORITES } from "/assets/instance-nav.js";
import { Menu } from "/assets/ui-menu.js";
import { Icon } from "/assets/ui-icons.js";
import "./hub-room-strings.js";
import { presenceDot } from "./hub-room-presence.js";
import { timeText } from "/assets/clock-text.js";

const tr = (key, ...a) => t(`hubRoom.${key}`, ...a);
// M-4523 (M-4431 item 12): a row whose room holds my unsent words (or files) says so before its second line.
register("hubRoomDraftMark", { en: { mark: "Draft" }, "zh-TW": { mark: "草稿" } });
const holdNow = () => globalThis.performance?.now?.() ?? Date.now();
/** M-4116: a row that can be marked read — unread or an @ to me, on a Hub with rooms (today's `limited` chats have no unread). */
export const unreadRow = (r) => !!r && !r.limited && !r.legacy && (Number(r.unread) > 0 || r.mentioned === true);
/** The Fleet sidebar's own words for favourites (view.*, with named values; agentRow.*): no Hub copy of them. */
const tv = (key, values = {}) => t(`view.${key}`).replace(/\{(\w+)\}/g, (m, k) => (k in values ? String(values[k]) : m));

/**
 * Today's room (GET /hub/v1/rooms from a Hub without rooms) as a list row — for a client older than this page, whose
 * rooms() answers today's items and has no roomList() (an open tab after an upgrade). The same mapping as
 * hub-client.js legacyRoom() (tests/hub-room-list-3092.test.ts keeps the two equal).
 */
export function listRoomOf(item) {
  if (!item || typeof item !== "object" || typeof item.id !== "string") return null;
  return { id: item.id, kind: "direct", name: String(item.exposureName || ""), people: 1, agents: 1, online: null, unread: 0,
    lastAt: Number.isFinite(item.lastAt) ? item.lastAt : 0, lastText: "", lastAuthor: "",
    agent: { ...(typeof item.intro==="string"?{intro:item.intro}:{}), ...(item.answerOnly?{answerOnly:true}:{}), exposureId: String(item.exposureId || ""), owner: { name: String(item.ownerName || "") }, presence: null }, limited: true, legacy: item };
}
/** The rooms list from whichever client this page has: roomList() when it can, else rooms() mapped by listRoomOf(). */
export function readRoomList(client) {
  if (typeof client.roomList === "function") return client.roomList();
  return client.rooms().then((r) => (r && r.ok ? { ...r, rooms: (Array.isArray(r.rooms) ? r.rooms : []).map(listRoomOf).filter(Boolean) } : r));
}

/** A room's counts, "3 人 · 12 個 Agent" / "1 person · 2 agents" — singular when one. */
export function countsLine(people, agents) {
  const p = Math.max(0, Number(people) || 0), a = Math.max(0, Number(agents) || 0);
  return `${p === 1 ? tr("peopleOne") : tr("peopleMany", String(p))} · ${a === 1 ? tr("agentsOne") : tr("agentsMany", String(a))}`;
}

const rank = (r) => (r.archived ? 2 : r.unread > 0 ? 0 : 1);
const order = (a, b) => rank(a) - rank(b) || (b.lastAt || 0) - (a.lastAt || 0) || String(a.name).localeCompare(String(b.name));

/**
 * The list's groups (spec §2): the favourites (S-145: `favs`, ids in their order), rooms, then the chats with one agent
 * (the Hub assistant's last). A favourite is in 「最愛」 only, not also in its own group. `q` filters by the name, an
 * agent's owner and the last line. → [{ key: "favorites" | "rooms" | "agents", items }] (an empty group is left out).
 */
export function groupRooms(rooms, q = "", favs = []) {
  const needle = String(q || "").trim().toLowerCase();
  const hit = (r) => !needle || [r.name, r.agent?.owner?.name, r.lastText].some((v) => String(v || "").toLowerCase().includes(needle));
  const all = (Array.isArray(rooms) ? rooms : []).filter((r) => r && typeof r.id === "string");
  const byId = new Map(all.map((r) => [r.id, r])), starred = new Set(Array.isArray(favs) ? favs : []);
  const list = all.filter((r) => !starred.has(r.id) && hit(r));
  const groups = [
    { key: "favorites", items: [...starred].map((id) => byId.get(id)).filter((r) => r && hit(r)) },
    { key: "rooms", items: list.filter((r) => r.kind === "group").sort(order) },
    { key: "agents", items: list.filter((r) => r.kind !== "group").sort((a, b) => (a.assistant ? 1 : 0) - (b.assistant ? 1 : 0) || order(a, b)) },
  ];
  return groups.filter((g) => g.items.length);
}

/** One row's view: its avatar, two lines, its count and @ mark. */
export function rowView(r) {
  const group = r.kind === "group", limited = r.limited === true;
  // Today's chats keep what their row said: closed, or a question waiting (the Fleet's working dot), else its owner.
  const closed = limited && r.legacy?.state === "closed", waiting = limited && !closed && r.legacy?.waiting === true;
  const line2 = r.lastRemoved ? tr(r.lastRemoved === "retention" ? "retentionShort" : "deletedSummary") : group ? [countsLine(r.people, r.agents),r.purpose].filter(Boolean).join(" · ")
    : closed ? t("hubChat.tagClosed") : waiting ? t("hubChat.waiting")
    : r.assistant ? hi("assistant") : [r.agent?.intro,r.agent?.answerOnly ? hp("answerOnlyAsker") : String(r.agent?.owner?.name || "")].filter(Boolean).join(" · ");
  return {
    title: r.assistant ? tr("hubAssistant") : String(r.name || ""), line2,
    avatar: { square: group, text: firstCharacter(r.assistant ? tr("hubAssistant") : String(r.name || "?")) || "?" },
    // The Hub assistant's dot is its own state (spec §10: 待命, or 暫時無法回答 when it can't answer): `presence` on its row.
    dot: group ? null : limited ? waiting ? "busy" : null : r.assistant ? presenceDot(r.presence || "idle")
      // The shared mapping (hub-room-presence.js, #3853); a row whose agent has no presence yet shows no dot (not "offline").
      : r.agent?.presence ? presenceDot(r.agent.presence) : null,
    closed,
    unread: limited ? 0 : Math.max(0, Number(r.unread) || 0), mentioned: !limited && r.mentioned === true, archived: r.archived === true || closed,
  };
}

const listTime = (ms) => {
  if (!ms) return "";
  const d = new Date(ms), now = new Date();
  return d.toDateString() === now.toDateString() ? timeText(d, { hour: "2-digit", minute: "2-digit" }) : d.toLocaleDateString(undefined, { month: "numeric", day: "numeric" });
};

/**
 * The groups as the Fleet roster draws them. `current`: the open room's id; `onGo(e, room)`: a row was chosen; `star`
 * (useRoomStar): the favourites — each row's menu stars it, Edit moves the starred ones (none: no menu, no 「最愛」).
 */
export function HubRoomRows({ rooms, folded = {}, onFold, q = "", current = null, href, onGo, star = null, onRemoveChat = null, onMarkRead = null }) {
  // A tab may still have the previous panel module. Keep disclosure usable there for this mount.
  const [localFold, setLocalFold] = useState({});
  if (!onFold) {
    folded = localFold;
    onFold = (key, value) => setLocalFold(prev => ({ ...prev, [key]: value }));
  }
  const [expanded, setExpanded] = useState(false);
  // M-4523: drawn again when a room starts or stops holding a draft (not on each key typed in the open room).
  const [, marks] = useState(0);
  useEffect(() => roomComposer.watchHubDraftMarks?.(() => marks((n) => n + 1)), []);
  // M-4116: a row's menu also opens as the Fleet sidebar's does (instance-nav.js contextEvents): right-click, the ContextMenu
  // key or Shift+F10, and a 500 ms touch hold (a move of more than 8 px or a scroll cancels it; the hold's click is swallowed).
  const [context, setContext] = useState(null);
  const hold = useRef(null), heldClick = useRef(null), contextId = useRef(0);
  const cancelHold = () => { if (hold.current) clearTimeout(hold.current.timer); hold.current = null; };
  useLayoutEffect(() => {
    const scroll = () => cancelHold();
    window.addEventListener("scroll", scroll, true);
    return () => { cancelHold(); window.removeEventListener("scroll", scroll, true); };
  }, []);
  const openContext = (id, event) => {
    event.preventDefault(); event.stopPropagation(); cancelHold();
    const row = event.currentTarget.closest?.("[data-room]") || event.currentTarget;
    const anchor = row.querySelector("a.inst");
    if (!anchor) return;
    anchor.focus({ preventScroll: true });
    setContext({ room: id, anchor, id: ++contextId.current });
  };
  const contextEvents = (id, on) => (!on ? {} : {
    onContextMenu: (event) => openContext(id, event),
    onKeyDown: (event) => { if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) openContext(id, event); },
    onPointerDown: (event) => {
      cancelHold();
      if (event.pointerType !== "touch" || (event.button != null && event.button !== 0) || event.target.closest?.("button")) return;
      const currentTarget = event.currentTarget, x = event.clientX, y = event.clientY;
      hold.current = { x, y, timer: setTimeout(() => {
        hold.current = null;
        if (!currentTarget.isConnected) return;
        heldClick.current = { id, pointerId: event.pointerId, until: holdNow() + 1000 };
        openContext(id, { currentTarget, preventDefault() {}, stopPropagation() {} });
      }, 500) };
    },
    onPointerMove: (event) => { const h = hold.current; if (h && (Math.abs(event.clientX - h.x) > 8 || Math.abs(event.clientY - h.y) > 8)) cancelHold(); },
    onPointerUp: cancelHold, onPointerCancel: cancelHold, onDragStart: cancelHold,
    onClickCapture: (event) => { if (heldClick.current?.id === id && holdNow() < heldClick.current.until && (!event.target.closest?.("[role=menu],dialog") || event.pointerId === heldClick.current.pointerId)) { heldClick.current = null; event.preventDefault(); event.stopPropagation(); } },
  });
  const listed = rooms.filter(r => !r.hiddenFromList);
  const archived = r => r.kind === "direct" && (r.archived || r.legacy?.state === "closed");
  const countArchived = listed.filter(archived).length;
  const visible = expanded ? listed : listed.filter(r => !archived(r));
  const favs = star ? star.ids : [];
  const section = ({ key, items }) => {
    const closed = folded[key] === true;
    const label = tr(key === "rooms" ? "roomsGroup" : "agentsGroup");
    const unread = closed ? items.reduce((sum, r) => sum + (unreadRow(r) ? Math.max(0, Number(r.unread) || 0) : 0), 0) : 0;
    const mentioned = closed && items.some(r => unreadRow(r) && r.mentioned);
    const name = [label, items.length, unread && tr("unreadN", String(unread)), mentioned && tr("mentionedYou")].filter(Boolean).join(", ");
    return html`<div key=${key} class="hub-room-group" data-group=${key}>
      <h2 class="inst-head hub-section-heading"><button type="button" class="hub-section-toggle"
        aria-label=${name} aria-expanded=${closed ? "false" : "true"} onClick=${() => onFold(key, !closed)}>
        <${Icon} name="chevron" size=${14} /><span class="side-label">${label}</span>
        ${mentioned ? html`<span class="hub-room-at" title=${tr("mentionedYou")}>@</span>` : null}
        ${unread ? html`<span class="nav-count" title=${tr("unreadN", String(unread))}>${unread > 99 ? "99+" : unread}</span>` : null}
        <span class="count">${items.length}</span>
      </button></h2>
      ${closed ? null : html`<ul class="hub-rooms" role="list">${items.map((r) => row(r, false, 0, 0))}</ul>`}
    </div>`;
  };
  const filtered = !!String(q || "").trim();
  // #1664's focus rule: after a star or a move the row is drawn elsewhere — its menu button gets the focus back.
  // (The phone's home list and the sidebar can both be in the page: the one on screen.)
  const focusRow = useRef(null);
  useLayoutEffect(() => {
    if (!focusRow.current || typeof document === "undefined") return;
    const id = focusRow.current;
    focusRow.current = null;
    const btn = [...document.querySelectorAll(".hub-rooms > [data-room] > .inst-row-menu > button")]
      .find((el) => el.parentElement.parentElement.getAttribute("data-room") === id && el.offsetParent !== null);
    btn?.focus();
  });
  const styledMenus = typeof getComputedStyle === "function" && typeof document !== "undefined"
    && getComputedStyle(document.documentElement).getPropertyValue?.("--agent-menu-version")?.trim() === "1";
  // The row's ⋯ is the Fleet's 28px row-menu button (`.inst-row-menu > .icon-btn`); `icon-btn-row` names it as its own kind
  // beside the page's 36px icon buttons (the Hub UI gate: one height per button kind).
  const row = (r, fav, i, count) => {
    const v = rowView(r), on = current === r.id, starred = favs.includes(r.id), full = !starred && favs.length >= MAX_FAVORITES;
    const items = star ? [
      { key: "favorite", label: t(`agentRow.${starred ? "remove" : "add"}`), icon: "star", disabled: full, iconClass: starred ? "menu-starred" : undefined,
        title: full ? tv("favFull", { max: MAX_FAVORITES }) : undefined, onSelect: () => { focusRow.current = r.id; star.toggle(r.id); } },
      ...(fav && star.editing ? [
        { key: "up", label: tv("favUp", { name: v.title }), icon: "up", disabled: filtered || i === 0,
          title: filtered ? tv("favFiltered") : tv("favUp", { name: v.title }), onSelect: () => { if (!filtered) { focusRow.current = r.id; star.move(r.id, -1); } } },
        { key: "down", label: tv("favDown", { name: v.title }), icon: "down", disabled: filtered || i === count - 1,
          title: filtered ? tv("favFiltered") : tv("favDown", { name: v.title }), onSelect: () => { if (!filtered) { focusRow.current = r.id; star.move(r.id, 1); } } },
      ] : []),
    ] : [];
    const chat = r.legacy || r;
    if (onMarkRead && unreadRow(r)) items.unshift({ key: "markRead", label: tr("markRead"), icon: "check", onSelect: () => onMarkRead([r]) });
    const closedDirect = r.kind === "direct" && chat.state === "closed";
    const subtitle = closedDirect
      ? (r.limited ? v.line2 : [t("hubChat.tagClosed"), v.line2].filter(Boolean).join(" · "))
      : v.archived ? `${tr("archived")} · ${v.line2}` : v.line2;
    // M-4523: the open room's draft is in its own box; any other room's shows here — 「草稿」, then its words (else the line).
    const draft = on ? null : roomComposer.hubRoomDraft?.(r.id) || null, draftText = draft ? draft.text.replace(/\s+/g, " ").trim() : "";
    if (onRemoveChat && r.kind === "direct" && (chat.grantId || r.assistant)) {
      items.push({ key: "removeChat", label: closedChatText("remove"), onSelect: () => onRemoveChat(chat) });
    }
    return html`<li key=${r.id} class="v-li two-line" data-room=${r.id} ...${contextEvents(r.id, items.length > 0)}>
        <a data-hub-dock=${r.id} class=${`inst v-inst${on ? " active" : ""}${starred ? " inst-favorite" : ""}${v.archived ? " hub-room-archived" : ""}`} href=${href(r)} aria-current=${on ? "page" : undefined}
          onClick=${(e) => onGo(e, r)}>
          <span class=${`av${v.avatar.square ? " av-square" : ""}`}><span class="av-text" aria-hidden="true">${v.avatar.text}</span>${v.dot
            ? html`<span class=${`av-dot dot ${v.dot}`} aria-hidden="true"></span>` : null}</span>
          <span class="inst-text"><span class="inst-line"><span class="inst-name" title=${v.title}>${v.title}</span><span class="v-meta">${listTime(r.lastAt)}</span></span>
            <span class="inst-line inst-line2">${draft ? html`<span class="hub-room-draft">${t("hubRoomDraftMark.mark")}</span>` : null}<span class=${`inst-alt${r.agent?.answerOnly && !draftText?" hub-answer-only-note":""}`} title=${(draftText || v.line2) || undefined}>${draftText || subtitle}</span>
              ${v.mentioned ? html`<span class="hub-room-at" title=${tr("mentionedYou")}>@</span>` : null}
              ${v.unread ? html`<span class="nav-count" title=${tr("unreadN", String(v.unread))}>${v.unread > 99 ? "99+" : v.unread}</span>` : null}</span></span>
        </a>${items.length ? html`<${Menu} cls=${`inst-workspace inst-row-menu agent-menu${starred ? " is-favorite" : ""}`} fit=${true} topLayer=${true}
          ownerKey=${r.id} label=${t("agentRow.actions", v.title)} items=${items} triggerClass="icon-btn icon-btn-row"
          trigger=${styledMenus ? html`<span class="inst-menu-star" aria-hidden="true">${starred ? html`<${Icon} name="star" size=${14} />` : null}</span><span class="inst-menu-more" aria-hidden="true"><${Icon} name="more" size=${16} /></span>` : undefined} />` : null}
        ${items.length && context?.room === r.id ? html`<${Menu} key=${context.id} cls="agent-menu hub-room-context" fit=${true} topLayer=${true} ownerKey=${r.id}
          label=${t("agentRow.actions", v.title)} items=${items.map((it) => ({ ...it, onSelect: () => { setContext(null); it.onSelect(); } }))} context=${{ ...context, onClose: () => setContext(null) }} />` : null}</li>`;
  };
  // M-4116: 「全部標為已讀」 heads the list while any row it shows has unread (the filter does not narrow it: all of them).
  const unreadRows = onMarkRead ? listed.filter(unreadRow) : [];
  const readAll = unreadRows.length ? html`<div class="hub-read-all"><button type="button" class="chip-btn icon-only hub-read-all-btn" onClick=${() => onMarkRead(unreadRows)}>
    <${Icon} name="check" size=${12} />${tr("markAllRead")}</button></div>` : null;
  return html`${readAll}${groupRooms(visible, q, favs).map((g) => g.key === "favorites"
    // #1664: 最愛 — always open, its rows moved with ↑ ↓ in Edit, named in the page's language.
    // Its head is drawn as its neighbours' (「房間」, 「Agent」), with the Fleet's star before the name and its Edit after the count.
    ? html`<div key=${g.key} class=${`hub-room-group hub-room-favs${star?.editing ? " fav-editing" : ""}`} data-group="favorites" role="group" aria-label=${tv("favorites")}>
      <div class="inst-head fav-head"><h2 class="side-label"><${Icon} name="star" size=${12} cls="fav-mark" />${tv("favorites")}</h2><span class="count">${g.items.length}</span>
        ${g.items.length > 1 ? html`<button type="button" class="chip-btn fav-edit" aria-pressed=${star.editing ? "true" : "false"} onClick=${() => star.setEditing(!star.editing)}>
          ${star.editing ? tv("favDone") : html`<${Icon} name="star" size=${12} />${tv("favEdit")}`}</button>` : null}</div>
      <ul class="hub-rooms" role="list">${g.items.map((r, i) => row(r, true, i, g.items.length))}</ul></div>`
    : section(g))}
    ${countArchived ? html`<button type="button" class="side-row" aria-expanded=${expanded} onClick=${() => setExpanded(!expanded)}>${closedChatText(expanded ? "hide" : "show", String(countArchived))}</button>` : null}`;
}
