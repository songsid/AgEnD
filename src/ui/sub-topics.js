// M-4350 PR 2 (docs/design/sub-topic-chats.md §4, §7 Web, §9): sub-topics on the web chat — the start form (a message's
// action, the header's chip), the parent's chip and archived list, the status-line cards, the child's header line with
// Close, and the archived notice with Reopen. Strings: leader copy PASS (A–E); registered here, beside their consumer.
// Admin only: a guest page shows none of it (the server refuses every sub-topic route to a guest too).
import { html, useEffect, useRef, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { appStore, createStore, guestPage, useStore } from "/assets/app-store.js";
import { chatPath } from "/assets/app-route.js";
import { navigate } from "/assets/app-nav.js";
import { Dialog } from "/assets/ui-dialog.js";
import { Menu } from "/assets/ui-menu.js";
import { Icon } from "/assets/ui-icons.js";
import { toast } from "/assets/ui-toast.js";
import { confirmDialog } from "/assets/ui-confirm.js";
import { namesOf } from "/assets/instance-nav.js";

register("subTopic", {
  en: {
    convert: "Convert to a separate agent", converted: "Converted to {0}",
    convertHint: "The new agent starts a fresh conversation and stays private until you share it. The sub-topic will be archived.",
    handoff: "Handoff summary", handoffHint: "Review the summary and remove anything you don't want the new agent to know.",
    readOnly: "Read-only", readOnlyHint: "This agent can read files only in its own folder. It can't change files or run commands.",
    readOnlyDisabled: "This CLI can't be locked to read-only yet.",
    account: "Account for the new agent: {0}", cliDefault: "CLI default account",
    emptyFolder: "New empty folder", unusedFolder: "Let it read an existing folder",
    referenceHint: "The agent starts in its own new folder and can read the folder you choose. Your files stay where they are.",
    referenceAsk: "Claude Code will ask you to approve this folder in Needs you. It asks again each time this agent starts.",
    referenceWarning: "Claude Code can read, edit and run files here. Skills, commands, agents and Git settings in this folder can run commands. Only approve a folder you trust.",
    referenceCancelled: "Folder access was declined or timed out. The sub-topic is still open.",
    noReference: "Not available for this CLI yet.", carry: "Settings to carry over",
    tools: "Tool set", instructions: "Agent instructions", connectors: "AgEnD connectors",
    accessHint: "The tool set doesn't limit which files the agent can read. Hub answers can reveal what's in its files and connectors.",
    conversionBusy: "Wait until the sub-topic is idle and has nothing waiting for an answer.",
    conversionFolder: "Choose another folder. This one can't be used or has changed.",
    conversionProfile: "No tool set fits this agent's current permissions.",
    shareDiscord: "Share to Discord", discordAudience: "Anyone who can see the parent channel can read this thread.",
    discordOff: "Discord sharing is unavailable because Web echo is off.",
    discordPaused: "Discord sync paused. You can keep chatting here.",
    branchHere: "Branch into a sub-topic", newSub: "New sub-topic", formTitle: "New sub-topic of {0}", title: "Title", brief: "Brief (optional)",
    titleExample: "For example: Compare the two log formats", briefExample: "For example: what to decide, and what to leave alone", folder: "Folder",
    briefHint: "What the sub-topic is for. It starts from {0}'s last messages up to this point, plus this brief.",
    folderGit: "It works in its own worktree, on a new branch {0} from {1}'s current commit.",
    folderPlain: "{0}'s folder isn't a git repository, so the sub-topic gets an empty folder of its own. It can read {0}'s files. Use it for discussion.",
    start: "Start", cancel: "Cancel", starting: "Starting the sub-topic…",
    proposes: "{0} proposes a sub-topic: {1}", notNow: "Not now", startedBy: "Started by {0}.", notStarted: "Not started.",
    chip: "Sub-topics · {0}", none: "No open sub-topics.", archivedList: "Archived sub-topics",
    started: "Sub-topic started: {0}", open: "Open", closed: "Sub-topic archived: {0}",
    noConclusion: "It was archived without a conclusion, because the conclusion turn didn't finish.",
    uncommitted: "Its worktree has uncommitted changes in {0}. They stay there.",
    archivedIdle: "Sub-topic archived after 7 days idle: {0}", reopened: "Sub-topic reopened: {0}",
    of: "Sub-topic of {0}", close: "Archive sub-topic", up: "Back to {0}",
    // #5733: Keep open and the idle reminder.
    keepOpen: "Keep open", archiveNow: "Archive now", keptOpenNote: "Kept open: it won't be archived for being idle.",
    idleReminder: "{0} has been idle for 6 days and will be archived in about a day. Keep it open, or archive it now. A new message also restarts the 7 days.",
    reminderKept: "Kept open.", reminderArchived: "Archived.", reminderStale: "This reminder no longer applies.",
    closeAsk: "Archive this sub-topic? {0} first writes a conclusion for {1}. Its folder and branch stay, and you can reopen it.",
    closeGo: "Archive", writing: "Writing the conclusion…", archived: "This sub-topic is archived. Reopen it to continue.", reopen: "Reopen",
    needTitle: "Give the sub-topic a title.",
    settingsNote: "This is a sub-topic of {0} and takes its settings from it. You can archive it or delete it here.",
    firstLine: "It starts from {0}'s conversation and carries its recent messages and the brief.",
    capAgent: "{0} already has {1} open sub-topics. Archive one first. The one idle longest is {2}.",
    capFleet: "This Fleet already has {0} open sub-topics. Archive one first. The one idle longest is {1}, a sub-topic of {2}.",
    messageGone: "That message is no longer in the chat.", menuItem: "Sub-topic: {0}",
    workspace: "AgEnD couldn’t verify the workspace. Ask an administrator to check the agent’s folder and Git settings.",
    notCreated: "The sub-topic couldn't be started. Try again in a moment.",
  },
  "zh-TW": {
    convert: "轉為獨立 Agent", converted: "已轉為 {0}",
    convertHint: "新 Agent 會從新的對話開始，在你分享之前只有你看得到。原本的子主題會封存。",
    handoff: "交接摘要", handoffHint: "請檢查摘要，刪掉不想讓新 Agent 知道的內容。",
    readOnly: "唯讀", readOnlyHint: "這個 Agent 只能讀取自己資料夾裡的檔案，不能修改檔案或執行指令。",
    readOnlyDisabled: "這個 CLI 還不能鎖成唯讀。",
    account: "新 Agent 使用的帳號：{0}", cliDefault: "CLI 預設帳號",
    emptyFolder: "新的空白資料夾", unusedFolder: "讓它讀取現有資料夾",
    referenceHint: "Agent 會在自己的新資料夾裡啟動，並能讀取你選的資料夾，檔案都會留在原處。",
    referenceAsk: "Claude Code 會在「等你處理」中請你確認是否允許使用這個資料夾。這個 Agent 每次啟動都會再問一次。",
    referenceWarning: "Claude Code 可以讀取、編輯及執行這裡的檔案。資料夾中的技能、指令、Agent 和 Git 設定都可能執行指令。請只允許使用你信任的資料夾。",
    referenceCancelled: "你拒絕了資料夾存取要求，或等待確認逾時。子主題仍然開啟。",
    noReference: "這個 CLI 目前還不能使用這個選項。", carry: "要沿用的設定",
    tools: "工具組", instructions: "Agent 指示", connectors: "AgEnD 連接器",
    accessHint: "工具組不會限制 Agent 能讀哪些檔案。Hub 上的回答可能透露它的檔案和連接器裡的內容。",
    conversionBusy: "請等子主題閒置、而且沒有等待回覆的事項。",
    conversionFolder: "請選擇其他資料夾，這個資料夾不能使用或已經變更。",
    conversionProfile: "沒有符合這個 Agent 目前權限的工具組。",
    shareDiscord: "分享到 Discord", discordAudience: "看得到原頻道的人都能閱讀這個討論串。",
    discordOff: "Web 同步已關閉，無法分享到 Discord。",
    discordPaused: "Discord 同步已暫停，你可以繼續在這裡聊天。",
    branchHere: "從這裡開子主題", newSub: "新增子主題", formTitle: "{0} 的新子主題", title: "標題", brief: "說明（選填）",
    titleExample: "例如：比較兩種記錄格式", briefExample: "例如：要決定什麼、哪些不要動", folder: "資料夾",
    briefHint: "這個子主題要做什麼。它會帶著 {0} 到這裡為止的最近訊息，加上這段說明開始。",
    folderGit: "它在自己的 worktree 裡工作，使用從 {1} 目前的 commit 開出的新分支 {0}。",
    folderPlain: "{0} 的資料夾不是 git 儲存庫，所以子主題會有自己的空資料夾。它可以讀 {0} 的檔案，適合用來討論。",
    start: "開始", cancel: "取消", starting: "正在開始子主題…",
    proposes: "{0} 提議開一個子主題：{1}", notNow: "先不要", startedBy: "已由 {0} 開始。", notStarted: "未開始。",
    chip: "子主題 · {0}", none: "目前沒有進行中的子主題。", archivedList: "已封存的子主題",
    started: "子主題已開始：{0}", open: "開啟", closed: "子主題已封存：{0}",
    noConclusion: "封存時沒有結論，因為寫結論的那一輪沒有完成。",
    uncommitted: "它的 worktree 在 {0} 有尚未提交的變更，都會留在那裡。",
    archivedIdle: "子主題閒置 7 天，已封存：{0}", reopened: "子主題已重新開啟：{0}",
    of: "{0} 的子主題", close: "封存子主題", up: "回到 {0}",
    keepOpen: "保持開啟", archiveNow: "立即封存", keptOpenNote: "保持開啟：不會因為閒置而封存。",
    idleReminder: "{0} 已閒置 6 天，大約一天後會封存。你可以保持開啟，或現在就封存。傳新訊息也會重新計算 7 天。",
    reminderKept: "已保持開啟。", reminderArchived: "已封存。", reminderStale: "這則提醒已經不適用了。",
    closeAsk: "要封存這個子主題嗎？{0} 會先為 {1} 寫一份結論。它的資料夾和分支都會保留，之後可以重新開啟。",
    closeGo: "封存", writing: "正在寫結論…", archived: "這個子主題已封存。重新開啟後就能繼續。", reopen: "重新開啟",
    needTitle: "請替子主題取個標題。",
    settingsNote: "這是 {0} 的子主題，設定沿用 {0}。你可以在這裡封存或刪除它。",
    firstLine: "從 {0} 的對話開始，帶著最近的訊息和說明。",
    capAgent: "{0} 已經有 {1} 個進行中的子主題，請先封存一個。閒置最久的是「{2}」。",
    capFleet: "這個 Fleet 已經有 {0} 個進行中的子主題，請先封存一個。閒置最久的是 {2} 的「{1}」。",
    messageGone: "那則訊息已經不在對話裡了。", menuItem: "子主題：{0}",
    workspace: "AgEnD 無法確認工作區是否安全。請管理員檢查 Agent 的資料夾和 Git 設定。",
    notCreated: "無法開始子主題，請稍後再試。",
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

/** The agent named `name` in the page's status rows, or null. */
const instOf = (name) => (appStore.get().instances || []).find((i) => i && i.name === name) || null;
/** M-4521 (item 2): what the page calls an agent — a sub-topic by its title (namesOf does that), any other by the name
 *  the person chose to lead. */
export function shownAs(name, inst = instOf(name)) { return (inst && namesOf(inst).primary) || name; }

async function post(path, body) {
  let res = null, data = {};
  try {
    res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    data = await res.json().catch(() => ({}));
  } catch (err) { return { ok: false, error: err?.message || t("app.failed") }; }
  if (res.ok) return { ok: true, ...data };
  const idle = data.idle && typeof data.idle === "object" && ["child", "title", "parent"].every((k) => typeof data.idle[k] === "string") ? data.idle : null;
  return { ok: false, status: res.status, error: typeof data.error === "string" && data.error ? data.error : t("app.failed"),
    ...(typeof data.code === "string" ? { code: data.code } : {}), ...(Number.isInteger(data.limit) ? { limit: data.limit } : {}), ...(idle ? { idle } : {}) };
}

// ── refusals (M-4521 item 1): worded by their code in the page's language, with the idle sub-topic's Open ──
/** A refusal's words: by its code (a cap, a missing title, a message gone), else the server's text. */
export function refusalText(r) {
  const idle = r && r.idle;
  if (r && r.code === "sub_topic_cap_agent" && idle && Number.isInteger(r.limit)) return ts("capAgent", shownAs(idle.parent), r.limit, idle.title);
  if (r && r.code === "sub_topic_cap_fleet" && idle && Number.isInteger(r.limit)) return ts("capFleet", r.limit, idle.title, shownAs(idle.parent));
  if (r && r.code === "sub_topic_title") return ts("needTitle");
  if (r && r.code === "sub_topic_message_gone") return ts("messageGone");
  if (r && r.code === "sub_topic_workspace") return ts("workspace");
  if (r && r.code === "sub_topic_not_created") return ts("notCreated");
  if (r && r.code === "sub_topic_reminder_stale") return ts("reminderStale");
  return String((r && r.error) || t("app.failed"));
}
/** A refusal in a dialog or a notice: its words, and Open on the sub-topic idle longest (a cap names one). */
function Refusal({ r, onOpen }) {
  const child = r && r.idle && SAFE_NAME.test(r.idle.child || "") && /^sub_topic_cap_/.test(r.code || "") ? r.idle.child : "";
  return html`<p class="feedback error sub-topic-refusal" role="alert">${refusalText(r)}${child ? html` <a class="st-link" href=${chatPath(child)}
    onClick=${(e) => { e.preventDefault(); onOpen(child); }}>${ts("open")}</a>` : null}</p>`;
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
  if (open?.convert === name && name && !guestPage()) return html`<${ConversionDialog} key=${name} child=${name} />`;
  return open && open.parent === name ? html`<${SubTopicStartDialog} key=${`${open.parent}:${open.branchMessage || ""}`} parent=${open.parent}
    branchMessage=${open.branchMessage} onClose=${closeStart} />` : null;
}

/**
 * M-4521 (item 9, 10): the title's error under the title (the field marked), an example in each field, the folder note
 * folded under Folder, and Starting… in the form while it runs (no toast left behind after the child opens or a refusal).
 */
export function SubTopicStartDialog({ parent, branchMessage = null, onClose }) {
  const discord = instOf(parent)?.discord_sub_topics;
  const [share, setShare] = useState(true);
  const [title, setTitle] = useState(""), [brief, setBrief] = useState("");
  const [busy, setBusy] = useState(false), [missing, setMissing] = useState(false), [refusal, setRefusal] = useState(null);
  const [repo, setRepo] = useState(repoKnown.has(parent) ? repoKnown.get(parent) : null);
  useEffect(() => { let live = true; void parentRepo(parent).then((r) => { if (live) setRepo(r); }); return () => { live = false; }; }, [parent]);
  async function go() {
    if (busy) return;
    if (!title.trim()) { setMissing(true); return; }
    setBusy(true); setRefusal(null);
    const r = await post("/ui/sub-topics/start", { parent, title: title.trim(), ...(!share || discord === false ? { discord: false } : {}), ...(brief.trim() ? { brief: brief.trim() } : {}), ...(branchMessage ? { branch_message: branchMessage } : {}) });
    setBusy(false);
    if (!r.ok) { if (r.code === "sub_topic_title") setMissing(true); else setRefusal(r); return; }
    onClose();
    if (typeof r.child === "string" && r.child) navigate(chatPath(r.child));
  }
  const openIdle = (child) => { onClose(); navigate(chatPath(child)); };
  const shown = shownAs(parent);
  const folder = repo === true ? ts("folderGit", branchPreview(parent, title), shown) : repo === false ? ts("folderPlain", shown) : "";
  return html`<${Dialog} title=${ts("formTitle", shown)} onClose=${onClose} busy=${busy} cls="sub-topic-start"
    actions=${html`<button type="button" class="btn" onClick=${onClose} disabled=${busy}>${ts("cancel")}</button>
      <button type="button" class="btn btn-primary" disabled=${busy} onClick=${go}>${ts("start")}</button>`}>
    <label class="field"><span>${ts("title")}</span>
      <input type="text" value=${title} maxLength=${100} autocomplete="off" autofocus=${true} placeholder=${ts("titleExample")}
        aria-invalid=${missing ? "true" : undefined} aria-describedby=${missing ? "sub-topic-title-error" : undefined}
        onInput=${(e) => { setTitle(e.target.value); if (missing) setMissing(false); }} onKeyDown=${(e) => { if (e.key === "Enter" && !e.isComposing) go(); }} />
      ${missing ? html`<small id="sub-topic-title-error" class="feedback error" role="alert">${ts("needTitle")}</small>` : null}</label>
    <label class="field"><span>${ts("brief")}</span>
      <textarea rows=${4} maxLength=${4000} value=${brief} placeholder=${ts("briefExample")} onInput=${(e) => setBrief(e.target.value)}></textarea>
      <small class="hint">${ts("briefHint", shown)}</small></label>
    ${discord == null ? null : html`<label class="field"><span>
      <input type="checkbox" disabled=${!discord || busy} checked=${!!discord && share}
        onChange=${(e) => setShare(e.target.checked)} /> ${ts("shareDiscord")}</span>
      <small class="hint">${ts(discord ? "discordAudience" : "discordOff")}</small></label>`}
    ${folder ? html`<details class="sub-topic-folder"><summary>${ts("folder")}</summary><p class="note" data-sub-topic-folder=${repo ? "git" : "plain"}>${folder}</p></details>` : null}
    ${busy ? html`<p class="note" role="status">${ts("starting")}</p>` : null}
    ${refusal ? html`<${Refusal} r=${refusal} onOpen=${openIdle} />` : null}
  </${Dialog}>`;
}

// ── the parent's header chip (C1, C2, A2) and archived list (C3) ───────────────
/** The header's chip on a parent's chat: its open sub-topics and New sub-topic, or New sub-topic alone. Null where none may be started. */
export function SubTopicChip({ name, inst }) {
  const app = useStore(appStore);
  if (!mayStartSubTopic(inst)) return null;
  const open = childrenOf(app.instances, name, ["open", "closing"]);
  // None open: the header's New sub-topic (A2). Some: the chip (C1) lists them, with New sub-topic under them.
  const count = inst.kept_subs ?? open.length;                            // M-5491: from the saved copy (headOf), before the agents are known
  if (!count) return html`<button type="button" class="sub-topic-hd sub-topic-new" onClick=${() => openSubTopicStart(name)}>${ts("newSub")}</button>`;
  const items = [
    ...open.map((c) => ({ key: `sub:${c.name}`, label: c.sub_topic.title, onSelect: () => navigate(chatPath(c.name)) })),
    { key: "new", label: ts("newSub"), icon: "plus", onSelect: () => openSubTopicStart(name) },
  ];
  // M-4429: its list in the top layer, placed to fit — the header clips what it holds (the chip's list was cut off).
  return html`<${Menu} cls="sub-topic-chip" triggerClass="sub-topic-hd" fit=${true} topLayer=${true} label=${ts("chip", count)} items=${items}
    trigger=${html`<span>${ts("chip", count)}</span>`} />`;
}
/** The chat ⋯ menu's Archived sub-topics (only when there are some). */
export function archivedMenuItems(name, inst, instances, onOpen) {
  if (!mayStartSubTopic(inst) || !childrenOf(instances, name, ["archived"]).length) return [];
  return [{ key: "archivedSubTopics", label: ts("archivedList"), icon: "clock", onSelect: onOpen }];
}
/**
 * M-4521 (items 3, 11): the chat ⋯ menu's sub-topic items. A child: Back to its parent, and Archive sub-topic while open.
 * A parent: on a narrow screen (the header's chip and links don't fit there) its open sub-topics and New sub-topic; and
 * Archived sub-topics when there are some.
 */
export function subTopicMenuItems(name, inst, instances, { narrow = false, onArchived = () => {} } = {}) {
  if (guestPage() || !inst) return [];
  const sub = subTopicOf(inst);
  if (sub) {
    return [
      { key: "subTopicUp", label: ts("up", shownAs(inst.parent)), icon: "up", onSelect: () => navigate(chatPath(inst.parent)) },
      sub.state === "open" ? { key: "subTopicConvert", label: ts("convert"), icon: "external", onSelect: () => startStore.set({ open: { convert: name } }) } : null,
      sub.state === "open" ? { key: "subTopicArchive", label: ts("close"), icon: "clock", onSelect: () => { void closeSubTopic(name); } } : null,
      // #5733: Keep open (a checkbox item: the menu stays open and shows its state).
      sub.state === "open" ? { key: "subTopicKeepOpen", label: ts("keepOpen"), checkbox: true, checked: !!sub.keep_open, onSelect: () => { void setKeepOpen(name, !sub.keep_open); } } : null,
    ].filter(Boolean);
  }
  if (!mayStartSubTopic(inst)) return [];
  return [
    ...(narrow ? [
      ...childrenOf(instances, name, ["open", "closing"]).map((c) => ({ key: `sub:${c.name}`, label: ts("menuItem", c.sub_topic.title), icon: "chat", onSelect: () => navigate(chatPath(c.name)) })),
      { key: "subTopicNew", label: ts("newSub"), icon: "plus", onSelect: () => openSubTopicStart(name) },
    ] : []),
    ...archivedMenuItems(name, inst, instances, onArchived),
  ];
}
/** Whether a chat ⋯ item is one of subTopicMenuItems' (a phone's sheet gives them rows of their own). */
export function isSubTopicMenuItem(item) { return !!item && typeof item.key === "string" && /^(sub:|subTopic|archivedSubTopics$)/.test(item.key); }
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
/** #5733: Keep open on or off (Fleet admins: the server refuses anyone else). */
export async function setKeepOpen(name, on) {
  const r = await post("/ui/sub-topics/keep", { child: name, keep: !!on });
  if (!r.ok) toast(refusalText(r), false);
  return !!r.ok;
}
/** Children whose Archive is being asked or posted: a second click (the header, Settings or the ⋯ menu) does nothing. */
const archiving = createStore({});
/** Archive sub-topic (M-4521 item 8: archive / reopen): asked first (D3, D4), then the server's close (the conclusion turn runs there). */
export async function closeSubTopic(name, { reminder = "" } = {}) {
  const inst = instOf(name);
  if (archiving.get()[name] || !subTopicOf(inst)) return;
  archiving.set((s) => ({ ...s, [name]: true }));
  try {
    if (!await confirmDialog({ title: ts("close"), message: ts("closeAsk", shownAs(name, inst), shownAs(inst.parent)), confirmLabel: ts("closeGo") })) return;
    // #5733: from a reminder card, its stretch goes with it, checked by the server after the confirmation.
    const r = reminder ? await post("/ui/sub-topics/reminder", { child: name, action: "archive", stretch: reminder })
      : await post("/ui/sub-topics/close", { child: name });
    if (!r.ok) toast(refusalText(r), false);
  } finally { archiving.set((s) => { const next = { ...s }; delete next[name]; return next; }); }
}
const useArchiving = (name) => !!useStore(archiving)[name];

/** On a child's chat: "Sub-topic of <parent>" (its chat), and Archive sub-topic while open (Writing the conclusion… while closing). */
export function SubTopicChildLine({ name, inst }) {
  const sub = subTopicOf(inst);
  const busy = useArchiving(name);
  if (!sub) return null;
  // M-5472: its tooltip has what the row may have no room for: the parent's whole name, and that it is kept open.
  const of = ts("of", inst.kept_parent ?? shownAs(inst.parent)), whole = !guestPage() && sub.state === "open" && sub.keep_open ? `${of} · ${ts("keptOpenNote")}` : of;
  return html`<span class="sub-topic-of"><a class="sub-topic-hd" href=${chatPath(inst.parent)} title=${whole} aria-label=${whole}><${Icon} name="back" size=${14} /><span class="sub-topic-word">${of}</span></a>
    ${!guestPage() && sub.state === "open" && sub.discord_paused ? html`<span class="sub-topic-paused" role="status" title=${ts("discordPaused")} aria-label=${ts("discordPaused")}><${Icon} name="alert" size=${14} /><span class="sub-topic-word">${ts("discordPaused")}</span></span>` : null}
    ${!guestPage() && sub.state === "open" && sub.keep_open ? html`<span class="sub-topic-kept">${ts("keptOpenNote")}</span>` : null}
    ${guestPage() ? null : sub.state === "open" ? html`<button type="button" class="sub-topic-hd" title=${ts("close")} aria-label=${ts("close")} disabled=${busy} onClick=${() => closeSubTopic(name)}><${Icon} name="clock" size=${14} /><span class="sub-topic-word">${ts("close")}</span></button>`
      : sub.state === "closing" ? html`<span class="sub-topic-hd" role="status" title=${ts("writing")}>${ts("writing")}</span>` : null}</span>`;
}
/** Settings, on a child's own page (D9): it takes its settings from its parent; Archive sub-topic while open. */
export function SubTopicSettingsNote({ name }) {
  const app = useStore(appStore);
  const inst = (app.instances || []).find((i) => i && i.name === name);
  const sub = subTopicOf(inst);
  const busy = useArchiving(name);
  if (!sub) return null;
  return html`<p class="s-info sub-topic-settings"><span aria-hidden="true">ⓘ</span><span>${ts("settingsNote", shownAs(inst.parent))}</span>
    ${sub.state === "open" && !guestPage() ? html`<button type="button" class="btn btn-sm" disabled=${busy} onClick=${() => closeSubTopic(name)}>${ts("close")}</button>` : null}</p>`;
}

/** Whether a child's composer is shown: only while it is open. */
export function composerOpen(inst) {
  const sub = subTopicOf(inst);
  return !sub || sub.state === "open";
}
/** M-4521 (item 10): a sub-topic's empty chat says where it starts from; "" for any other chat. */
export function subTopicFirstLine(inst) {
  return subTopicOf(inst) ? ts("firstLine", shownAs(inst.parent)) : "";
}
/** Above a closed child's composer: archived → the notice and Reopen (a refusal there, with Open on the idle one); closing → Writing the conclusion…. */
export function SubTopicNotice({ name, inst }) {
  const sub = subTopicOf(inst);
  const [busy, setBusy] = useState(false), [refusal, setRefusal] = useState(null);
  // A refusal belongs to this archive of this child: a reopen elsewhere and a new archive (or another chat) start clean,
  // and an answer that comes back after that is dropped (Neon on #5294).
  const turn = useRef(0);
  useEffect(() => { turn.current++; setRefusal(null); setBusy(false); }, [name, sub && sub.state, sub && sub.archived_at]);
  useEffect(() => () => { turn.current++; }, []);
  if (!sub || sub.state === "open") return null;
  if (sub.state === "closing") return html`<div class="sub-topic-notice" role="status"><p>${ts("writing")}</p></div>`;
  const reopen = async () => {
    if (busy) return;
    const mine = turn.current;
    setBusy(true); setRefusal(null);
    const r = await post("/ui/sub-topics/reopen", { child: name });
    if (mine !== turn.current) return;
    setBusy(false);
    if (!r.ok) setRefusal(r);
  };
  return html`<div class="sub-topic-notice" role="status"><p>${ts("archived")}</p>
    ${!guestPage() && SAFE_NAME.test(sub.converted_to || "") ? html`<a class="st-link" href=${chatPath(sub.converted_to)}>${ts("converted", sub.converted_to)}</a>` : null}
    ${guestPage() ? null : html`<button type="button" class="btn btn-primary" disabled=${busy} onClick=${reopen}>${ts("reopen")}</button>`}
    ${refusal ? html`<${Refusal} r=${refusal} onOpen=${(child) => navigate(chatPath(child))} />` : null}</div>`;
}

// ── status-line cards (C4–C10, B1–B4), drawn by the thread (chat-thread.js opts.statusCard) ──
/** A parent's proposals as the server last said: parent → Map(id → { state, child?, by? }). */
export const proposalsStore = createStore({});
const asking = new Map();
/** Read `parent`'s proposals (once per page unless `again`): a card shows Start / Not now only while one is pending. */
export async function loadProposals(parent, again = false) {
  if (guestPage() || (!again && (Object.hasOwn(proposalsStore.get(), parent) || asking.has(parent)))) return;
  const request = {};
  asking.set(parent, request);
  try {
    const res = await fetch(`/ui/sub-topics?parent=${encodeURIComponent(parent)}`);
    const body = res.ok ? await res.json() : null;
    if (asking.get(parent) !== request || !res.ok) return;
    const map = new Map((Array.isArray(body?.proposals) ? body.proposals : []).map((p) => [p.id, p]));
    proposalsStore.set((s) => ({ ...s, [parent]: map }));
  } catch { /* the card keeps its buttons; a click answers */ }
  finally { if (asking.get(parent) === request) asking.delete(parent); }
}

/** Refresh only visible chats with proposal cards, including after polling or a stream reconnect. */
export function followProposals(on, parent, rows) {
  let revision;
  const refresh = () => { if (hasProposal(rows())) void loadProposals(parent, true); };
  const status = on("status", data => {
    const next = data?.sub_topic_proposals_rev;
    if (!Number.isSafeInteger(next) || next === revision) return;
    revision = next;
    refresh();
  });
  const connection = on("connection", state => { if (state === "live") refresh(); });
  return () => { if (typeof status === "function") status(); if (typeof connection === "function") connection(); };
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
    case "converted": return `${line(ts("converted", s.title), guestPage() ? "" : openLink(s.title))}</div>`;
    case "archived_idle": return `${line(ts("archivedIdle", s.title), openLink(s.child))}</div>`;
    case "closed": {
      const text = String(x.text || ""), cut = text.indexOf("\n");
      const conclusion = s.concluded === true && cut >= 0 ? text.slice(cut + 1) : ts("noConclusion");
      return `${line(ts("closed", s.title), openLink(s.child))}<div class="sub-topic-conclusion">${esc(conclusion)}</div>`
        + `${typeof s.path === "string" && s.path ? `<p class="sub-topic-uncommitted">${esc(ts("uncommitted", s.path))}</p>` : ""}</div>`;
    }
    case "proposal": {
      const p = proposalsStore.get()[parent]?.get(s.proposal);
      const head = line(ts("proposes", shownAs(parent), s.title));
      if (p && p.state === "started") return `${head}<p class="sub-topic-answer">${esc(ts("startedBy", p.by || ""))}${openLink(p.child)}</p></div>`;
      if (p && p.state === "declined") return `${head}<p class="sub-topic-answer">${esc(ts("notStarted"))}</p></div>`;
      if (guestPage() || !SAFE_NAME.test(s.proposal || "")) return `${head}</div>`;
      const discord = instOf(parent)?.discord_sub_topics;
      const share = discord == null ? "" : `<label><input type="checkbox" data-share-discord ${discord ? "checked" : "disabled"}> ${esc(ts("shareDiscord"))} <small>${esc(ts(discord ? "discordAudience" : "discordOff"))}</small></label>`;
      return `${head}<div class="sub-topic-actions" data-trust="thread-control">${share}`
        + `<button type="button" class="btn btn-sm btn-primary" data-act="subTopic" data-arg="start:${esc(s.proposal)}">${esc(ts("start"))}</button>`
        + `<button type="button" class="btn btn-sm" data-act="subTopic" data-arg="decline:${esc(s.proposal)}">${esc(ts("notNow"))}</button></div></div>`;
    }
    case "idle_reminder": {
      // #5733: in the child's own chat. Its answer is the child's state now: kept open, archived, or still asking.
      const sub = subTopicOf(instOf(s.child));
      const head = line(ts("idleReminder", s.title));
      if (!sub || sub.state !== "open") return `${head}<p class="sub-topic-answer">${esc(ts("reminderArchived"))}</p></div>`;
      if (sub.keep_open) return `${head}<p class="sub-topic-answer">${esc(ts("reminderKept"))}</p></div>`;
      // Only the reminder for the child's current idle stretch has buttons: an older one (activity, Keep open off, a
      // reopen since) is just its text (Prism on #5735).
      if (guestPage() || !SAFE_NAME.test(s.child || "") || !s.stretch || sub.reminded_for !== s.stretch) return `${head}</div>`;
      return `${head}<div class="sub-topic-actions" data-trust="thread-control">`
        + `<button type="button" class="btn btn-sm btn-primary" data-act="subTopic" data-arg="keep:${esc(s.child)}@${esc(s.stretch)}">${esc(ts("keepOpen"))}</button>`
        + `<button type="button" class="btn btn-sm" data-act="subTopic" data-arg="archive:${esc(s.child)}@${esc(s.stretch)}">${esc(ts("archiveNow"))}</button></div></div>`;
    }
    default: return "";
  }
}
/** A card's button (data-act="subTopic"): Start or Not now on a proposal in `parent`'s chat; Keep open or Archive now on
 *  an idle reminder in the child's own chat (#5733). */
export async function subTopicThreadAction(arg, el, parent) {
  const idle = /^(keep|archive):([A-Za-z0-9._-]{1,128})@(\d{4}-\d\d-\d\dT[\d:.]{8,15}Z)$/.exec(String(arg || ""));
  if (idle) {
    const box = el && el.closest ? el.closest(".sub-topic-actions") : null;
    if (idle[1] === "archive") { await closeSubTopic(idle[2], { reminder: idle[3] }); return; }
    for (const b of box ? box.querySelectorAll("button") : []) b.disabled = true;
    const r = await post("/ui/sub-topics/reminder", { child: idle[2], action: "keep", stretch: idle[3] });
    if (r.ok) {
      if (box) {
        // DOM nodes, never an HTML write (web-csp-1268): the answer replaces the buttons.
        const answer = box.ownerDocument.createElement("p");
        answer.className = "sub-topic-answer";
        answer.textContent = ts("reminderKept");
        box.textContent = "";
        box.appendChild(answer);
      }
      return;
    }
    toast(refusalText(r), false);
    if (r.code === "sub_topic_reminder_stale") { if (box) box.textContent = ""; return; }
    for (const b of box ? box.querySelectorAll("button") : []) b.disabled = false;
    return;
  }
  const m = /^(start|decline):([A-Za-z0-9._-]{1,128})$/.exec(String(arg || ""));
  if (!m) return;
  const box = el && el.closest ? el.closest(".sub-topic-actions") : null;
  for (const b of box ? box.querySelectorAll("button") : []) b.disabled = true;
  const share = box?.querySelector?.("[data-share-discord]");
  const r = await post("/ui/sub-topics/proposal", { parent, id: m[2], action: m[1], ...(share && !share.checked ? { discord: false } : {}) });
  if (!r.ok) { toast(refusalText(r), false); for (const b of box ? box.querySelectorAll("button") : []) b.disabled = false; }
  await loadProposals(parent, true);
  if (r.ok && m[1] === "start" && typeof r.child === "string" && r.child) navigate(chatPath(r.child));
}
/** Whether `rows` hold a proposal card (the chat then reads its proposals' states). */
export function hasProposal(rows) {
  return (rows || []).some((x) => x && x.role === "status" && x.subTopic && x.subTopic.kind === "proposal");
}

function ConversionDialog({ child }) {
  const [source, setSource] = useState(null), [error, setError] = useState("");
  const [existing, setExisting] = useState(false), [path, setPath] = useState("");
  const [title, setTitle] = useState(""), [summary, setSummary] = useState("");
  const [readOnly, setReadOnly] = useState(false);
  const [profile, setProfile] = useState(""), [instructions, setInstructions] = useState(false);
  const [connectors, setConnectors] = useState([]), [busy, setBusy] = useState(false);
  const selected = existing ? path : "";
  const reason = (r) => ["conversionBusy", "conversionFolder", "referenceCancelled", "conversionProfile"].includes(r.error) ? ts(r.error) : t("app.failed");
  useEffect(() => {
    let active = true;
    post("/ui/sub-topics/preview_conversion", { child, path: "" }).then((r) => {
      if (!active) return;
      if (!r.ok) { setError(reason(r)); return; }
      setSource(r); setTitle(r.title); setSummary(r.summary); setProfile(r.profiles[0]);
    });
    return () => { active = false; };
  }, [child]);
  const [checked, setChecked] = useState(null);
  useEffect(() => {
    setChecked(null);
    if (!selected) return;
    let active = true;
    const timer = setTimeout(async () => {
      const r = await post("/ui/sub-topics/preview_conversion", { child, path: selected });
      if (!active) return;
      if (!r.ok) { setError(reason(r)); return; }
      const { token: _a, ...a } = source, { token: _b, ...b } = r;
      if (JSON.stringify(a) !== JSON.stringify(b)) { setError(ts("conversionBusy")); return; }
      setChecked({ path: selected, token: r.token }); setError("");
    }, 450);
    return () => { active = false; clearTimeout(timer); };
  }, [selected, child, source]);
  const token = existing ? (checked?.path === selected && checked.token) : source?.token;
  async function commit() {
    if (!token || busy) return;
    setBusy(true);
    // Let the owner reach Needs you while the launch is waiting for a decision.
    if (existing) closeStart();
    const result = await post("/ui/sub-topics/convert", { child, token, title, summary, profile, readOnly, connectors: readOnly ? [] : connectors,
      path: selected, instructions: instructions ? source.instructions : "" });
    setBusy(false);
    if (!result.ok) { if (existing) toast(reason(result), false); else setError(reason(result)); return; }
    if (!existing) closeStart();
    navigate(chatPath(result.name));
  }
  return html`<${Dialog} title=${ts("convert")} onClose=${closeStart} busy=${busy} cls="sub-topic-start"
    actions=${html`<button type="button" class="btn" disabled=${busy} onClick=${closeStart}>${ts("cancel")}</button>
      <button type="button" class="btn btn-primary" disabled=${busy || !token || !summary.trim() || !title.trim()} onClick=${commit}>${ts("convert")}</button>`}>
    <p>${ts("convertHint")}</p>
    ${source && html`<fieldset class="form sub-topic-conversion" disabled=${busy}>
      <label class="field">${ts("title")}<input value=${title} maxLength="100" onInput=${e => setTitle(e.target.value)} /></label>
      <label class="field">${ts("handoff")}<textarea rows="5" maxLength="16384" value=${summary} onInput=${e => setSummary(e.target.value)}></textarea>
        <small class="note">${ts("handoffHint")}</small></label>
      ${source.canReference && !readOnly ? html`<label class="field">${ts("folder")}<select value=${existing ? "existing" : "empty"} onChange=${e => { setExisting(e.target.value === "existing"); setError(""); }}>
        <option value="empty">${ts("emptyFolder")}</option><option value="existing">${ts("unusedFolder")}</option></select></label>`
        : html`<p>${ts("emptyFolder")}</p>`}
      ${existing && html`<label class="field">${ts("unusedFolder")}<input value=${path} onInput=${e => { setPath(e.target.value); setError(""); }} />
        <small class="note">${ts("referenceHint")} ${ts("referenceAsk")} ${ts("referenceWarning")}</small></label>`}
      <p>${ts("account", source.account || ts("cliDefault"))}</p>
      <h3>${ts("carry")}</h3>
      <p>${[source.backend, source.model, source.effort].filter(Boolean).join(" · ")}</p>
      <label class="field">${ts("tools")}<select value=${profile} onChange=${e => setProfile(e.target.value)}>
        ${source.profiles.map(id => html`<option key=${id} value=${id}>${id}</option>`)}</select></label>
      <label class="field"><span><input type="checkbox" checked=${readOnly} disabled=${existing || !source.canReadOnly}
        onChange=${e => setReadOnly(e.target.checked)} /> ${ts("readOnly")}</span>
        <small class="note">${ts(source.canReadOnly ? "readOnlyHint" : "readOnlyDisabled")}</small></label>
      ${source.instructions && html`<label class="field"><span><input type="checkbox" checked=${instructions} onChange=${e => setInstructions(e.target.checked)} /> ${ts("instructions")}</span>
        <textarea rows="3" readOnly value=${source.instructions}></textarea></label>`}
      ${!readOnly && source.connectors.length > 0 && html`<fieldset class="field"><legend>${ts("connectors")}</legend>
        ${source.connectors.map(id => html`<label class="check" key=${id}><input type="checkbox" checked=${connectors.includes(id)}
          onChange=${e => setConnectors(e.target.checked ? [...connectors, id] : connectors.filter(v => v !== id))} /> ${id}</label>`)}
      </fieldset>`}
      <p class="note">${ts("accessHint")}</p>
    </fieldset>`}
    ${error && html`<p class="feedback error" role="alert">${error}</p>`}
  </${Dialog}>`;
}
