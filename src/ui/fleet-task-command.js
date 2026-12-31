// Fleet › Tasks: the Command view — puts cards waiting on the person (questions and confirmations, waitsForPerson)
// up front, keeps Agent-to-Agent collaboration quiet in per-Agent swimlanes with inline steer and stop controls,
// and opens a right-side Quick Peek drawer to watch live tool steps and internal discussion without leaving the view.
// Reuses existing APIs only (GET /ui/tasks/board, GET /ui/tasks/work, GET/POST /ui/tasks/cards/:id[/move],
// POST /ui/send, chatOwner.cancelReply / POST /ui/cancel/:name, GET /ui/steps?chat=1). No style attribute (CSP).
import { html, useEffect, useMemo, useRef, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { appStore, useStore } from "/assets/app-store.js";
import { chatPath, detailsPath } from "/assets/app-route.js";
import { navigate } from "/assets/app-nav.js";
import { Dialog } from "/assets/ui-dialog.js";
import { Icon } from "/assets/ui-icons.js";
import { Empty, ErrorState, Skeleton } from "/assets/ui-states.js";
import { toast } from "/assets/ui-toast.js";
import { confirmDialog } from "/assets/ui-confirm.js";
import { InstanceAvatar, dotLabel, dotState, namesOf, namesStore } from "/assets/instance-nav.js";
import { ActivityBlock, activityDrawCtx, activityOffered, activityPrefs, activitySnapshot } from "./chat-activity.js";
import { stepLine } from "./log-row.js";
import { StatusPill, Who, boardApi, checklistText, errorText, moveCard, notesForPeople, relTime, reviewLabel, waitsForYou, waitsList, waitsOn } from "./fleet-task-common.js";
import { FileList, FilesField, fileUrl, previewKind } from "./fleet-task-files.js";
import { AgentTag, claimedSince, liveGroupOf } from "./fleet-task-run.js";
// M-4548: new exports on existing task modules are read via namespace so a stale tab still links cleanly.
import * as taskCommon from "./fleet-task-common.js";
import * as taskFiles from "./fleet-task-files.js";
import * as taskRun from "./fleet-task-run.js";
const CmdStatusIcon = (props) => (typeof taskCommon.StatusIcon === "function"
  ? html`<${taskCommon.StatusIcon} ...${props} />`
  : html`<span class=${`tb-dot st-${props.status}`} aria-hidden="true"></span>`);
const CmdPriorityIcon = (props) => (typeof taskCommon.PriorityIcon === "function" ? html`<${taskCommon.PriorityIcon} ...${props} />` : null);
const validId = (f) => (typeof taskFiles.validId === "function" ? taskFiles.validId(f) : !!f && typeof f.id === "string" && /^[0-9a-f]{32}$/.test(f.id));
const useFeed = (name, on, busy) => { if (typeof taskRun.useFeed === "function") return taskRun.useFeed(name, on, busy); };
import { MdBody, commentHtml } from "./fleet-task-md.js";
import { cardMatches, doneShown, searchMatches } from "./fleet-task-view.js";
import { CardSubTopicBadge, CardSubTopicBar, archivedAssignedSubTopic, closeSubTopicDirect, reopenSubTopicDirect, resolveCardSubTopic, subTopicOf, subTopicRefusalText } from "./fleet-task-sub-topic.js";
import * as taskSub from "./fleet-task-sub-topic.js";
const CmdBranchIcon = (props) => (typeof taskSub.BranchIcon === "function" ? html`<${taskSub.BranchIcon} ...${props} />` : null);
const cmdFilterVisibleInstances = (instances, opts) => (typeof taskSub.filterVisibleBoardInstances === "function"
  ? taskSub.filterVisibleBoardInstances(instances, opts)
  : (Array.isArray(instances) ? instances : []));

/** 14px semantic speech-exclamation SVG icon for blocking "Needs your reply" micro-badge. */
function AskQIcon() {
  return html`<svg class="icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
    <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/>
    <line x1="12" y1="8.5" x2="12" y2="12"/><line x1="12" y1="15.2" x2="12.01" y2="15.2"/>
  </svg>`;
}

/** 14px semantic check-circle SVG icon for "Ready to confirm" micro-badge. */
function AskCIcon() {
  return html`<svg class="icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
    <circle cx="12" cy="12" r="9"/><path d="M8.8 12.3l2.2 2.2 4.4-4.6"/>
  </svg>`;
}

register("taskcmd", {
  en: {
    askTitle: "Needs your reply or decision",
    askHint: "Only questions for you and work waiting for your confirmation. Discussion between agents stays below.",
    askEmpty: "Nothing is waiting for your reply or confirmation. The agents are carrying on by themselves.",
    badgeQuestion: "Needs your reply",
    badgeConfirm: "Ready to confirm",
    fromWho: "from {0}",
    details: "Details",
    noQuestion: "Blocked waiting for your input.",
    noSummary: "Ready for your confirmation.",
    replyPlaceholder: "Type your decision and resume…",
    replyLabel: "Reply to {0}",
    replySend: "Reply and resume",
    confirmDone: "Confirm done",
    sendBack: "Send back",
    uncheckedOne: "1 item unchecked",
    uncheckedMany: "{0} items unchecked",
    viewChecklist: "View checklist",
    lanesTitle: "Live agent activity",
    lanesHint: "Click any card to inspect live steps and agent discussion, or steer an agent and stop its reply in place.",
    scopeLabel: "Swimlane scope",
    scopeProject: "This project",
    scopeAll: "All projects",
    lanesEmpty: "No active Agents or cards match right now.",
    unassignedLane: "Unassigned",
    activeCards1: "1 card",
    activeCardsN: "{0} cards",
    waitingYourReply: "Waiting for your reply on {0}",
    steer: "Steer",
    steerPlaceholder: "Send a direct instruction to {0}…",
    steerLabel: "Steer {0}",
    steerSend: "Send steer",
    steerAdded: "{0}: added to the running turn.",
    steerSent: "{0}: sent into the running turn.",
    steerInterrupted: "{0}: the running turn stopped; the message goes next.",
    steerUnsupported: "{0}: this agent doesn't take interjections, so the message is queued.",
    steerHeld: "{0}: someone else's turn is running, so the message is queued.",
    steerHeldUnverified: "{0}: interjecting isn't verified for this CLI release, so the message is queued.",
    steerRefused: "{0}: the interjection was refused. It goes as the next message.",
    steerPlain: "{0}: message sent.",
    steerFailed: "Could not send to {0}: {1}",
    stop: "Stop reply",
    stopping: "Stopping…",
    stopSent: "{0}: stop request sent",
    stopFailed: "Could not stop {0}'s reply: {1}",
    shownAbove: "Shown above",
    internalWait: "Waiting internally (no action needed from you)",
    internalChat1: "1 comment (internal)",
    internalChatN: "{0} comments (internal)",
    peekOpenFull: "Open full card",
    peekLiveTitle: "{0} live steps",
    peekNotRunning: "Idle right now",
    peekThreadTitle: "Discussion (watch mode)",
    peekThreadNote: "Agent-to-agent discussion stays here without interrupting you. Watch anytime, steer directly, or leave a card comment below.",
    peekThreadEmpty: "No comments yet.",
    peekLogTag: "Progress",
    peekInputPlaceholder: "Steer {0} or leave a card comment…",
    peekCommentPlaceholder: "Leave a card comment…",
    peekInputLabel: "Steer or comment on {0}",
    peekCommentBtn: "Comment",
    peekCommentSent: "Comment posted on {0}",
    peekLoadFailed: "Could not read card {0}",
    workFailed: "Could not refresh Fleet work list.",
    askFilesLabel: "Card attachments",
    askMoreImages: "+{0} more images",
    askOpenFiles: "View attachments in Quick Peek",
    quickPeek: "Peek",
    quickPeekTip: "Open Quick Peek drawer",
    waitShowMore: "Show {0} more",
    waitShowLess: "Show less",
    showArchivedSubs: "Show archived ({0})",
    hideArchivedSubs: "Hide archived",
  },
  "zh-TW": {
    askTitle: "需要你回應和確認",
    askHint: "只顯示問你的問題和等你確認的交件。Agent 之間的討論不會打擾這裡。",
    askEmpty: "目前沒有需要你回應的問題或待確認項目，Agent 們正自行推進中。",
    badgeQuestion: "需要你回覆",
    badgeConfirm: "交件等你確認",
    fromWho: "來自 {0}",
    details: "詳情",
    noQuestion: "卡住，等你回覆後繼續。",
    noSummary: "已完成並等待你確認。",
    replyPlaceholder: "直接輸入你的決定並繼續…",
    replyLabel: "回覆 {0}",
    replySend: "回覆並繼續",
    confirmDone: "確認完成",
    sendBack: "退回修改",
    uncheckedOne: "尚有 1 項未勾選",
    uncheckedMany: "尚有 {0} 項未勾選",
    viewChecklist: "查看清單",
    lanesTitle: "Agent 即時動態",
    lanesHint: "隨時點卡片旁觀執行步驟和 Agent 之間的討論，也可直接「插話」或「停止回覆」",
    scopeLabel: "泳道顯示範圍",
    scopeProject: "本專案",
    scopeAll: "全部專案",
    lanesEmpty: "目前沒有符合條件的 Agent 或卡片。",
    unassignedLane: "尚未指派",
    activeCards1: "1 張卡",
    activeCardsN: "{0} 張卡",
    waitingYourReply: "等待你處理 {0}",
    steer: "插話",
    steerPlaceholder: "直接對 {0} 插話（不用切到聊天）…",
    steerLabel: "對 {0} 插話",
    steerSend: "送出插話",
    steerAdded: "{0}：已加進進行中的這一輪。",
    steerSent: "{0}：已送進進行中的這一輪。",
    steerInterrupted: "{0}：已中斷進行中的這一輪，訊息接著送出。",
    steerUnsupported: "{0}：這個 Agent 不支援插話，訊息已排隊。",
    steerHeld: "{0}：無法插話，進行中的這一輪是別人的，訊息已排隊。",
    steerHeldUnverified: "{0}：無法插話，這個 CLI 版本尚未驗證插話，訊息已排隊。",
    steerRefused: "{0}：插話被拒絕，改在下一輪送出。",
    steerPlain: "{0}：已送出訊息。",
    steerFailed: "無法送出給 {0}：{1}",
    stop: "停止回覆",
    stopping: "正在停止…",
    stopSent: "{0}：已送出停止要求",
    stopFailed: "無法停止 {0} 的回覆：{1}",
    shownAbove: "已顯示於上方待回應",
    internalWait: "內部相依或等待中（無需你介入）",
    internalChat1: "內部討論 1 則",
    internalChatN: "內部討論 {0} 則",
    peekOpenFull: "開啟完整卡片",
    peekLiveTitle: "{0} 即時執行步驟",
    peekNotRunning: "目前未執行",
    peekThreadTitle: "溝通紀錄（旁觀模式）",
    peekThreadNote: "Agent 之間的討論預設留在這裡不打擾你；你隨時可以檢視，或在下方直接插話或留一則卡片留言。",
    peekThreadEmpty: "尚無留言紀錄。",
    peekLogTag: "進度",
    peekInputPlaceholder: "對 {0} 插話，或留一則卡片留言…",
    peekCommentPlaceholder: "留一則卡片留言…",
    peekInputLabel: "對 {0} 插話或留言",
    peekCommentBtn: "留言",
    peekCommentSent: "已在 {0} 留下留言",
    peekLoadFailed: "無法讀取卡片 {0}",
    workFailed: "目前無法更新 Fleet 工作清單。",
    askFilesLabel: "卡片附件",
    askMoreImages: "還有 {0} 張圖片",
    askOpenFiles: "在快速旁觀中檢視附件",
    quickPeek: "旁觀",
    quickPeekTip: "開啟快速旁觀抽屜",
    waitShowMore: "顯示其餘 {0} 張",
    waitShowLess: "收合",
    showArchivedSubs: "顯示已封存（{0}）",
    hideArchivedSubs: "隱藏已封存",
  },
});

const PRIO_RANK = { urgent: 0, high: 1, normal: 2, low: 3 };
const STATUS_RANK = { claimed: 0, blocked: 1, review: 2, open: 3, done: 4, cancelled: 5 };
const BUSY_STATES = new Set(["working", "needs", "stuck"]);
const MAX_ASK_THUMBS = 4;

const rid = () => {
  try { if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") return globalThis.crypto.randomUUID(); } catch { /* fallback */ }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
};

// ── Pure helpers (tests import these) ─────────────────────────

/** Whether a card belongs in Zone 1 (directly waiting on the person's reply or confirmation). */
export const isAskCard = (card) => !!card && card.status !== "cancelled" && waitsForYou(card) && (card.status === "blocked" || card.status === "review");

/** Split valid card attachments into image thumbnails and other files (reusing fleet-task-files.js validId and previewKind). */
export function splitAskFiles(files) {
  const valid = (Array.isArray(files) ? files : []).filter(validId);
  const images = [];
  const others = [];
  for (const f of valid) {
    if (previewKind(f) === "image") images.push(f);
    else others.push(f);
  }
  return { images, others, total: valid.length };
}

/**
 * Cards that directly need the person's reply or confirmation (`waitsForPerson === true`).
 * Questions (blocked) come first, then confirmations (review), ordered by priority and board sort.
 */
export function askCardsOf(cards) {
  return (Array.isArray(cards) ? cards : [])
    .filter(isAskCard)
    .sort((a, b) => {
      const ak = a.status === "blocked" ? 0 : 1, bk = b.status === "blocked" ? 0 : 1;
      if (ak !== bk) return ak - bk;
      return (PRIO_RANK[a.priority] ?? 2) - (PRIO_RANK[b.priority] ?? 2) || (a.sort ?? 0) - (b.sort ?? 0) || String(a.id).localeCompare(String(b.id));
    });
}

/** Order cards inside an Agent's swimlane: in progress first, then blocked, review, to do, done. */
function orderLaneCards(list) {
  return [...list].sort((a, b) => (STATUS_RANK[a.status] ?? 9) - (STATUS_RANK[b.status] ?? 9)
    || (PRIO_RANK[a.priority] ?? 2) - (PRIO_RANK[b.priority] ?? 2)
    || (a.sort ?? 0) - (b.sort ?? 0)
    || String(a.id).localeCompare(String(b.id)));
}

/** Deduplicate cards returned across GET /ui/tasks/work buckets for one Agent. */
function workCardsOf(w) {
  const seen = new Set();
  const out = [];
  for (const list of [w.doing, w.blocked, w.review, w.mains, w.ready, w.waiting]) {
    for (const c of Array.isArray(list) ? list : []) {
      if (!c || !c.id || seen.has(c.id)) continue;
      // Only cards actually owned by this agent (work.ready may include unassigned claimable cards).
      if (c.assignee && c.assignee !== w.name) continue;
      if (!c.assignee) continue;
      seen.add(c.id);
      out.push(c);
    }
  }
  return orderLaneCards(out);
}

/**
 * Build visible Agent swimlanes from GET /ui/tasks/work + visible project cards + dashboard store.
 * Strictly uses only visible agents and cards (never reveals hidden agents over public links).
 * Sub-topics are nested under their parent Agent swimlane (`lane.subLanes`); archived sub-topics are
 * filtered out in both "project" and "all" scope unless they still hold unfinished cards (in which case
 * they are explicitly flagged as archived with a Reopen action so work never stalls invisibly).
 */
/**
 * Compute Fleet Command swimlanes together with the exact count of toggleable empty archived sub-topics
 * for the current scope, filters, and visibility permissions (single source of truth for both lanes and button).
 */
export function computeCommandLanes({ work = null, cards = [], allCards = null, instances = [], exec = {}, awaiting = {}, scope = "project", filters = [], query = "", done = "recent", now = Date.now(), searching = false, showArchived = false, restricted = false, leads = null }) {
  const visInsts = cmdFilterVisibleInstances(instances, { restricted, leads, work, cards: allCards || cards });
  const byInst = new Map(visInsts.map((i) => [i.name, i]));
  const workByName = new Map((Array.isArray(work) ? work : []).map((w) => [w.name, w]));
  const projectByAgent = new Map();
  const unassigned = [];
  const activeFilter = searching || (Array.isArray(filters) && filters.length > 0) || String(query || "").trim() !== "";
  const passesAll = (c) => doneShown(c, done, now) && cardMatches(c, filters) && searchMatches(c, query);

  for (const c of Array.isArray(cards) ? cards : []) {
    if (!c || c.status === "cancelled") continue;
    if (c.assignee) projectByAgent.set(c.assignee, [...(projectByAgent.get(c.assignee) || []), c]);
    else unassigned.push(c);
  }

  const names = new Set([...workByName.keys(), ...projectByAgent.keys(), ...byInst.keys()]);
  const parentLanes = new Map();
  const childEntries = [];
  let hiddenArchivedCount = 0;

  const makeLane = (name, it, w, laneCards, sub = null) => {
    const state = it ? dotState(it, exec[name], awaiting[name]) : null;
    const unfinished = laneCards.filter((c) => c.status !== "done" && c.status !== "cancelled");
    return {
      name,
      it,
      state,
      busy: BUSY_STATES.has(state),
      cards: laneCards,
      unfinishedCount: unfinished.length,
      sentBack: new Set(w && Array.isArray(w.sentBack) ? w.sentBack : []),
      newComments: new Set(w && Array.isArray(w.newComments) ? w.newComments : []),
      unassigned: false,
      subTopic: sub,
      parentName: sub && it ? it.parent : null,
      subLanes: [],
    };
  };

  for (const name of names) {
    const it = byInst.get(name) || null;
    const w = workByName.get(name) || null;
    const sub = subTopicOf(it);
    const laneCards = scope === "all" && w
      ? workCardsOf(w).filter(passesAll)
      : orderLaneCards(projectByAgent.get(name) || []);

    if (sub) {
      const lane = makeLane(name, it, w, laneCards, sub);
      // Archived sub-topics stay visible when they still carry unfinished cards.
      // Empty/finished archived sub-topics are only toggleable when no filter is active, and in project scope only
      // when they actually hold project cards (never pulling unrelated Fleet empty archived sub-topics into a project).
      if (sub.state === "archived") {
        if (lane.unfinishedCount === 0) {
          const toggleable = !activeFilter && (scope === "all" || lane.cards.length > 0);
          if (!toggleable) continue;
          hiddenArchivedCount++;
          if (!showArchived) continue;
        }
      } else {
        if (activeFilter && lane.cards.length === 0) continue;
        // In project scope without active filters, show open/closing sub-topics that have cards, are busy, or are open in all-projects.
        if (scope === "project" && lane.cards.length === 0 && !lane.busy) continue;
      }
      childEntries.push(lane);
      continue;
    }

    // Regular Agent lane (only included if in work/project cards, or later promoted because it owns visible sub-topics).
    if (!workByName.has(name) && !projectByAgent.has(name)) continue;
    const lane = makeLane(name, it, w, laneCards, null);
    if (activeFilter && lane.cards.length === 0) continue;
    if (scope === "project" && lane.cards.length === 0 && !lane.busy) continue;
    parentLanes.set(name, lane);
  }

  // Nest sub-topic lanes directly under their parent Agent swimlane (promoting the parent container if needed).
  const orphanSubs = [];
  for (const child of childEntries) {
    const pName = child.parentName;
    if (pName && (parentLanes.has(pName) || byInst.has(pName) || workByName.has(pName))) {
      let parentLane = parentLanes.get(pName);
      if (!parentLane) {
        const pInst = byInst.get(pName) || null;
        const pWork = workByName.get(pName) || null;
        const pCards = scope === "all" && pWork
          ? workCardsOf(pWork).filter(passesAll)
          : orderLaneCards(projectByAgent.get(pName) || []);
        parentLane = makeLane(pName, pInst, pWork, pCards, null);
        parentLanes.set(pName, parentLane);
      }
      parentLane.subLanes.push(child);
    } else {
      orphanSubs.push(child);
    }
  }

  const subRank = (s) => (s.subTopic?.state === "archived" ? 2 : s.busy ? 0 : 1);
  for (const lane of parentLanes.values()) {
    if (lane.subLanes.length) {
      lane.subLanes.sort((a, b) => subRank(a) - subRank(b)
        || String(a.subTopic?.started_at || "").localeCompare(String(b.subTopic?.started_at || ""))
        || a.name.localeCompare(b.name));
    }
  }

  const lanes = [...parentLanes.values(), ...orphanSubs];
  const hasBusy = (l) => l.busy || (l.subLanes || []).some((s) => s.busy);
  const hasCards = (l) => l.cards.length > 0 || (l.subLanes || []).some((s) => s.cards.length > 0);
  const rank = (l) => (hasBusy(l) ? 0 : hasCards(l) ? 1 : l.it && l.it.status === "running" ? 2 : 3);
  lanes.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));

  if (scope === "project" && unassigned.length > 0) {
    lanes.push({
      name: "",
      it: null,
      state: null,
      busy: false,
      cards: orderLaneCards(unassigned),
      unfinishedCount: unassigned.filter((c) => c.status !== "done" && c.status !== "cancelled").length,
      sentBack: new Set(),
      newComments: new Set(),
      unassigned: true,
      subTopic: null,
      parentName: null,
      subLanes: [],
    });
  }
  return { lanes, hiddenArchivedCount };
}

