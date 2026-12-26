// The task board's shared pieces (Fleet › Tasks): its words, the numbers a project shows, the requests, asking for a
// reason, moving a card, and the small marks (status pill, progress bar, who). fleet-tasks.js draws the board and
// fleet-task-card.js one card; both use these. No style attribute anywhere (the CSP): bars are SVG rects.
import { html, useEffect, useState } from "/assets/app-html.js";
import { t, register, lang } from "/assets/app-i18n.js";
import { appStore, createStore, useStore } from "/assets/app-store.js";
import { identityOf, paintIdentity, useIdentityColors } from "/assets/identity-color.js";
import { dotState } from "/assets/instance-nav.js";
import { Dialog } from "/assets/ui-dialog.js";
import { toast } from "/assets/ui-toast.js";
import { Icon } from "/assets/ui-icons.js";
import { sectionPath } from "/assets/app-route.js";
import { SubTopicMoveHost, archivedAssignedSubTopic, askSubTopicMovePrompt, resolveCardSubTopic, subTopicNoteText } from "./fleet-task-sub-topic.js";

register("tasks", {
  en: {
    open: "To do", claimed: "In progress", blocked: "Blocked", review: "To confirm", done: "Done", cancelled: "Cancelled",
    reviewYou: "Waiting for you", reviewBy: "Waiting for {0}", reviewByTip: "{0} confirms it, not you",
    main: "Main task", sub: "Sub task", urgent: "Urgent", high: "High", normal: "Normal", low: "Low",
    sizeS: "Small", sizeM: "Medium", sizeL: "Large", sizeNone: "Not sized",
    projects: "Projects", noProject: "No project", noProjectDesc: "Tasks the fleet opened outside any project",
    newProject: "New project", newMain: "Main task", archived: "Archived", archive: "Archive", restore: "Restore",
    rename: "Edit project", projectName: "Name", projectDesc: "Description",
    projectLead: "Lead instance", projectLeadNone: "None — General", projectLeadHint: "Cards of this project that wait for you (to confirm, or blocked) get their buttons in the lead's channel, unless an instance handed them out (then in its channel).", projectLeadGone: "{0} (no longer in the fleet)", projectLeadChip: "lead: {0}", create: "Create", save: "Save", cancel: "Cancel",
    projectCreated: "Project created", projectSaved: "Project saved",
    noProjects: "No projects yet", noProjectsHint: "A project groups related work — create one, then open main tasks in it.",
    mainCount: "{0} main tasks", mainOne: "1 main task", waiting: "{0} waiting for you", blockedN: "{0} blocked", lastActivity: "Last change {0}",
    percentTitle: "Done: finished sub tasks out of all of them; a main task without sub tasks counts once you confirm it",
    allProjects: "All projects", back: "Projects",
    nobody: "Unassigned",
    recent: "Last 7 days", all: "All", toggleDone: "Show the last 7 days / everything",
    expandDone: "Expand Done column", collapseDone: "Collapse Done column",
    emptyBoard: "No main tasks here yet", emptyFiltered: "No main tasks match the filter",
    emptyBoardHint: "A main task is an outcome you want. Assign it to an instance: it does a small one directly and splits a big one into sub tasks.",
    subProgress: "Sub tasks {0}/{1}", showSubs: "Show sub tasks", hideSubs: "Hide sub tasks", olderSubs: "{0} more finished earlier",
    acceptance: "Acceptance", definition: "Definition of done", waitsFor: "Waits for {0}", hiddenWait: "a card that is not public", hiddenWaitN: "{0} cards that are not public", comments: "Comments", agentReplied: "An instance replied",
    needsReview: "Needs review", needsReviewTitle: "Stops at review for your confirmation", urgentTag: "Urgent", highTag: "High",
    waitingTitle: "Waiting for you", waitingEmpty: "Nothing is waiting for you.", confirm: "Confirm", sendBack: "Send back", answer: "Answer",
    confirmed: "{0} confirmed", sentBack: "{0} sent back", answered: "Answered {0}",
    sendBackTitle: "Send back {0}", sendBackLabel: "What needs to change (the assignee reads this)",
    blockTitle: "{0} is blocked", blockLabel: "Blocked on: who has to answer what?", block: "Mark blocked",
    answerTitle: "Answer {0}", answerLabel: "{0} asks: {1}", answerConfirm: "Answer and resume",
    cancelTitle: "Cancel {0}", cancelLabel: "Reason (optional)", cancelConfirm: "Cancel this card",
    derivedMove: "A main task with sub tasks follows them: open it to see its sub tasks, or confirm or send it back when it waits for you",
    createMain: "New main task", createSub: "New sub task", title: "Title", titleHint: "Start with a verb, e.g. Build the leaderboard",
    goal: "Goal", goalHint: "Why, and what done looks like", scope: "Scope", scopeHint: "In: … / Out: …",
    definitionHint: "One per line: conditions anyone can check", acceptanceHint: "One per line",
    context: "Context", contextHint: "Paths, related cards, decisions already made (pointers only)",
    assignee: "Assignee", assigneeHint: "Which instance", project: "Project", size: "Size", priority: "Priority",
    boardOffNote: "The task board is switched off for {0}: cards cannot be handed to them, comments and @mentions do not wake them, and they get no [Task board] notices.",
    boardOffCommentNote: "The task board is switched off for {0}, so this comment will not wake them.",
    boardOffWhere: "Turn it on in {0} (every agent), or in the agent's own Settings → Advanced → Dashboard access.", boardOffWhereLink: "Settings → Shared agent settings",
    boardOff: "{0} (task board off)", boardOffHint: "Instances with the task board switched off cannot be handed cards: they have no task tool to read them with.",
    reviewBox: "Stop at review for my confirmation", created: "Opened {0}", titleRequired: "A title is required",
    search: "Search cards", searchHint: "Search titles, fields, checklists and comments", searchEmpty: "No cards match", inField: "in {0}",
    fieldgoal: "goal", fieldscope: "scope", fieldcontext: "context", fieldstate: "state", fieldresult: "result", fieldblockedReason: "blocked reason",
    fieldacceptance: "acceptance", fieldlog: "log", fieldcomment: "comment",
    loadFailed: "The board could not be read", justNow: "just now",
    fieldtitle: "the title", fieldreason: "the reason", fieldprojectName: "the project's name", fieldprojectDescription: "the description",
    readOnly: "The public link shows the board read-only. To change it, open the dashboard on the machine running AgEnD.",
    tileHint: "Enter opens it · Alt+↑/↓ moves it in its column · Alt+←/→ to the next status",
    conflictAgain: "{0} changed meanwhile (it is now {1}). Your text is kept — send it again?", sendAgain: "Send again", conflictLabel: "What you wrote",
    nowDoing: "Working on", nowBlocked: "Blocked", nowNext: "Next", subWorkers: "Assigned to its sub tasks", moreCards: "+{0}",
    checklist: "{0} of {1} checklist items ticked", confirmGapTitle: "Confirm {0}?", confirmAnyway: "Confirm anyway",
    confirmGapLabel: "{0}. You can send it back to have it filled in — or confirm anyway, with a note if you like",
    "err.too_long": "{0} is too long: {1} characters, at most {2}", "err.state_lines": "State is at most {0} lines (it has {1})",
    "err.acceptance_empty": "An acceptance item cannot be empty", "err.acceptance_max": "At most {0} acceptance items",
    "err.acceptance_no_item": "There is no acceptance item {0} (there are {1})", "err.project_not_found": "There is no project “{0}”",
    "err.project_name_empty": "A project needs a name", "err.project_name_digits": "A project's name cannot be only digits", "err.lead_not_instance": "The lead must be one of the fleet's instances",
    "err.project_name_taken": "There is already a project named “{0}”", "err.project_archived": "Project “{0}” is archived: it takes no new main tasks",
    "err.card_not_found": "There is no card {0}", "err.title_empty": "A card needs a title", "err.scope_main_only": "Scope is for main tasks only",
    "err.blocked_reason_not_blocked": "Only a blocked card has a blocked reason", "err.block_reason": "Blocking needs a reason: who has to answer what",
    "err.sub_project": "A sub task follows its main task's project: move the main task", "err.already": "{0} is already {1}",
    "err.main_cancelled": "Main task {0} is cancelled: restore it first", "err.sendback_reason": "Sending work back needs a reason",
    "err.cannot_block": "{0} is {1}: it cannot be blocked",
    "err.derived_move": "{0} has sub tasks and follows them: confirm it, send it back, block it or cancel it",
    "err.unfinished_subs": "{0} still has unfinished sub tasks: {1}", "err.parent_is_sub": "{0} is a sub task: sub tasks are not split further",
    "err.parent_cancelled": "{0} is cancelled: it takes no new sub tasks", "err.dep_self": "A card cannot depend on itself",
    "err.dep_own_main": "A sub task cannot depend on its own main task {0}", "err.dep_own_sub": "A main task cannot depend on its own sub task {0}",
    "err.dep_cycle": "These dependencies would wait on each other forever: {0}", "err.conflict": "{0} was changed meanwhile (last by {1})",
    "err.signed_in_only": "The task board takes changes from a signed-in dashboard", "err.unavailable": "The task board is not available right now", "err.not_over_public_link": "The public link can only read the board",
    "err.assignee_board_off": "{0} has the task board switched off: it cannot read or move cards. Switch it on for {0} (Settings → the agent → Dashboard access), or hand it the work in the chat",
    // The watchers a card's page sets (fleet-task-follow.js)
    "err.watcher_unknown": "“{0}” is not one of the fleet's instances", "err.watcher_board_off": "{0} has the task board switched off: it cannot read or move cards, so a notice would reach nothing it can act on",
    "err.watchers_max": "{0} can have at most {1} watchers", "err.watch_not_board": "{0} is not a card on the board: only cards can be watched",
    // Comment threads (fleet-task-thread.js)
    "err.comment_not_found": "{0} has no comment {1}", "err.comment_deleted": "Comment {0} was deleted", "err.comment_not_yours": "Only its author can edit comment {0}",
    "err.comment_empty": "A comment cannot be empty", "err.comment_delete_forbidden": "Only its author or a person can delete comment {0}",
    "err.resolve_root_only": "{0} is a reply: resolve the thread by its first comment", "err.reaction_invalid": "A reaction is one emoji",
    "err.reaction_limit": "Comment {0} already has {1} different reactions", "err.reply_needs_comment": "A reply or a recipient goes with a comment",
    "note.review_waiting": "{0} “{1}”: every sub task is done — it waits for your confirmation",
    "note.back_to": "{0} has unfinished sub tasks again: it is back to {1}", "note.deps_done": "{0}'s dependencies are all done: it can start",
    "note.deps_unmet": "Note: {0} not done yet",
    // #2246 step 3: who works on what (fleet-task-work.js)
    instances: "Instances", instancesTip: "The fleet's instances and what each works on", instancesHead: "{0} instance(s) · {1} working",
    workSentBack: "Sent back", workDoing: "In progress", workBlocked: "Blocked", workReview: "To confirm", workMain: "Owns",
    workReady: "Can start", workWaiting: "Waiting on", workSubs: "sub tasks {0}/{1}", workClaimable: "nobody's: can be taken",
    workWaitsFor: "waits for {0}", workNone: "Nothing on the board", workNewComments: "Comments it has not read yet",
    workOutside: "Not in the fleet", workFailed: "Could not read who works on what: {0}", workJoin: ", ",
    detailsBoard: "Task board",
    // The quick create (fleet-task-create.js)
    quickHint: "A title is enough — fill in the rest on the card.", moreOptions: "More options", createMore: "Project, assignee and priority",
  },
  "zh-TW": {
    open: "待辦", claimed: "進行中", blocked: "卡住", review: "待確認", done: "完成", cancelled: "取消",
    reviewYou: "等你確認", reviewBy: "等 {0} 確認", reviewByTip: "由 {0} 確認，不是你",
    main: "主任務", sub: "子任務", urgent: "緊急", high: "高", normal: "一般", low: "低",
    sizeS: "小", sizeM: "中", sizeL: "大", sizeNone: "未定",
    projects: "專案", noProject: "未分類", noProjectDesc: "Fleet 在專案以外開的任務",
    newProject: "新增專案", newMain: "主任務", archived: "已封存", archive: "封存", restore: "恢復",
    rename: "編輯專案", projectName: "名稱", projectDesc: "說明",
    projectLead: "負責的 Agent", projectLeadNone: "無（General）", projectLeadHint: "這個專案裡等你處理的卡片（待確認或卡住）會在負責 Agent 的頻道顯示按鈕；若卡片是某個 Agent 派出的，則顯示在派出者的頻道。", projectLeadGone: "{0}（已不在 Fleet 中）", projectLeadChip: "負責：{0}", create: "建立", save: "儲存", cancel: "取消",
    projectCreated: "專案已建立", projectSaved: "專案已儲存",
    noProjects: "還沒有專案", noProjectsHint: "專案是一組相關的工作：先建立專案，再在裡面開主任務。",
    mainCount: "{0} 個主任務", mainOne: "1 個主任務", waiting: "等你確認 {0}", blockedN: "卡住 {0}", lastActivity: "最後動態 {0}",
    percentTitle: "完成度：已完成的子任務佔全部的比例；沒有子任務的主任務算一份，你確認後才算完成",
    allProjects: "所有專案", back: "專案",
    nobody: "沒人負責",
    recent: "近 7 天", all: "全部", toggleDone: "切換：只看近 7 天／全部",
    expandDone: "展開完成欄", collapseDone: "收合完成欄",
    emptyBoard: "這個專案還沒有主任務", emptyFiltered: "沒有符合篩選的主任務",
    emptyBoardHint: "主任務是你要的成果，可大可小。指派給 Agent，它會自己決定直接做，或先拆成子任務。",
    subProgress: "子任務 {0}/{1}", showSubs: "展開子任務", hideSubs: "收起子任務", olderSubs: "另有 {0} 張比較早完成",
    acceptance: "驗收條件", definition: "完成定義", waitsFor: "等 {0} 完成", hiddenWait: "一張不公開的卡", hiddenWaitN: "{0} 張不公開的卡", comments: "留言", agentReplied: "Agent 有新回覆",
    needsReview: "需確認", needsReviewTitle: "做完要停在待確認，等你確認", urgentTag: "緊急", highTag: "優先",
    waitingTitle: "待你處理", waitingEmpty: "沒有等你處理的事。", confirm: "確認", sendBack: "退回", answer: "回覆",
    confirmed: "已確認 {0}", sentBack: "已退回 {0}", answered: "已回覆 {0}",
    sendBackTitle: "退回 {0}", sendBackLabel: "要改什麼（負責人會看到）",
    blockTitle: "{0} 卡住了", blockLabel: "卡住原因：需要誰回答什麼？", block: "標記卡住",
    answerTitle: "回覆 {0}", answerLabel: "{0} 問：{1}", answerConfirm: "回覆並改回進行中",
    cancelTitle: "取消 {0}", cancelLabel: "原因（可以不填）", cancelConfirm: "取消這張卡",
    derivedMove: "有子任務的主任務會跟著子任務自動變化：打開卡片看子任務；待確認時可以確認或退回",
    createMain: "開主任務", createSub: "開子任務", title: "標題", titleHint: "動詞開頭，例如：做排行榜",
    goal: "目標", goalHint: "為什麼做、做完是什麼樣子", scope: "範圍", scopeHint: "做：…／不做：…",
    definitionHint: "一行一項：能客觀判斷是否達成的條件", acceptanceHint: "一行一項",
    context: "背景", contextHint: "檔案路徑、相關卡號、已經做的決定（只放指引）",
    assignee: "負責人", assigneeHint: "交給哪個 Agent", project: "專案", size: "大小", priority: "優先級",
    boardOffNote: "{0} 的任務板是關閉的：不能指派卡片給它，留言和 @ 也叫不醒它，它也收不到 [Task board] 通知。",
    boardOffCommentNote: "{0} 的任務板是關閉的，這則留言不會叫醒它。",
    boardOffWhere: "要打開：{0}（所有 Agent），或這個 Agent 自己的設定 → 進階 → 網頁儀表板權限。", boardOffWhereLink: "設定 → Agent 共用設定",
    boardOff: "{0}（看板已關閉）", boardOffHint: "關閉任務看板的 Agent 不能被派卡：它沒有任務工具，讀不到卡片。",
    reviewBox: "做完要停在待確認，等我確認", created: "已開 {0}", titleRequired: "標題必填",
    search: "搜尋卡片", searchHint: "搜尋標題、各欄位、驗收條件和留言", searchEmpty: "沒有符合的卡片", inField: "在{0}",
    fieldgoal: "目標", fieldscope: "範圍", fieldcontext: "背景", fieldstate: "目前狀態", fieldresult: "產出", fieldblockedReason: "卡住原因",
    fieldacceptance: "驗收條件", fieldlog: "進度紀錄", fieldcomment: "留言",
    loadFailed: "看板讀不到", justNow: "剛剛",
    fieldtitle: "標題", fieldreason: "原因", fieldprojectName: "專案名稱", fieldprojectDescription: "專案說明",
    readOnly: "公開連結上的任務板只能看。要修改，請在執行 AgEnD 的那台機器上開啟儀表板。",
    tileHint: "Enter 打開 · Alt+↑/↓ 在欄內移動 · Alt+←/→ 移到前一個／下一個狀態",
    conflictAgain: "{0} 在這之間被改過（現在是{1}）。你寫的內容還在，要再送一次嗎？", sendAgain: "再送一次", conflictLabel: "你寫的內容",
    nowDoing: "執行中", nowBlocked: "卡住", nowNext: "下一步", subWorkers: "子任務的負責人", moreCards: "+{0}",
    checklist: "清單已勾 {0}/{1} 項", confirmGapTitle: "確認 {0}？", confirmAnyway: "還是確認",
    confirmGapLabel: "{0}。可以先退回請負責人補齊；還是要確認的話，可以留一句確認意見",
    "err.too_long": "{0}太長：{1} 字，上限 {2} 字", "err.state_lines": "目前狀態最多 {0} 行（現在 {1} 行）",
    "err.acceptance_empty": "驗收條件不能是空的", "err.acceptance_max": "驗收條件最多 {0} 項",
    "err.acceptance_no_item": "驗收條件沒有第 {0} 項（共 {1} 項）", "err.project_not_found": "找不到專案「{0}」",
    "err.project_name_empty": "專案名稱不能是空的", "err.project_name_digits": "專案名稱不能只有數字", "err.lead_not_instance": "負責人必須是 Fleet 裡的 Agent",
    "err.project_name_taken": "已經有專案叫「{0}」", "err.project_archived": "專案「{0}」已封存，不能再開主任務",
    "err.card_not_found": "找不到 {0}", "err.title_empty": "標題不能是空的", "err.scope_main_only": "範圍只用在主任務",
    "err.blocked_reason_not_blocked": "只有卡住的卡才有卡住原因", "err.block_reason": "卡住要寫原因：需要誰回答什麼",
    "err.sub_project": "子任務跟著主任務的專案：要移就移主任務", "err.already": "{0} 已經是{1}",
    "err.main_cancelled": "主任務 {0} 已取消：要繼續做請先恢復主任務", "err.sendback_reason": "退回要寫退回意見",
    "err.cannot_block": "{0} 現在是{1}，不能標卡住",
    "err.derived_move": "{0} 有子任務，狀態會跟著子任務變化：可以確認、退回、標卡住或取消",
    "err.unfinished_subs": "{0} 還有子任務沒完成：{1}", "err.parent_is_sub": "{0} 是子任務：子任務不能再往下拆",
    "err.parent_cancelled": "{0} 已取消：不能在底下開子任務", "err.dep_self": "卡片不能相依自己",
    "err.dep_own_main": "子任務不能相依自己的主任務 {0}", "err.dep_own_sub": "主任務不能相依自己的子任務 {0}",
    "err.dep_cycle": "相依會形成循環，大家會互相等待：{0}", "err.conflict": "{0} 已經被改過（最後由 {1} 修改）",
    "err.signed_in_only": "看板只接受已登入網頁的修改", "err.unavailable": "看板目前無法使用", "err.not_over_public_link": "公開連結只能看看板，不能修改",
    "err.assignee_board_off": "{0} 關閉了任務看板，讀不到也動不了卡片。請先替 {0} 開啟（設定 → 該 Agent → 網頁儀表板權限），或改在聊天中交辦",
    "err.watcher_unknown": "「{0}」不是 Fleet 裡的 Agent", "err.watcher_board_off": "{0} 關閉了任務看板，讀不到也動不了卡片，通知送過去它也沒辦法處理",
    "err.watchers_max": "{0} 最多只能有 {1} 個關注者", "err.watch_not_board": "{0} 不是任務板上的卡片，只有任務板上的卡片可以關注",
    "err.comment_not_found": "{0} 沒有留言 {1}", "err.comment_deleted": "留言 {0} 已刪除", "err.comment_not_yours": "留言 {0} 只有作者能編輯",
    "err.comment_empty": "留言不能是空的", "err.comment_delete_forbidden": "留言 {0} 只有作者或人能刪除",
    "err.resolve_root_only": "{0} 是回覆：請對討論串的第一則留言解決", "err.reaction_invalid": "反應只能是一個 emoji",
    "err.reaction_limit": "留言 {0} 已經有 {1} 種不同的反應", "err.reply_needs_comment": "回覆或收件對象要和留言一起送",
    "note.review_waiting": "{0}「{1}」的子任務都完成了，等你確認",
    "note.back_to": "{0} 又有沒完成的子任務，已回到{1}", "note.deps_done": "{0} 的相依都完成了，可以開始",
    "note.deps_unmet": "提醒：{0} 還沒完成",
    // #2246 step 3：誰在做什麼（fleet-task-work.js）
    instances: "Agent", instancesTip: "Fleet 有哪些 Agent、各在做什麼", instancesHead: "{0} 個 · 工作中 {1}",
    workSentBack: "被退回", workDoing: "進行中", workBlocked: "卡住", workReview: "待確認", workMain: "負責",
    workReady: "可以開始", workWaiting: "等前置", workSubs: "子任務 {0}/{1}", workClaimable: "沒人負責，可領",
    workWaitsFor: "等 {0}", workNone: "看板上沒有它的卡", workNewComments: "有它還沒看過的留言",
    workOutside: "不在 Fleet 裡", workFailed: "讀不到工作清單：{0}", workJoin: "、",
    detailsBoard: "任務看板",
    // 快速建立（fleet-task-create.js）
    quickHint: "只要標題就能建立，其他欄位建立後在卡片上補。", moreOptions: "更多選項", createMore: "專案、負責人與優先級",
  },
});

