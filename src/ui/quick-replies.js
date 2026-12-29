import { html, useEffect, useRef, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { guestPage } from "/assets/app-store.js";
import { Icon } from "/assets/ui-icons.js";
import * as prefs from "/assets/app-prefs.js";

register("quick", {
  en: {
    title: "Quick replies", add: "Save a quick reply", editLabel: "Edit quick reply", placeholder: "Type a message you send often…", team: "Team: {name}",
    edit: "Edit", insert: "Put in the message box", remove: "Remove", up: "Move up", down: "Move down",
    save: "Save", cancel: "Cancel",
    limits: "Save up to {0} messages, each up to 2,000 characters. Slash commands aren’t supported.",
    error: "Couldn’t save quick replies. Try again.",
    limitLabel: "Quick replies per list", limitNote: "Applies to every agent and team.",
    over: "This list has more than {0} replies. Remove some to add new ones.",
    hintText: "Let this agent suggest quick replies",
    hintSuggest: "Suggest",
    hintDismiss: "Close this suggestion",
    hintSendError: "Couldn’t send the request. Try again.",
    hintDismissError: "Couldn’t close this suggestion. Try again.",
    hintPrompt: "Look at what I've asked you most often in this chat and suggest up to {0} quick replies I can send with one tap. Show me the list first; save them only after I agree.",
    hintPromptOne: "Look at what I've asked you most often in this chat and suggest 1 quick reply I can send with one tap. Show it to me first, and save it only after I agree.",
  },
  "zh-TW": {
    title: "常用訊息", add: "儲存常用訊息", editLabel: "編輯常用訊息", placeholder: "輸入常傳的訊息…", team: "團隊：{name}",
    edit: "編輯", insert: "放入訊息輸入框", remove: "移除", up: "上移", down: "下移",
    save: "儲存", cancel: "取消",
    limits: "最多可儲存 {0} 則訊息，每則最多 2,000 個字元。不支援斜線指令。",
    error: "無法儲存常用訊息，請再試一次。",
    limitLabel: "每個清單的常用訊息數", limitNote: "套用到所有 Agent 和團隊。",
    over: "這個清單超過 {0} 則，移除一些才能新增。",
    hintText: "讓這個 Agent 幫你整理常用訊息",
    hintSuggest: "幫我整理",
    hintDismiss: "關閉這個提示",
    hintSendError: "無法送出請求，請再試一次。",
    hintDismissError: "無法關閉這個提示，請再試一次。",
    hintPrompt: "請看看我在這個對話裡最常請你做的事，整理最多 {0} 則常用訊息，讓我之後點一下就能送出。先列給我看，我同意後再存。",
    hintPromptOne: "請看看我在這個對話裡最常請你做的事，整理最多 1 則常用訊息，讓我之後點一下就能送出。先列給我看，我同意後再存。",
  },
});
export const QUICK_REPLY_HINT_MIN_MESSAGES = 10;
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
export function QuickReplies({ scope, agent, recentUserMessages = 0, lists, addRef, settings = false, draft = "", store, target, insert, blocked }) {
  const source = prefs.quickReplies;
  const items = lists?.[scope] ?? empty;
  const [collapsed, fold] = useState(false);
  const [menu, open] = useState(null);
  const [editor, edit] = useState(null);
  const [saving, busy] = useState(false);
  const [error, fail] = useState(false);
  const [hintBusy, setHintBusy] = useState(false);
  const [hintError, setHintError] = useState("");
  const held = useRef(false), timer = useRef(), dragged = useRef(), root = useRef();
  const cancelPress = () => clearTimeout(timer.current);
  const close = () => { edit(null); open(null); fail(false); };
  useEffect(() => {
    close();
    setHintBusy(false);
    setHintError("");
    return cancelPress;
  }, [scope, agent, JSON.stringify(items)]);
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
  // M-5829 (#6100): one-time per-agent suggestion card for admins when the agent has no own quick replies (a team list
  // does not count), has at least 10 typed human messages in the last 7 days, and has not used or dismissed this hint.
  const hintAgent = agent || (!settings && typeof target === "string" ? target : "");
  const ownItems = hintAgent ? (lists?.["agent:" + hintAgent] ?? empty) : empty;
  const showHint = !settings && writable && !guestPage() && !!hintAgent && !ownItems.length
    && recentUserMessages >= QUICK_REPLY_HINT_MIN_MESSAGES && !source.hintDismissed?.(hintAgent);
  const suggestHint = async () => {
    if (hintBusy || blocked || typeof store?.sendQuickReply !== "function") return;
    setHintBusy(true);
    setHintError("");
    const prompt = limit === 1 ? word("hintPromptOne") : word("hintPrompt", limit);
    let res;
    try { res = await store.sendQuickReply(target || hintAgent, prompt); }
    catch (err) { res = { ok: false, error: err instanceof Error ? err.message : "" }; }
    const ok = res === undefined ? true : typeof res === "boolean" ? res : res?.ok !== false;
    if (!ok) {
      const reason = typeof res?.error === "string" ? res.error.trim() : "";
      setHintError(reason || word("hintSendError"));
      setHintBusy(false);
      return;
    }
    if (typeof source.dismissHintQuiet === "function") source.dismissHintQuiet(hintAgent);
    else void source.dismissHint?.(hintAgent);
    setHintBusy(false);
  };
  const dismissHint = async () => {
    if (hintBusy) return;
    setHintBusy(true);
    setHintError("");
    const ok = await source.dismissHint?.(hintAgent);
    if (!ok) setHintError(word("hintDismissError"));
    setHintBusy(false);
  };
  if (!settings && !items.length && !editor && !error && !showHint) return null;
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
    ${editor ? (() => {
      const editHeading = word(editor.index < items.length ? "editLabel" : "add");
      const editId = `qr-edit-${String(scope || "list").replace(/[^a-z0-9_-]/gi, "-")}`;
      return html`<div class="qr-edit">
        <label class="qr-edit-label" for=${editId}>${editHeading}</label>
        <textarea id=${editId} autofocus rows="2" onKeyDown=${e => { if (e.key === "Enter") e.stopPropagation(); }} placeholder=${word("placeholder")} aria-label=${editHeading} value=${editor.text}
          onInput=${e => edit({ ...editor, text: e.currentTarget.value })}></textarea>
        <small>${word("limits", limit)}</small>
        <button type="button" disabled=${saving} onClick=${close}>${word("cancel")}</button>
        <button type="button" class="qr-primary" disabled=${saving || !valid(editor.text)}
          onClick=${() => { const next = items.slice(); next[editor.index] = editor.text; save(next); }}>${word("save")}</button>
      </div>`;
    })() : (settings || items.length) ? html`<div class="qr-line">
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
    </div>` : null}
    ${showHint && !editor ? html`<div class="qr-hint" role="region" aria-label=${word("hintText")}>
      <span class="qr-hint-text">${word("hintText")}</span>
      <span class="qr-hint-actions">
        <button type="button" class="qr-hint-suggest" disabled=${hintBusy || blocked || typeof store?.sendQuickReply !== "function"} onClick=${suggestHint}>${word("hintSuggest")}</button>
        <button type="button" class="qr-hint-close" disabled=${hintBusy} aria-label=${word("hintDismiss")} title=${word("hintDismiss")} onClick=${dismissHint}><${Icon} name="close" size=${14} /></button>
      </span>
      ${hintError ? html`<span class="qr-hint-err" role="alert">${hintError}</span>` : null}
    </div>` : null}
    ${menu !== null ? html`<div class="qr-menu">${controls(menu)}</div>` : null}
    ${error ? html`<span role="alert">${word("error")}</span>` : null}
  </section>`;
}