export function agentLanesOf(opts) {
  return computeCommandLanes(opts).lanes;
}

/**
 * Quiet 1-line internal hint for a card inside an Agent's swimlane.
 * Keeps internal Agent-to-Agent waits/discussions visible in the lane without interrupting Zone 1.
 */
export function internalHintOf(card, sentBack = null) {
  if (!card) return null;
  if (card.status === "blocked" && !waitsForYou(card)) {
    return { kind: "internal", text: card.blockedReason || t("taskcmd.internalWait") };
  }
  if (card.status === "review" && !waitsForYou(card)) {
    return { kind: "internal", text: reviewLabel(card) };
  }
  if (waitsOn(card)) {
    return { kind: "dep", text: t("tasks.waitsFor", waitsList(card, t("tasks.workJoin"))) };
  }
  if (sentBack && sentBack.has(card.id)) {
    return { kind: "sentback", text: t("tasks.workSentBack") };
  }
  if (card.commentCount > 0) {
    return { kind: "chat", text: t(card.commentCount === 1 ? "taskcmd.internalChat1" : "taskcmd.internalChatN", card.commentCount) };
  }
  return null;
}

const STEER_OUTCOME_KEYS = {
  added: "taskcmd.steerAdded",
  sent: "taskcmd.steerSent",
  interrupted: "taskcmd.steerInterrupted",
  unsupported: "taskcmd.steerUnsupported",
  held: "taskcmd.steerHeld",
  held_unverified: "taskcmd.steerHeldUnverified",
  refused: "taskcmd.steerRefused",
};
const STEER_NOTICE_STATES = new Set(["interrupted", "unsupported", "held", "held_unverified", "refused"]);

