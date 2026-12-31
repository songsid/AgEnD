// M-5992 (the user): forward a message to another agent, from its menu, as in Discord. Here: who it goes to, and the words.
// The page names the message only; the Fleet reads its words, its writer and its files (web-forward.ts). Administrators only,
// one agent at a time. The agents stand as in the sidebar, read once when this opens, so nothing moves while a person chooses.
import { html, useEffect, useMemo, useRef, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { appStore, createStore, guestPage, useStore } from "/assets/app-store.js";
import * as nav from "/assets/instance-nav.js";
import { chatTimeFull } from "/assets/chat-time.js";
import { msgKey } from "/assets/chat-thread.js";
import { Dialog } from "/assets/ui-dialog.js";
import { Icon } from "/assets/ui-icons.js";
import { toast } from "/assets/ui-toast.js";

// With its consumer, so a tab with an older dictionary has them. The card in the chat (chat-thread.js) reads them too.
register("chatForward", {
  en: {
    menu: "Forward", title: "Forward message", find: "Find an agent", to: "To: {0}", note: "Add a note (optional)", send: "Send", cancel: "Cancel",
    done: "Forwarded to {0}", card: "Forwarded", open: "Open the original", none: "No agent matches",
    left: "Not sent along: {0}", textOnly: "This agent can only take text. The files weren't sent.",
    goneMessage: "That message is no longer here.", guests: "Guests of this agent can read it too.",
    noCommands: "A note can't start with /.", failed: "Couldn't forward it: {0}",
    whyFile: "the file could not be stored", whyGone: "this agent is no longer here", whyClosing: "this sub-topic is writing its conclusion", whyArchived: "this sub-topic is archived; reopen it first",
    whyAdmin: "only an administrator can forward", whyLocal: "this agent only takes messages from an administrator on the local dashboard",
  },
  "zh-TW": {
    menu: "轉傳", title: "轉傳訊息", find: "尋找 Agent", to: "傳給：{0}", note: "加上說明（選填）", send: "傳送", cancel: "取消",
    done: "已轉傳給 {0}", card: "轉傳", open: "查看原訊息", none: "找不到符合的 Agent",
    left: "沒有一起傳送：{0}", textOnly: "這個 Agent 只能收文字，檔案沒有傳送。",
    goneMessage: "這則訊息已經不在了。", guests: "這個 Agent 的訪客也看得到。",
    noCommands: "說明不能以 / 開頭。", failed: "無法轉傳：{0}",
    whyFile: "檔案無法儲存", whyGone: "這個 Agent 已經不在了", whyClosing: "這個子主題正在收尾", whyArchived: "這個子主題已封存，請先重新開啟",
    whyAdmin: "只有管理員可以轉傳", whyLocal: "這個 Agent 只接受管理員從本機儀表板傳送的訊息",
  },
});
const { dotLabel, dotState, InstanceAvatar, namesOf } = nav;   // sidebarSnapshot is newer: a tab opened before it offers no Forward (M-4548)
const f = (key, ...args) => t(`chatForward.${key}`, ...args);

const NOTE_MAX = 16_384;
/** The open chooser: { from (the chat it is in), row } or null. */
export const forwardStore = createStore({ open: null });
export const openForward = (from, row) => forwardStore.set({ open: { from, row } });
const close = () => forwardStore.set({ open: null });

const WHY = { forward_file: "whyFile", forward_admin_only: "whyAdmin", forward_local_admin: "whyLocal", sub_topic_closing: "whyClosing", sub_topic_archived: "whyArchived" };
const GENERAL = { general_offline: "offline", general_start_failed: "start", general_exit_unconfirmed: "exit" };
/**
 * What the dialog says when it didn't go, in the page's language: the server's own English is never shown. The reasons an
 * ordinary send has are the chat's words, General's are its notice's (general-location.js); any other is "That did not work".
 */
export function whyNot(r, status) {
  const why = typeof r?.reason === "string" ? r.reason : typeof r?.code === "string" ? r.code : "";
  if (why === "forward_gone") return f("goneMessage");
  if (why === "forward_no_commands") return f("noCommands");
  if (Object.hasOwn(WHY, why)) return f("failed", f(WHY[why]));
  if (why === "no_connection") return f("failed", t("chat.sendNoConnection"));
  if (Object.hasOwn(GENERAL, why)) { const key = `generalLocation.${GENERAL[why]}`, said = t(key); return f("failed", said !== key ? said : t("app.failed")); }
  if (why === "machine_limit") {
    const holders = (Array.isArray(r.holders) ? r.holders : []).filter((h) => typeof h?.name === "string").map((h) => (h.unknown ? t("chat.machineLimitUnknown", h.name) : h.name)).join(", ");
    return f("failed", t("chat.sendFailure_machine_limit", String(r.limit ?? "?"), holders || "?"));
  }
  const key = `chat.sendFailure_${why}`, said = why ? t(key) : key;
  return f("failed", said !== key ? said : status === 404 ? f("whyGone") : t("app.failed"));
}
/** A stored message of a person or an agent; never a status line, or one that asks for a secret or a decision. The Fleet decides again. */
export const mayForward = (x) => !guestPage() && typeof nav.sidebarSnapshot === "function" && !!x && (x.role === "agent" || x.role === "user") && !x.secretRequest && !x.secretAsk && !x.contactTicket && !x.outgoing && !x.kept
  && /^[0-9a-f]{1,32}-\d{1,15}$/.test(msgKey(x));

/** Whom it can go to, in the sidebar's order: not this chat's agent, nor a sub-topic that takes no more messages. */
export function forwardTargets(items, from, groups = nav.sidebarSnapshot(items)) {
  return groups.map((g) => ({ ...g, rows: g.rows.filter(({ it }) => it && it.name !== from && !["archived", "closing"].includes(it.sub_topic?.state)) })).filter((g) => g.rows.length);
}
/** The search box: by any of an agent's names. The groups and their order stay. */
export function matching(groups, query) {
  const q = query.trim().toLowerCase();
  if (!q) return groups;
  return groups.map((g) => ({ ...g, rows: g.rows.filter(({ it }) => [it.name, it.display_name, namesOf(it).primary].some((n) => typeof n === "string" && n.toLowerCase().includes(q))) })).filter((g) => g.rows.length);
}

const newId = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");

export function ForwardHost({ name }) {
  const open = useStore(forwardStore).open;
  return open && open.from === name && !guestPage() ? html`<${ForwardDialog} key=${msgKey(open.row)} from=${open.from} row=${open.row} />` : null;
}

function ForwardDialog({ from, row }) {
  const app = appStore.get();
  const groups = useMemo(() => forwardTargets(app.instances, from), []);           // the order as it was when this opened
  const states = useMemo(() => new Map(groups.flatMap((g) => g.rows.map(({ it }) => [it.name, dotState(it, app.exec?.[it.name] ?? null, app.awaiting?.[it.name] ?? null)]))), []);
  const [query, setQuery] = useState(""), [to, setTo] = useState(null), [note, setNote] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const attempt = useRef({ key: "", id: "" }), live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const shown = matching(groups, query), label = (it) => namesOf(it).primary, picked = groups.flatMap((g) => g.rows).find(({ it }) => it.name === to)?.it ?? null;
  const command = /^\s*\//.test(note);
  // On a touch screen the keyboard would come up over the list it is about to search: there it waits to be tapped.
  const touch = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  const was = row.forward, words = was ? String(row.text || "").slice(was.words) : String(row.click?.label ?? row.text ?? "");
  const files = (row.attachments || []).map((a) => a.name).join(", ");
  const who = was ? was.from || "" : row.role === "agent" ? label(app.instances.find((i) => i.name === from) || { name: from }) : row.sender;
  async function send() {
    if (busy || !to || command) return;
    setBusy(true); setError("");
    // One id for one message to one agent: pressing Send again after a lost answer never sends it twice.
    const key = `${to}\n${note}`; if (attempt.current.key !== key) attempt.current = { key, id: newId() };
    let r = null, ok = false, status = 0;
    try {
      const res = await fetch("/ui/send", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ instance: to, message: note, forward: { instance: from, boot: row.boot, id: row.id }, clientId: attempt.current.id }) });
      status = res.status; r = await res.json().catch(() => null); ok = res.ok && r?.sent !== false && !r?.error;
    } catch { r = { reason: "no_connection" }; }
    if (!ok) {
      if (!live.current) return;
      setBusy(false); setError(whyNot(r, status));
      return;
    }
    close();
    toast(f("done", label(picked)));
    if (r.text_only) toast(f("textOnly"), false); else if (Array.isArray(r.files_left) && r.files_left.length) toast(f("left", r.files_left.join(", ")), false);
  }
  return html`<${Dialog} title=${f("title")} onClose=${close} busy=${busy} cls="fwd-dlg"
    actions=${html`<button type="button" class="btn" disabled=${busy} onClick=${close}>${f("cancel")}</button>
      <button type="button" class="btn btn-primary fwd-send" disabled=${busy || !to || command} onClick=${send}>${f("send")}</button>`}>
    <div class="fwd-what"><div class="fwd-head">${[who, chatTimeFull(was ? was.ts || row.ts : row.ts)].filter(Boolean).join(" · ")}</div>
      ${words.trim() ? html`<div class="fwd-words">${words.trim().replace(/\n\s*\n/g, "\n")}</div>` : null}${files ? html`<div class="fwd-files">${files}</div>` : null}</div>
    <label class="field fwd-search"><input type="search" class="fwd-find" value=${query} placeholder=${f("find")} aria-label=${f("find")} autocomplete="off" spellcheck=${false} autofocus=${!touch} disabled=${busy}
      onInput=${(e) => setQuery(e.target.value)} /></label>
    <div class="fwd-list" role="radiogroup" aria-label=${f("title")}>
      ${shown.map((g) => html`<div key=${g.group} class="fwd-group" role="group" aria-label=${g.label}><div class="fwd-group-head">${g.label}</div>
        ${g.rows.map(({ it, depth }) => { const names = namesOf(it), state = states.get(it.name);
          return html`<label key=${it.name} class=${`fwd-row${to === it.name ? " on" : ""}`} data-depth=${Math.min(depth, 3)}>
            <input type="radio" class="sr-only" name="fwd-to" value=${it.name} checked=${to === it.name} disabled=${busy} aria-label=${`${names.primary}${names.secondary ? `, ${names.secondary}` : ""}, ${dotLabel(state)}`}
              onChange=${() => { setTo(it.name); setError(""); }} />
            <${InstanceAvatar} it=${it} state=${state} /><span class="fwd-name" title=${names.secondary || names.primary}>${names.primary}</span>${to === it.name ? html`<${Icon} name="check" size=${16} cls="fwd-check" />` : null}</label>`; })}</div>`)}
      ${shown.length ? null : html`<p class="note fwd-none" role="status">${f("none")}</p>`}
    </div>
    ${picked ? html`<p class="fwd-to" role="status">${f("to", label(picked))}</p>` : null}
    <label class="field fwd-note"><span>${f("note")}</span>
      <textarea rows="2" maxLength=${NOTE_MAX} value=${note} disabled=${busy} aria-invalid=${command ? "true" : undefined} onInput=${(e) => { setNote(e.target.value); setError(""); }}
        onKeyDown=${(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.isComposing) { e.preventDefault(); void send(); } }}></textarea></label>
    ${command ? html`<p class="feedback error" role="alert">${f("noCommands")}</p>` : null}
    ${picked?.guests_read === true ? html`<p class="note fwd-guests" role="note">${f("guests")}</p>` : null}
    ${error ? html`<p class="feedback error" role="alert">${error}</p>` : null}
  </${Dialog}>`;
}