export const COLUMNS = ["open", "claimed", "blocked", "review", "done"];
export const NO_PROJECT = "none";
const WEEK = 7 * 86_400_000;
export const UNASSIGNED = "\u0000none";

// ── Pure helpers (tests import these) ─────────────────────────

export const emptyProgress = () => ({ total: 0, open: 0, claimed: 0, blocked: 0, review: 0, done: 0 });

/**
 * A main task's work units: its sub tasks, or one unit when it has none. A confirmed main task counts all its units
 * as done; one without sub tasks counts as done only once confirmed.
 */
export function addUnits(units, main) {
  if (main.status === "cancelled") return;
  const p = main.progress;
  if (main.status === "done") {
    const n = (p && p.total) || 1;
    units.total += n;
    units.done += n;
  } else if (p && p.total) {
    for (const k of ["total", "open", "claimed", "blocked", "review", "done"]) units[k] += p[k];
  } else {
    units.total++;
    units[main.status]++;
  }
}

export const percentDone = (units) => (units.total ? Math.round((units.done / units.total) * 100) : 0);

/** The key a card's project is filed under: its id, or NO_PROJECT. */
export const projectKey = (card) => (card.projectId === null || card.projectId === undefined ? NO_PROJECT : card.projectId);

/**
 * #2080: whether a card waits for the person — Waiting for you, and its count: the host's word (`waitsForPerson`, the
 * same rule as Needs you: a card the person handed out, in review needing their confirmation or blocked on a question,
 * or one whose dispatcher was deleted); a card read without it, by the person's own hand-out alone. An agent's card in
 * review is its confirmer's (`confirmer`), never the person's.
 */