/** Map a steerAgent() result to an honest toast message and tone matching chat's steer outcomes. */
export function steerFeedback(name, result) {
  if (!result || !result.ok) {
    const why = result && typeof result.reason === "string" ? result.reason : "";
    const key = why ? `chat.sendFailure_${why}` : "";
    let localized = "";
    if (key) {
      if (why === "machine_limit") {
        const d = result.data || {};
        const holders = Array.isArray(d.holders)
          ? d.holders.filter((h) => h && typeof h.name === "string").map((h) => (h.unknown ? t("chat.machineLimitUnknown", h.name) : h.name)).join(", ")
          : "";
        localized = t(key, String(d.limit ?? "?"), holders || "?");
      } else {
        localized = t(key);
      }
    }
    const detail = (localized && localized !== key) ? localized : ((result && result.error) || t("tasks.loadFailed"));
    return { ok: false, text: t("taskcmd.steerFailed", name, detail) };
  }
  const state = typeof result.steer === "string" ? result.steer : "";
  const key = STEER_OUTCOME_KEYS[state] || "taskcmd.steerPlain";
  return { ok: !STEER_NOTICE_STATES.has(state), text: t(key, name) };
}

/** Send an inline steer interjection to an Agent via POST /ui/send with steer: true. */
export async function steerAgent(name, text, fetchFn = globalThis.fetch) {
  const words = String(text || "").trim();
  if (!name || !words) return { ok: false, error: "" };
  try {
    const r = await fetchFn("/ui/send", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ instance: name, message: words, clientId: rid(), steer: true }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || d.error || d.sent === false) {
      const err = d.error || (!r.ok ? `HTTP ${r.status}` : "");
      return { ok: false, error: err, ...(typeof d.reason === "string" ? { reason: d.reason } : {}), data: d };
    }
    const steer = typeof d.steer === "string" ? d.steer : null;
    return { ok: true, steer, data: d };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
}

/**
 * Stop an Agent's current reply immediately: reuses chatStore.cancelReply(name) (same as chat room),
 * falling back to POST /ui/cancel/:name when the chat panel has not been booted (e.g. isolated tests).
 */
export async function stopAgent(name, { chatOwner = appStore.get().chatOwner, fetchFn = globalThis.fetch } = {}) {
  if (!name) return false;
  if (chatOwner && typeof chatOwner.cancelReply === "function") {
    await chatOwner.cancelReply(name);
    return true;
  }
  try {
    const r = await fetchFn(`/ui/cancel/${encodeURIComponent(name)}`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || d.error) {
      toast(t("taskcmd.stopFailed", name, d.error || `HTTP ${r.status}`), false);
      return false;
    }
    toast(t("taskcmd.stopSent", name));
    return true;
  } catch (err) {
    toast(t("taskcmd.stopFailed", name, err && err.message ? err.message : String(err)), false);
    return false;
  }
}

// ── Zone 1: Direct Action Cards Asking YOU ────────────────────

