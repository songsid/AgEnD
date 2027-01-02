// S-1898: a PREVIEW of the chat's controls (CLI, account, model, effort, slash list), to try out before anything is built.
// Never merged. Each point has its choices and "now" (today's controls, untouched); a small panel switches them live.
// Only a desktop changes. A phone, the sidebar, the tabs, Usage and ⋯ are today's.
import { html, Fragment, useEffect, useLayoutEffect, useRef, useState } from "/assets/app-html.js";
import { register, t, lang } from "/assets/app-i18n.js";
import { appStore, createStore, useStore } from "/assets/app-store.js";
import { backendLabel, modelText } from "/assets/instance-nav.js";
import { confirmDialog } from "/assets/ui-confirm.js";
import { effortShown } from "/assets/effort-shown.js";
import { Icon } from "/assets/ui-icons.js";
import { assetUrl } from "/assets/asset-url.js";
import { CliProductMark } from "./cli-picker.js";
import { modelLabel } from "./model-picker.js";
import { capsOf } from "./cli-caps.js";
import { api } from "./settings-confirm.js";

register("rt", {
  en: {
    cli: "CLI", account: "Account", model: "Model", effort: "Effort", all: "Model, effort, CLI and account", switching: "Switching…", current: "In use",
    restartTitle: "Switch to {0}?", restarts: "{0} restarts.", interrupts: "The reply it is working on now is interrupted.", fresh: "It starts a new conversation.", goesOn: "It goes on with the same conversation.",
    yes: "Switch and restart", failed: "Not switched: {0}", now: "{0} now uses {1}.", undo: "Switch back", close: "Close", week: "{0}% this week", loading: "Loading…",
    more: "{0} more commands", backendLine: "Switch the CLI, model and effort (restarts)",
    pv: "Preview", pvHint: "Sample data. Nothing here reaches a real agent.", pvNow: "Now",
    p1: "1. CLI, model, effort", p1a: "A. Top bar, one box", p1b: "B. Under the message box",
    p3: "2. Account", p3a: "A. With the controls", p3b: "B. Beside Usage",
    p4: "3. Slash commands", p4a: "A. Narrow, 4 first", p4b: "B. Narrow, all of them", next: "Next round",
  },
  "zh-TW": {
    cli: "CLI", account: "帳號", model: "模型", effort: "推理強度", all: "模型、推理強度、CLI 和帳號", switching: "切換中…", current: "使用中",
    restartTitle: "要切換到 {0} 嗎？", restarts: "{0} 會重新啟動。", interrupts: "它正在進行的回覆會中斷。", fresh: "它會開始新的對話。", goesOn: "它會繼續同一段對話。",
    yes: "切換並重新啟動", failed: "沒有切換：{0}", now: "{0} 現在使用 {1}。", undo: "改回來", close: "關閉", week: "本週 {0}%", loading: "載入中…",
    more: "其餘 {0} 個指令", backendLine: "換 CLI、模型和推理強度（會重新啟動）",
    pv: "預覽", pvHint: "這裡都是範例資料，不會動到真的 Agent。", pvNow: "現在",
    p1: "1. CLI、模型、推理強度", p1a: "A. 頂列，同一個框", p1b: "B. 輸入框下面那一列",
    p3: "2. 帳號", p3a: "A. 和模型放在一起", p3b: "B. 放在用量旁邊",
    p4: "3. 斜線指令", p4a: "A. 窄，先列 4 個", p4b: "B. 窄，全部列出", next: "下一輪",
  },
});
const r = (key, ...v) => t(`rt.${key}`, ...v);

export function s1898Styles() {
  const href = assetUrl("/assets/s1898-controls.css");
  if (typeof document === "undefined" || !document.head || document.querySelector(`link[href="${href}"]`)) return;
  const link = document.createElement("link"); link.setAttribute("rel", "stylesheet"); link.setAttribute("href", href); document.head.appendChild(link);
}
function useMedia(query) {
  const [on, set] = useState(() => matchMedia(query).matches);
  useEffect(() => { const mq = matchMedia(query), ch = () => set(mq.matches); ch(); mq.addEventListener("change", ch); return () => mq.removeEventListener("change", ch); }, [query]);
  return on;
}
const PHONE = "(max-width: 899px), (pointer: coarse) and (max-height: 500px) and (max-width: 1023px)", NARROW = "(max-width: 1119px)";