export function waitsForYou(card) {
  if (typeof card.waitsForPerson === "boolean") return card.waitsForPerson;
  return !!card.dispatcher && card.dispatcher.kind === "person" && ((card.status === "review" && card.needsReview) || card.status === "blocked");
}

/**
 * One project's numbers for its card on Home and its header, from the cards at hand (`key`: a project id or
 * NO_PROJECT). The board's read carries the server's (over every card, finished ones too); this is the fallback.
 */
export function projectStats(key, cards) {
  const units = emptyProgress();
  let mains = 0, waiting = 0, blocked = 0, lastActivity = null;
  for (const c of cards) {
    if (projectKey(c) !== key) continue;
    if (!lastActivity || c.updatedAt > lastActivity) lastActivity = c.updatedAt;
    if (c.status === "cancelled") continue;
    if (c.status === "review" && waitsForYou(c)) waiting++;
    if (c.status === "blocked") blocked++;
    if (c.kind !== "main") continue;
    mains++;
    addUnits(units, c);
  }
  return { mains, units, percent: percentDone(units), waiting, blocked, lastActivity };
}

/** A main task with sub tasks follows them; by hand it is only confirmed, sent back, blocked or cancelled. */
export const followsSubs = (card) => card.kind === "main" && !!card.progress && card.progress.total > 0;