function AskFiles({ cardId, files, onPeek }) {
  const { images, others, total } = splitAskFiles(files);
  if (!total) return null;
  const shown = images.length > MAX_ASK_THUMBS ? images.slice(0, MAX_ASK_THUMBS - 1) : images;
  const extra = images.length - shown.length;
  return html`<div class="cmd-ask-files" aria-label=${t("taskcmd.askFilesLabel")}>
    ${shown.length ? html`<div class="cmd-ask-thumbs">
      ${shown.map((f) => {
        const url = fileUrl(f);
        const label = `${t("taskfiles.openImage")}: ${f.name}`;
        return html`<a key=${f.id} class="cmd-ask-thumb" href=${url} target="_blank" rel="noopener noreferrer" title=${label} aria-label=${label}>
          <img src=${url} alt=${f.name} loading="lazy" decoding="async" />
        </a>`;
      })}
      ${extra > 0 ? html`<button type="button" class="cmd-ask-thumb-more" title=${t("taskcmd.askMoreImages", extra)} aria-label=${t("taskcmd.askMoreImages", extra)} onClick=${() => onPeek(cardId)}>${`+${extra}`}</button>` : null}
    </div>` : null}
    ${others.length ? html`<button type="button" class="cmd-ask-other" title=${t("taskcmd.askOpenFiles")} onClick=${() => onPeek(cardId)}>
      <${Icon} name="attach" size=${14} />
      <span class="cmd-ask-other-name">${others[0].name}</span>
      ${others.length > 1 ? html`<span class="cmd-ask-other-cnt">${`+${others.length - 1}`}</span>` : null}
    </button>` : null}
  </div>`;
}

export function AskCard({ card, files, projectName = null, waitAttr = false, kbdSelected = false, writable, busy, onReply, onConfirm, onSendBack, onPeek, onDetails = null }) {
  const { instances } = useStore(appStore);
  const isQuestion = card.status === "blocked";
  const [draft, setDraft] = useState("");
  const [reopenSub, setReopenSub] = useState(true);
  const unchecked = !isQuestion && Array.isArray(card.acceptance) ? card.acceptance.filter((a) => !a.done).length : 0;
  const gapLabel = unchecked === 1 ? t("taskcmd.uncheckedOne") : unchecked > 1 ? t("taskcmd.uncheckedMany", unchecked) : "";
  const boundSub = resolveCardSubTopic(card, instances);
  const archivedBound = isQuestion ? archivedAssignedSubTopic(card, instances) : null;
  const quote = isQuestion
    ? (card.blockedReason || t("taskcmd.noQuestion"))
    : (card.result || card.state || (gapLabel ? "" : t("taskcmd.noSummary")));

  async function submitReply() {
    const text = draft.trim();
    if (!text || busy) return;
    const ok = await onReply(card, text, archivedBound ? { reopenSubTopic: reopenSub } : undefined);
    if (ok) setDraft("");
  }

  return html`<article class=${`cmd-ask-card${isQuestion ? " is-question" : " is-confirm"}${kbdSelected ? " is-kbd-selected" : ""}`} data-ask-card=${card.id} data-wait=${waitAttr ? card.id : undefined}>
    <div class="cmd-ask-top">
      <span class=${`cmd-ask-badge${isQuestion ? " is-q" : " is-c"}`}>
        ${isQuestion ? html`<${AskQIcon} />` : html`<${AskCIcon} />`}
        <span>${t(isQuestion ? "taskcmd.badgeQuestion" : "taskcmd.badgeConfirm")}</span>
      </span>
      <span class="cmd-ask-sep" aria-hidden="true">·</span>
      <${CmdPriorityIcon} priority=${card.priority} size=${14} title=${t(`tasks.${card.priority}`)} label=${t(`tasks.${card.priority}`)} />
      <span class="tb-code">${card.id}</span>
      ${projectName ? html`<span class="cmd-ask-project" title=${projectName}>${projectName}</span>` : null}
      ${card.assignee && !boundSub && !(instances || []).some((i) => i && i.name === card.assignee && subTopicOf(i))
        ? html`<span class="cmd-ask-from">${t("taskcmd.fromWho", card.assignee)}</span>`
        : null}
      <span class="cmd-ask-top-actions">
        ${onDetails ? html`<button type="button" class="btn btn-ghost btn-sm cmd-ask-watch" title=${t("taskcmd.quickPeekTip")} onClick=${() => onPeek(card.id)}><${Icon} name="eye" size=${14} />${t("taskcmd.quickPeek")}</button>` : null}
        <button type="button" class="btn btn-ghost btn-sm cmd-ask-peek" onClick=${() => (onDetails || onPeek)(card.id)}><span>${t("taskcmd.details")}</span><${Icon} name="external" size=${14} /></button>
      </span>
    </div>
    <h4 class="cmd-ask-head"><button type="button" class="cmd-ask-title" onClick=${() => onPeek(card.id)}>${card.title}</button></h4>
    <div class="cmd-ask-body">
      ${quote ? html`<p class="cmd-ask-quote">${quote}</p>` : null}
      <${CardSubTopicBadge} card=${card} instances=${instances} />
      ${!writable && gapLabel ? html`<div class="cmd-ask-check-warn">
        <span class="tb-tag wrapup cmd-ask-gap">${gapLabel}</span>
        <button type="button" class="link-btn cmd-ask-check-open" onClick=${() => (onDetails || onPeek)(card.id)}>${t("taskcmd.viewChecklist")}</button>
      </div>` : null}
      <${AskFiles} cardId=${card.id} files=${files} onPeek=${onPeek} />
      ${writable && isQuestion && archivedBound ? html`<label class="tb-check cmd-ask-reopen">
        <input type="checkbox" checked=${reopenSub} disabled=${busy} onChange=${(e) => setReopenSub(e.target.checked)} />
        <span>${t("tasksub.reopenInline", archivedBound.title)}</span>
      </label>` : null}
    </div>
    ${!writable ? null : html`<div class="cmd-ask-foot">
      ${isQuestion
        ? html`<div class="cmd-ask-reply">
            <input type="text" value=${draft} disabled=${busy} placeholder=${t("taskcmd.replyPlaceholder")} aria-label=${t("taskcmd.replyLabel", card.id)}
              onInput=${(e) => setDraft(e.target.value)}
              onKeyDown=${(e) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); void submitReply(); } }} />
            <button type="button" class="btn btn-primary btn-sm" disabled=${busy || !draft.trim()} onClick=${() => void submitReply()}><${Icon} name="send" size=${14} />${t("taskcmd.replySend")}</button>
          </div>`
        : html`<div class="cmd-ask-confirm-bar">
            ${gapLabel ? html`<div class="cmd-ask-check-warn">
              <span class="tb-tag wrapup cmd-ask-gap">${gapLabel}</span>
              <button type="button" class="link-btn cmd-ask-check-open" onClick=${() => (onDetails || onPeek)(card.id)}>${t("taskcmd.viewChecklist")}</button>
            </div>` : null}
            <div class="cmd-ask-actions">
              <button type="button" class="btn btn-sm cmd-btn-ok" disabled=${busy} onClick=${() => void onConfirm(card)}><${Icon} name="check" size=${14} />${t("taskcmd.confirmDone")}</button>
              <button type="button" class="btn btn-sm" disabled=${busy} onClick=${() => void onSendBack(card)}>${t("taskcmd.sendBack")}</button>
            </div>
          </div>`}
    </div>`}
  </article>`;
}

// ── Zone 2: Agent Fleet Swimlanes ─────────────────────────────

/** Live one-line step preview for a working Agent (admin sessions with tool progress on; silent fallback otherwise). */
function LaneLiveStep({ name, active, fallback }) {
  useStore(activityPrefs);
  const offered = active && !!name && activityOffered() && activityPrefs.get().on;
  useFeed(name, offered, active);
  let liveText = "";
  if (offered) {
    const snap = activitySnapshot(name);
    const steps = snap && Array.isArray(snap.steps) ? snap.steps : [];
    const last = steps.length ? steps[steps.length - 1] : null;
    if (last) liveText = stepLine(last, activityDrawCtx(name).paths);
  }
  const text = liveText || fallback;
  return text ? html`<span class="cmd-lane-step" title=${text}>${text}</span>` : null;
}

function laneFallbackStep(lane) {
  const claimed = lane.cards.find((c) => c.status === "claimed" && c.state);
  if (claimed) return String(claimed.state).split("\n")[0];
  const ask = lane.cards.find(isAskCard);
  if (ask) return t("taskcmd.waitingYourReply", ask.id);
  const active = lane.cards.filter((c) => c.status !== "done" && c.status !== "cancelled");
  if (active.length === 1) return t("taskcmd.activeCards1");
  if (active.length > 1) return t("taskcmd.activeCardsN", active.length);
  return "";
}

