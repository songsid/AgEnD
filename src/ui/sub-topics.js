// M-4350 PR 2 (docs/design/sub-topic-chats.md §4, §7 Web, §9): sub-topics on the web chat — the start form (a message's
// action, the header's chip), the parent's chip and archived list, the status-line cards, the child's header line with
// Close, and the archived notice with Reopen. Strings: leader copy PASS (A–E); registered here, beside their consumer.
// Admin only: a guest page shows none of it (the server refuses every sub-topic route to a guest too).
import { html, useEffect, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { appStore, createStore, guestPage, useStore } from "/assets/app-store.js";
import { chatPath } from "/assets/app-route.js";
import { navigate } from "/assets/app-nav.js";
import { Dialog } from "/assets/ui-dialog.js";
import { Menu } from "/assets/ui-menu.js";
import { toast } from "/assets/ui-toast.js";
import { confirmDialog } from "/assets/ui-confirm.js";

register("subTopic", {
  en: {
    branchHere: "Branch into a sub-topic", newSub: "New sub-topic", formTitle: "New sub-topic of {0}", title: "Title", brief: "Brief (optional)",
    briefHint: "What the sub-topic is for. It starts from {0}'s last messages up to this point, plus this brief.",
    folderGit: "It works in its own worktree, on a new branch {0} from {1}'s current commit.",
    folderPlain: "{0}'s folder isn't a git repository, so the sub-topic gets an empty folder of its own. It can read {0}'s files. Use it for discussion.",
    start: "Start", cancel: "Cancel", starting: "Starting the sub-topic…",
    proposes: "{0} proposes a sub-topic: {1}", notNow: "Not now", startedBy: "Started by {0}.", notStarted: "Not started.",
    chip: "Sub-topics · {0}", none: "No open sub-topics.", archivedList: "Archived sub-topics",
    started: "Sub-topic started: {0}", open: "Open", closed: "Sub-topic closed: {0}",
    noConclusion: "It closed without a conclusion, because the conclusion turn didn't finish.",
    uncommitted: "Its worktree has uncommitted changes in {0}. They stay there.",
    archivedIdle: "Sub-topic archived after 24 hours idle: {0}", reopened: "Sub-topic reopened: {0}",
    of: "Sub-topic of {0}", close: "Close sub-topic",
    closeAsk: "Close this sub-topic? {0} writes a conclusion for {1}, then pauses. Its folder and branch stay, and you can reopen it.",
    closeGo: "Close", writing: "Writing the conclusion…", archived: "This sub-topic is archived. Reopen it to continue.", reopen: "Reopen",
    needTitle: "Give the sub-topic a title.",
    settingsNote: "This is a sub-topic of {0} and takes its settings from it. You can close it or delete it here.",
  },
  "zh-TW": {
    branchHere: "從這裡開子主題", newSub: "新增子主題", formTitle: "{0} 的新子主題", title: "標題", brief: "說明（選填）",
    briefHint: "這個子主題要做什麼。它會帶著 {0} 到這裡為止的最近訊息，加上這段說明開始。",
    folderGit: "它在自己的 worktree 裡工作，使用從 {1} 目前的 commit 開出的新分支 {0}。",
    folderPlain: "{0} 的資料夾不是 git 儲存庫，所以子主題會有自己的空資料夾。它可以讀 {0} 的檔案，適合用來討論。",
    start: "開始", cancel: "取消", starting: "正在開始子主題…",
    proposes: "{0} 提議開一個子主題：{1}", notNow: "先不要", startedBy: "已由 {0} 開始。", notStarted: "未開始。",
    chip: "子主題 · {0}", none: "目前沒有進行中的子主題。", archivedList: "已封存的子主題",
    started: "子主題已開始：{0}", open: "開啟", closed: "子主題已結束：{0}",
    noConclusion: "它結束時沒有結論，因為寫結論的那一輪沒有完成。",
    uncommitted: "它的 worktree 在 {0} 有尚未提交的變更，都會留在那裡。",
    archivedIdle: "子主題閒置 24 小時，已封存：{0}", reopened: "子主題已重新開啟：{0}",
    of: "{0} 的子主題", close: "結束子主題",
    closeAsk: "要結束這個子主題嗎？{0} 會為 {1} 寫一份結論，然後暫停。它的資料夾和分支都會保留，之後可以重新開啟。",
    closeGo: "結束", writing: "正在寫結論…", archived: "這個子主題已封存。重新開啟後就能繼續。", reopen: "重新開啟",
    needTitle: "請替子主題取個標題。",
    settingsNote: "這是 {0} 的子主題，設定沿用 {0}。你可以在這裡結束或刪除它。",
  },
});
const ts = (key, ...v) => t(`subTopic.${key}`, ...v);

// ── what a row is ──────────────────────────────────────────────────────────────
/** A status row's sub-topic record, or null (a child names its parent and carries its record). */
export function subTopicOf(inst) {
  return inst && typeof inst.parent === "string" && inst.parent && inst.sub_topic && typeof inst.sub_topic === "object" ? inst.sub_topic : null;
}
/** `parent`'s children in `instances` (status rows), oldest first; `states` keeps only those states. */
export function childrenOf(instances, parent, states = null) {
  return (instances || []).filter((it) => it && it.parent === parent && subTopicOf(it) && (!states || states.includes(it.sub_topic.state)))
    .sort((a, b) => String(a.sub_topic.started_at || "").localeCompare(String(b.sub_topic.started_at || "")));
}
/** Whether this page may start sub-topics of `inst`: an admin's page, an agent that is not itself one, not on Windows. */
export function mayStartSubTopic(inst) {
  return !!inst && !guestPage() && !subTopicOf(inst) && inst.runtime !== "windows";
}
/** The branch a sub-topic gets (the server's subTopicBranch, sub-topic.ts): `sub/<parent>/<slug of the title>`. */
export function branchPreview(parent, title) {
  const slug = String(title || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
  return `sub/${parent}/${slug || "…"}`;
}

async function post(path, body) {
  let res = null, data = {};
  try {
    res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    data = await res.json().catch(() => ({}));
  } catch (err) { return { ok: false, error: err?.message || t("app.failed") }; }
  return res.ok ? { ok: true, ...data } : { ok: false, status: res.status, error: typeof data.error === "string" && data.error ? data.error : t("app.failed") };
}

// ── the start form (A3–A10) ────────────────────────────────────────────────────
/** The open start form, page-wide: { parent, branchMessage } or null (a message's action and the header chip open it). */
export const startStore = createStore({ open: null });
export function openSubTopicStart(parent, branchMessage = null) { startStore.set({ open: { parent, branchMessage } }); }
const closeStart = () => startStore.set({ open: null });

/** Whether `parent`'s folder is a git repository: true, false, or null (not known: no folder line). */
const repoKnown = new Map();
async function parentRepo(parent) {
  if (repoKnown.has(parent)) return repoKnown.get(parent);
  try {
    const res = await fetch(`/ui/workspace?instance=${encodeURIComponent(parent)}&op=changes`);
    const body = res.ok ? await res.json() : null;
    const repo = body && typeof body.repo === "boolean" ? body.repo : null;
    if (repo !== null) repoKnown.set(parent, repo);
    return repo;
  } catch { return null; }
}

/** The form for `name`'s chat, when one is open for it. */
export function SubTopicStartHost({ name }) {
  const open = useStore(startStore).open;
  return open && open.parent === name ? html`<${SubTopicStartDialog} key=${`${open.parent}:${open.branchMessage || ""}`} parent=${open.parent}
    branchMessage=${open.branchMessage} onClose=${closeStart} />` : null;
}

export function SubTopicStartDialog({ parent, branchMessage = null, onClose }) {
  const [title, setTitle] = useState(""), [brief, setBrief] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [repo, setRepo] = useState(repoKnown.has(parent) ? repoKnown.get(parent) : null);
  useEffect(() => { let live = true; void parentRepo(parent).then((r) => { if (live) setRepo(r); }); return () => { live = false; }; }, [parent]);
  async function go() {
    if (busy) return;
    if (!title.trim()) { setError(ts("needTitle")); return; }
    setBusy(true); setError("");
    toast(ts("starting"));
    const r = await post("/ui/sub-topics/start", { parent, title: title.trim(), ...(brief.trim() ? { brief: brief.trim() } : {}), ...(branchMessage ? { branch_message: branchMessage } : {}) });
    setBusy(false);
    if (!r.ok) { setError(r.error); return; }
    onClose();
    if (typeof r.child === "string" && r.child) navigate(chatPath(r.child));
  }
  const folder = repo === true ? ts("folderGit", branchPreview(parent, title), parent) : repo === false ? ts("folderPlain", parent) : "";
  return html`<${Dialog} title=${ts("formTitle", parent)} onClose=${onClose} busy=${busy} cls="sub-topic-start"
    actions=${html`<button type="button" class="btn" onClick=${onClose} disabled=${busy}>${ts("cancel")}</button>
      <button type="button" class="btn btn-primary" disabled=${busy} onClick=${go}>${ts("start")}</button>`}>
    <label class="field"><span>${ts("title")}</span>
      <input type="text" value=${title} maxLength=${100} autocomplete="off" autofocus=${true} aria-invalid=${error && !title.trim() ? "true" : undefined}
        onInput=${(e) => { setTitle(e.target.value); if (error) setError(""); }} onKeyDown=${(e) => { if (e.key === "Enter" && !e.isComposing) go(); }} /></label>
    <label class="field"><span>${ts("brief")}</span>
      <textarea rows=${4} maxLength=${4000} value=${brief} onInput=${(e) => setBrief(e.target.value)}></textarea>
      <small class="hint">${ts("briefHint", parent)}</small></label>
    ${folder ? html`<p class="note" data-sub-topic-folder=${repo ? "git" : "plain"}>${folder}</p>` : null}
    ${error ? html`<p class="feedback error" role="alert">${error}</p>` : null}
  </${Dialog}>`;
}

// ── the parent's header chip (C1, C2, A2) and archived list (C3) ───────────────
/** The header's chip on a parent's chat: its open sub-topics and New sub-topic, or New sub-topic alone. Null where none may be started. */
export function SubTopicChip({ name, inst }) {
  const app = useStore(appStore);
  if (!mayStartSubTopic(inst)) return null;
  const open = childrenOf(app.instances, name, ["open", "closing"]);
  // None open: the header's New sub-topic (A2). Some: the chip (C1) lists them, with New sub-topic under them.
  if (!open.length) return html`<button type="button" class="sub-topic-hd sub-topic-new" onClick=${() => openSubTopicStart(name)}>${ts("newSub")}</button>`;
  const items = [
    ...(open.length ? open.map((c) => ({ key: `sub:${c.name}`, label: c.sub_topic.title, onSelect: () => navigate(chatPath(c.name)) }))
      : [{ key: "none", label: ts("none"), disabled: true }]),
    { key: "new", label: ts("newSub"), icon: "plus", onSelect: () => openSubTopicStart(name) },
  ];
  // M-4429: its list in the top layer, placed to fit — the header clips what it holds (the chip's list was cut off).
  return html`<${Menu} cls="sub-topic-chip" triggerClass="sub-topic-hd" fit=${true} topLayer=${true} label=${ts("chip", open.length)} items=${items}
    trigger=${html`<span>${ts("chip", open.length)}</span>`} />`;
}
/** The chat ⋯ menu's Archived sub-topics (only when there are some). */
export function archivedMenuItems(name, inst, instances, onOpen) {
  if (!mayStartSubTopic(inst) || !childrenOf(instances, name, ["archived"]).length) return [];
  return [{ key: "archivedSubTopics", label: ts("archivedList"), icon: "clock", onSelect: onOpen }];
}
export function ArchivedSubTopicsDialog({ name, onClose }) {
  const app = useStore(appStore);
  const list = childrenOf(app.instances, name, ["archived"]);
  return html`<${Dialog} title=${ts("archivedList")} onClose=${onClose} cls="sub-topic-archived">
    ${list.length ? html`<ul class="sub-topic-list">${list.map((c) => html`<li key=${c.name}>
      <a href=${chatPath(c.name)} onClick=${(e) => { e.preventDefault(); onClose(); navigate(chatPath(c.name)); }}>${c.sub_topic.title}</a></li>`)}</ul>`
      : html`<p class="note">${ts("none")}</p>`}
  </${Dialog}>`;
}

// ── the child's header line (D1, D2–D5) and archived notice (D6, D7) ───────────
/** Close sub-topic: asked first (D3, D4), then the server's close (the conclusion turn runs there). */
function useClose(name, parent) {
  const [busy, setBusy] = useState(false);
  const close = async () => {
    if (busy) return;
    if (!await confirmDialog({ title: ts("close"), message: ts("closeAsk", name, parent), confirmLabel: ts("closeGo") })) return;
    setBusy(true);
    const r = await post("/ui/sub-topics/close", { child: name });
    setBusy(false);
    if (!r.ok) toast(r.error, false);
  };
  return [busy, close];
}

/** On a child's chat: "Sub-topic of <parent>" (its chat), and Close sub-topic while open (Writing the conclusion… while closing). */
export function SubTopicChildLine({ name, inst }) {
  const sub = subTopicOf(inst);
  const [busy, close] = useClose(name, inst && inst.parent);
  if (!sub) return null;
  return html`<span class="sub-topic-of"><a class="sub-topic-hd" href=${chatPath(inst.parent)}>${ts("of", inst.parent)}</a>
    ${guestPage() ? null : sub.state === "open" ? html`<button type="button" class="sub-topic-hd" disabled=${busy} onClick=${close}>${ts("close")}</button>`
      : sub.state === "closing" ? html`<span class="sub-topic-hd" role="status">${ts("writing")}</span>` : null}</span>`;
}
/** Settings, on a child's own page (D9): it takes its settings from its parent; Close sub-topic while open. */
export function SubTopicSettingsNote({ name }) {
  const app = useStore(appStore);
  const inst = (app.instances || []).find((i) => i && i.name === name);
  const sub = subTopicOf(inst);
  const [busy, close] = useClose(name, inst && inst.parent);
  if (!sub) return null;
  return html`<p class="s-info sub-topic-settings"><span aria-hidden="true">ⓘ</span><span>${ts("settingsNote", inst.parent)}</span>
    ${sub.state === "open" && !guestPage() ? html`<button type="button" class="btn btn-sm" disabled=${busy} onClick=${close}>${ts("close")}</button>` : null}</p>`;
}

/** Whether a child's composer is shown: only while it is open. */
export function composerOpen(inst) {
  const sub = subTopicOf(inst);
  return !sub || sub.state === "open";
}
/** Above a closed child's composer: archived → the notice and Reopen; closing → Writing the conclusion…. */
export function SubTopicNotice({ name, inst }) {
  const sub = subTopicOf(inst);
  const [busy, setBusy] = useState(false);
  if (!sub || sub.state === "open") return null;
  if (sub.state === "closing") return html`<div class="sub-topic-notice" role="status"><p>${ts("writing")}</p></div>`;
  const reopen = async () => {
    if (busy) return;
    setBusy(true);
    const r = await post("/ui/sub-topics/reopen", { child: name });
    setBusy(false);
    if (!r.ok) toast(r.error, false);
  };
  return html`<div class="sub-topic-notice" role="status"><p>${ts("archived")}</p>
    ${guestPage() ? null : html`<button type="button" class="btn btn-primary" disabled=${busy} onClick=${reopen}>${ts("reopen")}</button>`}</div>`;
}

// ── status-line cards (C4–C10, B1–B4), drawn by the thread (chat-thread.js opts.statusCard) ──
/** A parent's proposals as the server last said: parent → Map(id → { state, child?, by? }). */
export const proposalsStore = createStore({});
const asking = new Set();
/** Read `parent`'s proposals (once per page unless `again`): a card shows Start / Not now only while one is pending. */
export async function loadProposals(parent, again = false) {
  if (guestPage() || (!again && (Object.hasOwn(proposalsStore.get(), parent) || asking.has(parent)))) return;
  asking.add(parent);
  try {
    const res = await fetch(`/ui/sub-topics?parent=${encodeURIComponent(parent)}`);
    const body = res.ok ? await res.json() : null;
    const map = new Map((Array.isArray(body?.proposals) ? body.proposals : []).map((p) => [p.id, p]));
    proposalsStore.set((s) => ({ ...s, [parent]: map }));
  } catch { /* the card keeps its buttons; a click answers */ }
  finally { asking.delete(parent); }
}

const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const SAFE_NAME = /^[A-Za-z0-9._-]{1,128}$/;
const openLink = (child) => (SAFE_NAME.test(child || "") ? ` <a data-trust="link" class="st-link" href="${esc(chatPath(child))}">${esc(ts("open"))}</a>` : "");

/**
 * A status row's card (HTML, every value escaped), or "" when the row is no sub-topic line (the thread draws it as
 * usual). `parent` is the chat it is in.
 */
export function subTopicCardHtml(x, parent) {
  const s = x && x.role === "status" && x.subTopic && typeof x.subTopic === "object" ? x.subTopic : null;
  if (!s || typeof s.title !== "string") return "";
  const line = (text, extra = "") => `<div class="body"><div class="st-text"><span class="st-ln">${esc(text)}</span>${extra}</div>`;
  switch (s.kind) {
    case "started": return `${line(ts("started", s.title), openLink(s.child))}</div>`;
    case "reopened": return `${line(ts("reopened", s.title), openLink(s.child))}</div>`;
    case "archived_idle": return `${line(ts("archivedIdle", s.title), openLink(s.child))}</div>`;
    case "closed": {
      const text = String(x.text || ""), cut = text.indexOf("\n");
      const conclusion = s.concluded === true && cut >= 0 ? text.slice(cut + 1) : ts("noConclusion");
      return `${line(ts("closed", s.title), openLink(s.child))}<div class="sub-topic-conclusion">${esc(conclusion)}</div>`
        + `${typeof s.path === "string" && s.path ? `<p class="sub-topic-uncommitted">${esc(ts("uncommitted", s.path))}</p>` : ""}</div>`;
    }
    case "proposal": {
      const p = proposalsStore.get()[parent]?.get(s.proposal);
      const head = line(ts("proposes", parent, s.title));
      if (p && p.state === "started") return `${head}<p class="sub-topic-answer">${esc(ts("startedBy", p.by || ""))}${openLink(p.child)}</p></div>`;
      if (p && p.state === "declined") return `${head}<p class="sub-topic-answer">${esc(ts("notStarted"))}</p></div>`;
      if (guestPage() || !SAFE_NAME.test(s.proposal || "")) return `${head}</div>`;
      return `${head}<div class="sub-topic-actions" data-trust="thread-control">`
        + `<button type="button" class="btn btn-sm btn-primary" data-act="subTopic" data-arg="start:${esc(s.proposal)}">${esc(ts("start"))}</button>`
        + `<button type="button" class="btn btn-sm" data-act="subTopic" data-arg="decline:${esc(s.proposal)}">${esc(ts("notNow"))}</button></div></div>`;
    }
    default: return "";
  }
}
/** A card's button (data-act="subTopic"): Start or Not now on a proposal in `parent`'s chat. */
export async function subTopicThreadAction(arg, el, parent) {
  const m = /^(start|decline):([A-Za-z0-9._-]{1,128})$/.exec(String(arg || ""));
  if (!m) return;
  const box = el && el.closest ? el.closest(".sub-topic-actions") : null;
  for (const b of box ? box.querySelectorAll("button") : []) b.disabled = true;
  const r = await post("/ui/sub-topics/proposal", { parent, id: m[2], action: m[1] });
  if (!r.ok) { toast(r.error, false); for (const b of box ? box.querySelectorAll("button") : []) b.disabled = false; }
  await loadProposals(parent, true);
  if (r.ok && m[1] === "start" && typeof r.child === "string" && r.child) navigate(chatPath(r.child));
}
/** Whether `rows` hold a proposal card (the chat then reads its proposals' states). */
export function hasProposal(rows) {
  return (rows || []).some((x) => x && x.role === "status" && x.subTopic && x.subTopic.kind === "proposal");
}
