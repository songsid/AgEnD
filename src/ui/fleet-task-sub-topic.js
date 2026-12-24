// Fleet › Tasks: native integration with AgEnD 2.5 sub-topics (start from card, bound status bar,
// linked archive/reopen on card moves, parent-grouped assignee pickers, and Zone 1 / Home badges).
// New module file (no stale-tab static-import skew); reuses shared Dialog, Icon, confirmDialog, toast,
// and design tokens only. Zero inline style attributes (CSP).
import { html, useEffect, useMemo, useRef, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { appStore, createStore, useStore } from "/assets/app-store.js";
import { chatPath } from "/assets/app-route.js";
import { navigate } from "/assets/app-nav.js";
import { Dialog } from "/assets/ui-dialog.js";
import { Icon } from "/assets/ui-icons.js";
import { toast } from "/assets/ui-toast.js";
import { confirmDialog } from "/assets/ui-confirm.js";
import { namesOf } from "/assets/instance-nav.js";

register("tasksub", {
  en: {
    startBtn: "Start sub-topic",
    startBtnTip: "Start a sub-topic for this card and assign the card to it",
    dialogTitle: "Start sub-topic for {0}",
    parentLabel: "Parent agent",
    noEligibleParent: "No eligible agent is available (sub-topics and Windows agents cannot start sub-topics).",
    titleLabel: "Sub-topic title",
    titlePlaceholder: "Short title for this sub-topic",
    briefLabel: "Brief",
    briefHint: "Pre-filled from this card (#{0}). The sub-topic starts with this brief and is automatically assigned to the card.",
    shareDiscord: "Share to Discord",
    discordAudience: "Anyone who can see the parent channel can read this thread.",
    discordOff: "Discord sharing is unavailable because Web echo is off.",
    folderSummary: "Folder",
    folderGit: "Works in its own git worktree on branch {0}, started from main.",
    folderPlain: "{0}'s folder is not a git repository, so the sub-topic gets its own folder.",
    startSubmit: "Start and assign",
    starting: "Starting sub-topic…",
    startedToast: "Started sub-topic {0} and assigned {1}",
    barLabel: "Bound sub-topic",
    stateOpen: "Open",
    stateClosing: "Writing conclusion…",
    stateArchived: "Archived",
    stateGone: "Removed",
    openChat: "Open chat",
    archiveBtn: "Archive and report to parent",
    archiveShort: "Archive",
    archiveAskTitle: "Archive sub-topic",
    archiveAsk: "Archive sub-topic “{0}”? It will write a conclusion back to {1}. Its folder and branch stay untouched.",
    archiveAskShared: "Archive sub-topic “{0}”? Note: it still has {1} other unfinished card(s). Archiving writes a conclusion to {2} and pauses the sub-topic.",
    archiveConfirm: "Archive",
    archivedToast: "Archiving sub-topic {0} and reporting to {1}",
    reopenBtn: "Reopen",
    reopenedToast: "Reopened sub-topic {0}",
    startNewBtn: "New sub-topic",
    sharedOther1: "Shared with 1 other open card",
    sharedOtherN: "Shared with {0} other open cards",
    donePromptTitle: "Complete {0}",
    doneCloseCheck: "Also archive sub-topic “{0}” and write conclusion back to {1}",
    parentFallback: "its parent agent",
    doneKeepSharedNote: "Sub-topic “{0}” still has {1} other unfinished card(s), so it will stay open.",
    reopenCheck: "Reopen archived sub-topic “{0}” so it receives this update",
    reopenInline: "Reopen archived sub-topic “{0}”",
    confirmBtn: "Confirm",
    subTopicsCount: "Sub-topics · {0}",
    expandSubs: "Expand sub-topics",
    collapseSubs: "Collapse sub-topics",
    archivedTag: "Archived",
    archivedUnfinishedNote: "Archived with unfinished work",
    assigneeArchived: "{0} (archived)",
    errCapAgent: "{0} already has {1} open sub-topics. Archive one first (idle longest: {2}).",
    errCapFleet: "This Fleet already has {0} open sub-topics. Archive one first (idle longest: {1} of {2}).",
    errWindows: "Windows agents do not support sub-topics.",
    errDepth: "A sub-topic cannot start sub-topics of its own.",
    errAlreadyBound: "This card already has an active bound sub-topic.",
    errCancelled: "Cannot start a sub-topic on a cancelled card.",
    errParentNotFound: "Selected parent agent was not found.",
    errTitle: "Give the sub-topic a title.",
    errWorkspace: "Could not verify the agent workspace and Git settings.",
    errMainMissing: "Could not find a main branch in this repository to start the sub-topic from.",
    errGone: "The bound sub-topic no longer exists.",
    errBoardOff: "The task board is switched off for this agent. Turn it on before starting a card sub-topic.",
    errNotCreated: "Could not start the sub-topic. Try again in a moment.",
    openIdle: "Open",
    noteClosing: "Archiving sub-topic {0} and writing conclusion back to {1}",
    noteKeptShared: "Kept sub-topic {0} open (still has unfinished card(s): {1})",
    noteCloseFailed: "Card saved, but sub-topic {0} could not be archived: {1}",
    noteReopened: "Reopened sub-topic {0}",
    noteArchivedNotice: "Bound sub-topic {0} is archived and was not woken. Reopen it to continue.",
    archiveSafeNote: "Safety guard: archives only the sub-topic thread; unmerged git branches are preserved. If another open card shares this sub-topic, it stays open.",
  },
  "zh-TW": {
    startBtn: "開子主題",
    startBtnTip: "為這張卡片開一個子主題，並把卡片指派給它",
    dialogTitle: "為 {0} 開子主題",
    parentLabel: "所屬 Agent",
    noEligibleParent: "目前沒有可開子主題的所屬 Agent（子主題和 Windows Agent 無法再開啟子主題）。",
    titleLabel: "子主題標題",
    titlePlaceholder: "簡短描述這個子主題要處理的工作",
    briefLabel: "任務說明",
    briefHint: "已自動帶入 #{0} 的標題和內容。建立後會自動綁定，並將這張卡片指派給這個子主題。",
    shareDiscord: "分享到 Discord",
    discordAudience: "看得到原頻道的人都能閱讀這個討論串。",
    discordOff: "Web 同步已關閉，無法分享到 Discord。",
    folderSummary: "資料夾",
    folderGit: "會在獨立的 git worktree 中工作，分支 {0} 從 main 切出。",
    folderPlain: "{0} 的資料夾不是 git 儲存庫，子主題會建立獨立資料夾。",
    startSubmit: "開啟並派工",
    starting: "正在開啟子主題…",
    startedToast: "已開啟子主題 {0} 並自動指派 {1}",
    barLabel: "綁定子主題",
    stateOpen: "進行中",
    stateClosing: "正在寫結論…",
    stateArchived: "已封存",
    stateGone: "已移除",
    openChat: "開啟聊天",
    archiveBtn: "封存並回報所屬 Agent",
    archiveShort: "封存",
    archiveAskTitle: "封存子主題",
    archiveAsk: "要封存子主題「{0}」嗎？它會先寫一份結論回報給 {1}，資料夾和分支都會完整保留。",
    archiveAskShared: "要封存子主題「{0}」嗎？注意：它身上還有另外 {1} 張未完成卡片。封存後會寫結論回報 {2} 並暫停這個子主題。",
    archiveConfirm: "封存",
    archivedToast: "正在封存子主題 {0} 並寫結論回報 {1}",
    reopenBtn: "重新開啟",
    reopenedToast: "已重新開啟子主題 {0}",
    startNewBtn: "開新子主題",
    sharedOther1: "另有 1 張未完成卡片共用這個子主題",
    sharedOtherN: "另有 {0} 張未完成卡片共用這個子主題",
    donePromptTitle: "完成 {0}",
    doneCloseCheck: "一併封存子主題「{0}」並寫結論回報給 {1}",
    parentFallback: "所屬 Agent",
    doneKeepSharedNote: "子主題「{0}」仍有另外 {1} 張未完成卡片，完成後將維持開啟。",
    reopenCheck: "同時重新開啟已封存的子主題「{0}」以接收這次更新",
    reopenInline: "重新開啟已封存的子主題「{0}」",
    confirmBtn: "確認",
    subTopicsCount: "子主題 · {0}",
    expandSubs: "展開子主題",
    collapseSubs: "收合子主題",
    archivedTag: "已封存",
    archivedUnfinishedNote: "已封存但仍有未完成卡片",
    assigneeArchived: "{0}（已封存）",
    errCapAgent: "{0} 已經有 {1} 個進行中的子主題，請先封存一個（閒置最久：「{2}」）。",
    errCapFleet: "這個 Fleet 已經有 {0} 個進行中的子主題，請先封存一個（閒置最久：{2} 的「{1}」）。",
    errWindows: "Windows Agent 不支援開啟子主題。",
    errDepth: "子主題不能再開子主題。",
    errAlreadyBound: "這張卡片已經綁定進行中的子主題。",
    errCancelled: "已取消的卡片不能開啟子主題。",
    errParentNotFound: "找不到選擇的所屬 Agent。",
    errTitle: "請替子主題取個標題。",
    errWorkspace: "無法確認該 Agent 的工作區和 Git 設定。",
    errMainMissing: "在這個儲存庫中找不到 main 分支，無法從 main 切出子主題。",
    errGone: "綁定的子主題已經不存在。",
    errBoardOff: "這個 Agent 的任務板已關閉，請先開啟任務板再從卡片開子主題。",
    errNotCreated: "無法開啟子主題，請稍後再試。",
    openIdle: "開啟",
    noteClosing: "正在封存子主題 {0} 並寫結論回報 {1}",
    noteKeptShared: "子主題 {0} 仍有未完成卡片（{1}），已維持開啟",
    noteCloseFailed: "卡片已儲存，但子主題 {0} 無法封存：{1}",
    noteReopened: "已重新開啟子主題 {0}",
    noteArchivedNotice: "綁定的子主題 {0} 目前已封存，沒有喚醒它。請重新開啟後再繼續。",
    archiveSafeNote: "安全保護：只會封存子主題對話，不會刪除未合併的 Git 分支；若仍有其他未完成卡片共用此子主題，將自動保留開啟。",
  },
});

const SAFE_NAME = /^[A-Za-z0-9._-]{1,128}$/;

/** 14px/16px monochrome SVG branch icon (reused across sub-topic strips, Zone 1 rows, Board tiles, List rows, and Fleet tree). */
export function BranchIcon({ size = 14, cls = "" }) {
  return html`<svg class=${`icon ${cls}`} width=${size} height=${size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
    <circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M6 8.5v7a2.5 2.5 0 0 0 2.5 2.5h7"/>
  </svg>`;
}

/** 14px monochrome SVG shield-check icon for safe-archive notices. */
function ShieldIcon({ size = 14 }) {
  return html`<svg class="icon" width=${size} height=${size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
    <path d="M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3z"/><path d="M9.5 12.2l1.8 1.8 3.5-3.8"/>
  </svg>`;
}

// ── Pure helpers (tests import these) ─────────────────────────

/** Returns the sub-topic record of a status row, or null for regular Agents. */
export function subTopicOf(inst) {
  return inst && typeof inst.parent === "string" && inst.parent && inst.sub_topic && typeof inst.sub_topic === "object"
    ? inst.sub_topic
    : null;
}

/**
 * Over a restricted read-only session (public read-only link or guest), constrain appStore.instances to the
 * whitelist authorized by the task board APIs (`/ui/tasks/board` leads/cards/projects and `/ui/tasks/work`).
 * Prevents `cross_instance_visibility: hidden` agents and their sub-topics from leaking through `/ui/poll`.
 */
export function filterVisibleBoardInstances(instances, { restricted = false, leads = null, work = null, cards = null, projects = null } = {}) {
  const list = Array.isArray(instances) ? instances : [];
  if (!restricted) return list;
  const allowed = new Set();
  for (const n of Array.isArray(leads) ? leads : []) if (n) allowed.add(n);
  for (const w of Array.isArray(work) ? work : []) if (w && w.name) allowed.add(w.name);
  for (const p of Array.isArray(projects) ? projects : []) if (p && p.leadInstance) allowed.add(p.leadInstance);
  for (const c of Array.isArray(cards) ? cards : []) {
    if (!c) continue;
    if (c.assignee) allowed.add(c.assignee);
    if (c.subTopic && c.subTopic.name) allowed.add(c.subTopic.name);
    if (c.subTopic && c.subTopic.parent) allowed.add(c.subTopic.parent);
  }
  return list.filter((it) => {
    if (!it || !it.name || !allowed.has(it.name)) return false;
    if (subTopicOf(it) && it.parent && !allowed.has(it.parent)) return false;
    return true;
  });
}

/** Agents eligible to act as parent of a new sub-topic (non-sub-topic, non-Windows, task board enabled). */
export function eligibleSubTopicParents(instances, boardOff = []) {
  const offSet = new Set(Array.isArray(boardOff) ? boardOff : []);
  return (Array.isArray(instances) ? instances : [])
    .filter((it) => !!it && typeof it.name === "string" && it.name && !subTopicOf(it) && !it.parent && it.runtime !== "windows" && !offSet.has(it.name))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Default parent Agent for starting a card sub-topic: assignee (or its parent if sub-topic) -> project lead -> first eligible. */
export function defaultSubTopicParent(card, instances, leadInstance = null, boardOff = []) {
  const eligible = eligibleSubTopicParents(instances, boardOff);
  if (!eligible.length) return "";
  const eligibleNames = new Set(eligible.map((i) => i.name));
  const byName = new Map((instances || []).filter((i) => i && i.name).map((i) => [i.name, i]));
  const assignee = card && card.assignee ? card.assignee : "";
  if (assignee) {
    if (eligibleNames.has(assignee)) return assignee;
    const assignedInst = byName.get(assignee);
    if (assignedInst && assignedInst.parent && eligibleNames.has(assignedInst.parent)) return assignedInst.parent;
  }
  if (leadInstance && eligibleNames.has(leadInstance)) return leadInstance;
  return eligible[0].name;
}

/** Default sub-topic title derived from card code + title (capped at 100 chars). */
export function defaultSubTopicTitle(card) {
  if (!card) return "";
  return `${card.id || ""} ${card.title || ""}`.replace(/\s+/g, " ").trim().slice(0, 100);
}

/** Default sub-topic brief derived from card metadata and specification fields. */
export function defaultSubTopicBrief(card) {
  if (!card) return "";
  const lines = [`#${card.id} ${card.title}`];
  if (card.goal) lines.push("", `Goal: ${card.goal}`);
  if (card.scope) lines.push(`Scope: ${card.scope}`);
  if (Array.isArray(card.acceptance) && card.acceptance.length) {
    lines.push("", card.kind === "main" ? "Definition of done:" : "Acceptance:");
    card.acceptance.forEach((a, i) => lines.push(`${i + 1}. [${a.done ? "x" : " "}] ${a.text}`));
  }
  if (card.context) lines.push("", `Context: ${card.context}`);
  if (card.state) lines.push("", `Current state: ${card.state}`);
  if (card.status === "blocked" && card.blockedReason) lines.push("", `Blocked on: ${card.blockedReason}`);
  return lines.join("\n").slice(0, 4000);
}

/** Preview of the branch name generated by the server (`sub/<parent>/<slug>`). */
export function branchPreview(parent, title) {
  const slug = String(title || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
  return `sub/${parent}/${slug || "…"}`;
}

/**
 * Resolves a card's bound `card.subTopic` with live instance state from `appStore.instances`.
 * Respects `bound.state === "gone"` and compares non-reused sub-topic keys so a later same-named sub-topic never matches.
 * Returns null when the card has no bound sub-topic.
 */
export function resolveCardSubTopic(card, instances = []) {
  const bound = card && card.subTopic && typeof card.subTopic === "object" ? card.subTopic : null;
  if (!bound || !bound.name) return null;
  if (bound.state === "gone") {
    return {
      name: bound.name,
      parent: null,
      title: bound.title || bound.name,
      state: "gone",
      branch: "",
      folder: "folder",
      otherOpenCards: 0,
      inst: null,
    };
  }
  const inst = (Array.isArray(instances) ? instances : []).find((i) => i && i.name === bound.name) || null;
  const live = subTopicOf(inst);
  if (live && inst) {
    const liveKey = (typeof live.key === "string" && live.key) || (typeof live.started_at === "string" && live.started_at) || "";
    if (bound.key && liveKey && bound.key !== liveKey) {
      return {
        name: bound.name,
        parent: null,
        title: bound.name,
        state: "gone",
        branch: "",
        folder: "folder",
        otherOpenCards: 0,
        inst: null,
      };
    }
    return {
      name: bound.name,
      parent: inst.parent || bound.parent || null,
      title: live.title || bound.title || bound.name,
      state: live.state || bound.state || "open",
      branch: live.branch || bound.branch || "",
      folder: live.folder || bound.folder || "folder",
      otherOpenCards: Number(bound.otherOpenCards || 0),
      inst,
    };
  }
  return {
    name: bound.name,
    parent: bound.parent || null,
    title: bound.title || bound.name,
    state: bound.state || "gone",
    branch: bound.branch || "",
    folder: bound.folder || "folder",
    otherOpenCards: Number(bound.otherOpenCards || 0),
    inst: null,
  };
}

/**
 * Returns the card's bound archived sub-topic ONLY when the card is still assigned to it
 * (matches the server's `/move` reopen condition so the UI never offers a no-op reopen checkbox).
 */
export function archivedAssignedSubTopic(card, instances = []) {
  const bound = resolveCardSubTopic(card, instances);
  if (!bound || bound.state !== "archived") return null;
  return card && card.assignee === bound.name ? bound : null;
}

/**
 * Sub-topic context for displaying a card's `parent › sub-topic` badge (Zone 1 AskCard & Home Waiting).
 * Checks bound `card.subTopic` first, then falls back to `card.assignee` if assigned to a sub-topic instance.
 */
export function cardSubTopicContext(card, instances = []) {
  const bound = resolveCardSubTopic(card, instances);
  if (bound) return { ...bound, bound: true };
  if (!card || !card.assignee) return null;
  const inst = (Array.isArray(instances) ? instances : []).find((i) => i && i.name === card.assignee) || null;
  const live = subTopicOf(inst);
  if (!live || !inst) return null;
  return {
    name: inst.name,
    parent: inst.parent,
    title: live.title || inst.name,
    state: live.state || "open",
    branch: live.branch || "",
    folder: live.folder || "folder",
    otherOpenCards: 0,
    inst,
    bound: false,
  };
}

/** Whether the admin can start a new sub-topic for this card right now. */
export function canStartCardSubTopic(card, writable, instances = [], boardOff = []) {
  if (!writable || !card || card.status === "cancelled") return false;
  const bound = resolveCardSubTopic(card, instances);
  if (bound && (bound.state === "open" || bound.state === "closing")) return false;
  return eligibleSubTopicParents(instances, boardOff).length > 0;
}

/**
 * Group assignee choices so active (`open` / `closing`) sub-topics appear indented directly under their parent Agent,
 * never mixed with regular Agents, and archived sub-topics are filtered out (except when `currentAssignee` is itself
 * that archived sub-topic, in which case it is preserved and clearly marked archived).
 */
export function groupedAssigneeChoices(instances = [], currentAssignee = null, boardOff = [], extraNames = []) {
  const list = Array.isArray(instances) ? instances.filter((i) => i && typeof i.name === "string" && i.name) : [];
  const byName = new Map(list.map((i) => [i.name, i]));
  const offSet = new Set(Array.isArray(boardOff) ? boardOff : []);

  const parents = [];
  const childrenByParent = new Map();
  const orphanChildren = [];

  for (const it of list) {
    const sub = subTopicOf(it);
    if (!sub) {
      parents.push(it.name);
      continue;
    }
    const isArchived = sub.state === "archived";
    const isCurrent = currentAssignee === it.name;
    if (isArchived && !isCurrent) continue;
    const entry = {
      name: it.name,
      parent: it.parent,
      title: sub.title || it.name,
      state: sub.state,
      branch: sub.branch || "",
      startedAt: sub.started_at || "",
      isSubTopic: true,
      archived: isArchived,
      off: offSet.has(it.name) && !isCurrent,
    };
    if (it.parent && byName.has(it.parent) && !subTopicOf(byName.get(it.parent))) {
      const arr = childrenByParent.get(it.parent) || [];
      arr.push(entry);
      childrenByParent.set(it.parent, arr);
    } else {
      orphanChildren.push(entry);
    }
  }

  for (const n of extraNames || []) {
    if (n && !byName.has(n) && !parents.includes(n)) parents.push(n);
  }
  if (currentAssignee && !byName.has(currentAssignee) && !parents.includes(currentAssignee)) {
    parents.push(currentAssignee);
  }

  parents.sort((a, b) => a.localeCompare(b));
  const out = [];
  for (const p of parents) {
    const isCurrent = currentAssignee === p;
    out.push({
      name: p,
      label: p,
      isSubTopic: false,
      archived: false,
      off: offSet.has(p) && !isCurrent,
    });
    const kids = (childrenByParent.get(p) || []).sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.title.localeCompare(b.title));
    for (const k of kids) {
      const baseTitle = k.archived ? t("tasksub.assigneeArchived", k.title) : k.title;
      out.push({
        ...k,
        label: `↳ ${baseTitle}`,
      });
    }
  }
  orphanChildren.sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.title.localeCompare(b.title));
  for (const k of orphanChildren) {
    const baseTitle = k.archived ? t("tasksub.assigneeArchived", k.title) : k.title;
    out.push({
      ...k,
      label: `↳ ${k.parent ? `${k.parent} › ` : ""}${baseTitle}`,
    });
  }
  return out;
}

/** Localizes coded sub-topic refusal responses into the user's language. */
export function subTopicRefusalText(r) {
  if (!r) return t("tasksub.errNotCreated");
  const idle = r.idle;
  if (r.code === "sub_topic_cap_agent" && idle && Number.isInteger(r.limit)) {
    return t("tasksub.errCapAgent", idle.parent, r.limit, idle.title);
  }
  if (r.code === "sub_topic_cap_fleet" && idle && Number.isInteger(r.limit)) {
    return t("tasksub.errCapFleet", r.limit, idle.title, idle.parent);
  }
  if (r.code === "sub_topic_windows") return t("tasksub.errWindows");
  if (r.code === "sub_topic_depth") return t("tasksub.errDepth");
  if (r.code === "sub_topic_already_bound") return t("tasksub.errAlreadyBound");
  if (r.code === "sub_topic_card_cancelled") return t("tasksub.errCancelled");
  if (r.code === "sub_topic_parent_not_found") return t("tasksub.errParentNotFound");
  if (r.code === "sub_topic_title") return t("tasksub.errTitle");
  if (r.code === "sub_topic_workspace") return t("tasksub.errWorkspace");
  if (r.code === "sub_topic_main_missing") return t("tasksub.errMainMissing");
  if (r.code === "sub_topic_gone") return t("tasksub.errGone");
  if (r.key === "assignee_board_off") return t("tasksub.errBoardOff");
  if (r.code === "sub_topic_not_created") return t("tasksub.errNotCreated");
  return String(r.error || r.message || t("tasksub.errNotCreated"));
}

/** Translates sub-topic lifecycle server notes into localized toast lines. */
export function subTopicNoteText(note) {
  if (!note || typeof note !== "object") return null;
  const a = Array.isArray(note.args) ? note.args : [];
  switch (note.key) {
    case "sub_topic_closing": return t("tasksub.noteClosing", a[0] || "", a[1] || "");
    case "sub_topic_kept_shared": return t("tasksub.noteKeptShared", a[0] || "", a[1] || "");
    case "sub_topic_close_failed": return t("tasksub.noteCloseFailed", a[0] || "", a[1] || "");
    case "sub_topic_reopened": return t("tasksub.noteReopened", a[0] || "");
    case "sub_topic_archived_notice": return t("tasksub.noteArchivedNotice", a[0] || "");
    default: return null;
  }
}

// ── API calls ──────────────────────────────────────────────────

async function postJson(path, body) {
  let res = null, data = {};
  try {
    res = await fetch(path, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body ?? {}),
    });
    data = await res.json().catch(() => ({}));
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : t("tasksub.errNotCreated") };
  }
  if (res.ok) return { ok: true, ...data };
  const idle = data.idle && typeof data.idle === "object" && ["child", "title", "parent"].every((k) => typeof data.idle[k] === "string")
    ? data.idle
    : null;
  return {
    ok: false,
    status: res.status,
    error: typeof data.error === "string" && data.error ? data.error : `HTTP ${res.status}`,
    ...(typeof data.code === "string" ? { code: data.code } : {}),
    ...(typeof data.key === "string" ? { key: data.key } : {}),
    ...(Number.isInteger(data.limit) ? { limit: data.limit } : {}),
    ...(idle ? { idle } : {}),
  };
}