function LaneCards({ lane, kbdCardId, onPeek }) {
  if (!lane.cards.length) return null;
  return html`<div class="cmd-lane-cards">
    ${lane.cards.map((c) => {
      const hint = internalHintOf(c, lane.sentBack);
      const running = c.status === "claimed" && lane.state === "working";
      return html`<div key=${c.id} class=${`cmd-tcard st-${c.status}${running ? " is-run" : ""}${kbdCardId === c.id ? " is-kbd-selected" : ""}`} data-card=${c.id} onClick=${() => onPeek(c.id)}>
        <div class="cmd-tcard-top">
          <${CmdStatusIcon} status=${c.status} size=${14} label=${t(`tasks.${c.status}`)} />
          <span class="tb-code">${c.id}</span>
          <span class="cmd-tcard-st">${t(`tasks.${c.status}`)}</span>
          <${CmdPriorityIcon} priority=${c.priority} size=${14} title=${t(`tasks.${c.priority}`)} label=${t(`tasks.${c.priority}`)} />
          ${isAskCard(c) ? html`<span class="cmd-tcard-above">${t("taskcmd.shownAbove")}</span>` : null}
        </div>
        <button type="button" class="cmd-tcard-title" onClick=${(e) => { e.stopPropagation(); onPeek(c.id); }}>${c.title}</button>
        ${hint ? html`<span class=${`cmd-tinternal k-${hint.kind}`} title=${hint.text}>
          <${Icon} name=${hint.kind === "dep" ? "clock" : "chat"} size=${12} /><span>${hint.text}</span></span>` : null}
      </div>`;
    })}
  </div>`;
}

function SubTopicLane({ lane, writable, steerOpen, stopping, kbdCardId = null, onToggleSteer, onSteer, onStop, onPeek, reload }) {
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [subBusy, setSubBusy] = useState(false);
  const steerRef = useRef(null);
  const steerBtnRef = useRef(null);
  const restoreSteerFocus = useRef(false);

  useEffect(() => {
    if (steerOpen && steerRef.current) steerRef.current.focus();
    else if (!steerOpen && restoreSteerFocus.current) {
      restoreSteerFocus.current = false;
      steerBtnRef.current?.focus?.();
    }
  }, [steerOpen]);

  const sub = lane.subTopic;
  const subState = sub ? sub.state : "open";
  const isOpen = subState === "open";
  const isClosing = subState === "closing";
  const isArchived = subState === "archived";
  const displayName = (sub && sub.title) || (lane.it ? namesOf(lane.it).primary : lane.name);
  const branch = sub && sub.branch ? sub.branch : "";
  const pillState = isArchived ? "archived" : isClosing ? "closing" : (lane.state || "idle");
  const pillText = stopping
    ? t("taskcmd.stopping")
    : isArchived
      ? t("tasksub.archivedTag")
      : isClosing
        ? t("tasksub.stateClosing")
        : lane.state ? dotLabel(lane.state) : "";

  async function submitSteer() {
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    try {
      const ok = await onSteer(lane.name, text);
      if (ok) { setDraft(""); onToggleSteer(null); }
    } finally {
      setSending(false);
    }
  }

  async function handleArchive() {
    if (subBusy) return;
    const parentLabel = lane.parentName || "";
    const msg = lane.unfinishedCount > 0
      ? t("tasksub.archiveAskShared", displayName, lane.unfinishedCount, parentLabel)
      : t("tasksub.archiveAsk", displayName, parentLabel);
    if (!await confirmDialog({ title: t("tasksub.archiveAskTitle"), message: msg, confirmLabel: t("tasksub.archiveConfirm") })) return;
    setSubBusy(true);
    try {
      const r = await closeSubTopicDirect(lane.name);
      if (!r.ok) { toast(subTopicRefusalText(r), false); return; }
      toast(t("tasksub.archivedToast", displayName, parentLabel));
      reload?.();
    } finally {
      setSubBusy(false);
    }
  }

  async function handleReopen() {
    if (subBusy) return;
    setSubBusy(true);
    try {
      const r = await reopenSubTopicDirect(lane.name);
      if (!r.ok) { toast(subTopicRefusalText(r), false); return; }
      toast(t("tasksub.reopenedToast", displayName));
      reload?.();
    } finally {
      setSubBusy(false);
    }
  }

  return html`<div class=${`cmd-sublane${lane.busy ? " is-busy" : ""}${isArchived ? " is-archived" : ""}${isClosing ? " is-closing" : ""}`} data-lane=${lane.name} data-sublane-of=${lane.parentName || ""}>
    <div class="cmd-sublane-head">
      <div class="cmd-sublane-who">
        <span class="cmd-sublane-ico" aria-hidden="true"><${CmdBranchIcon} size=${14} /></span>
        <span class="cmd-sublane-name" title=${lane.name}>${displayName}</span>
        ${branch ? html`<code class="cmd-sublane-branch" title=${branch}>${branch}</code>` : null}
      </div>
      ${pillText ? html`<span class=${`cmd-lane-pill s-${pillState}`}>${pillState === "working" ? html`<span class="tr-dot" aria-hidden="true"></span>` : null}${pillText}</span>` : null}
      ${isArchived && lane.unfinishedCount > 0 ? html`<span class="cmd-sublane-warn">${t("tasksub.archivedUnfinishedNote")}</span>`
        : !isArchived ? html`<${LaneLiveStep} name=${lane.name} active=${lane.state === "working"} fallback=${laneFallbackStep(lane)} />` : null}
      ${writable ? html`<div class="cmd-lane-ctrl">
        <a class="btn btn-ghost btn-sm" href=${chatPath(lane.name)} onClick=${(e) => { e.preventDefault(); navigate(chatPath(lane.name)); }}>
          <${Icon} name="external" size=${14} />${t("tasksub.openChat")}</a>
        ${isOpen ? html`<button type="button" ref=${steerBtnRef} class="btn btn-ghost btn-sm" aria-expanded=${steerOpen ? "true" : "false"} onClick=${() => onToggleSteer(steerOpen ? null : lane.name)}>
          <${Icon} name="chat" size=${14} />${t("taskcmd.steer")}</button>` : null}
        ${isOpen && lane.busy ? html`<button type="button" class="btn btn-danger btn-sm" disabled=${stopping} onClick=${() => void onStop(lane.name)}>
          <${Icon} name="stop" size=${14} />${stopping ? t("taskcmd.stopping") : t("taskcmd.stop")}</button>` : null}
        ${isOpen ? html`<button type="button" class="btn btn-ghost btn-sm cmd-sublane-archive" disabled=${subBusy} onClick=${() => void handleArchive()}>
          <${Icon} name="clock" size=${14} />${t("tasksub.archiveShort")}</button>` : null}
        ${isArchived ? html`<button type="button" class="btn btn-primary btn-sm cmd-sublane-reopen" disabled=${subBusy} onClick=${() => void handleReopen()}>
          <${Icon} name="restart" size=${14} />${t("tasksub.reopenBtn")}</button>` : null}
      </div>` : null}
    </div>
    ${writable && isOpen && steerOpen ? html`<div class="cmd-lane-steer">
      <input type="text" ref=${steerRef} value=${draft} disabled=${sending} placeholder=${t("taskcmd.steerPlaceholder", displayName)} aria-label=${t("taskcmd.steerLabel", displayName)}
        onInput=${(e) => setDraft(e.target.value)}
        onKeyDown=${(e) => {
          if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); void submitSteer(); }
          else if (e.key === "Escape") { e.preventDefault(); restoreSteerFocus.current = true; onToggleSteer(null); }
        }} />
      <button type="button" class="btn btn-primary btn-sm" disabled=${sending || !draft.trim()} onClick=${() => void submitSteer()}>${t("taskcmd.steerSend")}</button>
      <button type="button" class="btn btn-ghost btn-sm" disabled=${sending} onClick=${() => onToggleSteer(null)}>${t("tasks.cancel")}</button>
    </div>` : null}
    <${LaneCards} lane=${lane} kbdCardId=${kbdCardId} onPeek=${onPeek} />
  </div>`;
}

