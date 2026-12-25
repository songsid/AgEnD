// Fleet › Tasks: List view multi-select batch operations (status, assignee, priority, project, cancel).
// Every card goes through existing server rules (person_confirms_main, derived_move, optimistic-lock version,
// board-off protection, read-only enforcement) and reports succeeded vs failed counts clearly.
// Reuses shared Menu and askText Dialog; no inline styles (CSP).
import { html } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { Icon } from "/assets/ui-icons.js";
import { Menu } from "/assets/ui-menu.js";
import { COLUMNS, boardApi, checklistText, errorText, notesForPeople } from "./fleet-task-common.js";
// M-4548: StatusIcon is a new export on fleet-task-common.js; read via namespace so a stale tab still links.
import * as taskCommon from "./fleet-task-common.js";
const BatchStatusIcon = (props) => (typeof taskCommon.StatusIcon === "function"
  ? html`<${taskCommon.StatusIcon} ...${props} />`
  : html`<span class=${`tb-dot st-${props.status}`} aria-hidden="true"></span>`);
import { groupedAssigneeChoices } from "./fleet-task-sub-topic.js";

register("taskbatch", {
  en: {
    selectAll: "Select all visible cards",
    deselectAll: "Clear selection",
    selectCard: "Select {0}",
    selectedCount: "{0} selected",
    barLabel: "Batch actions",
    status: "Status",
    assignee: "Assignee",
    priority: "Priority",
    project: "Project",
    cancel: "Cancel cards",
    clear: "Clear",
    running: "Updating {0} cards…",
    blockTitle: "Mark {0} card(s) blocked",
    sendBackTitle: "Send back {0} card(s)",
    confirmGapTitle: "Confirm {0} card(s)?",
    confirmGapLabel: "{0} card(s) still have unticked checklist items. Confirm anyway (optional note)?",
    cancelTitle: "Cancel {0} card(s)",
    cancelConfirm: "Cancel {0} card(s)",
    doneOk: "Updated {0} card(s)",
    doneOkSkipped: "Updated {0} card(s) ({1} unchanged)",
    doneUnchanged: "All {0} selected card(s) already matched",
    donePartial: "Updated {0}, failed {1}",
    doneFailed: "Could not update {0} card(s)",
    reportClose: "Dismiss report",
    selectAllShort: "Select all",
    clearAllShort: "Clear selection",
  },
  "zh-TW": {
    selectAll: "全選畫面上的卡片",
    deselectAll: "取消全選",
    selectCard: "選取 {0}",
    selectedCount: "已選 {0} 張",
    barLabel: "批次操作",
    status: "狀態",
    assignee: "負責人",
    priority: "優先級",
    project: "專案",
    cancel: "取消卡片",
    clear: "清除",
    running: "正在更新 {0} 張卡片…",
    blockTitle: "將 {0} 張卡片標記為卡住",
    sendBackTitle: "退回 {0} 張待確認卡片",
    confirmGapTitle: "確認完成 {0} 張卡片？",
    confirmGapLabel: "其中 {0} 張卡片仍有未勾選的檢查清單，仍要確認完成嗎？（可留備註）",
    cancelTitle: "取消 {0} 張卡片",
    cancelConfirm: "取消這 {0} 張卡片",
    doneOk: "已更新 {0} 張卡片",
    doneOkSkipped: "已更新 {0} 張卡片（{1} 張原本就符合）",
    doneUnchanged: "已選的 {0} 張卡片原本就符合條件",
    donePartial: "成功 {0} 張，失敗 {1} 張",
    doneFailed: "無法更新 {0} 張卡片",
    reportClose: "關閉結果",
    selectAllShort: "全選",
    clearAllShort: "取消全選",
  },
});

const PRIORITIES = ["urgent", "high", "normal", "low"];

/** Keep only selected IDs that are still visible in the current list. */
export function pruneSelection(selected, visibleIds) {
  const vis = new Set(visibleIds || []);
  const next = new Set();
  for (const id of selected || []) if (vis.has(id)) next.add(id);
  return next;
}