// ── What is chosen on each point ──
const KEY = "agend_s1898", FIRST = { p1: "a", p3: "a", p4: "now" };
const saved = () => { try { return { ...FIRST, ...JSON.parse(localStorage.getItem(KEY) || "{}") }; } catch { return { ...FIRST }; } };
export const choiceStore = createStore(saved());
const choose = (point, v) => { const next = { ...choiceStore.get(), [point]: v }; choiceStore.set(next); try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* this page only */ } };
/** Where the controls are: "header", "composer", or "now" (today's). A phone is always today's. Below NARROW the top bar has no room for the whole box
 *  beside a name, Sub-topics and the tabs, so choice A is under the message box there: nothing is hidden, and the name is as long as today's. */
export function usePlace() {
  const c = useStore(choiceStore), phone = useMedia(PHONE), narrow = useMedia(NARROW);
  return phone || c.p1 === "now" ? "now" : c.p1 === "a" && !narrow ? "header" : "composer";
}
export const useChoices = () => useStore(choiceStore);

// ── The accounts of a CLI, and the one an agent uses ──
const accountStore = createStore({ view: null });
let reading = false;
async function readAccounts() {
  if (reading || accountStore.get().view) return;
  reading = true;
  try { const a = await api("/ui/accounts"); if (a.ok) accountStore.set({ view: a.body }); } catch { /* no account control then */ } finally { reading = false; }
}
/** With the controls, or beside Usage. Below NARROW always with the controls while they are under the message box: the top bar keeps its room for the name. */
function useAccountPlace() {
  const c = useStore(choiceStore), place = usePlace(), narrow = useMedia(NARROW);
  return c.p3 === "b" && !(narrow && place === "composer") ? "usage" : c.p3 === "now" ? "none" : "controls";
}
const ready = (row) => row.state !== "not_signed_in";
/** Two or more accounts that can be used, else null: with one there is nothing to choose, and nothing to show. */
function accountsOf(view, inst) {
  const rows = view?.clis?.find((c) => c.backend === inst.backend)?.rows?.filter(ready) ?? [];
  return rows.length > 1 ? rows : null;
}
const accountName = (row) => row?.profile || (lang() === "zh-TW" ? "預設帳號" : "Default account");

// ── The menu: one for all four, opened by the control that was pressed ──
const menuStore = createStore({ open: null });       // { name, kind, anchor, up }
const busyStore = createStore({});                    // name → { kind, to } while a switch is on its way
const noteStore = createStore({});                    // name → { text, undo }: what a restart changed, until it is closed
export const closeMenu = () => menuStore.set({ open: null });
export const openMenu = (name, kind, anchor, up = false) => menuStore.set({ open: { name, kind, anchor, up } });

const answers = new Map();                            // the last list of each menu: shown at once, then read again
const ask = async (name, command, args) => {
  const a = await api("/ui/command", { method: "POST", body: JSON.stringify({ instance: name, command, ...(args ? { args } : {}) }) });
  return a.ok ? a.body : { error: a.body?.error || String(a.status) };
};
function useList(name, command, args, on = true) {
  const key = `${name} ${command} ${args || ""}`, [, draw] = useState(0);
  useEffect(() => {
    if (!on) return undefined;
    let live = true;
    ask(name, command, args).then((a) => { if (live && a?.choices) { answers.set(key, a.choices); draw((n) => n + 1); } }, () => {});
    return () => { live = false; };
  }, [key, on]);
  return answers.get(key) || null;
}

const short = (label) => String(label || "").replace(/^✓\s*/, "").replace(/\s+—.*$/, "").replace(/\s*[（(][^）)]*[）)]\s*$/, "");
const word = (level) => ({ xhigh: "XHigh" }[level] || String(level || "").charAt(0).toUpperCase() + String(level || "").slice(1));
const levelOf = (inst) => inst.effort || inst.effort_observed || "";