const enc = encodeURIComponent;
export const startCardSubTopic = (cardId, body) => postJson(`/ui/tasks/cards/${enc(cardId)}/sub-topic`, body);
export const closeCardSubTopic = (cardId) => postJson(`/ui/tasks/cards/${enc(cardId)}/sub-topic/close`, {});
export const reopenCardSubTopic = (cardId) => postJson(`/ui/tasks/cards/${enc(cardId)}/sub-topic/reopen`, {});
export const closeSubTopicDirect = (child) => postJson("/ui/sub-topics/close", { child });
export const reopenSubTopicDirect = (child) => postJson("/ui/sub-topics/reopen", { child });

// ── Linked move prompt (used by moveCard in fleet-task-common.js) ──

let movePromptStore = null;
let movePromptSeq = 0;
const movePrompts = () => movePromptStore || (movePromptStore = createStore({ queue: [] }));

/**
 * Opens a compact modal dialog asking for confirmation / reason + linked sub-topic toggle.
 * Resolves `{ confirmed: true, text, closeSubTopic?, reopenSubTopic? }` or `null` when cancelled.
 */
export function askSubTopicMovePrompt(opts) {
  return new Promise((resolve) => {
    movePrompts().set((s) => ({
      queue: [...s.queue, { id: ++movePromptSeq, ...opts, resolve }],
    }));
  });
}