function AgentLane({ lane, writable, steerFor, stoppingSet, kbdCardId = null, onToggleSteer, onSteer, onStop, onPeek, reload }) {
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [subsExpanded, setSubsExpanded] = useState(true);
  const steerRef = useRef(null);
  const steerBtnRef = useRef(null);
  const restoreSteerFocus = useRef(false);

  const steerOpen = steerFor === lane.name;
  const stopping = stoppingSet.has(lane.name);

  useEffect(() => {
    if (steerOpen && steerRef.current) steerRef.current.focus();
    else if (!steerOpen && restoreSteerFocus.current) {
      restoreSteerFocus.current = false;
      steerBtnRef.current?.focus?.();
    }
  }, [steerOpen]);

  const canControl = writable && !lane.unassigned && !!lane.it;
  const displayName = lane.unassigned ? t("taskcmd.unassignedLane") : lane.it ? namesOf(lane.it).primary : lane.name;
  const altName = lane.it ? namesOf(lane.it).secondary : "";
  const pillState = lane.state || "idle";
  const pillText = stopping ? t("taskcmd.stopping") : lane.state ? dotLabel(lane.state) : "";
  const subLanes = Array.isArray(lane.subLanes) ? lane.subLanes : [];

  async function submitSteer() {
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    try {
      const ok = await onSteer(lane.name, text);
      if (ok) { setDraft(""); onToggleSteer(null); }
    } finally {
      setSending(false);
    }
  }

  return html`<section class=${`cmd-lane${lane.busy ? " is-busy" : ""}${lane.unassigned ? " is-unassigned" : ""}${subLanes.length ? " has-subs" : ""}`} data-lane=${lane.unassigned ? "unassigned" : lane.name}>
    <div class="cmd-lane-head">
      <div class="cmd-lane-who">
        ${lane.unassigned
          ? html`<span class="cmd-lane-icon" aria-hidden="true"><${Icon} name="inbox" size=${16} /></span>`
          : lane.it
            ? html`<${InstanceAvatar} it=${lane.it} state=${lane.state} />`
            : html`<${Who} name=${lane.name} />`}
        <span class="cmd-lane-name" title=${lane.name || displayName}>${displayName}</span>
        ${altName ? html`<span class="muted cmd-lane-alt">${altName}</span>` : null}
      </div>
      ${pillText ? html`<span class=${`cmd-lane-pill s-${pillState}`}>${pillState === "working" ? html`<span class="tr-dot" aria-hidden="true"></span>` : null}${pillText}</span>` : null}
      ${subLanes.length ? html`<button type="button" class="btn btn-ghost btn-sm cmd-lane-subtoggle" aria-expanded=${subsExpanded ? "true" : "false"}
        title=${t(subsExpanded ? "tasksub.collapseSubs" : "tasksub.expandSubs")} onClick=${() => setSubsExpanded((v) => !v)}>
        <${Icon} name="chevron" size=${14} cls=${subsExpanded ? "tb-chev open" : "tb-chev"} />
        <span>${t("tasksub.subTopicsCount", subLanes.length)}</span>
      </button>` : null}
      <${LaneLiveStep} name=${lane.name} active=${lane.state === "working"} fallback=${laneFallbackStep(lane)} />
      ${canControl ? html`<div class="cmd-lane-ctrl">
        <button type="button" ref=${steerBtnRef} class="btn btn-ghost btn-sm" aria-expanded=${steerOpen ? "true" : "false"} onClick=${() => onToggleSteer(steerOpen ? null : lane.name)}>
          <${Icon} name="chat" size=${14} />${t("taskcmd.steer")}</button>
        ${lane.busy ? html`<button type="button" class="btn btn-danger btn-sm" disabled=${stopping} onClick=${() => void onStop(lane.name)}>
          <${Icon} name="stop" size=${14} />${stopping ? t("taskcmd.stopping") : t("taskcmd.stop")}</button>` : null}
      </div>` : null}
    </div>
    ${canControl && steerOpen ? html`<div class="cmd-lane-steer">
      <input type="text" ref=${steerRef} value=${draft} disabled=${sending} placeholder=${t("taskcmd.steerPlaceholder", lane.name)} aria-label=${t("taskcmd.steerLabel", lane.name)}
        onInput=${(e) => setDraft(e.target.value)}
        onKeyDown=${(e) => {
          if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); void submitSteer(); }
          else if (e.key === "Escape") { e.preventDefault(); restoreSteerFocus.current = true; onToggleSteer(null); }
        }} />
      <button type="button" class="btn btn-primary btn-sm" disabled=${sending || !draft.trim()} onClick=${() => void submitSteer()}>${t("taskcmd.steerSend")}</button>
      <button type="button" class="btn btn-ghost btn-sm" disabled=${sending} onClick=${() => onToggleSteer(null)}>${t("tasks.cancel")}</button>
    </div>` : null}
    <${LaneCards} lane=${lane} kbdCardId=${kbdCardId} onPeek=${onPeek} />
    ${subLanes.length && subsExpanded ? html`<div class="cmd-lane-subs">
      ${subLanes.map((sub) => html`<${SubTopicLane} key=${sub.name} lane=${sub} writable=${writable} steerOpen=${steerFor === sub.name} stopping=${stoppingSet.has(sub.name)}
        kbdCardId=${kbdCardId} onToggleSteer=${onToggleSteer} onSteer=${onSteer} onStop=${onStop} onPeek=${onPeek} reload=${reload} />`)}
    </div>` : null}
  </section>`;
}

// ── Zone 3: Quick Peek Drawer ─────────────────────────────────

