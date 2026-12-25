// Fleet › Tasks: Saved Views (built-in presets + user-named views synced via host webPrefs, zero DB changes).
// Reuses shared Menu and Dialog components; no inline styles (CSP).
import { html, useEffect, useRef, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { onPrefsChanged, prefInForce, savePref } from "/assets/app-prefs.js";
import { Dialog } from "/assets/ui-dialog.js";
import { Icon } from "/assets/ui-icons.js";
import { Menu } from "/assets/ui-menu.js";
import { Empty } from "/assets/ui-states.js";
import { readStored, writeStored } from "./fleet-task-common.js";
import { DEFAULT_DISPLAY, DIRS, DONE_SHOWN, GROUPS, ORDERS, VIEWS, cleanDisplay, formatFilters, parseFilters } from "./fleet-task-view.js";

register("tasksaved", {
  en: {
    views: "Views",
    viewsTip: "Switch preset or saved views",
    presets: "Preset views",
    custom: "Saved views",
    manage: "Manage",
    presetAll: "All",
    presetWaits: "Waiting for me",
    presetClaimed: "In progress",
    presetHigh: "High priority",
    saveCurrent: "Save current view…",
    manageViews: "Manage saved views…",
    saveTitle: "Save current view",
    nameLabel: "View name",
    namePlaceholder: "e.g. Urgent in progress",
    summaryLabel: "Saved settings",
    summaryView: "View: {0}",
    summaryOrder: "Order: {0}",
    summaryFilters: "{0} filter(s)",
    summaryNoFilters: "No filters",
    summaryQuery: "Search: “{0}”",
    saveBtn: "Save view",
    savedToast: "Saved view “{0}”",
    appliedToast: "Applied view “{0}”",
    deletedToast: "Deleted view “{0}”",
    limitReached: "At most {0} saved views",
    nameRequired: "Enter a view name",
    nameInvalid: "View name must be 1 to 60 characters without control characters",
    manageTitle: "Manage saved views",
    manageEmpty: "No saved views yet. Adjust filters or sorting, then pick “Save current view…”.",
    applyLabel: "Apply",
    deleteView: "Delete {0}",
    deleteLabel: "Delete",
  },
  "zh-TW": {
    views: "檢視",
    viewsTip: "切換預設檢視或自訂檢視",
    presets: "預設檢視",
    custom: "自訂檢視",
    manage: "管理",
    presetAll: "全部",
    presetWaits: "待我確認",
    presetClaimed: "進行中",
    presetHigh: "高優先級",
    saveCurrent: "儲存目前檢視…",
    manageViews: "管理自訂檢視…",
    saveTitle: "儲存目前檢視",
    nameLabel: "檢視名稱",
    namePlaceholder: "例如：緊急進行中",
    summaryLabel: "包含設定",
    summaryView: "視角：{0}",
    summaryOrder: "排序：{0}",
    summaryFilters: "{0} 個篩選條件",
    summaryNoFilters: "無篩選條件",
    summaryQuery: "搜尋：「{0}」",
    saveBtn: "儲存檢視",
    savedToast: "已儲存檢視「{0}」",
    appliedToast: "已套用檢視「{0}」",
    deletedToast: "已刪除檢視「{0}」",
    limitReached: "最多可儲存 {0} 個自訂檢視",
    nameRequired: "請輸入檢視名稱",
    nameInvalid: "檢視名稱須為 1 到 60 個字元，且不可含控制字元",
    manageTitle: "管理自訂檢視",
    manageEmpty: "還沒有自訂檢視。調整篩選或排序後，選擇「儲存目前檢視…」即可新增。",
    applyLabel: "套用",
    deleteView: "刪除 {0}",
    deleteLabel: "刪除",
  },
});

export const MAX_SAVED_VIEWS = 24;
export const SAVED_VIEWS_PREF = "tasks.savedViews";
export const SAVED_VIEWS_LS = "agend_tasks_saved_views";

/** Out-of-the-box preset views: keep the current view mode while switching filters and sort order. */
export const BUILTIN_VIEWS = Object.freeze([
  Object.freeze({
    id: "preset:all",
    labelKey: "tasksaved.presetAll",
    filters: Object.freeze([]),
    query: "",
    displayPatch: Object.freeze({ group: "status", order: "manual", dir: "asc", done: "recent", subs: false }),
  }),
  Object.freeze({
    id: "preset:waits",
    labelKey: "tasksaved.presetWaits",
    filters: Object.freeze([Object.freeze({ field: "waits", not: false, values: Object.freeze(["you"]) })]),
    query: "",
    displayPatch: Object.freeze({ order: "priority", dir: "asc" }),
  }),
  Object.freeze({
    id: "preset:claimed",
    labelKey: "tasksaved.presetClaimed",
    filters: Object.freeze([Object.freeze({ field: "status", not: false, values: Object.freeze(["claimed"]) })]),
    query: "",
    displayPatch: Object.freeze({ order: "updated", dir: "asc" }),
  }),
  Object.freeze({
    id: "preset:high",
    labelKey: "tasksaved.presetHigh",
    filters: Object.freeze([Object.freeze({ field: "priority", not: false, values: Object.freeze(["urgent", "high"]) })]),
    query: "",
    displayPatch: Object.freeze({ order: "priority", dir: "asc" }),
  }),
]);

const noCtrl = (s, max) => typeof s === "string" && s.length <= max && !/[\u0000-\u001f\u007f]/.test(s);

/** Normalize one custom saved view entry, returning null when invalid. */
export function cleanSavedView(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id)) return null;
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (!name || name.length > 60 || !noCtrl(name, 60)) return null;
  const d = cleanDisplay(raw);
  const filters = typeof raw.filters === "string" ? formatFilters(parseFilters(raw.filters))
    : Array.isArray(raw.filters) ? formatFilters(raw.filters) : "";
  const query = typeof raw.query === "string" ? raw.query.trim().slice(0, 200) : "";
  if (!noCtrl(filters, 512) || !noCtrl(query, 200)) return null;
  return {
    id,
    name,
    view: VIEWS.includes(d.view) ? d.view : DEFAULT_DISPLAY.view,
    group: GROUPS.includes(d.group) ? d.group : DEFAULT_DISPLAY.group,
    order: ORDERS.includes(d.order) ? d.order : DEFAULT_DISPLAY.order,
    dir: DIRS.includes(d.dir) ? d.dir : DEFAULT_DISPLAY.dir,
    done: DONE_SHOWN.includes(d.done) ? d.done : DEFAULT_DISPLAY.done,
    subs: d.subs === true,
    filters,
    query,
  };
}

