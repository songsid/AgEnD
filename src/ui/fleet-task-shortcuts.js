// Fleet › Tasks: global keyboard shortcuts with strict input, IME, modifier, dialog, and read-only isolation.
// Reuses shared Dialog and kbd visual language (settings-shortcuts.js); no inline styles (CSP).
import { html } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { Dialog } from "/assets/ui-dialog.js";
import { VIEWS } from "./fleet-task-view.js";

register("taskkeys", {
  en: {
    title: "Tasks keyboard shortcuts",
    buttonTip: "Keyboard shortcuts (?)",
    intro: "Shortcuts work on the Tasks board, list, Fleet Command view, and card detail page when not typing in a field or dialog.",
    secNav: "Views & search",
    secCards: "Card list & board",
    secDetail: "Card detail",
    actCreate: "New main task",
    actSearch: "Focus search",
    actView: "Switch view (Board / List / Command)",
    actNext: "Select next card",
    actPrev: "Select previous card",
    actOpen: "Open selected card",
    actStepPrev: "Previous card",
    actStepNext: "Next card",
    actHelp: "Open this shortcuts guide",
    closeHint: "Closes this dialog.",
    readOnlyNote: "Create shortcut (C) is disabled in read-only mode.",
  },
  "zh-TW": {
    title: "任務頁鍵盤快捷鍵",
    buttonTip: "鍵盤快捷鍵（?）",
    intro: "在任務看板、清單、Fleet 指揮與卡片詳情頁，未聚焦輸入框或對話框時皆可使用下列快捷鍵。",
    secNav: "視角與搜尋",
    secCards: "卡片瀏覽與操作",
    secDetail: "卡片詳情頁",
    actCreate: "快速建立主任務",
    actSearch: "聚焦搜尋欄",
    actView: "循環切換視角（看板／清單／Fleet 指揮）",
    actNext: "選取下一張卡片",
    actPrev: "選取上一張卡片",
    actOpen: "開啟目前選中的卡片",
    actStepPrev: "切換上一張卡片",
    actStepNext: "切換下一張卡片",
    actHelp: "開啟快捷鍵說明",
    closeHint: "關閉此說明。",
    readOnlyNote: "唯讀模式下會停用建立主任務快捷鍵（C）。",
  },
});

const EDITABLE_TAGS = /^(INPUT|TEXTAREA|SELECT)$/;
const INTERACTIVE_SELECTOR = 'button, a[href], input, textarea, select, summary, [role="button"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"]';

/** Whether the keydown event belongs to an active IME composition (e.g. zh-TW/CJK input). */
export function isImeComposing(e) {
  return !!(e && (e.isComposing === true || e.keyCode === 229 || e.key === "Process" || e.key === "Dead"));
}

/** Whether an element is an input, textarea, select, or contenteditable region. */
export function isEditableTarget(el) {
  if (!el || typeof el !== "object") return false;
  if (el.isContentEditable === true) return true;
  if (typeof el.tagName === "string" && EDITABLE_TAGS.test(el.tagName.toUpperCase())) return true;
  if (typeof el.getAttribute === "function") {
    const ce = el.getAttribute("contenteditable");
    if (ce === "" || ce === "true" || ce === "plaintext-only") return true;
  }
  if (typeof el.closest === "function" && el.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]')) {
    return true;
  }
  return false;
}

/** Whether the event target is already an interactive control (so Enter should trigger that control natively). */
export function isInteractiveTarget(el) {
  if (!el || typeof el !== "object") return false;
  if (typeof el.tagName === "string" && /^(BUTTON|A|INPUT|TEXTAREA|SELECT|SUMMARY)$/.test(el.tagName.toUpperCase())) return true;
  if (typeof el.closest === "function" && el.closest(INTERACTIVE_SELECTOR)) return true;
  return false;
}

/** Whether a modal dialog, popover menu, or floating card menu is currently open. */
export function hasBlockingOverlay(doc = typeof document !== "undefined" ? document : null) {
  if (!doc || typeof doc.querySelector !== "function") return false;
  return !!doc.querySelector("dialog[open], .menu-list, .tb-card-menu, .tb-owner-pop");
}