function settleMovePrompt(id, value) {
  const item = movePrompts().get().queue.find((q) => q.id === id);
  if (!item) return;
  movePrompts().set((s) => ({ queue: s.queue.filter((q) => q.id !== id) }));
  item.resolve(value);
}

/** Rendered beside AskHost so any card move across Board, List, Command, Home, or CardPage can prompt cleanly. */
export function SubTopicMoveHost() {
  const { queue } = useStore(movePrompts());
  const q = queue[0];
  const [text, setText] = useState("");
  const [checked, setChecked] = useState(true);

  useEffect(() => {
    setText(q && q.initial ? q.initial : "");
    setChecked(q && q.defaultChecked !== undefined ? !!q.defaultChecked : true);
  }, [q && q.id]);

  if (!q) return null;
  const ok = !q.requireText || text.trim() !== "";
  const submit = () => {
    if (!ok) return;
    settleMovePrompt(q.id, { text: text.trim(), checked });
  };

  return html`<${Dialog} key=${q.id} title=${q.title} onClose=${() => settleMovePrompt(q.id, null)} cls="tb-sub-move-dlg"
    actions=${html`<button type="button" class="btn" onClick=${() => settleMovePrompt(q.id, null)}>${t("tasks.cancel")}</button>
      <button type="button" class=${`btn ${q.danger ? "btn-danger" : "btn-primary"}`} disabled=${!ok} onClick=${submit}>${q.confirmLabel || t("tasksub.confirmBtn")}</button>`}>
    <form class="form" onSubmit=${(e) => { e.preventDefault(); submit(); }}>
      ${q.subTopic ? html`<div class="tb-sub-bar is-compact is-warn">
        <div class="tb-sub-bar-main">
          <span class="tb-sub-ico" aria-hidden="true"><${BranchIcon} size=${14} /></span>
          <div class="tb-sub-bar-info">
            <div class="tb-sub-bar-title-row">
              ${q.subTopic.parent ? html`<span class="tb-sub-parent">${q.subTopic.parent}</span><span class="tb-sub-sep" aria-hidden="true">›</span>` : null}
              <strong class="tb-sub-name">${q.subTopic.title}</strong>
            </div>
            ${q.subTopic.branch ? html`<div class="tb-sub-bar-meta"><code class="tb-sub-branch">${q.subTopic.branch}</code></div>` : null}
          </div>
        </div>
      </div>` : null}
      ${q.textLabel ? html`<label class="field"><span>${q.textLabel}</span>
        <textarea rows="3" value=${text} onInput=${(e) => setText(e.target.value)}
          onKeyDown=${(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submit(); } }}></textarea></label>` : null}
      ${q.note ? html`<p class="tb-sub-move-note is-warn" role="note"><${Icon} name="info" size=${14} /><span>${q.note}</span></p>` : null}
      ${q.safeNote ? html`<p class="tb-notice-strip is-ok" role="note"><${ShieldIcon} size=${14} /><span>${q.safeNote}</span></p>` : null}
      ${q.checkLabel ? html`<label class="tb-check tb-sub-move-opt">
        <input type="checkbox" checked=${checked} onChange=${(e) => setChecked(e.target.checked)} />
        <span>${q.checkLabel}</span>
      </label>` : null}
    </form>
  </${Dialog}>`;
}

