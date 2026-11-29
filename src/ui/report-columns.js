// M-3943: Excel-style column menus for the web status report. Each column sorts A → Z or Z → A and shows or hides its
// values with checkboxes; the choice is this browser's own (localStorage), so it survives a reload. Pure helpers first
// (sorting and filtering are tested without a page), then the menu.
import { html } from "/assets/app-html.js";
import { Menu } from "/assets/ui-menu.js";
import { Icon } from "/assets/ui-icons.js";
import { lang, register, t } from "/assets/app-i18n.js";

register("reportCols", {
  en: { menu: "Sort and filter: {0}", asc: "Sort A to Z", desc: "Sort Z to A", show: "Filter by value", all: "Select all",
    blank: "(Blank)", clear: "Clear filter", clearAll: "Clear sort and filters", columns: "Sort and filter" },
  "zh-TW": { menu: "排序與篩選：{0}", asc: "從 A 到 Z 排序", desc: "從 Z 到 A 排序", show: "依值篩選", all: "全選",
    blank: "（空白）", clear: "清除篩選", clearAll: "清除排序與篩選", columns: "排序與篩選" },
});
const rc = (key, ...args) => t(`reportCols.${key}`, ...args);

/** Cells that mean "nothing here": sorted last in both directions (as Excel does) and listed as (Blank). */
const BLANK = new Set(["", "-", "—"]);
export const isBlank = (value) => BLANK.has(String(value ?? "").trim());
/**
 * The order text sorts in. Latin (and digits, symbols) before CJK in every language, as a spreadsheet does, so the same
 * report sorts the same whatever the dashboard's language; Z to A is the exact reverse. Within each group, the
 * dashboard's own language orders (not the browser's): zh-TW orders its characters its own way.
 */
const CJK = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}]/u;
const collators = new Map();
function collator() {
  const language = lang() || "en";
  if (!collators.has(language)) collators.set(language, new Intl.Collator(language, { numeric: true, sensitivity: "base" }));
  return collators.get(language);
}
export function compareText(a, b) {
  const x = String(a ?? "").trim(), y = String(b ?? "").trim();
  return (Number(CJK.test(x)) - Number(CJK.test(y))) || collator().compare(x, y);
}

/** The empty choice: no sort, nothing hidden. `hidden` maps a column index to the values it hides. */
export const NO_COLUMNS = Object.freeze({ sort: null, hidden: {} });

/** The rows a choice shows, in its order. A value no row has any more hides nothing; new values are shown. */
export function applyColumns(rows, state) {
  const hidden = Object.entries(state?.hidden || {}).filter(([, values]) => values?.length);
  let out = hidden.length ? rows.filter(row => hidden.every(([col, values]) => !values.includes(row[+col]))) : rows;
  const sort = state?.sort;
  if (sort && Number.isInteger(sort.col)) {
    const dir = sort.dir === "desc" ? -1 : 1;
    out = out.map((row, i) => [row, i]).sort(([a, i], [b, j]) => {
      const ea = isBlank(a[sort.col]), eb = isBlank(b[sort.col]);
      if (ea !== eb) return ea ? 1 : -1;
      return dir * compareText(a[sort.col], b[sort.col]) || i - j;
    }).map(([row]) => row);
  }
  return out;
}

/** A column's distinct values, in A → Z order with blanks last: the checkboxes of its menu. */
export function columnValues(rows, col) {
  return [...new Set(rows.map(row => row[col] ?? ""))].sort((a, b) => (isBlank(a) - isBlank(b)) || compareText(a, b));
}

/** Whether a column hides anything the rows still have (a remembered value that is gone does not count). */
export function columnFiltered(rows, state, col) {
  const values = state?.hidden?.[col];
  return !!values?.length && rows.some(row => values.includes(row[col]));
}

/** Whether a choice changes anything for these rows: a sort, or a filter that hides a row. */
export const columnsActive = (rows, state) => !!state?.sort || rows.some(row => Object.entries(state?.hidden || {}).some(([col, values]) => values?.includes(row[+col])));

/** Toggle one value of a column; `all` shows every value when any is hidden, else hides them all. */
export function toggleValue(state, col, value, values) {
  const hidden = new Set(state.hidden?.[col] || []);
  if (value === undefined) {
    const anyHidden = values.some(v => hidden.has(v));
    return withHidden(state, col, anyHidden ? [] : values);
  }
  if (hidden.has(value)) hidden.delete(value); else hidden.add(value);
  return withHidden(state, col, [...hidden]);
}
function withHidden(state, col, values) {
  const hidden = { ...(state.hidden || {}) };
  if (values.length) hidden[col] = values; else delete hidden[col];
  return { ...state, hidden };
}