/** Run a switch: its control says so at once, then shows the new value; a refusal stays in the menu. */
async function change(inst, kind, to, line, fail, after = null) {
  const name = inst.name;
  if (noteStore.get()[name]) setNote(name, null);
  busyStore.set({ ...busyStore.get(), [name]: { kind, to } });
  let a;
  try { a = await ask(name, line.command, line.args); } catch (err) { a = { error: err?.message || "?" }; }
  const { [name]: _done, ...rest } = busyStore.get();
  if (a?.error) { busyStore.set(() => rest); fail?.(a.error); return false; }   // the function form: an object is merged, and nothing would leave
  // The new value and the result line come together; the status frame has brought the value by the time this one goes.
  const done = { kind, to, done: true }; busyStore.set(() => ({ ...rest, [name]: done }));
  setTimeout(() => busyStore.set((s) => { if (s[name] !== done) return s; const { [name]: _gone, ...left } = s; return left; }), 1500);
  if (after) setNote(name, after);
  return true;
}
const setNote = (name, note) => noteStore.set(({ [name]: _n, ...left }) => (note ? { ...left, [name]: note } : left));
const shown = (inst) => inst.display_name || inst.name;
/** Another account on Kiro starts a new conversation; on the other CLIs it goes on (cli-caps.js `carry`). */
const keepsTalk = (inst) => capsOf(inst.backend)?.carry !== "handover";
/** The account changes in one click while the agent is idle and its conversation goes on, with a way back. Otherwise it asks first. */
async function changeAccount(inst, to, working, fail, back = false) {
  const from = inst.account || null, goes = keepsTalk(inst), label = accountName({ profile: to });
  if (!back && (working || !goes) && !(await confirmDialog({ title: r("restartTitle", label), message: [r("restarts", shown(inst)), working ? r("interrupts") : "", r(goes ? "goesOn" : "fresh")].filter(Boolean).join("\n"), confirmLabel: r("yes") }))) return;
  closeMenu();
  await change(inst, "account", label, { command: "backend", args: `@account ${to || "default"}` }, fail,
    { text: `${r("now", shown(inst), label)} ${r(goes ? "goesOn" : "fresh")}`, undo: back ? null : () => changeAccount({ ...inst, account: to }, from, false, () => {}, true) });
}

function Row({ on, title, note, end, disabled, onClick, go }) {
  return html`<button type="button" role=${go ? "menuitem" : "menuitemradio"} aria-checked=${go ? undefined : on ? "true" : "false"} class=${`rt-row${on ? " on" : ""}`} disabled=${disabled} onClick=${onClick}>
    <span class="rt-row-text"><b>${title}</b>${note ? html`<small>${note}</small>` : null}</span>${end ? html`<span class="rt-row-end">${end}</span>` : null}
    ${on ? html`<${Icon} name="check" size=${16} />` : go ? html`<span class="rt-go" aria-hidden="true">›</span>` : null}</button>`;
}
function Levels({ levels, now, onPick, disabled }) {
  return html`<div class="rt-levels" role="group" aria-label=${r("effort")}>${levels.map((l) => html`<button key=${l} type="button" class=${l === now ? "on" : ""} aria-pressed=${l === now ? "true" : "false"}
    disabled=${disabled} onClick=${() => onPick(l)}>${word(l)}</button>`)}</div>`;
}