/** Toggle a single card ID in the selection set. */
export function toggleSelectId(selected, id) {
  const next = new Set(selected || []);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

/** Select all visible cards, or clear selection when all visible cards are already selected. */
export function toggleSelectAll(selected, visibleIds) {
  const ids = [...new Set(visibleIds || [])];
  if (!ids.length) return new Set();
  const cur = new Set(selected || []);
  const allSelected = ids.every((id) => cur.has(id));
  return allSelected ? new Set() : new Set(ids);
}

/** Determine whether a batch action needs a single upfront reason/confirmation prompt before applying. */
export function batchNeedsReason(cards, action) {
  const list = Array.isArray(cards) ? cards : [];
  if (!list.length || !action) return null;
  if (action.kind === "cancel") {
    const active = list.filter((c) => c.status !== "cancelled");
    return active.length ? { kind: "cancel", count: active.length } : null;
  }
  if (action.kind === "status") {
    const moving = list.filter((c) => c.status !== action.to);
    if (!moving.length) return null;
    if (action.to === "blocked") return { kind: "block", count: moving.length };
    if (action.to === "claimed" || action.to === "open") {
      const fromReview = moving.filter((c) => c.status === "review");
      if (fromReview.length) return { kind: "sendBack", count: fromReview.length };
    }
    if (action.to === "done") {
      const withGap = moving.filter((c) => c.status === "review" && checklistText(c));
      if (withGap.length) return { kind: "confirmGap", count: withGap.length };
    }
  }
  return null;
}

/**
 * Execute a batch action across selected cards through existing per-card APIs.
 * Every card carries its optimistic-lock `version` and goes through server status/permission rules
 * (person_confirms_main, derived_move, sub_project, assignee_board_off, read-only enforcement).
 * Partial failures never abort remaining cards; all results are collected cleanly.
 */
export async function runBatchAction({ cards, action, api = boardApi }) {
  const list = Array.isArray(cards) ? cards : [];
  const ok = [];
  const skipped = [];
  const failed = [];
  const notes = [];

  for (const card of list) {
    try {
      if (action.kind === "status") {
        if (card.status === action.to) { skipped.push(card.id); continue; }
        const input = { version: card.version };
        if (action.to === "done") input.closeSubTopic = action.closeSubTopic === true;
        if (action.reason !== undefined && action.reason !== "") {
          if (action.to === "blocked" || card.status === "review") input.reason = action.reason;
        }
        const r = await api.move(card.id, action.to, input);
        ok.push(card.id);
        for (const n of notesForPeople(r && r.notes)) notes.push(n);
      } else if (action.kind === "cancel") {
        if (card.status === "cancelled") { skipped.push(card.id); continue; }
        const input = {
          version: card.version,
          closeSubTopic: action.closeSubTopic === true,
          ...(action.reason ? { reason: action.reason } : {}),
        };
        const r = await api.move(card.id, "cancelled", input);
        ok.push(card.id);
        for (const n of notesForPeople(r && r.notes)) notes.push(n);
      } else if (action.kind === "assignee") {
        const target = action.value ?? null;
        if ((card.assignee ?? null) === target) { skipped.push(card.id); continue; }
        const r = await api.update(card.id, { assignee: target, version: card.version });
        ok.push(card.id);
        for (const n of notesForPeople(r && r.notes)) notes.push(n);
      } else if (action.kind === "priority") {
        if (card.priority === action.value) { skipped.push(card.id); continue; }
        const r = await api.update(card.id, { priority: action.value, version: card.version });
        ok.push(card.id);
        for (const n of notesForPeople(r && r.notes)) notes.push(n);
      } else if (action.kind === "project") {
        const target = action.value === null || action.value === undefined ? null : Number(action.value);
        const cur = card.projectId === undefined ? null : card.projectId;
        if (cur === target && card.kind === "main") { skipped.push(card.id); continue; }
        const r = await api.update(card.id, { projectId: target, version: card.version });
        ok.push(card.id);
        for (const n of notesForPeople(r && r.notes)) notes.push(n);
      }
    } catch (err) {
      failed.push({ id: card.id, error: errorText(err), status: err?.status, code: err?.code, key: err?.key });
    }
  }

  return { total: list.length, ok, skipped, failed, notes };
}

/** Build the localized summary line for a completed batch result. */
export function batchSummaryText(res) {
  if (!res) return "";
  if (res.failed.length > 0) {
    return res.ok.length > 0
      ? t("taskbatch.donePartial", res.ok.length, res.failed.length)
      : t("taskbatch.doneFailed", res.failed.length);
  }
  if (res.ok.length === 0) return t("taskbatch.doneUnchanged", res.skipped.length || res.total);
  if (res.skipped.length > 0) return t("taskbatch.doneOkSkipped", res.ok.length, res.skipped.length);
  return t("taskbatch.doneOk", res.ok.length);
}

/** Floating batch action toolbar for List view. Strictly hidden when not writable. */
export function BatchBar({ selectedCards = [], projects = [], instances = [], boardOff = [], writable = false, busy = false, report = null, onAction, onClear, onDismissReport }) {
  if (!writable) return null;
  const count = selectedCards.length;
  const hasReport = !!(report && report.failed && report.failed.length > 0);
  if (!count && !hasReport) return null;

  const statusItems = COLUMNS.map((to) => ({
    key: `st-${to}`,
    label: t(`tasks.${to}`),
    onSelect: () => onAction({ kind: "status", to }),
  }));

  const assigneeChoices = groupedAssigneeChoices(instances, null, boardOff);
  const assigneeItems = [
    { key: "as-none", label: t("tasks.nobody"), onSelect: () => onAction({ kind: "assignee", value: null }) },
    ...assigneeChoices.map((c) => ({
      key: `as-${c.name}`,
      label: c.off ? t("tasks.boardOff", c.label) : c.label,
      disabled: c.off,
      title: c.off ? t("tasks.boardOffHint") : (c.isSubTopic && c.branch ? `${c.name} (${c.branch})` : undefined),
      onSelect: () => onAction({ kind: "assignee", value: c.name }),
    })),
  ];

  const priorityItems = PRIORITIES.map((p) => ({
    key: `pr-${p}`,
    label: t(`tasks.${p}`),
    onSelect: () => onAction({ kind: "priority", value: p }),
  }));

  const activeProjects = (projects || []).filter((p) => !p.archived);
  const projectItems = [
    { key: "proj-none", label: t("tasks.noProject"), onSelect: () => onAction({ kind: "project", value: null }) },
    ...activeProjects.map((p) => ({
      key: `proj-${p.id}`,
      label: p.name,
      onSelect: () => onAction({ kind: "project", value: p.id }),
    })),
  ];

  return html`<div class="tb-batch-wrap" role="region" aria-label=${t("taskbatch.barLabel")}>
    ${count > 0 ? html`<div class="tb-batch-bar">
      <span class="tb-batch-count">${busy ? t("taskbatch.running", count) : t("taskbatch.selectedCount", count)}</span>
      <div class="tb-batch-actions">
        <${Menu} cls="tb-batch-menu" fit label=${t("taskbatch.status")} disabled=${busy} items=${statusItems}
          triggerClass="btn btn-sm menu-text" trigger=${html`<${BatchStatusIcon} status="claimed" size=${14} /><span>${t("taskbatch.status")}</span>`} />
        <${Menu} cls="tb-batch-menu" fit label=${t("taskbatch.assignee")} disabled=${busy} items=${assigneeItems}
          triggerClass="btn btn-sm menu-text" trigger=${html`<${Icon} name="user" size=${16} /><span>${t("taskbatch.assignee")}</span>`} />
        <${Menu} cls="tb-batch-menu" fit label=${t("taskbatch.priority")} disabled=${busy} items=${priorityItems}
          triggerClass="btn btn-sm menu-text" trigger=${html`<${Icon} name="sliders" size=${16} /><span>${t("taskbatch.priority")}</span>`} />
        <${Menu} cls="tb-batch-menu" fit label=${t("taskbatch.project")} disabled=${busy} items=${projectItems}
          triggerClass="btn btn-sm menu-text" trigger=${html`<${Icon} name="tasks" size=${16} /><span>${t("taskbatch.project")}</span>`} />
        <button type="button" class="btn btn-sm btn-danger" disabled=${busy} onClick=${() => onAction({ kind: "cancel" })}>
          <${Icon} name="trash" size=${14} /><span>${t("taskbatch.cancel")}</span>
        </button>
        <button type="button" class="btn btn-sm btn-ghost" disabled=${busy} onClick=${onClear}>${t("taskbatch.clear")}</button>
      </div>
    </div>` : null}
    ${hasReport ? html`<div class="tb-batch-report" role="status">
      <div class="tb-batch-report-head">
        <strong>${batchSummaryText(report)}</strong>
        <button type="button" class="icon-btn tb-batch-report-x" aria-label=${t("taskbatch.reportClose")} title=${t("taskbatch.reportClose")} onClick=${onDismissReport}>
          <${Icon} name="close" size=${14} />
        </button>
      </div>
      <ul class="tb-batch-errors">${report.failed.map((f) => html`<li key=${f.id}><span class="tb-code">${f.id}</span> <span>${f.error}</span></li>`)}</ul>
    </div>` : null}
  </div>`;
}