export function QuickPeekDrawer({ cardId, cardSummary, allCards, boardOff = [], leadInstance = null, tick, writable, stopping, onClose, onSelectCard, onOpenFull, onSteer, onStop, reload }) {
  const store = useStore(appStore);
  useStore(activityPrefs);
  const [detail, setDetail] = useState(null);
  const [error, setError] = useState(false);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const seq = useRef(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; seq.current++; };
  }, []);

  async function loadDetail() {
    const mine = ++seq.current;
    try {
      const d = await boardApi.card(cardId);
      if (mounted.current && mine === seq.current) { setDetail(d); setError(false); }
    } catch {
      if (mounted.current && mine === seq.current) setError(true);
    }
  }
  // Reset drawer state only when switching cards; invalidate any in-flight fetch on cleanup.
  useEffect(() => {
    setDetail(null);
    setError(false);
    setInput("");
    return () => { seq.current++; };
  }, [cardId]);
  // Silent background refresh on tick: keeps existing detail and draft input intact.
  useEffect(() => {
    void loadDetail();
  }, [cardId, tick]);

  const card = (detail && detail.card) || cardSummary;
  const assignee = card && card.assignee ? card.assignee : null;
  const instances = store.instances || [];
  const it = assignee ? instances.find((i) => i.name === assignee) || null : null;
  const assigneeSub = subTopicOf(it);
  const canSteerIt = !!it && (!assigneeSub || assigneeSub.state === "open");
  const state = it ? dotState(it, (store.exec || {})[assignee], (store.awaiting || {})[assignee]) : null;
  const busy = BUSY_STATES.has(state);
  const isStopping = !!assignee && stopping.has(assignee);

  const offered = busy && !!it && activityOffered() && activityPrefs.get().on;
  useFeed(assignee, offered, busy);
  const snap = offered ? activitySnapshot(assignee) : null;
  const group = snap ? liveGroupOf(snap, { since: claimedSince(detail), busy }) : null;
  const stepsOff = snap && !snap.dead && snap.info && snap.info.level === "off";
  const noSteps = snap && snap.info && snap.info.supported === false;

  // Public-link-safe markdown options: only highlight visible fleet instances and visible board cards.
  const mdOpts = useMemo(() => {
    const cardMap = new Map((allCards || []).map((c) => [c.id, c]));
    const mentionLabels = instances.map((i) => i && i.name).filter(Boolean).map((n) => `@${n}`);
    return {
      ...(mentionLabels.length ? { mentionLabels } : {}),
      ...(cardMap.size ? { taskRefs: (code) => { const c = cardMap.get(code); return c ? { title: c.title, status: c.status, statusLabel: t(`tasks.${c.status}`) } : null; } } : {}),
    };
  }, [allCards, instances]);

  const attachments = useMemo(() => (detail && Array.isArray(detail.attachments) ? detail.attachments : []), [detail]);

  const entries = useMemo(() => {
    if (!detail) return [];
    const files = Array.isArray(detail.attachments) ? detail.attachments : [];
    const list = [];
    for (const c of detail.comments || []) {
      if (c.deleted) continue;
      list.push({
        key: `c-${c.id}`,
        type: "comment",
        id: c.id,
        at: c.at,
        who: c.author,
        by: c.authorKind || "",
        text: c.text,
        kind: c.kind,
        files: files.filter((f) => f.entryId === c.id),
      });
    }
    for (const l of detail.logs || []) {
      list.push({ key: `l-${l.id}`, type: "log", at: l.at, who: l.author, by: l.authorKind || "", text: l.text });
    }
    return list.sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0));
  }, [detail]);

  async function sendComment() {
    const text = input.trim();
    if (!text || sending || !card) return;
    const targetId = card.id;
    setSending(true);
    try {
      const r = await boardApi.update(targetId, { comment: text });
      for (const n of notesForPeople(r && r.notes)) toast(n);
      toast(t("taskcmd.peekCommentSent", targetId));
      reload();
      if (!mounted.current) return;
      setInput("");
      await loadDetail();
    } catch (err) {
      toast(errorText(err), false);
    } finally {
      if (mounted.current) setSending(false);
    }
  }

  async function sendSteer() {
    const text = input.trim();
    if (!text || sending || !it) return;
    setSending(true);
    try {
      const ok = await onSteer(assignee, text);
      if (ok && mounted.current) setInput("");
    } finally {
      if (mounted.current) setSending(false);
    }
  }

  const headTitle = card
    ? `${card.id} · ${t(`tasks.${card.status}`)}${assignee ? ` · ${assignee}` : ""}`
    : cardId;

  const tools = html`<button type="button" class="btn btn-ghost btn-sm cmd-peek-open" onClick=${() => { onClose(); onOpenFull(cardId); }}>
    <${Icon} name="external" size=${14} />${t("taskcmd.peekOpenFull")}</button>`;

  const actions = writable && card ? html`<div class="cmd-peek-foot">
    <input type="text" value=${input} disabled=${sending}
      placeholder=${canSteerIt ? t("taskcmd.peekInputPlaceholder", assignee) : t("taskcmd.peekCommentPlaceholder")}
      aria-label=${t("taskcmd.peekInputLabel", card.id)}
      onInput=${(e) => setInput(e.target.value)}
      onKeyDown=${(e) => {
        if (e.key === "Enter" && !e.isComposing) {
          e.preventDefault();
          void (canSteerIt ? sendSteer() : sendComment());
        }
      }} />
    ${canSteerIt ? html`<button type="button" class="btn btn-primary btn-sm" disabled=${sending || !input.trim()} onClick=${() => void sendSteer()}>${t("taskcmd.steer")}</button>` : null}
    <button type="button" class=${`btn btn-sm${canSteerIt ? "" : " btn-primary"}`} disabled=${sending || !input.trim()} onClick=${() => void sendComment()}>${t("taskcmd.peekCommentBtn")}</button>
  </div>` : null;

  return html`<${Dialog} title=${headTitle} onClose=${onClose} wide drawer tools=${tools} actions=${actions} cls="cmd-peek-dlg">
    <div class="cmd-peek">
      ${card ? html`<div class="cmd-peek-summary">
        <h3 class="cmd-peek-title">${card.title}</h3>
        <div class="cmd-peek-meta">
          <${StatusPill} status=${card.status} card=${card} />
          <${CmdPriorityIcon} priority=${card.priority} size=${14} title=${t(`tasks.${card.priority}`)} label=${t(`tasks.${card.priority}`)} />
          ${assignee ? html`<${Who} name=${assignee} presence />` : html`<span class="muted">${t("tasks.nobody")}</span>`}
        </div>
        ${card.status === "blocked" && card.blockedReason ? html`<p class="cmd-peek-callout is-q">${card.blockedReason}</p>` : null}
        ${card.status === "review" && (card.result || card.state) ? html`<p class="cmd-peek-callout is-c">${card.result || card.state}</p>` : null}
      </div>` : null}

      ${card ? html`<${CardSubTopicBar} card=${card} instances=${instances} boardOff=${boardOff} leadInstance=${(detail && detail.leader && detail.leader.name) || leadInstance} writable=${writable} compact
        onChanged=${() => { void loadDetail(); reload(); }} />` : null}

      ${it ? html`<section class="cmd-peek-live" aria-label=${t("taskcmd.peekLiveTitle", assignee)}>
        <div class="cmd-peek-live-head">
          <span class="cmd-peek-live-who">
            <${InstanceAvatar} it=${it} state=${state} />
            <strong>${t("taskcmd.peekLiveTitle", assignee)}</strong>
          </span>
          <div class="cmd-peek-live-actions">
            <a class="btn btn-ghost btn-sm" href=${chatPath(assignee)} title=${t("taskrun.openChatTip", assignee)}>
              <${Icon} name="chat" size=${14} />${t("taskrun.openChat")}</a>
            ${writable && busy
              ? html`<button type="button" class="btn btn-danger btn-sm" disabled=${isStopping} onClick=${() => void onStop(assignee)}>
                  <${Icon} name="stop" size=${14} />${isStopping ? t("taskcmd.stopping") : t("taskcmd.stop")}</button>`
              : !busy ? html`<span class="muted cmd-peek-idle">${t("taskcmd.peekNotRunning")}</span>` : null}
          </div>
        </div>
        ${group ? html`<${ActivityBlock} group=${group} ctx=${activityDrawCtx(assignee)} />` : null}
        ${!group && noSteps ? html`<p class="muted cmd-peek-subnote">${t("taskrun.noSteps")}</p>`
          : !group && stepsOff ? html`<p class="muted cmd-peek-subnote">${t("taskrun.stepsOff", assignee)} <a class="link" href=${detailsPath(assignee)}>${t("taskrun.stepsOffLink")}</a></p>`
          : !group && !busy ? html`<p class="muted cmd-peek-subnote">${t("taskrun.idleNote", assignee)}</p>` : null}
      </section>` : null}

      <${FilesField} files=${attachments} />

      <section class="cmd-peek-thread" aria-label=${t("taskcmd.peekThreadTitle")}>
        <h4 class="cmd-peek-sec-title">${t("taskcmd.peekThreadTitle")}</h4>
        <p class="cmd-peek-note">${t("taskcmd.peekThreadNote")}</p>
        ${error ? html`<${ErrorState} message=${t("taskcmd.peekLoadFailed", cardId)} onRetry=${() => void loadDetail()} />`
          : !detail ? html`<${Skeleton} lines=${3} />`
          : !entries.length ? html`<p class="muted cmd-peek-empty">${t("taskcmd.peekThreadEmpty")}</p>`
          : html`<ol class="cmd-peek-list">${entries.map((e) => {
            const byPerson = e.by === "person";
            const byAgent = e.by === "instance";
            const body = e.type === "comment" ? commentHtml(e.text, mdOpts) : "";
            return html`<li key=${e.key} class=${`cmd-peek-msg${byPerson ? " by-person" : ""}${e.type === "log" ? " is-log" : ""}`}>
              <div class="cmd-peek-msg-head">
                <strong class="cmd-peek-msg-who">${e.who}</strong>
                ${byAgent ? html`<${AgentTag} />` : null}
                ${e.type === "log" ? html`<span class="tb-tag tl-kind">${t("taskcmd.peekLogTag")}</span>` : null}
                ${e.kind === "reject" ? html`<span class="tb-tag st-blocked">${t("taskcard.rejectTag")}</span>` : null}
                ${e.kind === "approve" ? html`<span class="tb-tag st-done">${t("taskcard.approveTag")}</span>` : null}
                <span class="muted cmd-peek-msg-time">${relTime(e.at)}</span>
              </div>
              ${body ? html`<${MdBody} body=${body} onOpenCard=${(refId) => onSelectCard(refId)} />` : e.text ? html`<div class="cmd-peek-msg-body">${e.text}</div>` : null}
              ${e.files && e.files.length ? html`<${FileList} files=${e.files} cls="cmd-peek-msg-files" />` : null}
            </li>`;
          })}</ol>`}
      </section>
    </div>
  </${Dialog}>`;
}

// ── Shared hooks for Zone 1 AskCard & Quick Peek (reused by Home Waiting and CommandView) ──

/**
 * On-demand attachment loader for Zone 1 / Home waiting cards that carry files
 * (GET /ui/tasks/board returns attachmentCount only). Deduplicates by
 * (attachmentCount, version, updatedAt) so unrelated board ticks do not trigger
 * redundant fetches; guards unmount/races via unique per-request tokens; prunes
 * inactive card keys and caches when a card leaves the visible ask list or its
 * attachmentCount drops to 0.
 */
export function useAskFiles(asks) {
  const [askFiles, setAskFiles] = useState(() => ({}));
  const askFilesToken = useRef(new Map());
  const askFilesKey = useRef(new Map());
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      askFilesToken.current.clear();
      askFilesKey.current.clear();
    };
  }, []);

  useEffect(() => {
    const activeIds = new Set();
    for (const c of Array.isArray(asks) ? asks : []) {
      if (!c || !c.id) continue;
      if (Array.isArray(c.attachments)) continue;
      if ((c.attachmentCount ?? 0) <= 0) continue;
      activeIds.add(c.id);
      const reqKey = `${c.attachmentCount}|${c.version ?? ""}|${c.updatedAt ?? ""}`;
      if (askFilesKey.current.get(c.id) === reqKey) continue;
      askFilesKey.current.set(c.id, reqKey);
      const mine = Symbol("askFiles");
      askFilesToken.current.set(c.id, mine);
      const cardId = c.id;
      boardApi.card(cardId).then(
        (d) => {
          if (!mounted.current || askFilesToken.current.get(cardId) !== mine) return;
          const next = Array.isArray(d && d.attachments) ? d.attachments : [];
          setAskFiles((cur) => {
            const prev = cur[cardId];
            if (prev && prev.length === next.length && prev.every((f, i) => f && next[i] && f.id === next[i].id && f.name === next[i].name && f.kind === next[i].kind)) {
              return cur;
            }
            return { ...cur, [cardId]: next };
          });
        },
        () => {
          if (mounted.current && askFilesToken.current.get(cardId) === mine) askFilesKey.current.delete(cardId);
        },
      );
    }
    for (const id of [...askFilesKey.current.keys()]) {
      if (!activeIds.has(id)) askFilesKey.current.delete(id);
    }
    for (const id of [...askFilesToken.current.keys()]) {
      if (!activeIds.has(id)) askFilesToken.current.delete(id);
    }
    setAskFiles((cur) => {
      let dirty = false;
      for (const id of Object.keys(cur)) {
        if (!activeIds.has(id)) { dirty = true; break; }
      }
      if (!dirty) return cur;
      const next = {};
      for (const id of Object.keys(cur)) if (activeIds.has(id)) next[id] = cur[id];
      return next;
    });
  }, [asks]);

  return askFiles;
}