/** Done within the last week (the Done column's default). */
export const recentlyDone = (card, now = Date.now()) => !!card.doneAt && now - Date.parse(card.doneAt) < WEEK;

/** Where a dropped card lands in `column` (the cards there now, in order): its neighbours by card number. */
export function dropNeighbours(column, draggedId, index) {
  const others = column.filter((c) => c.id !== draggedId);
  return { after: index > 0 ? others[index - 1]?.id ?? null : null, before: others[index]?.id ?? null };
}

/** A progress bar's segments, in percent of its width: done, review, in progress, blocked (to do is the track). */
export function barSegments(progress) {
  const total = progress && progress.total ? progress.total : 0;
  if (!total) return [];
  let x = 0;
  const out = [];
  for (const k of ["done", "review", "claimed", "blocked"]) {
    const w = (progress[k] / total) * 100;
    if (w > 0) out.push({ k, x, w });
    x += w;
  }
  return out;
}

/** "3 min ago" in the dashboard's language. */
export function relTime(iso, now = Date.now()) {
  const ms = now - Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  if (ms < 45_000) return t("tasks.justNow");
  const rtf = new Intl.RelativeTimeFormat(lang() === "zh-TW" ? "zh-TW" : "en", { numeric: "auto" });
  const steps = [[60, "second"], [60, "minute"], [24, "hour"], [7, "day"], [4.35, "week"], [12, "month"], [Infinity, "year"]];
  let v = ms / 1000;
  for (const [n, unit] of steps) {
    if (Math.abs(v) < n) return rtf.format(-Math.round(v), unit);
    v /= n;
  }
  return "";
}