/**
 * This browser's choice for a report, kept per command. It is tied to the report's column count: a report whose columns
 * changed starts clean rather than sorting or hiding the wrong column. Storage can be missing or refuse (a private
 * window): the menus still work, they just aren't kept.
 */
const storageKey = (command) => `agend.reportColumns.${command}`;
export function loadColumns(command, columnCount) {
  try {
    const saved = JSON.parse(globalThis.localStorage?.getItem(storageKey(command)) || "null");
    if (!saved || saved.columns !== columnCount) return NO_COLUMNS;
    const sort = saved.sort && Number.isInteger(saved.sort.col) && saved.sort.col < columnCount && (saved.sort.dir === "asc" || saved.sort.dir === "desc")
      ? { col: saved.sort.col, dir: saved.sort.dir } : null;
    const hidden = {};
    for (const [col, values] of Object.entries(saved.hidden || {})) {
      if (+col >= 0 && +col < columnCount && Array.isArray(values)) hidden[col] = values.filter(v => typeof v === "string");
    }
    return { sort, hidden };
  } catch { return NO_COLUMNS; }
}
export function saveColumns(command, columnCount, state) {
  try {
    if (!state.sort && !Object.keys(state.hidden || {}).length) globalThis.localStorage?.removeItem(storageKey(command));
    else globalThis.localStorage?.setItem(storageKey(command), JSON.stringify({ columns: columnCount, sort: state.sort, hidden: state.hidden }));
  } catch { /* not kept: the choice still applies on this page */ }
}

/** One column's menu: the two sorts, then a checkbox per value with Select all, then Clear filter. */
export function ColumnMenu({ label, col, rows, state, onChange, trigger, triggerClass }) {
  const values = columnValues(rows, col);
  const hidden = new Set(state.hidden?.[col] || []);
  const sorted = state.sort?.col === col ? state.sort.dir : null;
  const filtered = columnFiltered(rows, state, col);
  const items = [
    { key: "asc", label: rc("asc"), checked: sorted === "asc", onSelect: () => onChange({ ...state, sort: sorted === "asc" ? null : { col, dir: "asc" } }) },
    { key: "desc", label: rc("desc"), checked: sorted === "desc", onSelect: () => onChange({ ...state, sort: sorted === "desc" ? null : { col, dir: "desc" } }) },
    { key: "show", heading: true, label: rc("show") },
    { key: "all", checkbox: true, label: rc("all"), checked: !values.some(v => hidden.has(v)), onSelect: () => onChange(toggleValue(state, col, undefined, values)) },
    ...values.map(value => ({ key: `v:${value}`, checkbox: true, title: value, label: isBlank(value) ? `${value || ""} ${rc("blank")}`.trim() : value,
      checked: !hidden.has(value), onSelect: () => onChange(toggleValue(state, col, value, values)) })),
    { key: "clear", label: rc("clear"), disabled: !filtered, onSelect: () => onChange(withHidden(state, col, [])) },
  ];
  // Marks drawn as icons (a text arrow or funnel can be missing from the page's font): the sort's direction, a filter.
  return html`<${Menu} items=${items} label=${rc("menu", label)} cls="agent-menu report-col-menu" fit topLayer active=${filtered || !!sorted}
    triggerClass=${`${triggerClass || "report-col-btn"}${filtered ? " report-col-filtered" : ""}`}
    trigger=${trigger ?? html`<span class="report-col-label">${label}</span><span class="report-col-mark" aria-hidden="true">${sorted ? html`<${Icon} name=${sorted === "asc" ? "up" : "down"} size=${14} />` : null}${filtered ? html`<${Icon} name="sliders" size=${14} />` : sorted ? null : html`<${Icon} name="chevron" size=${14} />`}</span>`} />`;
}

/** The tools-row button that puts a report back to its own order with every row shown. */
export function ClearColumns({ onClear }) {
  return html`<button type="button" class="btn btn-sm btn-ghost" data-report-clear onClick=${onClear}>${rc("clearAll")}</button>`;
}
export const columnsLabel = () => rc("columns");