/** Per-card in-flight lock for Zone 1 inline reply, Confirm, and Send back actions (with 409 recovery via moveCard). */
export function useAskActions(reload) {
  const pendingCards = useRef(new Set());
  const [busyCards, setBusyCards] = useState(() => new Set());

  async function runCardAction(card, fn, okKey) {
    if (pendingCards.current.has(card.id)) return false;
    pendingCards.current.add(card.id);
    setBusyCards(new Set(pendingCards.current));
    try {
      const r = await fn();
      if (r) { toast(t(okKey, card.id)); reload(); return true; }
      return false;
    } finally {
      pendingCards.current.delete(card.id);
      setBusyCards(new Set(pendingCards.current));
    }
  }

  return {
    busyCards,
    handleReply: (card, text, extra = undefined) => runCardAction(card, () => moveCard(card, "claimed", { comment: text, ...(extra || {}) }), "tasks.answered"),
    handleConfirm: (card) => runCardAction(card, () => moveCard(card, "done"), "tasks.confirmed"),
    handleSendBack: (card) => runCardAction(card, () => moveCard(card, "claimed"), "tasks.sentBack"),
  };
}

/** Shared Steer and Stop handlers for Agent swimlanes and Quick Peek drawers. */
export function useAgentControls() {
  const { chatOwner } = useStore(appStore);
  const pendingStops = useRef(new Set());
  const [stopping, setStopping] = useState(() => new Set());

  async function handleSteer(name, text) {
    const r = await steerAgent(name, text);
    const fb = steerFeedback(name, r);
    toast(fb.text, fb.ok);
    return r.ok;
  }

  async function handleStop(name) {
    if (pendingStops.current.has(name)) return;
    pendingStops.current.add(name);
    setStopping(new Set(pendingStops.current));
    try {
      await stopAgent(name, { chatOwner });
    } finally {
      pendingStops.current.delete(name);
      setStopping(new Set(pendingStops.current));
    }
  }

  return { stopping, handleSteer, handleStop };
}

// ── Main Command View ─────────────────────────────────────────

export function CommandView({ cards, allCards, leads = [], boardOff = [], leadInstance = null, tick = 0, writable = false, kbdCardId = null, onOpen, reload, searching = false, filters = [], query = "", done = "recent", now = Date.now(), onQuery = null, archived = false }) {
  const { instances, exec, awaiting } = useStore(appStore);
  useStore(namesStore);
  const [work, setWork] = useState(null);
  const [workErr, setWorkErr] = useState(false);
  const [workRetry, setWorkRetry] = useState(0);
  const [scope, setScope] = useState("project");
  const [showArchived, setShowArchived] = useState(false);
  const [steerFor, setSteerFor] = useState(null);
  const [peekId, setPeekId] = useState(null);

  useEffect(() => {
    let live = true;
    boardApi.work().then(
      (d) => { if (live) { setWork(Array.isArray(d && d.instances) ? d.instances : []); setWorkErr(false); } },
      () => { if (live) setWorkErr(true); },
    );
    return () => { live = false; };
  }, [tick, workRetry]);

  const asks = useMemo(() => askCardsOf(cards), [cards]);
  const askFiles = useAskFiles(asks);
  const { busyCards, handleReply, handleConfirm, handleSendBack } = useAskActions(reload);
  const { stopping, handleSteer, handleStop } = useAgentControls();

  const { lanes, hiddenArchivedCount } = useMemo(
    () => computeCommandLanes({ work, cards, allCards, instances, exec, awaiting, scope, filters, query, done, now, searching, showArchived, restricted: !writable, leads }),
    [work, cards, allCards, instances, exec, awaiting, scope, filters, query, done, now, searching, showArchived, writable, leads],
  );
  const peekSummary = useMemo(() => {
    if (!peekId) return null;
    const direct = (allCards || []).find((c) => c.id === peekId) || (cards || []).find((c) => c.id === peekId);
    if (direct) return direct;
    for (const l of lanes) {
      const hit = l.cards.find((c) => c.id === peekId);
      if (hit) return hit;
      for (const s of l.subLanes || []) {
        const subHit = s.cards.find((c) => c.id === peekId);
        if (subHit) return subHit;
      }
    }
    return null;
  }, [peekId, allCards, cards, lanes]);

  if (searching && !asks.length && !lanes.length) {
    return html`<${Empty} icon="tasks" title=${t("tasks.emptyFiltered")} hint=${archived ? undefined : t("tasks.emptyBoardHint")}
      action=${query.trim() !== "" && onQuery ? html`<button type="button" class="btn" onClick=${() => onQuery("")}>${t("taskview.clearSearch")}</button>` : null} />`;
  }

  return html`<div class="cmd-view">
    <section class="cmd-zone cmd-ask-zone" aria-label=${t("taskcmd.askTitle")}>
      <div class="cmd-sec-head">
        <h3 class="cmd-sec-title">${t("taskcmd.askTitle")} <span class=${`cmd-cnt${asks.length ? " has-items" : ""}`}>${asks.length}</span></h3>
        <span class="cmd-sec-hint">${t("taskcmd.askHint")}</span>
      </div>
      ${asks.length === 0
        ? html`<div class="cmd-ask-empty"><${CmdStatusIcon} status="done" size=${14} /><span>${t("taskcmd.askEmpty")}</span></div>`
        : html`<div class="cmd-ask-grid">${asks.map((c) => html`<${AskCard} key=${c.id} card=${c} files=${Array.isArray(c.attachments) ? c.attachments : (askFiles[c.id] || [])} writable=${writable} busy=${busyCards.has(c.id)} kbdSelected=${kbdCardId === c.id}
            onReply=${handleReply} onConfirm=${handleConfirm} onSendBack=${handleSendBack} onPeek=${setPeekId} onDetails=${onOpen} />`)}</div>`}
    </section>

    <section class="cmd-zone cmd-lanes-zone" aria-label=${t("taskcmd.lanesTitle")}>
      <div class="cmd-sec-head">
        <h3 class="cmd-sec-title">${t("taskcmd.lanesTitle")}</h3>
        <div class="tb-seg cmd-scope-seg" role="group" aria-label=${t("taskcmd.scopeLabel")}>
          <button type="button" aria-pressed=${scope === "project" ? "true" : "false"} class=${`tb-seg-btn${scope === "project" ? " active" : ""}`}
            onClick=${() => setScope("project")}>${t("taskcmd.scopeProject")}</button>
          <button type="button" aria-pressed=${scope === "all" ? "true" : "false"} class=${`tb-seg-btn${scope === "all" ? " active" : ""}`}
            onClick=${() => setScope("all")}>${t("taskcmd.scopeAll")}</button>
        </div>
        ${hiddenArchivedCount > 0 ? html`<button type="button" class="btn btn-ghost btn-sm cmd-show-archived" aria-pressed=${showArchived ? "true" : "false"} onClick=${() => setShowArchived((v) => !v)}>
          <${Icon} name="clock" size=${14} />${showArchived ? t("taskcmd.hideArchivedSubs") : t("taskcmd.showArchivedSubs", hiddenArchivedCount)}
        </button>` : null}
        <span class="cmd-sec-hint">${t("taskcmd.lanesHint")}</span>
      </div>
      ${workErr && !work ? html`<${ErrorState} message=${t("taskcmd.workFailed")} onRetry=${() => setWorkRetry((n) => n + 1)} />`
        : !work && !lanes.length ? html`<${Skeleton} lines=${4} />`
        : !lanes.length ? html`<${Empty} icon="team" title=${t("taskcmd.lanesEmpty")} />`
        : html`<div class="cmd-lanes">${lanes.map((lane) => html`<${AgentLane} key=${lane.unassigned ? "__unassigned" : lane.name}
            lane=${lane} writable=${writable} steerFor=${steerFor} stoppingSet=${stopping} kbdCardId=${kbdCardId}
            onToggleSteer=${setSteerFor} onSteer=${handleSteer} onStop=${handleStop} onPeek=${setPeekId} reload=${reload} />`)}</div>`}
    </section>

    ${peekId ? html`<${QuickPeekDrawer} key=${peekId} cardId=${peekId} cardSummary=${peekSummary} allCards=${allCards} boardOff=${boardOff} leadInstance=${leadInstance} tick=${tick} writable=${writable}
      stopping=${stopping} onClose=${() => setPeekId(null)} onSelectCard=${setPeekId} onOpenFull=${onOpen}
      onSteer=${handleSteer} onStop=${handleStop} reload=${reload} />` : null}
  </div>`;
}