function ModelRows({ inst, fail }) {
  const list = useList(inst.name, "model");
  if (!list) return html`<p class="note rt-wait" role="status">${r("loading")}</p>`;
  return list.options.map((o) => html`<${Row} key=${o.id} on=${o.id === list.current} title=${short(modelLabel(o.label))} note=${String(o.label).split(" — ")[1]} disabled=${!!o.disabled}
    onClick=${async () => { if (o.id === list.current) return closeMenu(); closeMenu(); await change(inst, "model", short(o.label), { command: "model", args: o.id }, fail); }} />`);
}
function EffortRows({ inst, fail }) {
  const list = useList(inst.name, "model"), cur = list?.options.find((o) => o.id === list.current)?.effort;
  if (!list) return html`<p class="note rt-wait" role="status">${r("loading")}</p>`;
  return cur ? html`<${Levels} levels=${cur.levels} now=${cur.current} onPick=${(l) => { closeMenu(); void change(inst, "effort", word(l), { command: "effort", args: l }, fail); }} />` : null;
}
/** /backend in one menu: the CLI, then its model and effort, then one restart (#1806). */
function CliRows({ inst, working, fail }) {
  const [at, setAt] = useState({ cli: null, model: null, effort: null });
  const list = useList(inst.name, "backend"), next = useList(inst.name, "backend", at.cli, !!at.cli), models = at.cli ? next : null;
  if (!at.cli) return list ? list.options.map((o) => html`<${Row} key=${o.id} on=${o.id === list.current} title=${backendLabel(o.id)} go=${o.id !== list.current}
    onClick=${() => (o.id === list.current ? closeMenu() : setAt({ cli: o.id, model: null, effort: null }))} />`) : html`<p class="note rt-wait" role="status">${r("loading")}</p>`;
  const model = models?.options.find((o) => o.id === at.model) ?? models?.options[0], levels = model?.effort?.levels, effort = levels ? (levels.includes(at.effort) ? at.effort : model.effort.current || levels[0]) : null;
  const go = async () => {
    closeMenu(); await change(inst, "cli", backendLabel(at.cli), { command: "backend", args: `${[model.id, effort].filter(Boolean).join(" ")} @yes` }, fail,
      { text: `${r("now", shown(inst), [backendLabel(at.cli), short(model.label), effort && word(effort)].filter(Boolean).join(" · "))} ${r("fresh")}` });
  };
  return html`<button type="button" class="rt-back" onClick=${() => setAt({ cli: null })} >‹ ${backendLabel(at.cli)}</button>
    ${models ? models.options.map((o) => html`<${Row} key=${o.id} on=${o === model} title=${short(modelLabel(o.label))} note=${String(o.label).split(" — ")[1]} onClick=${() => setAt({ ...at, model: o.id })} />`) : html`<p class="note rt-wait" role="status">${r("loading")}</p>`}
    ${levels ? html`<div class="rt-label">${r("effort")}</div><${Levels} levels=${levels} now=${effort} onPick=${(l) => setAt({ ...at, effort: l })} />` : null}
    ${models ? html`<div class="rt-apply"><p class="note">${[r("restarts", shown(inst)), working ? r("interrupts") : "", r("fresh")].filter(Boolean).join(" ")}</p><button type="button" class="btn btn-sm btn-primary" onClick=${go}>${r("yes")}</button></div>` : null}`;
}
function AccountRows({ inst, rows, working, fail }) {
  return rows.map((row) => { const on = (row.profile || null) === (inst.account || null); return html`<${Row} key=${accountName(row)} on=${on} title=${accountName(row)} end=${row.week == null ? null : r("week", row.week)}
    onClick=${() => (on ? closeMenu() : void changeAccount(inst, row.profile || null, working, fail))} />`; });
}

