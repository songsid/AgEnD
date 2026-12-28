import { html, useEffect, useRef, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { guestPage } from "/assets/app-store.js";
import * as prefs from "/assets/app-prefs.js";

register("quick", {
  en: {
    title: "Quick replies", add: "Save a quick reply", team: "Team: {name}",
    edit: "Edit", insert: "Put in the message box", remove: "Remove", up: "Move up", down: "Move down",
    save: "Save", cancel: "Cancel",
    limits: "Save up to {0} messages, each up to 2,000 characters. Slash commands aren’t supported.",
    error: "Couldn’t save quick replies. Try again.",
    limitLabel: "Quick replies per list", limitNote: "Applies to every agent and team.",
    over: "This list has more than {0} replies. Remove some to add new ones.",
  },
  "zh-TW": {
    title: "常用訊息", add: "儲存常用訊息", team: "團隊：{name}",
    edit: "編輯", insert: "放入訊息輸入框", remove: "移除", up: "上移", down: "下移",
    save: "儲存", cancel: "取消",
    limits: "最多可儲存 {0} 則訊息，每則最多 2,000 個字元。不支援斜線指令。",
    error: "無法儲存常用訊息，請再試一次。",
    limitLabel: "每個清單的常用訊息數", limitNote: "套用到所有 Agent 和團隊。",
    over: "這個清單超過 {0} 則，移除一些才能新增。",
  },
});
const word = (key, ...args) => t("quick." + key, ...args);
const valid = text => text.trim() && !text.trimStart().startsWith("/") && [...text].length <= 2000;

export function replyKey(lists, agent, teams = []) {
  const own = "agent:" + agent;
  if (!lists || lists[own]?.length) return own;
  const team = Array.isArray(teams) && teams.find(name => lists["team:" + name]?.length);
  return team ? "team:" + team : own;
}

export function useReplyLists() {
  const source = prefs.quickReplies;
  const [lists, setLists] = useState(() => source?.current());
  useEffect(() => {
    const sync = () => setLists(source?.current());
    const off = prefs.onPrefsChanged(sync);
    sync();
    return off;
  }, []);
  return lists;
}

export function QuickSettings({ scope }) {
  const lists = useReplyLists();
  return lists ? html`<${QuickReplies} scope=${scope} lists=${lists} settings=${true} />` : null;
}

const empty = [];
/** M-4755: the admin's fleet-wide limit per list (1–10), saved at once like the lists themselves. */
function LimitPicker({ limit }) {
  const [saving, busy] = useState(false), [error, fail] = useState(false);
  const pick = async (e) => {
    const n = Number(e.currentTarget.value);
    busy(true); fail(false);
    if (!(await prefs.quickReplies.setLimit(n))) fail(true);
    busy(false);
  };
  return html`<div class="qr-limit"><label>${word("limitLabel")} <select value=${String(limit)} disabled=${saving} onChange=${pick}>
      ${Array.from({ length: 10 }, (_, i) => html`<option key=${i} value=${String(i + 1)}>${i + 1}</option>`)}</select></label>
    <small>${word("limitNote")}</small>${error ? html`<span role="alert">${word("error")}</span>` : null}</div>`;
}
export function QuickReplies({ scope, lists, addRef, settings = false, draft = "", store, target, insert, blocked }) {
  const source = prefs.quickReplies;
  const items = lists?.[scope] ?? empty;
  const [collapsed, fold] = useState(false);
  const [menu, open] = useState(null);
  const [editor, edit] = useState(null);
  const [saving, busy] = useState(false);
  const [error, fail] = useState(false);
  const held = useRef(false), timer = useRef(), dragged = useRef(), root = useRef();
  const cancelPress = () => clearTimeout(timer.current);
  const close = () => { edit(null); open(null); fail(false); };
  useEffect(() => {
    close();
    return cancelPress;
  }, [scope, JSON.stringify(items)]);
  useEffect(() => {
    if (menu === null) return;
    const outside = e => { if (!root.current?.contains(e.target)) open(null); };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [menu]);
  if (!lists) return null;
  const writable = source.writable();
  if ((settings && guestPage()) || (!writable && !items.length)) return null;
  const save = async next => {
    if (!writable || saving || source.current() !== lists) return;
    busy(true);
    if (await source.save(scope, next)) close();
    else fail(true);
    busy(false);
  };
  const move = (from, to) => {
    if (from == null || from === to || to < 0 || to >= items.length) return;
    const next = items.slice();
    next.splice(to, 0, ...next.splice(from, 1));
    save(next);
  };
  const start = (index, text) => { close(); edit({ index, text }); };
  // M-4755: the admin's limit per list (1–10). A list already past it (the limit was lowered) keeps every reply: it can
  // be edited, moved or shortened, never added to, until it is under the limit again.
  const limit = source.limit?.() ?? 3, room = items.length < limit;
  const add = () => !room ? undefined : valid(draft) ? save([...items, draft]) : start(items.length, draft);
  if (addRef) addRef.current = writable ? add : null;
  if (!settings && !items.length && !editor && !error) return null;
  const controls = i => html`
    ${settings && writable ? html`
      <button type="button" disabled=${saving || !i} aria-label=${word("up")} onClick=${() => move(i, i - 1)}>↑</button>
      <button type="button" disabled=${saving || i === items.length - 1} aria-label=${word("down")} onClick=${() => move(i, i + 1)}>↓</button>` : null}
    ${writable ? html`<button type="button" disabled=${saving} onClick=${() => start(i, items[i])}>${word("edit")}</button>` : null}
    ${settings ? null : html`<button type="button" onClick=${() => { insert(items[i]); close(); }}>${word("insert")}</button>`}
    ${writable ? html`<button type="button" disabled=${saving} onClick=${() => save(items.filter((_, j) => i !== j))}>${word("remove")}</button>` : null}`;
  // A long hold moves the row. Suppress the synthetic click at the old location, now over a menu action.
  const endTouch = e => { if (held.current) { e.preventDefault(); held.current = false; } };
  const chip = (text, i) => html`
    <button type="button" class="qr-chip" key=${i} title=${text} aria-label=${text} disabled=${saving || typeof store?.sendQuickReply !== "function"}
      draggable=${writable} onDragStart=${e => { cancelPress(); dragged.current = i; e.dataTransfer.effectAllowed = "move"; }}
      onDragEnd=${() => { dragged.current = null; }}
      onDragOver=${e => { if (dragged.current != null) e.preventDefault(); }}
      onDrop=${e => { e.preventDefault(); move(dragged.current, i); dragged.current = null; }}
      onPointerDown=${e => {
        cancelPress();
        held.current = false;
        if (e.pointerType === "touch") timer.current = setTimeout(() => { held.current = true; open(i); }, 500);
      }}
      onTouchEnd=${endTouch} onPointerCancel=${cancelPress} onPointerUp=${cancelPress} onPointerLeave=${cancelPress}
      onContextMenu=${e => { e.preventDefault(); cancelPress(); if (e.pointerType === "touch") held.current = true; open(i); }}
      onClick=${() => { if (held.current) { held.current = false; return; } if (menu !== null) open(null); else if (!blocked) store?.sendQuickReply?.(target, text); }}>
      ${[...text].slice(0, 40).join("")}
    </button>`;
  return html`<section ref=${root} class=${settings ? "qr qr-settings card s-device" : "qr"} aria-label=${word("title")}
    onKeyDown=${e => { if (e.key === "Escape") { e.stopPropagation(); close(); } }}>
    ${settings ? html`<h3>${word("title")}</h3>` : null}
    ${editor ? html`<div class="qr-edit">
      <textarea autofocus rows="2" onKeyDown=${e => { if (e.key === "Enter") e.stopPropagation(); }} aria-label=${word("add")} value=${editor.text}
        onInput=${e => edit({ ...editor, text: e.currentTarget.value })}></textarea>
      <small>${word("limits", limit)}</small>
      <button type="button" disabled=${saving} onClick=${close}>${word("cancel")}</button>
      <button type="button" class="qr-primary" disabled=${saving || !valid(editor.text)}
        onClick=${() => { const next = items.slice(); next[editor.index] = editor.text; save(next); }}>${word("save")}</button>
    </div>` : html`<div class="qr-line">
      ${!settings && items.length ? html`<button type="button" class="qr-fold" aria-label=${word("title")} aria-expanded=${!collapsed}
        onClick=${() => { close(); fold(!collapsed); }}><svg class="qr-fold-icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg></button>` : null}
      ${collapsed && items.length ? null : html`<div class="qr-list">
        ${!settings && scope.startsWith("team:") ? html`<small class="qr-team">${word("team").replace("{name}", () => scope.slice(5))}</small>` : null}
        ${settings ? items.map((text, i) => html`<div class="qr-row" key=${i}><span>${text}</span>${controls(i)}</div>`) : items.map(chip)}
        ${writable && room ? html`<button type="button" class="qr-add" disabled=${saving} onClick=${add}
          title=${word("add")} aria-label=${word("add")}>+ ${settings ? word("add") : ""}</button>` : null}
        ${settings && items.length > limit ? html`<small class="qr-over" role="note">${word("over", limit)}</small>` : null}
        ${settings ? html`<small>${word("limits", limit)}</small>` : null}
        ${settings && writable ? html`<${LimitPicker} limit=${limit} />` : null}
      </div>`}
    </div>`}
    ${menu !== null ? html`<div class="qr-menu">${controls(menu)}</div>` : null}
    ${error ? html`<span role="alert">${word("error")}</span>` : null}
  </section>`;
}