// ── UI Components ──────────────────────────────────────────────

const repoCache = new Map();
async function checkParentRepo(parent) {
  if (!parent) return null;
  if (repoCache.has(parent)) return repoCache.get(parent);
  try {
    const res = await fetch(`/ui/workspace?instance=${encodeURIComponent(parent)}&op=changes`);
    const body = res.ok ? await res.json() : null;
    const repo = body && typeof body.repo === "boolean" ? body.repo : null;
    if (repo !== null) repoCache.set(parent, repo);
    return repo;
  } catch { return null; }
}

/** Compact dialog to start a dedicated sub-topic from a task card (parent, title, brief, Discord toggle). */
export function CardSubTopicStartDialog({ card, instances = [], boardOff = [], leadInstance = null, onClose, onStarted }) {
  const eligible = useMemo(() => eligibleSubTopicParents(instances, boardOff), [instances, boardOff]);
  const [parent, setParent] = useState(() => defaultSubTopicParent(card, instances, leadInstance, boardOff));
  const [title, setTitle] = useState(() => defaultSubTopicTitle(card));
  const [brief, setBrief] = useState(() => defaultSubTopicBrief(card));
  const [shareDiscord, setShareDiscord] = useState(true);
  const [busy, setBusy] = useState(false);
  const [missingTitle, setMissingTitle] = useState(false);
  const [refusal, setRefusal] = useState(null);
  const [repo, setRepo] = useState(() => (parent && repoCache.has(parent) ? repoCache.get(parent) : null));
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!parent) { setRepo(null); return undefined; }
    let live = true;
    setRepo(repoCache.has(parent) ? repoCache.get(parent) : null);
    void checkParentRepo(parent).then((r) => { if (live && mounted.current) setRepo(r); });
    return () => { live = false; };
  }, [parent]);

  const parentInst = useMemo(() => eligible.find((i) => i.name === parent) || null, [eligible, parent]);
  const discord = parentInst ? parentInst.discord_sub_topics : undefined;
  const shownParent = parentInst ? namesOf(parentInst).primary : parent;
  const folderLine = parent && repo === true
    ? t("tasksub.folderGit", branchPreview(parent, title))
    : parent && repo === false
      ? t("tasksub.folderPlain", shownParent)
      : "";

  async function submit() {
    if (busy || !parent) return;
    if (!title.trim()) { setMissingTitle(true); return; }
    setBusy(true);
    setRefusal(null);
    const r = await startCardSubTopic(card.id, {
      parent,
      title: title.trim(),
      ...(brief.trim() ? { brief: brief.trim() } : {}),
      ...(discord === false || !shareDiscord ? { discord: false } : {}),
    });
    if (!mounted.current) return;
    setBusy(false);
    if (!r.ok) {
      if (r.code === "sub_topic_title") setMissingTitle(true);
      else setRefusal(r);
      return;
    }
    toast(t("tasksub.startedToast", r.child || title.trim(), card.id));
    onClose();
    onStarted?.(r);
  }

  const idleChild = refusal && refusal.idle && SAFE_NAME.test(refusal.idle.child || "") && /^sub_topic_cap_/.test(refusal.code || "")
    ? refusal.idle.child
    : "";

  return html`<${Dialog} title=${t("tasksub.dialogTitle", card.id)} onClose=${onClose} busy=${busy} cls="tb-sub-start-dlg"
    actions=${html`<button type="button" class="btn" onClick=${onClose} disabled=${busy}>${t("tasks.cancel")}</button>
      <button type="button" class="btn btn-primary" disabled=${busy || !eligible.length || !parent} onClick=${() => void submit()}>${t("tasksub.startSubmit")}</button>`}>
    ${!eligible.length ? html`<p class="feedback error" role="alert">${t("tasksub.noEligibleParent")}</p>` : html`
      <div class="form">
        <p class="tb-notice-strip is-accent" role="note"><${Icon} name="info" size=${14} /><span><strong class="tb-code">${card.id}</strong> · ${card.title}</span></p>
        <label class="field"><span>${t("tasksub.parentLabel")}</span>
          <select value=${parent} disabled=${busy} onChange=${(e) => { setParent(e.target.value); setRefusal(null); }}>
            ${eligible.map((it) => {
              const nm = namesOf(it);
              const label = nm.secondary ? `${nm.primary} (${nm.secondary})` : nm.primary;
              return html`<option key=${it.name} value=${it.name}>${label}</option>`;
            })}
          </select>
        </label>
        <label class="field"><span>${t("tasksub.titleLabel")}</span>
          <input type="text" value=${title} maxLength=${100} autocomplete="off" placeholder=${t("tasksub.titlePlaceholder")}
            aria-invalid=${missingTitle ? "true" : undefined}
            onInput=${(e) => { setTitle(e.target.value); if (missingTitle) setMissingTitle(false); }}
            onKeyDown=${(e) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); void submit(); } }} />
          ${missingTitle ? html`<small class="feedback error" role="alert">${t("tasksub.errTitle")}</small>` : null}
        </label>
        <label class="field"><span>${t("tasksub.briefLabel")}</span>
          <textarea rows=${4} maxLength=${4000} value=${brief} onInput=${(e) => setBrief(e.target.value)}></textarea>
          <small class="hint">${t("tasksub.briefHint", card.id)}</small>
        </label>
        ${discord == null ? null : html`<label class="field tb-sub-discord"><span>
          <input type="checkbox" disabled=${!discord || busy} checked=${!!discord && shareDiscord} onChange=${(e) => setShareDiscord(e.target.checked)} />
          ${" "}${t("tasksub.shareDiscord")}</span>
          <small class="hint">${t(discord ? "tasksub.discordAudience" : "tasksub.discordOff")}</small>
        </label>`}
        ${folderLine ? html`<details class="sub-topic-folder"><summary>${t("tasksub.folderSummary")}</summary><p class="note">${folderLine}</p></details>` : null}
        ${busy ? html`<p class="note" role="status">${t("tasksub.starting")}</p>` : null}
        ${refusal ? html`<p class="feedback error sub-topic-refusal" role="alert">
          ${subTopicRefusalText(refusal)}
          ${idleChild ? html` <a class="st-link" href=${chatPath(idleChild)} onClick=${(e) => { e.preventDefault(); onClose(); navigate(chatPath(idleChild)); }}>${t("tasksub.openIdle")}</a>` : null}
        </p>` : null}
      </div>
    `}
  </${Dialog}>`;
}