// ── Requests ──────────────────────────────────────────────

/**
 * S-310 (M-4164, rule 7093bf80): the one fact the person confirming a card needs, its checklist count — and only while
 * items are unticked ("" otherwise). A main task can reach review by itself when its last sub task is done, before its
 * owner ticked everything; a missing result is the agent's gap (scheduler/task-board.ts wrapUpGap), never shown here.
 */
export function checklistText(card) {
  const items = card.acceptance || [];
  const ticked = items.filter((a) => a.done).length;
  return ticked < items.length ? t("tasks.checklist", ticked, items.length) : "";
}

/**
 * What a card waits for. Over the public link a card kept out of sight is not numbered: `unmetDeps` leaves it
 * out and `hiddenUnmet` counts those left out (absent on the dashboard and for an admin session). `waitsOn` is true while
 * any dependency is unfinished — numbered or not — `hiddenWaits` words those left out ("a card that is not public": no
 * number, ever; "" when none) and `waitsList` words them all: the numbers, then that.
 */
export const waitsOn = (card) => (card.unmetDeps || []).length > 0 || card.hiddenUnmet > 0;
export const hiddenWaits = (card) => (card.hiddenUnmet > 0 ? t(card.hiddenUnmet === 1 ? "tasks.hiddenWait" : "tasks.hiddenWaitN", card.hiddenUnmet) : "");
export const waitsList = (card, join) => [...(card.unmetDeps || []), hiddenWaits(card)].filter(Boolean).join(join);

/**
 * Who works on a main task right now: its sub tasks in progress, else the blocked ones, else those that can start
 * (dependencies done). Null when there are none, or when the main task waits for you or is finished. Its owner is not
 * always the one at work: a review step belongs to the reviewer.
 */
export function currentWork(main, subs) {
  if (["review", "done", "cancelled"].includes(main.status)) return null;
  const live = subs.filter((s) => s.status !== "cancelled");
  for (const [status, label, tone] of [["claimed", "tasks.nowDoing", "claimed"], ["blocked", "tasks.nowBlocked", "blocked"]]) {
    const cards = live.filter((s) => s.status === status);
    if (cards.length) return { label, tone, cards };
  }
  const ready = live.filter((s) => s.status === "open" && !waitsOn(s));
  return ready.length ? { label: "tasks.nowNext", tone: "open", cards: ready } : null;
}

/**
 * The ONE thing a board tile's status line says — the first that applies, so every tile has the same rows:
 *   1. why it is stuck (its own reason, else a blocked sub task) → 2. whom it waits for (the person, or the agent that
 *   confirms) → 3. what is running (the agent's mark and/or the sub task in progress) → 4. what is next →
 *   5. its sub tasks' progress; `null` when there is nothing to say (the row stays, empty).
 * `now`: `currentWork(card, subs)`; `run`: `runOf(card, …)`; `hasSubs`: the card follows sub tasks. Pure: tests import it.
 */
export function tileStatus(card, { now = null, run = null, hasSubs = false } = {}) {
  if (card.status === "blocked" && card.blockedReason) return { kind: "blocked", reason: card.blockedReason, now: null };
  if (now && now.tone === "blocked") return { kind: "blocked", reason: "", now };
  if (card.status === "review") return { kind: "review", label: reviewLabel(card), you: waitsForYou(card) };
  const running = !!run && run.state !== "idle";
  const doing = now && now.tone === "claimed" ? now : null;
  if (running || doing) return { kind: "running", run: running ? run : null, now: doing };
  if (now) return { kind: "next", now };
  return hasSubs ? { kind: "progress" } : null;
}

/** The instances behind some cards, each once ("" for a card nobody has taken). */
export const workersOf = (cards) => [...new Set(cards.map((c) => c.assignee || ""))];

/** A board request: the answer's JSON, or a thrown Error carrying the HTTP status and the board's code. */
export async function boardCall(method, path, body) {
  const o = { method, headers: { "Content-Type": "application/json" } };
  if (body !== undefined) o.body = JSON.stringify(body);
  const r = await fetch(path, o);
  let d = {};
  try { d = await r.json(); } catch { /* an empty answer */ }
  if (!r.ok) {
    const err = new Error(d.error || `HTTP ${r.status}`);
    err.status = r.status;
    err.code = d.code;
    err.key = d.key;
    err.args = Array.isArray(d.args) ? d.args : [];
    throw err;
  }
  return d;
}

/** Statuses and field names among a refusal's or a note's values, in the page's words. */
function word(key, arg, i) {
  if (typeof arg !== "string") return arg;
  if ((key === "too_long") && i === 0) { const w = t(`tasks.field${arg}`); return w === `tasks.field${arg}` ? arg : w; }
  if (["open", "claimed", "blocked", "review", "done", "cancelled"].includes(arg) && ["already", "cannot_block", "back_to"].includes(key)) return t(`tasks.${arg}`);
  return arg;
}

/** An assignee picker's choice: an instance with the task board switched off is shown, greyed out — the board refuses it. */
export function AssigneeOption({ name, boardOff = [] }) {
  const off = boardOff.includes(name);
  return html`<option value=${name} disabled=${off} title=${off ? t("tasks.boardOffHint") : undefined}>${off ? t("tasks.boardOff", name) : name}</option>`;
}

/** The names a hint lists: the first few, then how many more. */
export const boardOffList = (names) => (names.length > 5 ? `${names.slice(0, 5).join(", ")} +${names.length - 5}` : names.join(", "));
/**
 * Which of the instances this comment would reach have the task board switched off — the card's assignee (a
 * comment on it wakes it) and any `@name` in the text (code spans and blocks are never read as a mention, as on the server).
 * `names`: [{ name, off }]. Pure: tests import it.
 */