const TITLE = { both: "model", cliAccount: "account" };
/** Under the control that opened it, or above one in the lower half; never over it (M-3304). Keyboard as in today's model menu. */
export function RtMenuHost({ name, inst, working }) {
  const { open } = useStore(menuStore), { view } = useStore(accountStore), pop = useRef(null), [inner, setInner] = useState(null), where = useAccountPlace();
  const mine = open?.name === name ? open : null;
  useEffect(() => { setInner(null); }, [mine]);
  useEffect(() => closeMenu, [name]);
  const place = () => {
    const el = pop.current, at = mine?.anchor?.getBoundingClientRect?.();
    if (!el || !at) return;
    const vw = innerWidth, vh = innerHeight, x = mine.anchor.classList?.contains("rt-chip") ? at.right - el.offsetWidth : at.left, up = mine.up || at.top > vh / 2, room = Math.max(160, Math.floor(up ? at.top - 14 : vh - at.bottom - 14));
    el.style.setProperty("max-height", `${room}px`);
    el.style.setProperty("left", `${Math.round(Math.min(Math.max(8, x), vw - el.offsetWidth - 8))}px`);
    if (up) { el.style.setProperty("top", "auto"); el.style.setProperty("bottom", `${Math.round(vh - at.top + 6)}px`); } else { el.style.setProperty("bottom", "auto"); el.style.setProperty("top", `${Math.round(at.bottom + 6)}px`); }
    el.setAttribute("data-from", up ? "below" : "above");
  };
  useLayoutEffect(place);
  const items = () => [...(pop.current?.querySelectorAll("button:not([disabled])") || [])];
  useEffect(() => {
    if (!mine) return undefined;
    const from = mine.anchor, first = setTimeout(() => (pop.current?.querySelector(".rt-row.on, .rt-levels .on") || items()[0])?.focus?.(), 30);
    const esc = (e) => { if (e.key === "Escape" && pop.current) { e.preventDefault(); e.stopPropagation(); if (inner) setInner(null); else closeMenu(); } };
    document.addEventListener("keydown", esc, true); addEventListener("resize", place);
    return () => { clearTimeout(first); document.removeEventListener("keydown", esc, true); removeEventListener("resize", place);
      const a = document.activeElement; if (!a || a === document.body || a.closest?.(".rt-pop")) (from?.matches?.("button") ? from : document.getElementById("msgIn"))?.focus?.(); };
  }, [mine, inner]);
  // A refusal: the menu comes back where it was, with why.
  const last = useRef(null); if (mine) last.current = mine;
  const fail = (why) => menuStore.set({ open: { ...last.current, error: r("failed", why) } });
  if (!mine || !inst) return null;
  const kind = inner || mine.kind, rows = accountsOf(view, inst);
  const keys = (e) => {
    const list = items(), at = list.indexOf(document.activeElement), step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
    if (!step || !list.length) return;
    e.preventDefault(); list[(at + step + list.length) % list.length].focus();
  };
  const body = kind === "model" ? html`<${ModelRows} inst=${inst} fail=${fail} />`
    : kind === "effort" ? html`<${EffortRows} inst=${inst} fail=${fail} />`
    : kind === "cli" ? html`<${CliRows} inst=${inst} working=${working} fail=${fail} />`
    : kind === "both" ? html`<${ModelRows} inst=${inst} fail=${fail} /><div class="rt-label">${r("effort")}</div><${EffortRows} inst=${inst} fail=${fail} />`
    : kind === "cliAccount" ? html`<${AccountRows} inst=${inst} rows=${rows || []} working=${working} fail=${fail} /><div class="rt-foot"><${Row} go=${true} title=${r("cli")} end=${backendLabel(inst.backend)} onClick=${() => setInner("cli")} /></div>`
    : kind === "account" ? html`<${AccountRows} inst=${inst} rows=${rows || []} working=${working} fail=${fail} />`
    : html`<div class="rt-label">${r("model")}</div><${ModelRows} inst=${inst} fail=${fail} /><div class="rt-label">${r("effort")}</div><${EffortRows} inst=${inst} fail=${fail} />
        <div class="rt-foot"><${Row} go=${true} title=${r("cli")} end=${backendLabel(inst.backend)} onClick=${() => setInner("cli")} />
        ${rows && where === "controls" ? html`<${Row} go=${true} title=${r("account")} end=${inst.account || accountName({})} onClick=${() => setInner("account")} />` : null}</div>`;
  return html`<div class="rt-scrim" onClick=${closeMenu}></div>
    <div class=${`rt-pop rt-${kind}`} ref=${pop} role="menu" aria-label=${r(TITLE[kind] || kind)} onKeyDown=${keys}>
      ${mine.error ? html`<p class="err rt-error" role="alert">${mine.error}</p>` : null}
      ${kind === mine.kind && kind !== "all" ? html`<div class="rt-label">${r(TITLE[kind] || kind)}</div>` : inner ? html`<button type="button" class="rt-back" onClick=${() => setInner(null)}>‹ ${r(inner)}</button>` : null}${body}</div>`;
}

/** What each part shows now: its value, or that it is on its way. */
function useParts(inst) {
  const busy = useStore(busyStore)[inst.name], { view } = useStore(accountStore), where = useAccountPlace();
  useEffect(() => { void readAccounts(); }, []);
  const rows = accountsOf(view, inst), on = (kind, value) => (busy?.kind === kind ? (busy.done ? busy.to : r("switching")) : value);
  const full = modelLabel(inst.model || modelText(inst)), level = levelOf(inst);
  // An effort nobody set is marked as the default (M-4466): its own part, the first thing the box gives up.
  const marked = !inst.effort && inst.effort_observed && !busy ? effortShown(inst, word).slice(word(level).length) : "";
  return { busy: busy?.done ? null : busy, mark: marked, account: rows && where === "controls" ? on("account", inst.account || accountName({})) : "", accounts: rows, cli: on("cli", backendLabel(inst.backend)), model: on("model", short(full)), fullModel: full,
    effort: level ? on("effort", word(level)) : "", effortTitle: effortShown(inst, word) || "" };
}