/** Validate and deduplicate a list of saved views (capped at MAX_SAVED_VIEWS). */
export function cleanSavedViews(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const clean = cleanSavedView(item);
    if (!clean || seen.has(clean.id)) continue;
    seen.add(clean.id);
    out.push(clean);
    if (out.length >= MAX_SAVED_VIEWS) break;
  }
  return out;
}

/** Read custom saved views from host webPrefs (with localStorage cache fallback). */
export function readSavedViews() {
  const forced = prefInForce(SAVED_VIEWS_PREF);
  if (forced) return cleanSavedViews(forced.value);
  try {
    return cleanSavedViews(JSON.parse(readStored(SAVED_VIEWS_LS, "[]")));
  } catch {
    return [];
  }
}

/** Persist custom saved views through webPrefs (syncs to host when signed in, caches locally always). */
export function writeSavedViews(list) {
  const clean = cleanSavedViews(list);
  // Keep localStorage aligned even in isolated environments without host prefs boot.
  writeStored(SAVED_VIEWS_LS, clean.length ? JSON.stringify(clean) : null);
  savePref(SAVED_VIEWS_PREF, clean.length ? clean : null);
  return clean;
}

/** Build a new custom saved view object from the current toolbar state. */
export function createSavedView({ name, display, filters, query = "", existing = [] }) {
  const trimmed = String(name || "").trim();
  if (!trimmed || trimmed.length > 60 || !noCtrl(trimmed, 60)) return null;
  const used = new Set((existing || []).map((v) => v.id));
  let id = "";
  for (let i = 0; i < 8; i++) {
    const cand = `v-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    if (!used.has(cand)) { id = cand; break; }
  }
  if (!id) id = `v-${Date.now().toString(36)}-${used.size + 1}`;
  const d = cleanDisplay(display);
  return cleanSavedView({
    id,
    name: trimmed,
    view: d.view,
    group: d.group,
    order: d.order,
    dir: d.dir,
    done: d.done,
    subs: d.subs,
    filters: formatFilters(filters || []),
    query: String(query || "").trim(),
  });
}

/** Resolve the next { display, filters, query } when applying a built-in preset or custom saved view. */
export function applySavedView(viewDef, currentDisplay = DEFAULT_DISPLAY) {
  if (!viewDef) return null;
  if (viewDef.displayPatch) {
    return {
      display: cleanDisplay({ ...cleanDisplay(currentDisplay), ...viewDef.displayPatch }),
      filters: (viewDef.filters || []).map((f) => ({ field: f.field, not: !!f.not, values: [...f.values] })),
      query: viewDef.query || "",
    };
  }
  const clean = cleanSavedView(viewDef);
  if (!clean) return null;
  return {
    display: cleanDisplay(clean),
    filters: parseFilters(clean.filters),
    query: clean.query || "",
  };
}

/** Which saved view or built-in preset matches the current state (or null when custom ad-hoc filters are active). */
export function activeSavedViewId({ views = [], display = DEFAULT_DISPLAY, filters = [], query = "" }) {
  const d = cleanDisplay(display);
  const fStr = formatFilters(filters || []);
  const qStr = String(query || "").trim();
  for (const v of views) {
    if (
      v.view === d.view &&
      v.group === d.group &&
      v.order === d.order &&
      v.dir === d.dir &&
      v.done === d.done &&
      v.subs === d.subs &&
      v.filters === fStr &&
      v.query === qStr
    ) {
      return v.id;
    }
  }
  if (qStr !== "") return null;
  for (const preset of BUILTIN_VIEWS) {
    if (preset.id === "preset:all") continue;
    if (formatFilters(preset.filters) === fStr) return preset.id;
  }
  if (fStr === "") return "preset:all";
  return null;
}

/** Subscribe to saved views in webPrefs so changes from other browsers/tabs appear live. */
export function useSavedViews() {
  const [views, setViews] = useState(readSavedViews);
  useEffect(() => onPrefsChanged((keys) => {
    if (keys && keys.has(SAVED_VIEWS_PREF)) setViews(readSavedViews());
  }), []);
  const saveList = (next) => {
    const clean = writeSavedViews(next);
    setViews(clean);
    return clean;
  };
  return {
    views,
    addView: (entry) => saveList([...readSavedViews(), entry]),
    removeView: (id) => saveList(readSavedViews().filter((v) => v.id !== id)),
  };
}

/** Toolbar Saved Views dropdown menu (reuses shared Menu). */
export function SavedViewsMenu({ views = [], activeId = null, writable = false, onApply, onOpenSave, onOpenManage }) {
  const items = [
    { key: "h-presets", heading: true, label: t("tasksaved.presets") },
    ...BUILTIN_VIEWS.map((p) => ({
      key: p.id,
      label: t(p.labelKey),
      checked: activeId === p.id,
      onSelect: () => onApply(p, t(p.labelKey)),
    })),
  ];
  if (views.length) {
    items.push({ key: "h-custom", heading: true, label: t("tasksaved.custom") });
    for (const v of views) {
      items.push({
        key: `custom:${v.id}`,
        label: v.name,
        checked: activeId === v.id,
        onSelect: () => onApply(v, v.name),
      });
    }
  }
  if (writable) {
    items.push({ key: "h-manage", heading: true, label: t("tasksaved.manage") });
    items.push({
      key: "save-current",
      label: t("tasksaved.saveCurrent"),
      icon: "plus",
      onSelect: onOpenSave,
    });
    if (views.length) {
      items.push({
        key: "manage-views",
        label: t("tasksaved.manageViews"),
        icon: "sliders",
        onSelect: onOpenManage,
      });
    }
  }
  const activeCustom = views.find((v) => v.id === activeId);
  const activePreset = !activeCustom && activeId && activeId !== "preset:all" ? BUILTIN_VIEWS.find((p) => p.id === activeId) : null;
  const btnText = activeCustom ? activeCustom.name : activePreset ? t(activePreset.labelKey) : t("tasksaved.views");
  const isActive = !!activeCustom || !!activePreset;
  return html`<${Menu} cls="tb-saved-menu" fit label=${`${t("tasksaved.views")}, ${t("tasksaved.viewsTip")}`} active=${isActive} items=${items}
    triggerClass="btn btn-sm menu-text" trigger=${html`<${Icon} name="star" size=${16} /><span class="tb-saved-label">${btnText}</span>`} />`;
}

/** Save the current filters, sort order, and view mode under a name (reuses shared Dialog). */
export function SaveViewDialog({ display, filters, query = "", count = 0, onClose, onSave }) {
  const [name, setName] = useState("");
  const inputRef = useRef(null);
  useEffect(() => { if (inputRef.current) inputRef.current.focus(); }, []);
  const atLimit = count >= MAX_SAVED_VIEWS;
  const trimmed = name.trim();
  const canSave = !atLimit && trimmed.length > 0 && trimmed.length <= 60;
  const submit = () => { if (canSave) onSave(trimmed); };
  const d = cleanDisplay(display);
  const qStr = String(query || "").trim();
  return html`<${Dialog} title=${t("tasksaved.saveTitle")} onClose=${onClose}
    actions=${html`<button type="button" class="btn" onClick=${onClose}>${t("tasks.cancel")}</button>
      <button type="button" class="btn btn-primary" disabled=${!canSave} onClick=${submit}>${t("tasksaved.saveBtn")}</button>`}>
    <form class="form tb-sv-form" onSubmit=${(e) => { e.preventDefault(); submit(); }}>
      <label class="field">
        <span>${t("tasksaved.nameLabel")} *</span>
        <input ref=${inputRef} type="text" maxlength="60" value=${name} placeholder=${t("tasksaved.namePlaceholder")}
          onInput=${(e) => setName(e.target.value)} required />
      </label>
      ${atLimit ? html`<p class="err">${t("tasksaved.limitReached", MAX_SAVED_VIEWS)}</p>` : null}
      <div class="tb-sv-summary">
        <span class="tb-sv-summary-head">${t("tasksaved.summaryLabel")}</span>
        <ul class="tb-sv-tags">
          <li class="tag">${t("tasksaved.summaryView", t(`taskview.${d.view}`))}</li>
          <li class="tag">${t("tasksaved.summaryOrder", t(`taskview.order.${d.order}`))}</li>
          <li class="tag">${filters.length ? t("tasksaved.summaryFilters", filters.length) : t("tasksaved.summaryNoFilters")}</li>
          ${qStr ? html`<li class="tag">${t("tasksaved.summaryQuery", qStr)}</li>` : null}
        </ul>
      </div>
    </form>
  </${Dialog}>`;
}

/** Manage saved views: apply or delete custom views (reuses shared Dialog). */
export function ManageViewsDialog({ views = [], onClose, onApply, onDelete }) {
  return html`<${Dialog} title=${t("tasksaved.manageTitle")} onClose=${onClose}
    actions=${html`<button type="button" class="btn btn-primary" onClick=${onClose}>${t("app.close")}</button>`}>
    ${views.length === 0
      ? html`<${Empty} icon="star" title=${t("tasksaved.custom")} hint=${t("tasksaved.manageEmpty")} />`
      : html`<ul class="tb-sv-list">${views.map((v) => html`<li key=${v.id} class="tb-sv-item" data-saved-view=${v.id}>
          <div class="tb-sv-meta">
            <strong class="tb-sv-name">${v.name}</strong>
            <span class="note">${t(`taskview.${v.view}`)} · ${t(`taskview.order.${v.order}`)}${v.filters ? ` · ${t("tasksaved.summaryFilters", parseFilters(v.filters).length)}` : ""}</span>
          </div>
          <div class="tb-sv-actions">
            <button type="button" class="btn btn-sm" onClick=${() => { onApply(v, v.name); onClose(); }}>${t("tasksaved.applyLabel")}</button>
            <button type="button" class="btn btn-sm btn-danger" aria-label=${t("tasksaved.deleteView", v.name)} onClick=${() => onDelete(v)}>${t("tasksaved.deleteLabel")}</button>
          </div>
        </li>`)}</ul>`}
  </${Dialog}>`;
}