/** Next view in the Tasks cycle: board -> list -> command -> board. */
export function nextViewOf(current) {
  const i = VIEWS.indexOf(current);
  return VIEWS[(i < 0 ? 0 : i + 1) % VIEWS.length];
}

/**
 * Pure shortcut resolver for Fleet › Tasks.
 * Strictly guards against IME composition, modifier keys, editable focus, open dialogs/menus, and read-only writes.
 */
export function resolveTaskShortcut(e, ctx = {}) {
  if (!e || e.defaultPrevented) return null;
  if (isImeComposing(e)) return null;
  if (e.ctrlKey || e.metaKey || e.altKey || (typeof e.getModifierState === "function" && e.getModifierState("AltGraph"))) return null;
  const doc = ctx.doc !== undefined ? ctx.doc : (typeof document !== "undefined" ? document : null);
  if (isEditableTarget(e.target) || (doc && doc.activeElement && isEditableTarget(doc.activeElement))) return null;
  if (hasBlockingOverlay(doc)) return null;

  const key = typeof e.key === "string" ? e.key : "";
  if (key === "?") return { action: "help" };

  if (e.shiftKey) return null;

  // Card detail view: [ / ] are handled by StepButtons (alongside existing K / J); only ? runs globally here.
  if (ctx.openId) return null;

  const lower = key.toLowerCase();
  if (lower === "c") return ctx.writable && !ctx.archived ? { action: "create" } : null;
  if (key === "/") return { action: "search" };
  if (lower === "v") return ctx.onBoard ? { action: "cycleView" } : null;
  if (lower === "j") return { action: "selectNext" };
  if (lower === "k") return { action: "selectPrev" };
  if (key === "Enter") {
    if (ctx.selectedId && !isInteractiveTarget(e.target)) return { action: "openSelected", id: ctx.selectedId };
    return null;
  }
  return null;
}

/** Keyboard shortcuts reference dialog (reuses shared Dialog and kbd styling). */
export function TasksShortcutsDialog({ writable = true, onClose }) {
  const keys = (parts) => html`<span class="tb-key-group">${parts.map((part, i) => html`${i ? html`<span class="muted" aria-hidden="true">/</span>` : null}<kbd key=${part}>${part}</kbd>`)}</span>`;
  const row = (parts, key) => html`<div class="tb-shortcut-row">${keys(parts)}<span>${t(`taskkeys.${key}`)}</span></div>`;
  return html`<${Dialog} title=${t("taskkeys.title")} onClose=${onClose} wide
    actions=${html`<button type="button" class="btn btn-primary" onClick=${onClose}>${t("app.close")}</button>`}>
    <div class="tb-shortcuts">
      <p class="tb-shortcuts-intro">${t("taskkeys.intro")}</p>
      <section class="tb-shortcuts-sec">
        <h3>${t("taskkeys.secNav")}</h3>
        ${row(["/"], "actSearch")}
        ${row(["V"], "actView")}
        ${row(["?"], "actHelp")}
      </section>
      <section class="tb-shortcuts-sec">
        <h3>${t("taskkeys.secCards")}</h3>
        ${writable ? row(["C"], "actCreate") : null}
        ${row(["J"], "actNext")}
        ${row(["K"], "actPrev")}
        ${row(["Enter"], "actOpen")}
        ${writable ? null : html`<p class="note">${t("taskkeys.readOnlyNote")}</p>`}
      </section>
      <section class="tb-shortcuts-sec">
        <h3>${t("taskkeys.secDetail")}</h3>
        ${row(["[", "K"], "actStepPrev")}
        ${row(["]", "J"], "actStepNext")}
      </section>
      <p class="tb-shortcuts-close"><kbd>${"Esc"}</kbd> ${t("taskkeys.closeHint")}</p>
    </div>
  </${Dialog}>`;
}