/** What the box gives up, in this order, so that the agent's name stays whole as long as it can: the CLI's word (its logo stays), then the account (it is in the
 *  CLI's menu then). Only for the row to fit at all: the effort (in the model's menu then), and last the end of the model's name. */
const GIVE = ["", "mark", "logo", "account", "effort", "tight"], MERGED = { cli: /account|effort|tight/, model: /effort|tight/ }, INTO = { cli: "cliAccount", model: "both" };
export function HeaderBox({ name, inst }) {
  const box = useRef(null), p = useParts(inst), open = useStore(menuStore).open;
  useLayoutEffect(() => {
    const el = box.current, room = el?.closest(".panel-title"), h1 = room?.querySelector("h1"), sub = el?.closest(".panel-sub");
    if (!room || !h1 || !sub) return undefined;
    const fits = () => sub.scrollWidth <= sub.clientWidth + 1 && sub.getBoundingClientRect().right <= room.getBoundingClientRect().right + 1;
    const fit = () => { for (const step of GIVE) { el.setAttribute("data-give", step); if (fits() && (/account|effort/.test(step) || h1.scrollWidth <= h1.clientWidth + 1)) break; } };
    fit(); if (typeof ResizeObserver !== "function") return undefined; const watch = new ResizeObserver(fit); watch.observe(room); return () => watch.disconnect();
  });
  const part = (kind, body, title) => html`<button type="button" class=${`rt-part rt-part-${kind}${p.busy?.kind === kind ? " busy" : ""}`} title=${title} aria-label=${title} aria-haspopup="menu"
    aria-expanded=${open?.name === name && (open.kind === kind || open.kind === INTO[kind]) ? "true" : "false"} onClick=${(e) => openMenu(name, MERGED[kind]?.test(box.current?.getAttribute("data-give") || "") && (kind === "cli" ? p.account : p.effort) ? INTO[kind] : kind, e.currentTarget)}>${body}</button>`;
  return html`<span class="rt-box" ref=${box} role="group" aria-label=${r("all")}>
    ${part("cli", html`<${CliProductMark} id=${inst.backend} size=${14} /><span class="rt-cli-name">${p.cli}</span>`, `${r("cli")}: ${backendLabel(inst.backend)}${p.account ? ` · ${inst.account || accountName({})}` : ""}`)}
    ${p.account ? part("account", p.account, `${r("account")}: ${inst.account || accountName({})}`) : null}
    ${part("model", p.model, `${r("model")}: ${p.fullModel}`)}
    ${p.effort ? part("effort", html`${p.effort}${p.mark ? html`<span class="rt-mark">${p.mark}</span>` : null}`, `${r("effort")}: ${p.effortTitle}`) : null}</span>`;
}
/** Choice 1B: one button in the message box, everything in its menu. */
export function ComposerBox({ name, inst }) {
  const p = useParts(inst), open = useStore(menuStore).open;
  const label = [p.account, p.model, p.effort && p.effort + p.mark].filter(Boolean).join(" · ");
  return html`<button type="button" class=${`rt-chip${p.busy ? " busy" : ""}`} title=${`${backendLabel(inst.backend)} · ${label}`} aria-label=${`${backendLabel(inst.backend)} · ${label}`} aria-haspopup="menu"
    aria-expanded=${open?.name === name ? "true" : "false"} onClick=${(e) => openMenu(name, "all", e.currentTarget)}>
    <${CliProductMark} id=${inst.backend} size=${14} />${p.account ? html`<span class="rt-chip-acct">${p.account}</span>` : null}<b>${p.model}</b>${p.effort ? html`<span class="rt-chip-effort">${p.effort}${p.mark}</span>` : null}<span class="chev" aria-hidden="true">⌄</span></button>`;
}
/** Choice 3B: the account beside Usage. */
export function AccountTag({ name, inst }) {
  const { view } = useStore(accountStore), where = useAccountPlace(), busy = useStore(busyStore)[name], rows = accountsOf(view, inst), phone = useMedia(PHONE);
  useEffect(() => { void readAccounts(); }, []);
  if (!rows || where !== "usage" || phone) return null;
  const mine = rows.find((x) => (x.profile || null) === (inst.account || null));
  return html`<button type="button" class="rt-tag hd-text" title=${r("account")} aria-label=${`${r("account")}: ${accountName(mine)}`} onClick=${(e) => openMenu(name, "account", e.currentTarget)}>
    ${busy?.kind === "account" && !busy.done ? r("switching") : html`<b>${accountName(mine)}</b>${mine?.week == null ? null : html` <span>${mine.week}%</span>`}<i class="chev" aria-hidden="true">⌄</i>`}</button>`;
}
/** What a restart changed (the CLI or the account) stays over the message box until it is closed. It takes no room, so nothing moves (M-5473). */
export function ResultNote({ name }) {
  const note = useStore(noteStore)[name];
  return note ? html`<div class="rt-note" role="status"><span>${note.text}</span>${note.undo ? html`<button type="button" class="btn btn-sm" onClick=${note.undo}>${r("undo")}</button>` : null}
    <button type="button" class="icon-btn" title=${r("close")} aria-label=${r("close")} onClick=${() => setNote(name, null)}><${Icon} name="close" size=${14} /></button></div>` : null;
}