const STATE_LABEL = {
  open: "tasksub.stateOpen",
  closing: "tasksub.stateClosing",
  archived: "tasksub.stateArchived",
  gone: "tasksub.stateGone",
};

/**
 * Bound sub-topic status bar + admin actions (Archive / Reopen / Open chat / Start sub-topic)
 * rendered in Card Detail page and Quick Peek drawer. Strictly hides all write/start/close/reopen controls when `!writable`.
 */
export function CardSubTopicBar({ card, instances = [], boardOff = [], leadInstance = null, writable = false, compact = false, onChanged }) {
  const [startOpen, setStartOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const sub = useMemo(() => resolveCardSubTopic(card, instances), [card, instances]);
  const canStart = canStartCardSubTopic(card, writable, instances, boardOff);

  if (!sub && !canStart) return null;

  async function handleArchive() {
    if (busy || !sub) return;
    const parentLabel = sub.parent || t("tasksub.parentFallback");
    const msg = sub.otherOpenCards > 0
      ? t("tasksub.archiveAskShared", sub.title, sub.otherOpenCards, parentLabel)
      : t("tasksub.archiveAsk", sub.title, parentLabel);
    if (!await confirmDialog({ title: t("tasksub.archiveAskTitle"), message: msg, confirmLabel: t("tasksub.archiveConfirm") })) return;
    setBusy(true);
    try {
      const r = await closeCardSubTopic(card.id);
      if (!r.ok) { toast(subTopicRefusalText(r), false); return; }
      toast(t("tasksub.archivedToast", sub.title, parentLabel));
      onChanged?.();
    } finally {
      setBusy(false);
    }
  }

  async function handleReopen() {
    if (busy || !sub) return;
    setBusy(true);
    try {
      const r = await reopenCardSubTopic(card.id);
      if (!r.ok) { toast(subTopicRefusalText(r), false); return; }
      toast(t("tasksub.reopenedToast", sub.title));
      onChanged?.();
    } finally {
      setBusy(false);
    }
  }

  return html`<section class=${`tb-sub-bar${compact ? " is-compact" : ""}${sub ? ` st-${sub.state}` : " is-empty"}`} aria-label=${t("tasksub.barLabel")} data-sub-topic-bar=${sub ? sub.name : "none"}>
    ${sub ? html`
      <div class="tb-sub-bar-main">
        <span class="tb-sub-ico" aria-hidden="true"><${BranchIcon} size=${14} /></span>
        <div class="tb-sub-bar-info">
          <div class="tb-sub-bar-title-row">
            ${sub.parent ? html`<span class="tb-sub-parent">${sub.parent}</span><span class="tb-sub-sep" aria-hidden="true">›</span>` : null}
            <strong class="tb-sub-name" title=${sub.name}>${sub.title}</strong>
            <span class=${`tb-sub-state st-${sub.state}`}><span class=${`tb-st-dot${sub.state === "open" ? " is-ok" : sub.state === "closing" || sub.state === "archived" ? " is-warn" : ""}`} aria-hidden="true"></span>${t(STATE_LABEL[sub.state] || "tasksub.stateOpen")}</span>
          </div>
          <div class="tb-sub-bar-meta">
            ${sub.branch ? html`<code class="tb-sub-branch" title=${sub.branch}>${sub.branch}</code>` : null}
            ${sub.otherOpenCards > 0 ? html`<span class="tb-sub-shared">${t(sub.otherOpenCards === 1 ? "tasksub.sharedOther1" : "tasksub.sharedOtherN", sub.otherOpenCards)}</span>` : null}
          </div>
        </div>
      </div>
      <div class="tb-sub-bar-actions">
        ${sub.state !== "gone" && writable ? html`<a class="btn btn-ghost btn-sm tb-sub-chat" href=${chatPath(sub.name)} onClick=${(e) => { e.preventDefault(); navigate(chatPath(sub.name)); }}>
          <${Icon} name="external" size=${14} />${t("tasksub.openChat")}</a>` : null}
        ${writable && sub.state === "open" ? html`<button type="button" class="btn btn-sm tb-sub-archive" disabled=${busy} onClick=${() => void handleArchive()}>
          <${Icon} name="clock" size=${14} />${compact ? t("tasksub.archiveShort") : t("tasksub.archiveBtn")}</button>` : null}
        ${writable && sub.state === "archived" ? html`<button type="button" class="btn btn-primary btn-sm tb-sub-reopen" disabled=${busy} onClick=${() => void handleReopen()}>
          <${Icon} name="restart" size=${14} />${t("tasksub.reopenBtn")}</button>` : null}
        ${canStart && (sub.state === "archived" || sub.state === "gone") ? html`<button type="button" class="btn btn-ghost btn-sm tb-sub-start-btn" disabled=${busy} onClick=${() => setStartOpen(true)}>
          <${Icon} name="plus" size=${14} />${t("tasksub.startNewBtn")}</button>` : null}
      </div>
    ` : html`
      <div class="tb-sub-bar-cta">
        <button type="button" class="btn btn-sm tb-sub-start-btn" title=${t("tasksub.startBtnTip")} onClick=${() => setStartOpen(true)}>
          <${BranchIcon} size=${14} />${t("tasksub.startBtn")}</button>
      </div>
    `}
    ${startOpen && writable ? html`<${CardSubTopicStartDialog} card=${card} instances=${instances} boardOff=${boardOff} leadInstance=${leadInstance}
      onClose=${() => setStartOpen(false)} onStarted=${() => onChanged?.()} />` : null}
  </section>`;
}

/** Dedicated flat `parent › sub-topic` (+ branch + independent archived status) context row for Zone 1 AskCard and Home Waiting (zero pill-in-pill). */
export function CardSubTopicBadge({ card, instances = [] }) {
  const ctx = useMemo(() => cardSubTopicContext(card, instances), [card, instances]);
  if (!ctx) return null;
  const label = ctx.parent ? `${ctx.parent} › ${ctx.title}` : ctx.title;
  return html`<div class=${`cmd-ask-sub st-${ctx.state}`} data-ask-sub=${ctx.name} title=${ctx.branch ? `${label} (${ctx.branch})` : label}>
    <span class="cmd-ask-sub-path">
      <${BranchIcon} size=${14} />
      ${ctx.parent ? html`<span class="cmd-ask-sub-parent">${`${ctx.parent} ›`}</span>` : null}
      <span class="cmd-ask-sub-name">${ctx.title}</span>
    </span>
    ${ctx.branch ? html`<code class="cmd-ask-sub-branch">${ctx.branch}</code>` : null}
    ${ctx.state === "archived" ? html`<span class="cmd-ask-sub-arch"><span class="tb-st-dot is-warn" aria-hidden="true"></span>${t("tasksub.archivedTag")}</span>` : null}
  </div>`;
}