export function boardOffTargets(names, assignee, text) {
  const prose = String(text || "").replace(/```[\s\S]*?(```|$)/g, " ").replace(/`[^`\n]*`/g, " ");
  const escaped = (n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return (names || []).filter((n) => n.off && (n.name === assignee || new RegExp(`(^|[^\\w@./-])@${escaped(n.name)}(?![\\w-])`, "i").test(prose))).map((n) => n.name);
}
/**
 * A quiet note, in the page's own style (`.tb-readonly`): which instances have the task board switched off, what
 * that means for the thing the person is doing, and where to turn it on. Nothing when none does.
 */
export function BoardOffNote({ names, textKey = "tasks.boardOffNote" }) {
  if (!names || !names.length) return null;
  const [before, after] = t("tasks.boardOffWhere", "\u0000").split("\u0000");
  return html`<p class="tb-readonly tb-boardoff" role="note"><${Icon} name="alert" size=${16} /><span>${t(textKey, boardOffList(names))} ${before}<a href=${sectionPath("agent-defaults")}>${t("tasks.boardOffWhereLink")}</a>${after}</span></p>`;
}

/** A refusal in the page's language when the board named it (tasks.err.<key>), else the board's own sentence. */
export function errorText(err) {
  if (err && err.key) {
    const key = `tasks.err.${err.key}`;
    const said = t(key, ...(err.args || []).map((a, i) => word(err.key, a, i)));
    if (said !== key) return said;
  }
  return err && err.message ? err.message : String(err);
}
const enc = encodeURIComponent;
export const boardApi = {
  board: (allDone = false) => boardCall("GET", `/ui/tasks/board${allDone ? "?done=all" : ""}`),
  card: (id) => boardCall("GET", `/ui/tasks/cards/${enc(id)}`),
  create: (spec) => boardCall("POST", "/ui/tasks/cards", spec),
  update: (id, patch) => boardCall("POST", `/ui/tasks/cards/${enc(id)}`, patch),
  move: (id, to, input = {}) => boardCall("POST", `/ui/tasks/cards/${enc(id)}/move`, { to, ...input }),
  /** Starts and stops instances watching a card (`add`, `remove`: names); a watch is not an edit, so it carries no version. */
  watchers: (id, change) => boardCall("POST", `/ui/tasks/cards/${enc(id)}/watchers`, change),
  reorder: (id, after, before) => boardCall("POST", `/ui/tasks/cards/${enc(id)}/reorder`, { after, before }),
  /** Comment threads: one comment of a card — its author's edit, a reaction (`on: false` takes it back), a thread resolved or opened, a deletion. */
  commentEdit: (id, no, text) => boardCall("POST", `/ui/tasks/cards/${enc(id)}/comments/${no}/edit`, { text }),
  commentReact: (id, no, emoji, on) => boardCall("POST", `/ui/tasks/cards/${enc(id)}/comments/${no}/react`, { emoji, on }),
  commentResolve: (id, no, resolved) => boardCall("POST", `/ui/tasks/cards/${enc(id)}/comments/${no}/resolve`, { resolved }),
  commentDelete: (id, no) => boardCall("POST", `/ui/tasks/cards/${enc(id)}/comments/${no}/delete`, {}),
  search: (q) => boardCall("GET", `/ui/tasks/search?q=${enc(q)}`),
  /** #2246 step 3: each instance's work (its `task mine`), or one instance's. */
  work: (instance) => boardCall("GET", `/ui/tasks/work${instance ? `?instance=${enc(instance)}` : ""}`),
  createProject: (name, description, leadInstance) => boardCall("POST", "/ui/tasks/projects", { name, description, ...(leadInstance ? { leadInstance } : {}) }),
  updateProject: (id, patch) => boardCall("POST", `/ui/tasks/projects/${id}`, patch),
};

/** The notes a write brings that a person wants to hear, in the page's language (the rest are for agents). */
const PERSON_NOTES = new Set(["review_waiting", "back_to", "deps_done", "deps_unmet", "sub_topic_closing", "sub_topic_kept_shared", "sub_topic_close_failed", "sub_topic_reopened", "sub_topic_archived_notice"]);
export function notesForPeople(notes) {
  return (notes || []).filter((n) => n && typeof n === "object" && PERSON_NOTES.has(n.key))
    .map((n) => subTopicNoteText(n) ?? t(`tasks.note.${n.key}`, ...(n.args || []).map((a, i) => word(n.key, a, i))));
}

/** Over the temporary public link the board is read-only (its writes are refused there). */
export const onPublicLink = () => typeof document !== "undefined" && !!document.body && document.body.dataset.publicLink === "1";
/**
 * A viewer whose writes the host refuses — a guest, or a session over the public link that is not an admin's (an
 * admin session over the link writes as itself, M-3278: the page marks it `data-link-media`). The Tasks tab takes it as its
 * root permission (`writable`): nothing that edits, creates or moves a card is offered to them; they read.
 */
export const boardReadOnly = () => {
  const d = typeof document !== "undefined" && document.body ? document.body.dataset : null;
  return !!d && (d.tier === "guest" || (d.publicLink === "1" && d.linkMedia !== "1"));
};

// ── Asking for a line of text (a reason, an answer) ──────────

let askStore = null;
let askSeq = 0;
/** Made on first use, so loading this module runs nothing but its words (tests read them that way). */
const asks = () => askStore || (askStore = createStore({ queue: [] }));

/** Ask for text in the app's dialog. Resolves the trimmed text, or null when the person backs out. */
export function askText({ title, label, confirmLabel, required = false, danger = false, initial = "" }) {
  return new Promise((resolve) => {
    asks().set((s) => ({ queue: [...s.queue, { id: ++askSeq, title, label, confirmLabel: confirmLabel || t("tasks.save"), required, danger, initial, resolve }] }));
  });
}
function answerAsk(id, value) {
  const item = asks().get().queue.find((q) => q.id === id);
  if (!item) return;
  asks().set((s) => ({ queue: s.queue.filter((q) => q.id !== id) }));
  item.resolve(value);
}
/** Rendered once by the board: the oldest question. */
export function AskHost() {
  const { queue } = useStore(asks());
  const q = queue[0];
  const [text, setText] = useState("");
  useEffect(() => { setText(q ? q.initial : ""); }, [q && q.id]);
  const main = !q ? null : (() => {
    const ok = !q.required || text.trim() !== "";
    const submit = () => { if (ok) answerAsk(q.id, text.trim()); };
    return html`<${Dialog} key=${q.id} title=${q.title} onClose=${() => answerAsk(q.id, null)}
      actions=${html`<button type="button" class="btn" onClick=${() => answerAsk(q.id, null)}>${t("tasks.cancel")}</button>
        <button type="button" class=${`btn ${q.danger ? "btn-danger" : "btn-primary"}`} disabled=${!ok} onClick=${submit}>${q.confirmLabel}</button>`}>
      <form class="form" onSubmit=${(e) => { e.preventDefault(); submit(); }}>
        <label class="field"><span>${q.label}</span>
          <textarea rows="3" value=${text} onInput=${(e) => setText(e.target.value)}
            onKeyDown=${(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submit(); } }}></textarea></label>
      </form></${Dialog}>`;
  })();
  return html`${main}<${SubTopicMoveHost} />`;
}

/**
 * Moving a card: the text a move needs (why it is blocked, why it is sent back), then the request with the version the
 * person saw. When an agent changed the card in between (409), typed text is not lost: the card is read again and the
 * person is asked once more, the text in place, before it is sent to the card as it now is.
 * Also prompts cleanly when the card has a bound sub-topic (close on done/cancel, reopen archived on send-back/unblock).
 * Resolves the board's answer, or null (backed out or refused; the refusal is toasted).
 */
export async function moveCard(card, to, extra = {}) {
  const { again: _again, ...given } = extra;
  const input = { ...given };
  const instances = appStore.get().instances || [];
  const boundSub = resolveCardSubTopic(card, instances);
  const openBoundSub = boundSub && boundSub.state === "open" ? boundSub : null;
  const archivedBoundSub = archivedAssignedSubTopic(card, instances);

  if (to === "blocked" && !input.reason) {
    const r = await askText({ title: t("tasks.blockTitle", card.id), label: t("tasks.blockLabel"), required: true, confirmLabel: t("tasks.block") });
    if (r === null) return null;
    input.reason = r;
  }
  if (card.status === "review" && (to === "claimed" || to === "open") && !input.reason) {
    if (archivedBoundSub && input.reopenSubTopic === undefined) {
      const r = await askSubTopicMovePrompt({
        title: t("tasks.sendBackTitle", card.id),
        textLabel: t("tasks.sendBackLabel"),
        requireText: true,
        confirmLabel: t("tasks.sendBack"),
        checkLabel: t("tasksub.reopenCheck", archivedBoundSub.title),
        defaultChecked: true,
      });
      if (r === null) return null;
      input.reason = r.text;
      input.reopenSubTopic = r.checked;
    } else {
      const r = await askText({ title: t("tasks.sendBackTitle", card.id), label: t("tasks.sendBackLabel"), required: true, confirmLabel: t("tasks.sendBack") });
      if (r === null) return null;
      input.reason = r;
    }
  }
  // Confirming or marking done: combine any checklist-gap prompt with bound open sub-topic archive toggle in one dialog.
  const gap = card.status === "review" && to === "done" && input.reason === undefined ? checklistText(card) : "";
  if (to === "done" && openBoundSub && input.closeSubTopic === undefined) {
    const shared = openBoundSub.otherOpenCards > 0;
    const r = await askSubTopicMovePrompt({
      title: gap ? t("tasks.confirmGapTitle", card.id) : t("tasksub.donePromptTitle", card.id),
      subTopic: openBoundSub,
      textLabel: gap ? t("tasks.confirmGapLabel", gap) : null,
      requireText: false,
      confirmLabel: gap ? t("tasks.confirmAnyway") : t("tasks.confirm"),
      note: shared ? t("tasksub.doneKeepSharedNote", openBoundSub.title, openBoundSub.otherOpenCards) : null,
      safeNote: shared ? null : t("tasksub.archiveSafeNote"),
      checkLabel: shared ? null : t("tasksub.doneCloseCheck", openBoundSub.title, openBoundSub.parent || t("tasksub.parentFallback")),
      defaultChecked: true,
    });
    if (r === null) return null;
    if (r.text) input.reason = r.text;
    if (!shared) input.closeSubTopic = r.checked;
  } else if (gap) {
    const r = await askText({ title: t("tasks.confirmGapTitle", card.id), label: t("tasks.confirmGapLabel", gap), confirmLabel: t("tasks.confirmAnyway") });
    if (r === null) return null;
    if (r) input.reason = r;
  }
  if (to === "cancelled" && input.reason === undefined) {
    if (openBoundSub && input.closeSubTopic === undefined) {
      const shared = openBoundSub.otherOpenCards > 0;
      const r = await askSubTopicMovePrompt({
        title: t("tasks.cancelTitle", card.id),
        subTopic: openBoundSub,
        textLabel: t("tasks.cancelLabel"),
        requireText: false,
        confirmLabel: t("tasks.cancelConfirm"),
        danger: true,
        note: shared ? t("tasksub.doneKeepSharedNote", openBoundSub.title, openBoundSub.otherOpenCards) : null,
        safeNote: shared ? null : t("tasksub.archiveSafeNote"),
        checkLabel: shared ? null : t("tasksub.doneCloseCheck", openBoundSub.title, openBoundSub.parent || t("tasksub.parentFallback")),
        defaultChecked: true,
      });
      if (r === null) return null;
      if (r.text) input.reason = r.text;
      if (!shared) input.closeSubTopic = r.checked;
    } else {
      const r = await askText({ title: t("tasks.cancelTitle", card.id), label: t("tasks.cancelLabel"), confirmLabel: t("tasks.cancelConfirm"), danger: true });
      if (r === null) return null;
      if (r) input.reason = r;
    }
  }
  input.version = card.version;
  try {
    const r = await boardApi.move(card.id, to, input);
    for (const n of notesForPeople(r.notes)) toast(n);
    return r;
  } catch (err) {
    // Someone changed the card meanwhile: what was typed is not lost — read the card again and offer to send it there.
    if (err.status === 409 && (input.reason || input.comment) && !extra.again) {
      try {
        const { card: fresh } = await boardApi.card(card.id);
        const typed = input.reason || input.comment;
        const again = await askText({ title: t("tasks.conflictAgain", card.id, t(`tasks.${fresh.status}`)), label: t("tasks.conflictLabel"), initial: typed, required: true, confirmLabel: t("tasks.sendAgain") });
        if (again === null) return null;
        return moveCard(fresh, to, {
          ...extra,
          ...(input.closeSubTopic !== undefined ? { closeSubTopic: input.closeSubTopic } : {}),
          ...(input.reopenSubTopic !== undefined ? { reopenSubTopic: input.reopenSubTopic } : {}),
          ...(input.reason ? { reason: again } : { comment: again }),
          again: true,
        });
      } catch (e) { toast(errorText(e), false); return null; }
    }
    toast(errorText(err), false);
    return null;
  }
}

/** Answering a blocked card: the answer as a comment, and the card back in progress. */
export async function answerBlocked(card) {
  const archivedBoundSub = archivedAssignedSubTopic(card, appStore.get().instances || []);
  if (archivedBoundSub) {
    const r = await askSubTopicMovePrompt({
      title: t("tasks.answerTitle", card.id),
      textLabel: t("tasks.answerLabel", card.assignee || "—", card.blockedReason),
      requireText: true,
      confirmLabel: t("tasks.answerConfirm"),
      checkLabel: t("tasksub.reopenCheck", archivedBoundSub.title),
      defaultChecked: true,
    });
    if (!r || !r.text) return null;
    return moveCard(card, "claimed", { comment: r.text, reopenSubTopic: r.checked });
  }
  const text = await askText({ title: t("tasks.answerTitle", card.id), label: t("tasks.answerLabel", card.assignee || "—", card.blockedReason), required: true, confirmLabel: t("tasks.answerConfirm") });
  if (!text) return null;
  return moveCard(card, "claimed", { comment: text });
}

// ── Small pieces ──────────────────────────────────────────

/**
 * #2299: the bar is the percentage beside it — only done work fills it, so 0 % never looks full (a project whose only
 * card was blocked drew a full red bar). What waits for the person or is blocked is said by the card's chips.
 */
export function ProgressBar({ progress, wide = false }) {
  return html`<svg class=${`tb-bar${wide ? " wide" : ""}`} viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true" focusable="false">
    <rect class="tb-bar-track" width="100" height="6" />
    ${barSegments(progress).filter((s) => s.k === "done").map((s) => html`<rect key=${s.k} class=${`tb-seg st-${s.k}`} x=${s.x} width=${s.w} height="6" />`)}</svg>`;
}

/** #2080: whom a card in review waits for, in words: you, the agent that confirms it, or (neither known) "To confirm". */
export function reviewLabel(card) {
  if (waitsForYou(card)) return t("tasks.reviewYou");
  return card.confirmer ? t("tasks.reviewBy", card.confirmer) : t("tasks.review");
}

/**
 * Unified 14px geometric status icon (shared across Board, List, Card Detail, and Fleet Command):
 * open = dashed ring, claimed = half-filled progress ring, blocked = alert circle, review = ringed dot,
 * done = checked circle, cancelled = slashed ring. Colours live in CSS tokens (no inline style).
 */
export function StatusIcon({ status, size = 14, cls = "", label = null }) {
  const st = ["open", "claimed", "blocked", "review", "done", "cancelled"].includes(status) ? status : "open";
  const body = st === "open"
    ? html`<circle class="tb-st-ring" cx="8" cy="8" r="6" stroke-dasharray="2.5 2" />`
    : st === "claimed"
      ? html`<circle class="tb-st-ring" cx="8" cy="8" r="6" /><path class="tb-st-fill" d="M8 2a6 6 0 0 1 6 6H8V2z" />`
      : st === "blocked"
        ? html`<circle class="tb-st-ring" cx="8" cy="8" r="6" /><path class="tb-st-mark" d="M8 5v3.5M8 11h.01" />`
        : st === "review"
          ? html`<circle class="tb-st-ring" cx="8" cy="8" r="6" /><circle class="tb-st-fill" cx="8" cy="8" r="2.2" />`
          : st === "done"
            ? html`<circle class="tb-st-done-bg" cx="8" cy="8" r="6.2" /><path class="tb-st-mark" d="M5.2 8.2l2 2 3.8-4.2" />`
            : html`<circle class="tb-st-ring" cx="8" cy="8" r="6" /><path class="tb-st-mark" d="M5.2 10.8l5.6-5.6" />`;
  return html`<svg class=${`icon tb-st-ico st-${st}${cls ? ` ${cls}` : ""}`} width=${size} height=${size} viewBox="0 0 16 16" fill="none"
    role=${label ? "img" : undefined} aria-label=${label || undefined} aria-hidden=${label ? undefined : "true"} focusable="false">${body}</svg>`;
}

/**
 * Unified 14px geometric priority signal icon (shared across Board, List, Card Detail, and Fleet Command):
 * only urgent (danger) and high (warn) carry semantic accent colour; normal and low stay calm neutrals.
 */
export function PriorityIcon({ priority, size = 14, cls = "", title = undefined, label = null }) {
  const p = ["urgent", "high", "normal", "low"].includes(priority) ? priority : "normal";
  const a11y = label || title || undefined;
  const body = p === "urgent"
    ? html`<rect class="tb-pr-urg-bg" x="2" y="2" width="12" height="12" rx="3" /><path class="tb-pr-urg-mark" d="M8 5v3.5M8 11h.01" />`
    : html`<rect class="tb-pr-bar on" x="2.5" y="9.5" width="2.2" height="4" rx="0.8" />
        <rect class=${`tb-pr-bar${p === "high" || p === "normal" ? " on" : " off"}`} x="6.9" y="6.5" width="2.2" height="7" rx="0.8" />
        <rect class=${`tb-pr-bar${p === "high" ? " on" : " off"}`} x="11.3" y="3.5" width="2.2" height="10" rx="0.8" />`;
  return html`<span class=${`tb-prio-ico p-${p}${cls ? ` ${cls}` : ""}`} title=${title}
    role=${a11y ? "img" : undefined} aria-label=${a11y} aria-hidden=${a11y ? undefined : "true"}>
    <svg class="icon" width=${size} height=${size} viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false">${body}</svg></span>`;
}