// ── The slash list ──
/** A line of the list: /backend's own is too long for the narrow one. */
export const slashLine = (name) => (name === "backend" ? r("backendLine") : t(`chat.cmd_${name}`));
const OFTEN = ["compact", "clear", "ctx", "btw"];   // the ones used in the middle of a chat that have no button of their own (agy-2)
/** What the list shows for a draft. `all`: the whole list was asked for. Typed letters search names, then the words of each line. */
export function slashRows(draft, commands, all, choice) {
  const m = /^\/(\S*)$/u.exec(draft || "");
  if (!m) return null;
  const q = m[1].toLowerCase(), by = (names) => names.map((n) => commands.find((c) => c.name === n)).filter(Boolean);
  if (q) {
    const starts = commands.filter((c) => c.name.startsWith(q)), has = commands.filter((c) => !starts.includes(c) && (c.name.includes(q) || t(`chat.cmd_${c.name}`).toLowerCase().includes(q)));
    has.sort((a, b) => t(`chat.cmd_${a.name}`).length - t(`chat.cmd_${b.name}`).length);   // the line that is mostly about it, first
    return [...starts, ...has];
  }
  const often = by(OFTEN), rest = commands.filter((c) => !often.includes(c));
  return all || choice === "b" ? [...often, ...rest] : [...often, { name: "", more: true, count: rest.length }];
}
export const ownMenuFor = (command) => ({ model: "model", effort: "effort", backend: "cli" }[command] || null);

// ── The panel that switches the choices ──
const POINTS = [["p1", ["a", "b", "now"]], ["p3", ["a", "b", "now"]], ["p4", ["a", "b", "now"]]];
export function PreviewSwitch() {
  const c = useStore(choiceStore), [open, setOpen] = useState(true), phone = useMedia(PHONE), box = useRef(null);
  // The sidebar ends above the panel, so that every sample agent can still be reached.
  useLayoutEffect(() => { const root = document.documentElement, h = box.current?.offsetHeight; if (h) root.style.setProperty("--rt-pv", `${h + 24}px`); else root.style.removeProperty("--rt-pv"); return () => root.style.removeProperty("--rt-pv"); });
  if (phone) return null;
  if (!open) return html`<button type="button" class="rt-pv-tab" onClick=${() => setOpen(true)}>${r("pv")}</button>`;
  return html`<section class="rt-pv" ref=${box} aria-label=${r("pv")}><div class="rt-pv-head"><b>${r("pv")}</b><button type="button" class="icon-btn" aria-label=${r("pv")} onClick=${() => setOpen(false)}><${Icon} name="close" size=${14} /></button></div>
    <p class="note">${r("pvHint")}</p>
    ${POINTS.map(([p, all]) => { return html`${p === "p4" ? html`<p class="rt-pv-next">${r("next")}</p>` : null}<fieldset key=${p}><legend>${r(p)}</legend>${all.map((v) => html`<label key=${v}><input type="radio" name=${`rt-${p}`} checked=${c[p] === v} onChange=${() => { closeMenu(); choose(p, v); }} /> ${v === "now" ? r("pvNow") : v.toUpperCase()}</label>`)}<small>${c[p] === "now" ? " " : r(p + c[p]).slice(3)}</small></fieldset>`; })}
  </section>`;
}
export { Fragment };