/**
 * A card's status. #2080: with the card, one in review says whom it waits for — the person ("Waiting for you") or the
 * agent that confirms it ("Waiting for atlas").
 */
export function StatusPill({ status, card = null }) {
  const gap = card && status === "done" && checklistText(card);
  if (gap) return html`<span class="tb-pill wrapup">${gap}</span>`;
  const by = card && status === "review" && !waitsForYou(card) && card.confirmer ? card.confirmer : null;
  const label = !card || status !== "review" ? t(`tasks.${status}`) : reviewLabel(card);
  return html`<span class=${`tb-pill st-${status}${by ? " by-agent" : ""}`} title=${by ? t("tasks.reviewByTip", by) : null}><${StatusIcon} status=${status} size=${14} />${label}</span>`;
}

/**
 * Who a card is with, as taskhall shows it: a round initial, then the name. An instance's initial takes its identity
 * colour (#1958, the sidebar's), painted through the CSSOM; a person's, or anyone not in the fleet, stays grey.
 */
export function Who({ name, title, empty = "—", plain = false, presence = false }) {
  const { instances, exec, awaiting } = useStore(appStore);
  useIdentityColors();
  if (!name) return html`<span class="tb-person none"><span class="tb-who">${empty}</span></span>`;
  const it = (instances || []).find((i) => i.name === name);
  const id = it ? identityOf(it) : null;
  // `plain`: no tooltip of its own (the avatar's info card says more). `presence`: an instance the viewer sees has its state's dot
  // on the avatar (the dashboard's own `dotState`); one they do not see has none — nothing is said of it.
  const state = presence && it ? dotState(it, (exec || {})[name], (awaiting || {})[name]) : null;
  return html`<span class="tb-person" title=${plain ? undefined : title || name}>
    <span class="tb-av idc" aria-hidden="true" ref=${(el) => paintIdentity(el, id)}>${initialOf(name)}${state ? html`<span class=${`tb-av-dot st-${state}`}></span>` : null}</span><span class="tb-who">${name}</span></span>`;
}
const initialOf = (name) => (Array.from(name.trim())[0] || "?").toLocaleUpperCase();

/**
 * The element the task board's page scrolls in (the panel's body): a card's page starts at its top, and the board comes
 * back to the place it was left. `from`: any element of the board (default: the board's root).
 */
export function scrollBox(from = typeof document !== "undefined" ? document.querySelector(".tb") : null) {
  try { return (from && typeof from.closest === "function" && from.closest(".panel-body")) || null; } catch { return null; }
}

/** A per-device preference (localStorage may be unavailable: then nothing is remembered). */
export function readStored(key, fallback) {
  try { const v = localStorage.getItem(key); return v === null ? fallback : v; } catch { return fallback; }
}
export function writeStored(key, value) {
  try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* private mode */ }
}
