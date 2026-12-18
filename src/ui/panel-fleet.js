// #1408 step 1: the Fleet panel (/ui/fleet[/<tab>]) — tasks (the task board: fleet-tasks.js), schedules, teams, the org
// chart, cache and usage (#2347 §10: its config tab moved to Settings) — and the "New instance" dialog. Behind the
// session gate (/ui/js/), loaded the first time it is opened.
//
// Opening a tab reads its list: a person's navigation, so it counts as use, as the old tab click did (#1374 — no timer
// here re-reads anything). Every read is under the navigation's lease: a list that arrives after the person moved on
// is dropped (#1408 §4).
import { html, useEffect, useLayoutEffect, useRef, useState } from "/assets/app-html.js";
import { t, register, lang } from "/assets/app-i18n.js";
import { appStore, useStore } from "/assets/app-store.js";
import { useLease } from "/assets/app-ctx.js";
import { PanelHeader, setTitle, useCanCreate, retryable } from "/assets/app-shell.js";
import { HeaderTools } from "/assets/header-tools.js";
import { navigate, renavigate } from "/assets/app-nav.js";
import { RuntimePicker, AgentDraftAssistant, NativeAgendToolsHint, tr } from "./agent-runtime.js";
import { CliPicker, cliLabel as productLabel } from "./cli-picker.js";
import { useWindowsCliCatalog, WindowsCliDiscoveryStatus, detectionText } from "./windows-cli-catalog.js";
import { useRuntimeCatalog } from "./runtime-catalog.js";
import { ClaudeAccountSelect, accountCli } from "./credential-profile-select.js";
import { AccountSelect } from "./accounts-view.js";   // the same Account field as the agent dialog (a new module: never a stale named import)
import { capsOf } from "./cli-caps.js";
import { chatPath, fleetPath, FLEET_TABS, rememberFleetTab } from "/assets/app-route.js";
import { ContactAuthorizations } from "./contact-authorizations.js";
import { Dialog } from "/assets/ui-dialog.js";
import { Empty, ErrorState, Skeleton } from "/assets/ui-states.js";
import { Icon } from "/assets/ui-icons.js";
import { TopNotice } from "/assets/top-notice.js";
import { TabIcon } from "./fleet-tab-icons.js";
import { toast } from "/assets/ui-toast.js";
import { confirmDialog } from "/assets/ui-confirm.js";
import { confirmedWrite, selfConfirmed } from "./settings-confirm.js";
import { OrgCanvas } from "./fleet-canvas.js";
import { labelOf } from "/assets/instance-nav.js";
import { CacheReport } from "./fleet-cache.js";
import { UsageTab } from "./fleet-usage.js";
import { BackendSelect, ModelSelect } from "./settings-dialogs.js";
import { TaskBoardTab } from "./fleet-tasks.js";
import { dateTimeText } from "/assets/clock-text.js";

/** #2015: one of the largest processes as text: "python3 18.1 GB (dev-a)". */
export function memoryHogText(p) { return processText(p, false); }
function processText(p, compact) {
  const size = p.rssBytes >= 1024 ** 3 ? `${(p.rssBytes / 1024 ** 3).toFixed(1)} GB` : `${Math.round(p.rssBytes / 1024 ** 2)} MB`;
  const owner = p.owner === "instance" && p.instance ? p.instance
    : t(p.owner === "fleet" ? "fleet.hostMemory_ownerFleet" : p.owner === "tmux" ? "fleet.hostMemory_ownerTmux" : "fleet.hostMemory_ownerOther");
  return compact ? `${p.name} ${size} · ${owner}` : `${p.name} ${size} (${owner})`;
}

register("memoryNotice", {
  "en": {
    elevated: "High memory use (largest: {0}). Agents start one at a time.",
    critical: "Critical memory use (largest: {0}). New starts are on hold.",
    elevatedShort: "High memory · One start at a time",
    criticalShort: "Critical memory · Starts paused",
  },
  "zh-TW": {
    elevated: "主機記憶體偏高（最大：{0}）。這段期間 Agent 會一個一個啟動。",
    critical: "主機記憶體不足（最大：{0}）。暫停啟動新的 Agent。",
    elevatedShort: "記憶體偏高，Agent 逐一啟動",
    criticalShort: "記憶體不足，暫停啟動 Agent",
  },
});

export function MemoryNotice({ level, processes }) {
  if (!level) return null;
  const first = processes?.[0];
  const short = t(`memoryNotice.${level}Short`);
  const largest = first && processText(first, true);
  const mark = html`<span class=${`dot ${level === "critical" ? "bad" : "warn"}`} aria-hidden="true"></span>`;
  return html`<${TopNotice} key=${level} cls=${`host-mem ${level}`} mark=${mark}
    summary=${largest ? t(`memoryNotice.${level}`, largest) : short} narrow=${short}>
    <div>${t(`fleet.hostMemory_${level}`)}</div>
    ${first ? html`<div class="host-mem-top">${t("fleet.hostMemory_top", processes.map(memoryHogText).join(" · "))}</div>` : null}
  </${TopNotice}>`;
}

register("fleet", {
  en: {
    hostMemory_elevated: "Host memory pressure: elevated — new agents start one at a time, at least 5 s apart",
    hostMemory_critical: "Host memory pressure: critical — new agents wait for memory to recover",
    hostMemory_top: "Largest: {0}", hostMemory_ownerFleet: "the fleet", hostMemory_ownerTmux: "tmux", hostMemory_ownerOther: "not an instance",
    title: "Fleet", tasks: "Tasks", schedules: "Schedules", teams: "Teams", org: "Org chart", cache: "Cache", usage: "Usage", "host-health": "Host health",
    docs: "Docs", docsNewTab: "Docs (opens in a new tab)",
    newSchedule: "New schedule", newTeam: "New team",
    noSchedules: "No schedules yet", noSchedulesHint: "Automate recurring work with cron.",
    noTeams: "No teams yet", noTeamsHint: "Group instances for coordinated work.", countSchedules: "{0} schedules", countTeams: "{0} teams", countSchedule: "1 schedule", countTeam: "1 team",
    delete: "Delete", on: "on", off: "off", cancel: "Cancel", create: "Create", creating: "Creating…", save: "Save changes",
    taskDesc: "Description", cron: "Cron expression", message: "Message", target: "Target instance", label: "Label", teamName: "Team name", members: "Members",
    // #1724: schedules in words; Edit; once or repeating
    schedOnce: "Once · {0}", schedNext: "next {0}", schedRetrying: "retrying", schedDisabled: "disabled", schedSilent: "silent", schedTz: "Timezone: {0}",
    editSchedule: "Edit schedule", edit: "Edit", scheduleSaved: "Schedule saved", schedRepeat: "Repeat", schedOnceMode: "Once",
    schedWhen: "Date and time", schedTimezone: "Timezone", schedEnabled: "Enabled", schedWhenIn: "In {0}", schedWhenRequired: "Pick a date and time",
    schedTzBad: "Unknown timezone: {0}",
    cronEveryMinute: "Every minute", cronEveryMinutes: "Every {0} minutes", cronEveryHours: "Every {0} hours", cronDaily: "Daily {0}",
    cronWeekdays: "Weekdays {0}", cronDays: "{0} {1}", cronMonthly: "Day {0} of each month {1}", dayNames: "Sun,Mon,Tue,Wed,Thu,Fri,Sat", dayJoin: ", ",
    scheduleFieldsRequired: "Cron, message, and target required", teamFieldsRequired: "Name and at least one member required",
    deleteSchedule: "Delete this schedule?", deleteTeam: "Delete team “{0}”?", scheduleCreated: "Schedule created", scheduleDeleted: "Schedule deleted",
    teamCreated: "Team created", teamDeleted: "Team deleted", teamUpdated: "Team updated", edit: "Edit", editTeam: "Edit team",
    teamNoRename: "Renaming isn't supported — create a new team and delete this one.",
    backend: "Backend",
    newInstance: "New instance", directory: "Directory", directoryHint: "Optional — a workspace is created if empty", topic: "Name", topicHint: "From the directory name",
    topicRequired: "Name is required when Directory is empty", description: "Description", descriptionHint: "What this instance does", model: "Model", modelHint: "e.g. sonnet, opus, gpt-5",
    branch: "Branch (git worktree)", branchHint: "e.g. feature-x", tags: "Tags", tagsHint: "comma-separated, e.g. dev, review", systemPrompt: "Agent instructions", systemPromptHint: "Custom instructions for this instance (formerly “System prompt”)",
    fleetDefault: "Use the fleet default", notInstalled: "(not installed)", notSignedIn: "(not signed in — use /login)", tooOld: "(needs {0} or newer)", unchecked: "(not checked yet)", deprecated: "(deprecated)", instanceCreated: "Instance created",
  },
  "zh-TW": {
    hostMemory_elevated: "主機記憶體壓力偏高：新的 agent 一次啟動一個，至少間隔 5 秒",
    hostMemory_critical: "主機記憶體壓力嚴重：新的 agent 會等記憶體恢復再啟動",
    hostMemory_top: "最大：{0}", hostMemory_ownerFleet: "fleet 本身", hostMemory_ownerTmux: "tmux", hostMemory_ownerOther: "不屬於任何 Agent",
    title: "Fleet", tasks: "任務", schedules: "排程", teams: "團隊", org: "組織圖", cache: "快取", usage: "用量", "host-health": "主機狀態",
    docs: "文件", docsNewTab: "文件（在新分頁開啟）",
    newSchedule: "新增排程", newTeam: "新增團隊",
    noSchedules: "還沒有排程", noSchedulesHint: "用 cron 自動執行例行工作。",
    noTeams: "還沒有團隊", noTeamsHint: "把 Agent 分組一起工作。", countSchedules: "{0} 個排程", countTeams: "{0} 個團隊", countSchedule: "1 個排程", countTeam: "1 個團隊",
    delete: "刪除", on: "開", off: "關", cancel: "取消", create: "建立", creating: "建立中…", save: "儲存變更",
    taskDesc: "說明", cron: "Cron 表示式", message: "訊息", target: "目標 Agent", label: "標籤", teamName: "Team 名稱", members: "成員",
    schedOnce: "一次 · {0}", schedNext: "下次 {0}", schedRetrying: "重試中", schedDisabled: "已停用", schedSilent: "靜默", schedTz: "時區：{0}",
    editSchedule: "編輯排程", edit: "編輯", scheduleSaved: "已儲存排程", schedRepeat: "重複", schedOnceMode: "一次",
    schedWhen: "日期與時間", schedTimezone: "時區", schedEnabled: "啟用", schedWhenIn: "以 {0} 時間", schedWhenRequired: "請選擇日期與時間",
    schedTzBad: "不認得的時區：{0}",
    cronEveryMinute: "每分鐘", cronEveryMinutes: "每 {0} 分鐘", cronEveryHours: "每 {0} 小時", cronDaily: "每天 {0}",
    cronWeekdays: "每週一到五 {0}", cronDays: "每週{0} {1}", cronMonthly: "每月 {0} 日 {1}", dayNames: "日,一,二,三,四,五,六", dayJoin: "、",
    scheduleFieldsRequired: "必須填寫 Cron、訊息與目標 Agent", teamFieldsRequired: "必須填寫名稱並選擇至少一名成員",
    deleteSchedule: "確定刪除此排程嗎？", deleteTeam: "確定刪除團隊「{0}」嗎？", scheduleCreated: "排程已建立", scheduleDeleted: "排程已刪除",
    teamCreated: "Team 已建立", teamDeleted: "Team 已刪除", teamUpdated: "Team 已更新", edit: "編輯", editTeam: "編輯團隊",
    teamNoRename: "不支援重新命名：請建立新的團隊，再刪除這個。",
    backend: "Backend",
    newInstance: "新增 Agent", directory: "目錄", directoryHint: "可留空——留空會自動建立工作區", topic: "名稱", topicHint: "預設取自目錄名稱",
    topicRequired: "目錄留空時必須填寫名稱", description: "說明", descriptionHint: "這個 Agent 做什麼", model: "模型", modelHint: "例如 sonnet、opus、gpt-5",
    branch: "分支（git worktree）", branchHint: "例如 feature-x", tags: "標籤", tagsHint: "以逗號分隔，例如 dev, review", systemPrompt: "Agent 指示", systemPromptHint: "這個 Agent 的自訂指示（以前叫「System prompt」）",
    fleetDefault: "使用 fleet 預設", notInstalled: "（未安裝）", notSignedIn: "（未登入，請用 /login）", tooOld: "（需要 {0} 以上版本）", unchecked: "（尚未檢查）", deprecated: "（已淘汰）", instanceCreated: "Agent 已建立",
  },
});

// The project's docs site (website/, GitHub Pages), in the dashboard's language — its own pages, not the app's.
const DOCS_SITE = "https://songsid.github.io/AgEnD";
export function docsUrl(language = lang()) {
  return `${DOCS_SITE}${language === "zh-TW" ? "/zh-tw" : ""}/docs/web-guide/`;
}
// M-3722: one icon each (a phone's tabs are icons only): Cache, Usage and Host health no longer share "chart" (fleet-tab-icons.js).
const ICONS = { tasks: "tasks", schedules: "clock", teams: "team", org: "org", cache: "database", usage: "gauge", authorizations: "key", "host-health": "pulse" };
const BACKENDS = ["claude-code", "codex", "opencode", "opencode2", "kiro-cli", "antigravity", "grok", "muse"];

async function api(method, path, body, lease) {
  const o = { method, headers: { "Content-Type": "application/json" } };
  if (body) o.body = JSON.stringify(body);
  const r = await (lease ? lease.fetch(path, o) : fetch(path, o));
  return r.json();
}

/**
 * Load `path` under the lease: `null` while the first load runs, `{ error }` on failure (no answer, or an HTTP error). A refresh (a new `version`,
 * after Claim or Create) keeps showing what is there until the new list arrives — nothing below it is torn down, so
 * an open dialog and its draft survive (#1425 review). Only the latest request's answer is kept.
 */
function useLoad(lease, path, version) {
  const [state, setState] = useState(null);
  const seq = useRef(0);
  const shownFor = useRef(null);
  useEffect(() => {
    const mine = ++seq.current;
    if (shownFor.current !== lease) { shownFor.current = lease; setState(null); }
    (async () => {
      try {
        // A read the server refused (a 4xx/5xx with an { error } body) is a failure, not an empty list (alpha.2 sweep).
        const r = await lease.fetch(path, { method: "GET", headers: { "Content-Type": "application/json" } });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const d = await r.json();
        if (lease.current() && mine === seq.current) setState({ data: d });
      } catch { if (lease.current() && mine === seq.current) setState({ error: true }); }
    })();
  }, [lease, path, version]);
  return state;
}

/**
 * M-2542: whether the tab row goes in the header. Not on a phone (app.css's breakpoint — the query app-shell's narrow()
 * asks). On a desktop only when the header's row holds everything at its natural width: the title, tabs and the header's tools. Otherwise the tabs are the row under the header, as before —
 * never clipped, never squeezed. The natural widths are the same in either place, so the answer does not flip-flop.
 */
const NARROW = "(max-width: 899px), (pointer: coarse) and (max-height: 500px) and (max-width: 1023px)";
export function tabsFit(m) { return m.title + m.tabs + m.tools + m.gaps <= m.room + 0.5; }
export function measureTabsFit(root) {
  const head = root?.querySelector(".panel-head");
  const title = head?.querySelector(".panel-title");
  const nav = root?.querySelector("nav[data-trust='panel-navigation']");
  if (!head || !title || !nav || typeof getComputedStyle !== "function") return true;
  const w = (el) => el.getBoundingClientRect().width || 0;
  const natural = (el) => Math.max(w(el), el.scrollWidth || 0);   // an ellipsised title still counts its whole text
  const px = (v) => parseFloat(v) || 0;
  const sum = (els, f) => els.reduce((n, el) => n + f(el), 0);
  const hs = getComputedStyle(head);
  const parts = [...title.children], items = [...nav.children];
  const others = [...head.children].filter(el => el !== title && el !== nav && w(el) > 0);   // tools, sidebar buttons
  return tabsFit({
    room: w(head) - px(hs.paddingLeft) - px(hs.paddingRight),
    // Older panels can still present a capped memory chip in the title.
    title: sum(parts, el => el.querySelector?.(".host-mem") ? w(el) : natural(el)) + px(getComputedStyle(title).columnGap) * Math.max(0, parts.length - 1),
    tabs: sum(items, w) + px(getComputedStyle(nav).columnGap) * Math.max(0, items.length - 1),
    tools: sum(others, w),
    gaps: px(hs.columnGap) * (others.length + 1),
  });
}
/** M-3166: whether this is a phone's width (under 900 px), kept current as the window is resized. */
function usePhoneWidth() {
  const read = () => typeof matchMedia === "function" && matchMedia("(max-width: 899px), (pointer: coarse) and (max-height: 500px) and (max-width: 1023px)").matches;
  const [on, setOn] = useState(read);
  useEffect(() => {
    if (typeof matchMedia !== "function") return undefined;
    const mq = matchMedia("(max-width: 899px), (pointer: coarse) and (max-height: 500px) and (max-width: 1023px)"), changed = () => setOn(mq.matches);
    changed(); mq.addEventListener?.("change", changed);
    return () => mq.removeEventListener?.("change", changed);
  }, []);
  return on;
}
function useTabsInHeader(rootRef) {
  const mq = () => (typeof matchMedia === "function" ? matchMedia(NARROW) : null);
  const [inHeader, setInHeader] = useState(() => !(mq()?.matches ?? false));
  const check = () => setInHeader(!(mq()?.matches ?? false) && measureTabsFit(rootRef.current));
  useLayoutEffect(() => {
    check();
    // A lazy panel can meet app.css cached before this fix. Re-link once, using the existing same-origin policy.
    const warning = rootRef.current?.querySelector(".host-mem");
    if (!warning || typeof getComputedStyle !== "function" || !document.head || document.getElementById("fleet-memory-css")) return;
    const rev = getComputedStyle(warning).getPropertyValue?.("--fleet-memory-header");
    if (rev === undefined || rev.trim() === "2") return;
    const link = document.createElement("link"); link.id = "fleet-memory-css"; link.rel = "stylesheet";
    link.href = "/assets/app.css?fleet-memory=2";
    link.addEventListener("load", () => { if (rootRef.current) check(); }, { once: true });
    document.head.appendChild(link);
  });
  useEffect(() => {
    const m = mq();
    m?.addEventListener?.("change", check);
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(check) : null;
    if (ro && rootRef.current) ro.observe(rootRef.current);
    document.fonts?.ready?.then(check, () => {});
    return () => { m?.removeEventListener?.("change", check); ro?.disconnect(); };
  }, []);
  return inHeader;
}

export function FleetPanel({ route, navKey }) {
  const lease = useLease(navKey);
  const tab = route.tab;
  useEffect(() => { setTitle(`${t("fleet.title")} · ${t(`fleet.${tab}`)}`); }, [tab, navKey]);
  useEffect(() => { rememberFleetTab(tab); }, [tab]);   // #2183: the sidebar's and the phone's Fleet reopen it
  const admin=useCanCreate();
  const visibleTabs=FLEET_TABS.filter(k=>k!=="host-health"||admin);
  const Body = { tasks: TaskBoardTab, schedules: Schedules, teams: Teams, org: Org, cache: Cache, usage: UsageTab, authorizations: ContactAuthorizations, "host-health":admin?LazyHostHealth:HostAdminRequired }[tab] || TaskBoardTab;
  // #1685: host memory pressure slowing or holding new agents — shown here, where macOS's routine "elevated" is not a chat notice.
  const { hostMemory, hostMemoryTop } = useStore(appStore);
  // #2015: and which processes hold the most, and whose — text only (never chat, #1712).
  const root = useRef(null);
  const wide = useTabsInHeader(root), phone = usePhoneWidth();
  // Keep the active tab visible after async administrator-only tabs arrive, on either tab row.
  useLayoutEffect(() => {
    const nav = root.current?.querySelector("nav[data-trust='panel-navigation']"), on = nav?.querySelector(".active");
    if (!nav || !on) return;
    const n = nav.getBoundingClientRect(), a = on.getBoundingClientRect();
    if (a.right > n.right) nav.scrollLeft += a.right - n.right;
    else if (a.left < n.left) nav.scrollLeft -= n.left - a.left;
  }, [phone, tab, admin, wide]);
  const tabs = (cls) => html`<nav data-trust="panel-navigation" class=${cls} aria-label=${t("fleet.title")}>${visibleTabs.map(k => html`<a key=${k} href=${fleetPath(k)} class=${`seg-item${k === tab ? " active" : ""}`}
    aria-current=${k === tab ? "page" : undefined}><${TabIcon} name=${ICONS[k]} size=${16} /><span>${t(`fleet.${k}`)}</span></a>`)}</nav>`;
  return html`<div ref=${root} data-effect-panel="fleet" class="panel p-fleet">
    ${/* M-2542: the tabs share the title row (PanelHeader's nav slot, as the instance tabs do) when everything fits
         there (useTabsInHeader), saving a line; otherwise — a phone, a narrow window — they
         stay the row under the header they always were (.seg, the same markup as before). Not ".seg" in the header,
         and chosen here rather than by CSS: a previous release's app.css, cached in an open tab, has no rule for the
         header slot — this way either stylesheet lays both out (smoke-2542 SKEW). */ ""}
    ${/* M-3166 (Argon 5, the user's OK of round 2): a phone's Fleet is two rows — its tabs in the header's row (☰, then the
         tabs; the title, search, docs and text size give way: app.css), then the page's own tools.
         M-3722: eight tabs no longer fit beside ☰ at 390 px (Authorizations, Host health). On a phone the header is ☰ and
         this page's name, then every tab as an icon, each a whole touch target (app.css): nothing scrolls off. */ ""}
    <${PanelHeader} title=${phone && !wide ? t(`fleet.${tab}`) : t("fleet.title")} nav=${wide ? tabs("fleet-tabs") : phone ? tabs("seg fleet-phone-tabs") : null}><${DocsLink} /><${HeaderTools} navKey=${navKey} /></${PanelHeader}>
    <${MemoryNotice} level=${hostMemory} processes=${hostMemoryTop} />
    ${wide || phone ? null : tabs("seg fleet-tabs-row")}
    <div data-trust="panel-content" class="panel-body"><div class=${`col${tab === "tasks" || tab === "org" || tab === "cache" || tab === "usage" || tab === "authorizations" || tab === "host-health" ? " col-wide" : ""}`}><${Body} lease=${lease} /></div></div>
  </div>`;
}

// Code and data load only for the active administrator tab; a failed import can retry.
const loadHostHealth=retryable(attempt=>import(attempt?`./host-health.js?retry=${attempt}`:'./host-health.js'));
function LazyHostHealth({lease}) {
  const [component,setComponent]=useState(null),[error,setError]=useState(false),active=useRef(true),generation=useRef(0);
  const load=()=>{const mine=++generation.current;setError(false);loadHostHealth().then(m=>{if(active.current&&lease.current()&&mine===generation.current)setComponent(()=>m.HostHealth);},()=>{if(active.current&&lease.current()&&mine===generation.current)setError(true);});};
  useEffect(()=>{active.current=true;load();return()=>{active.current=false;generation.current++;};},[lease]);
  return component?html`<${component} lease=${lease}/>`:error?html`<${ErrorState} onRetry=${load}/>`:html`<${Skeleton} lines=${5}/>`;
}
function HostAdminRequired(){return html`<section class="card"><h2>${t('fleet.host-health')}</h2><p>${t('hostHealthAccess.admin')}</p></section>`;}
register('hostHealthAccess',{en:{admin:'Administrator sign-in is required to view host health.'},'zh-TW':{admin:'請以管理員身分登入，才能查看主機狀態。'}});

/** #1844: the project's docs, from the overview — a link out (a new tab, no opener), not a Fleet tab; in front of the shared controls. */
function DocsLink() {
  return html`<a class="btn btn-ghost btn-sm hd-docs" href=${docsUrl()} target="_blank" rel="noopener noreferrer" aria-label=${t("fleet.docsNewTab")} title=${t("fleet.docsNewTab")}>
    <${Icon} name="book" size=${16} /><span class="hide-narrow" aria-hidden="true">${t("fleet.docs")}</span><${Icon} name="external" size=${12} cls="hd-ext" /></a>`;
}

function ListHead({ count, label, action }) {
  return html`<div class="list-head"><span>${count}</span>${action ? html`<button type="button" class="btn btn-primary" onClick=${action.onClick}><${Icon} name="plus" size=${16} />${label}</button>` : null}</div>`;
}
function Loaded({ state, children }) {
  if (!state) return html`<${Skeleton} lines=${4} />`;
  if (state.error) return html`<${ErrorState} onRetry=${renavigate} />`;
  return children(state.data);
}

/** #1724: what a row says about when it runs — words for a cron, "Once · <time>" for a one-shot; never empty or "null". */
export function scheduleWhen(x) {
  if (x && x.cron) return cronDesc(x.cron);
  if (x && x.at) return t("fleet.schedOnce", x.at_text || x.at);
  return "—";
}
/** #1724: its next run as the server worked it out (fleet zone), or "retrying"; nothing when there is none (disabled). */
export function scheduleNext(x) {
  if (!x || !x.enabled) return "";
  if (x.retrying) return t("fleet.schedRetrying");
  return x.next_run_text ? t("fleet.schedNext", x.next_run_text) : "";
}
const clip = (s, n = 60) => { const a = Array.from(String(s || "").replace(/\s+/g, " ").trim()); return a.length > n ? `${a.slice(0, n).join("")}…` : a.join(""); };

function Schedules({ lease }) {
  const [version, setVersion] = useState(0);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState(null);   // #1724: the schedule being edited
  const { instances } = useStore(appStore);
  const state = useLoad(lease, "/ui/schedules", version);
  const targetName = (name) => { const it = (instances || []).find((i) => i && i.name === name); return it ? labelOf(it) : name; };
  async function del(id) {
    if (!(await confirmDialog({ message: t("fleet.deleteSchedule"), confirmLabel: t("fleet.delete"), danger: true }))) return;
    if (!lease.current()) return;                   // answered after this tab went: the question no longer stands
    const r = await api("DELETE", `/ui/schedules/${encodeURIComponent(id)}`);
    if (r.error) toast(r.error, false); else { toast(t("fleet.scheduleDeleted")); setVersion(v => v + 1); }
  }
  return html`<${Loaded} state=${state}>${(d) => {
    const list = d.schedules || [];
    // #1724: the public link lists schedules and changes none (the server refuses it too).
    const writable = true;   // M-3278: the public link's admin too (the host refuses a read-only session)
    return html`<${ListHead} count=${list.length === 1 ? t("fleet.countSchedule") : t("fleet.countSchedules", list.length)} label=${t("fleet.newSchedule")} action=${writable ? { onClick: () => setCreating(true) } : null} />
      ${list.length ? html`<ul class="rows">${list.map(x => {
        const next = scheduleNext(x);
        const tip = [x.cron || x.at, t("fleet.schedTz", x.timezone), x.silent ? t("fleet.schedSilent") : ""].filter(Boolean).join(" · ");
        return html`<li key=${x.id} class=${`row-item sched${x.enabled ? "" : " is-off"}`} title=${tip}>
        <span class=${`pill ${x.enabled ? "open" : "off"}`}>${x.enabled ? t("fleet.on") : t("fleet.schedDisabled")}</span>
        <span class="grow sched-text"><span class="sched-title">${x.label || clip(x.message)}</span>
          <span class="sched-sub muted"><span class="sched-when">${scheduleWhen(x)}</span>${next ? html`${" · "}<span class="sched-next">${next}</span>` : null}${" · "}<a class="link" href=${chatPath(x.target)} title=${x.target}>${targetName(x.target)}</a></span></span>
        ${writable ? html`<span class="sched-actions"><button type="button" class="btn btn-ghost btn-sm sched-edit" onClick=${() => setEditing({ ...x, default_timezone: d.default_timezone })}>${t("fleet.edit")}</button><button type="button" class="btn btn-ghost btn-sm danger" onClick=${() => del(x.id)}>${t("fleet.delete")}</button></span>` : null}</li>`;
      })}</ul>`
        : html`<${Empty} icon="clock" title=${t("fleet.noSchedules")} hint=${t("fleet.noSchedulesHint")} />`}
      ${creating ? html`<${ScheduleForm} defaultTz=${d.default_timezone} onClose=${() => setCreating(false)} onDone=${() => setVersion(v => v + 1)} />` : null}
      ${editing ? html`<${ScheduleForm} schedule=${editing} defaultTz=${d.default_timezone} onClose=${() => setEditing(null)} onDone=${() => setVersion(v => v + 1)} />` : null}`;
  }}</${Loaded}>`;
}

/** #1689: the public link changes no team (the server refuses it): it lists them only. */

function Teams({ lease }) {
  const [version, setVersion] = useState(0);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState(null);   // #1689: { name, members, description } of the team being edited
  const state = useLoad(lease, "/ui/teams", version);
  async function del(name) {
    if (!(await confirmDialog({ message: t("fleet.deleteTeam", name), confirmLabel: t("fleet.delete"), danger: true }))) return;
    if (!lease.current()) return;
    const r = await api("DELETE", `/ui/teams/${encodeURIComponent(name)}`);
    if (r.error) toast(r.error, false); else { toast(t("fleet.teamDeleted")); setVersion(v => v + 1); }
  }
  return html`<${Loaded} state=${state}>${(d) => {
    const entries = Object.entries(d.teams || {});
    const writable = true;   // M-3278: the public link's admin too (the host refuses a read-only session)
    return html`<${ListHead} count=${entries.length === 1 ? t("fleet.countTeam") : t("fleet.countTeams", entries.length)} label=${t("fleet.newTeam")} action=${writable ? { onClick: () => setCreating(true) } : null} />
      ${entries.length ? html`<ul class="rows">${entries.map(([name, team]) => html`<li key=${name} class="row-item">
        <span class="grow strong">${name}</span><span class="muted">${(team.members || []).join(", ")}</span>
        ${writable ? html`<button type="button" class="btn btn-ghost btn-sm team-edit" onClick=${() => setEditing({ name, members: [...(team.members || [])], description: team.description || "" })}>${t("fleet.edit")}</button>
        <button type="button" class="btn btn-ghost btn-sm danger" onClick=${() => del(name)}>${t("fleet.delete")}</button>` : null}</li>`)}</ul>`
        : html`<${Empty} icon="team" title=${t("fleet.noTeams")} hint=${t("fleet.noTeamsHint")} />`}
`;
  }}</${Loaded}>
  ${creating ? html`<${CreateTeam} onClose=${() => setCreating(false)} onDone=${() => setVersion(v => v + 1)} />` : null}
  ${editing ? html`<${CreateTeam} team=${editing} onClose=${() => setEditing(null)} onDone=${() => setVersion(v => v + 1)} />` : null}`;
}

/** #1389: the org chart — its structure read once per opening, its live state from the app store. #1918: a canvas, or the list (fleet-canvas.js). */
function Org({ lease }) {
  const state = useLoad(lease, "/ui/org", 0);
  const app = useStore(appStore);
  return html`<${Loaded} state=${state}>${(org) => html`<${OrgCanvas} org=${org} app=${app} lease=${lease} />`}</${Loaded}>`;
}

/** #1468: the prompt-cache analysis — one read per opening and per window chosen; Refresh reads again (fleet-cache.js). */
function Cache({ lease }) {
  const [win, setWin] = useState("7d");
  const [version, setVersion] = useState(0);
  const state = useLoad(lease, `/ui/cache?window=${win}`, version);
  return html`<${Loaded} state=${state}>${(report) => (report && Array.isArray(report.instances)
    ? html`<${CacheReport} report=${report} win=${win} setWin=${setWin} refresh=${() => setVersion((v) => v + 1)} />`
    : html`<${ErrorState} onRetry=${renavigate} />`)}</${Loaded}>`;
}

// ── Create dialogs ──

/**
 * One form dialog: fields, Cancel / Create, the request, a toast. Its own lease ends when the dialog goes: a request
 * that finishes after that still reports its toast (it may have created something), but never closes or refreshes
 * whatever is on screen now (#1425 review). `ready` false keeps Create off until the form has what it needs.
 */
export function FormDialog({ title, onClose, submit, children, ready = true, renderActions, onCreated, onSubmit, wide = false }) {
  const lease = useLease("form-dialog");
  const [busy, setBusy] = useState(false);
  async function go() {
    if (busy || !ready) return;
    const body = submit.collect();
    if (!body) return;
    setBusy(true);
    let r, handedOver = false;
    // A write that needs a fleet admin's confirmation (#1423; e.g. a new instance with control-bearing settings):
    // the dialog goes at once and the shell follows the request. From then on the dialog is done: the decision is
    // said in a toast, and nothing here closes, refreshes or acts again.
    try {
      const res = await confirmedWrite(submit.path, { method: submit.method || "POST", body, label: title,
        onPending: (_id, view) => { handedOver = true; toast(t(selfConfirmed(view) ? "app.pendingSelfSent" : "app.pendingSent")); if (lease.current()) { setBusy(false); onClose(); } } });
      r = res.ok ? res.body || {} : { error: (res.body && res.body.error) || `HTTP ${res.status}` };
    } catch (err) { r = { error: err.message }; }
    if (r.error) { toast(r.error, false); if (!handedOver && lease.current()) setBusy(false); return; }
    toast(submit.done);
    if (handedOver || !lease.current()) return;
    setBusy(false);
    if (onCreated) { onCreated(r); return; }
    onClose();
    if (submit.after) submit.after();
    if (submit.afterResult) submit.afterResult(r);
  }
  return html`<${Dialog} title=${title} onClose=${onClose} busy=${busy} wide=${wide}
    actions=${renderActions ? renderActions({ busy, go }) : html`<button type="button" class="btn" onClick=${onClose} disabled=${busy}>${t("fleet.cancel")}</button>
      <button type="button" class="btn btn-primary" onClick=${go} disabled=${busy || !ready}>${busy ? t("fleet.creating") : submit.label || t("fleet.create")}</button>`}>
    <form class="form" onSubmit=${(e) => { e.preventDefault(); if (onSubmit) onSubmit({ busy, go }); else go(); }}><fieldset class="form" disabled=${busy}>${children}</fieldset></form></${Dialog}>`;
}
const field = (label, input) => html`<label class="field"><span>${label}</span>${input}</label>`;

/**
 * #1724: a wall-clock date and time ("YYYY-MM-DDTHH:MM", a datetime-local value) read in `tz`, as the ISO time with
 * offset the scheduler takes (`at`); null when either cannot be read. DST-safe: the offset is sampled at that instant.
 */
export function wallToIso(wall, tz) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(wall || ""));
  if (!m) return null;
  const asUtc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  let offsetAt;
  try {
    const fmt = new Intl.DateTimeFormat("sv-SE", { timeZone: tz, hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    offsetAt = (ms) => Date.parse(fmt.format(new Date(ms)).replace(" ", "T") + "Z") - ms;
  } catch { return null; }
  let off = offsetAt(asUtc);
  off = offsetAt(asUtc - off);
  if (!Number.isFinite(off)) return null;
  const mins = Math.round(off / 60000), a = Math.abs(mins);
  return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00${mins < 0 ? "-" : "+"}${String(Math.floor(a / 60)).padStart(2, "0")}:${String(a % 60).padStart(2, "0")}`;
}
/** #1724: an ISO time as the wall clock in `tz` ("YYYY-MM-DDTHH:MM"), to fill the form; "" when it cannot be read. */
export function isoToWall(iso, tz) {
  const ms = Date.parse(String(iso || ""));
  if (!Number.isFinite(ms)) return "";
  try {
    return new Intl.DateTimeFormat("sv-SE", { timeZone: tz, hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(ms)).replace(" ", "T");
  } catch { return ""; }
}

/**
 * New schedule, or (#1724) `schedule` given: edit it — the same form, filled in from it: Repeat (cron) or Once (a date
 * and time in its timezone), message, target, label, timezone, enabled. An edit is PATCH /ui/schedules/<id>, which the
 * host validates and applies as the update_schedule tool does (cron and at clear each other there).
 */
function ScheduleForm({ schedule = null, defaultTz, onClose, onDone }) {
  const { instances } = useStore(appStore);
  const tz0 = (schedule && schedule.timezone) || defaultTz || "";
  const [f, setF] = useState(() => ({
    mode: schedule && schedule.at ? "once" : "repeat",
    cron: (schedule && schedule.cron) || "",
    at: schedule && schedule.at ? isoToWall(schedule.at, tz0) : "",
    msg: (schedule && schedule.message) || "",
    target: schedule ? schedule.target : instances[0] ? instances[0].name : "",
    label: (schedule && schedule.label) || "",
    tz: tz0,
    enabled: schedule ? !!schedule.enabled : true,
  }));
  const set = (k) => (e) => { const v = e.target.type === "checkbox" ? e.target.checked : e.target.value; setF((cur) => ({ ...cur, [k]: v })); };
  const submit = {
    path: schedule ? `/ui/schedules/${encodeURIComponent(schedule.id)}` : "/ui/schedules",
    method: schedule ? "PATCH" : "POST",
    label: schedule ? t("fleet.save") : undefined,
    done: schedule ? t("fleet.scheduleSaved") : t("fleet.scheduleCreated"),
    after: onDone,
    collect: () => {
      if (!f.msg.trim() || !f.target || (f.mode === "repeat" && !f.cron.trim())) { toast(t("fleet.scheduleFieldsRequired"), false); return null; }
      const tz = f.tz.trim();
      const body = { message: f.msg.trim(), target: f.target };
      if (f.mode === "repeat") body.cron = f.cron.trim();
      else {
        if (!f.at) { toast(t("fleet.schedWhenRequired"), false); return null; }
        const at = wallToIso(f.at, tz || defaultTz);
        if (!at) { toast(t("fleet.schedTzBad", tz || defaultTz || ""), false); return null; }
        body.at = at;
      }
      if (schedule) { body.label = f.label.trim(); body.enabled = !!f.enabled; if (tz) body.timezone = tz; }
      else { if (f.label.trim()) body.label = f.label.trim(); if (tz) body.timezone = tz; }
      return body;
    },
  };
  const modeBtn = (mode, label) => html`<button type="button" class=${`btn btn-sm${f.mode === mode ? " on" : ""}`} aria-pressed=${f.mode === mode ? "true" : "false"}
    onClick=${() => setF((cur) => ({ ...cur, mode }))}>${label}</button>`;
  return html`<${FormDialog} title=${schedule ? t("fleet.editSchedule") : t("fleet.newSchedule")} onClose=${onClose} submit=${submit}>
    <div class="seg-inline sched-mode" role="group" aria-label=${t("fleet.schedWhen")}>${modeBtn("repeat", t("fleet.schedRepeat"))}${modeBtn("once", t("fleet.schedOnceMode"))}</div>
    ${f.mode === "repeat"
      ? html`${field(`${t("fleet.cron")} *`, html`<input value=${f.cron} onInput=${set("cron")} placeholder="0 9 * * 1-5" class="mono" />`)}
        ${f.cron.trim() ? html`<p class="note sched-preview">${cronDesc(f.cron)}</p>` : null}`
      : html`${field(`${t("fleet.schedWhen")} *`, html`<input type="datetime-local" value=${f.at} onInput=${set("at")} />`)}
        <p class="note">${t("fleet.schedWhenIn", f.tz.trim() || defaultTz || "")}</p>`}
    ${field(`${t("fleet.message")} *`, html`<input value=${f.msg} onInput=${set("msg")} />`)}
    ${field(`${t("fleet.target")} *`, html`<select value=${f.target} onChange=${set("target")}>${instances.map(i => html`<option key=${i.name} value=${i.name}>${labelOf(i)}</option>`)}</select>`)}
    ${field(t("fleet.label"), html`<input value=${f.label} onInput=${set("label")} />`)}
    ${field(t("fleet.schedTimezone"), html`<input value=${f.tz} onInput=${set("tz")} placeholder=${defaultTz || "Asia/Taipei"} />`)}
    ${schedule ? html`<label class="check"><input type="checkbox" checked=${f.enabled} onChange=${set("enabled")} /><span>${t("fleet.schedEnabled")}</span></label>` : null}
  </${FormDialog}>`;
}

/**
 * New team, or (#1689) `team` given: edit that one — the same form, filled in from it: its members ticked (one no longer
 * in the fleet listed too, so it can be taken out), its description; the name is not editable (a team is not renamed).
 * Saved with PATCH /ui/teams/<name> (the update_team path on the host).
 */
function CreateTeam({ onClose, onDone, team = null }) {
  const { instances } = useStore(appStore);
  const [f, setF] = useState(team ? { name: team.name, desc: team.description || "", members: [...team.members] } : { name: "", desc: "", members: [] });
  // From the state as it is, not this render's copy: two ticks before the next render must both count.
  const toggle = (n) => setF((cur) => ({ ...cur, members: cur.members.includes(n) ? cur.members.filter(x => x !== n) : [...cur.members, n] }));
  const names = [...new Set([...instances.map(i => i.name), ...(team ? team.members : [])])];
  const submit = team
    ? { path: `/ui/teams/${encodeURIComponent(team.name)}`, method: "PATCH", label: t("fleet.save"), done: t("fleet.teamUpdated"), after: onDone, collect: () => {
      if (!f.members.length) { toast(t("fleet.teamFieldsRequired"), false); return null; }
      return { members: f.members, description: f.desc.trim() };
    } }
    : { path: "/ui/teams", done: t("fleet.teamCreated"), after: onDone, collect: () => {
      if (!f.name.trim() || !f.members.length) { toast(t("fleet.teamFieldsRequired"), false); return null; }
      const body = { name: f.name.trim(), members: f.members };
      if (f.desc.trim()) body.description = f.desc.trim();
      return body;
    } };
  return html`<${FormDialog} title=${team ? t("fleet.editTeam") : t("fleet.newTeam")} onClose=${onClose} submit=${submit}>
    ${field(`${t("fleet.teamName")} *`, html`<input value=${f.name} readOnly=${!!team} aria-readonly=${team ? "true" : undefined} onInput=${(e) => { const v = e.target.value; setF((cur) => ({ ...cur, name: v })); }} />`)}
    ${team ? html`<p class="note">${t("fleet.teamNoRename")}</p>` : null}
    ${field(t("fleet.taskDesc"), html`<input value=${f.desc} onInput=${(e) => { const v = e.target.value; setF((cur) => ({ ...cur, desc: v })); }} />`)}
    <fieldset class="field"><legend>${t("fleet.members")} *</legend><div class="checks">${names.map(n => html`<label key=${n} class="check">
      <input type="checkbox" checked=${f.members.includes(n)} onChange=${() => toggle(n)} />${n}</label>`)}</div></fieldset>
  </${FormDialog}>`;
}

/** "New instance": the sidebar's + opens it from anywhere (#1408 step 3 merges it with Settings' create flow). */
export function CreateInstanceDialog({ onClose }) {
  const lease = useLease("create-instance");
  const [backends, setBackends] = useState(null);
  const { windowsCli } = useStore(appStore);
  const [runtime,setRuntime] = useState("");
  const [machineId,setMachineId] = useState("");
  const [nativeAdapter,setNativeAdapter]=useState("exec");
  // A Claude account on the chosen computer, by name ("" = that computer's own sign-in); never a folder.
  const [credentialProfile,setCredentialProfile]=useState("");
  const machineCatalog = useRuntimeCatalog();
  // A computer paired a moment ago must show up: ask for a fresh list whenever the dialog opens (the hook then keeps polling).
  useEffect(() => { void machineCatalog.refresh(); },[]);
  const machines = machineCatalog.data?.machines || [];
  const machine = machines.find(item => item.id === machineId);
  const [step,setStep] = useState(1), [created,setCreated] = useState(null);
  const drafts = useRef({}), draftGoals = useRef({}), heading = useRef(null);
  const discovery = useWindowsCliCatalog(windowsCli === true);
  const native = machineId ? machine?.inventory : discovery.data;
  const [assistBusy,setAssistBusy] = useState(false);
  const windows = runtime === "windows";
  // The backend "fleet default" means (#2098 review P3-3): its models are the ones the model list offers then.
  const [defaultBackend, setDefaultBackend] = useState("claude-code");
  const [f, setF] = useState({ dir: "", topic: "", desc: "", backend: "", model: "", branch: "", tags: "", prompt: "" });
  useEffect(() => {
    heading.current?.focus({ preventScroll:true });
    heading.current?.closest(".dlg-body")?.scrollTo?.({ top:0 });
  },[step]);
  useEffect(() => {
    (async () => {
      try {
        const bd = await api("GET", "/ui/backends", null, lease);
        if (!lease.current()) return;
        const list = bd.backends || [];
        const first = list.find(b => b.installed && !b.deprecated) || list.find(b => b.installed);
        if (typeof bd.defaultBackend === "string" && bd.defaultBackend) setDefaultBackend(bd.defaultBackend);
        setBackends(list);
        setF(x => ({ ...x, backend: x.backend || (first ? first.name : "") }));
      } catch {
        // The list could not be read: offer the known backends, and keep the explicit choice "fleet default" selected.
        if (lease.current()) { setBackends(BACKENDS.map(name => ({ name, installed: true, fallback: true }))); setF(x => ({ ...x, backend: "" })); }
      }
    })();
  }, [lease]);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const targetKey = `${runtime}:${machineId || "local"}`;
  const chooseRuntime = (value, nextMachineId = "") => {
    if (value === runtime && nextMachineId === machineId) return;
    if (runtime) drafts.current[targetKey] = { form:{...f}, sandbox,nativeAdapter };
    const saved = drafts.current[`${value}:${nextMachineId || "local"}`];
    const nextInventory = nextMachineId ? machines.find(item => item.id === nextMachineId)?.inventory : discovery.data;
    const { sandbox: savedFileAccess } = saved || {};
    setRuntime(value);
    setMachineId(nextMachineId);setCredentialProfile("");
    setF(saved?.form || {dir:"",topic:"",desc:"",prompt:"",tags:"",branch:"",model:"",backend:value === "windows" ? nextInventory?.clis?.find(b => b.path && b.runnable)?.id || "codex" : backends?.find(b => b.installed && !b.deprecated && !b.fallback)?.name || ""});
    setSandbox(savedFileAccess || "read-only");setNativeAdapter(saved?.nativeAdapter||"exec");
  };
  const [sandbox,setSandbox] = useState("read-only");
  const nativeCli = native?.clis?.find(cli => cli.id === f.backend);
  // This host (WSL / Linux): the account the new agent starts under, for a CLI with named accounts — the same field as the Agent dialog's.
  const hostBackend = f.backend || defaultBackend;
  const hostAccount = !!runtime && !windows && !!capsOf(hostBackend)?.namedAccounts;
  const nativeChoices = (native?.clis || []).filter(cli => cli.path && cli.supports?.execution !== false && cli.supports?.resume !== false).map(cli => ({value:cli.id,label:productLabel(cli.id),disabled:!cli.runnable,description:cli.authenticated === false ? t("fleet.notSignedIn") : cli.version || "Windows"}));
  useEffect(() => {
    if(nativeAdapter==="pane"&&!['codex','claude-code'].includes(f.backend))setNativeAdapter("exec");
    if (windows && native && !nativeChoices.some(choice => choice.value === f.backend)) {
      const first = nativeChoices.find(choice => !choice.disabled) || nativeChoices[0];
      if (first) setF(current => ({...current,backend:first.value,model:""}));
    }
  },[native,runtime,machineId,f.backend,nativeAdapter]);
  const submit = { path: "/ui/instances", done: windows ? tr("created") : t("fleet.instanceCreated"),
    collect: () => {
    if (windows) {
      const name = f.topic.trim() || f.dir.trim().replace(/[\\/]+$/, "").split(/[\\/]/).pop();
      if (!name) { toast(tr("required"),false); return null; }
      return {runtime:"windows",...(nativeAdapter==="pane"?{native_adapter:"pane"}:{}),...(machineId ? {machineId} : {}),...(machineId && accountCli(f.backend) && credentialProfile ? {credentialProfile} : {}),topic_name:name,backend:f.backend,...(f.model.trim() ? {model:f.model.trim()} : {}),...(f.dir.trim() ? {directory:f.dir.trim()} : {}),description:f.desc.trim(),systemPrompt:f.prompt.trim(),sandbox};
    }
    if (!f.dir.trim() && !f.topic.trim()) { toast(t("fleet.topicRequired"), false); return null; }
    const body = {};
    if (f.dir.trim()) body.directory = f.dir.trim();
    if (f.topic.trim()) body.topic_name = f.topic.trim();
    if (f.desc.trim()) body.description = f.desc.trim();
    if (f.backend) body.backend = f.backend;
    if (f.model.trim()) body.model = f.model.trim();
    if (f.branch.trim()) body.branch = f.branch.trim();
    const tags = f.tags.split(",").map(x => x.trim()).filter(Boolean); if (tags.length) body.tags = tags;
    if (f.prompt.trim()) body.systemPrompt = f.prompt.trim();
    if (hostAccount && credentialProfile) body.credentialProfile = credentialProfile;
    return body;
  } };
  const canNext = !!runtime && (!machineId || machine?.status === "online") && (windows ? nativeCli?.runnable === true : backends !== null);
  const permissionReady = !windows || sandbox !== "read-only" || nativeCli?.readOnlySupport !== false;
  const canCreate = step === 2 && canNext && permissionReady && !assistBusy && (!windows || !!(f.topic.trim() || f.dir.trim()));
  const advance = () => { if (canNext && !assistBusy) setStep(2); };
  const destination = created?.name ? chatPath(created.name) : created?.agent?.id ? `/ui/windows-agents/${created.agent.id}` : null;
  const createdName = created?.agent?.name || created?.name || f.topic || f.dir.replace(/[\\/]+$/, "").split(/[\\/]/).pop();
  const runtimeLabel = machineId ? `${machine?.name || machineId} · ${machine?.platform || tr(runtime)}` : runtime ? tr(runtime) : "";
  const cliLabel = productLabel(f.backend) || `${t("fleet.fleetDefault")} (${productLabel(defaultBackend)})`;
  const backendField = windows ? html`<div class="field"><div class="cli-discovery-heading"><span>${tr("backend")}</span>${native && !machineId ? html`<button type="button" class="btn btn-ghost btn-sm" disabled=${discovery.loading} onClick=${discovery.refresh}><${Icon} name="restart" size=${14} />${detectionText("refresh")}</button>` : null}</div>
    <div aria-busy=${!machineId && discovery.loading ? "true" : "false"}>${native ? html`<${CliPicker} label=${tr("backend")} value=${f.backend} choices=${nativeChoices} onChange=${value => { setCredentialProfile(""); setF(x => ({...x,backend:value,model:""})); }} disabled=${!nativeChoices.length || !!machineId && machine?.status !== "online"} />` : null}</div>
    ${machineId ? html`<p class="note">${tr(!nativeChoices.length ? "noRemoteCli" : "remotePolicy")}</p>${machine?.inventoryUpdatedAt ? html`<p class="note">${t("runtime.inventoryAt",dateTimeText(machine.inventoryUpdatedAt))}</p>` : null}` : html`<${WindowsCliDiscoveryStatus} state=${discovery} />`}
    ${!machineId && native && !discovery.loading && !discovery.error ? html`<p class="note">${!nativeChoices.length ? tr("noCli") : tr("nativeHint")}</p>` : null}
    ${machineId ? html`<${ClaudeAccountSelect} id="native-create-claude-account" machine=${machine} backend=${f.backend} value=${credentialProfile} onChange=${setCredentialProfile} disabled=${machine?.status !== "online"} />` : null}</div>`
    : html`${field(tr("backend"),backends ? html`<${CliPicker} label=${tr("backend")} value=${f.backend} choices=${[{value:"",label:t("fleet.fleetDefault")},...backends.filter(b => backendState(b) !== "not_installed" && !b.deprecated).map(b => ({value:b.name,label:productLabel(b.name),disabled:backendBlocked(b),description:backendNote(b)}))]} onChange=${value => { setCredentialProfile(""); setF(x => ({...x,backend:value,model:""})); }} />` : html`<div role="status" aria-busy="true"><${Skeleton} lines=${1} /><span class="note">${tr("loadingClis")}</span></div>`)}${hostAccount ? html`<${AccountSelect} id="create-host-account" backend=${hostBackend} value=${credentialProfile} onChange=${setCredentialProfile} creating=${true} />` : null}`;
  const actions = ({busy,go}) => step === 3 ? html`<button type="button" class="btn" onClick=${onClose}>${tr("finish")}</button><button type="button" class="btn btn-primary" onClick=${() => { onClose(); navigate(destination || "/settings/agents"); }}>${tr(destination ? "openChat" : "viewAgents")}<${Icon} name="forward" size=${16} /></button>`
    : html`<button type="button" class="btn" disabled=${busy || assistBusy} onClick=${step === 1 ? onClose : () => setStep(1)}>${step === 1 ? t("fleet.cancel") : tr("back")}</button>
      <button type="button" class="btn btn-primary" disabled=${busy || (step === 1 ? !canNext : !canCreate)} onClick=${step === 1 ? advance : go}>${step === 1 ? tr("next") : busy ? t("fleet.creating") : t("fleet.create")}${step === 1 ? html`<${Icon} name="forward" size=${16} />` : null}</button>`;
  return html`<${FormDialog} title=${tr("title")} onClose=${onClose} submit=${submit} ready=${canCreate} wide=${true} renderActions=${actions}
    onSubmit=${({busy,go}) => { if (!busy) { if (step === 1) advance(); else if (step === 2) go(); } }}
    onCreated=${result => { setCreated(result); setStep(3); }}>
    <div class="agent-create-wizard" data-step=${step}>
    <ol class="agent-create-steps" aria-label=${tr("progress")}>${["runtimeStep","configureStep","doneStep"].map((label,index) => html`<li key=${label} class=${index+1 === step ? "current" : index+1 < step ? "complete" : ""} aria-current=${index+1 === step ? "step" : undefined}><span class="agent-create-step-number">${index+1 < step ? html`<${Icon} name="check" size=${13} />` : index+1}</span><span>${tr(label)}</span></li>`)}</ol>
    ${step === 1 ? html`<section class="agent-create-stage"><h3 ref=${heading} tabindex="-1">${tr("where")}</h3><p class="note">${tr("runtimeLead")}</p>
      <${RuntimePicker} value=${runtime} onChange=${chooseRuntime} windowsEnabled=${windowsCli} legend=${tr("environment")} machineId=${machineId} machines=${machines} onMachineChange=${id => chooseRuntime("windows",id)} onRefresh=${machineCatalog.refresh} loaded=${!!machineCatalog.data && !machineCatalog.error} />
      ${machineCatalog.loading && !machineCatalog.data ? html`<${Skeleton} variant="rows" lines=${2} label=${tr("machineLoading")} />` : null}
      ${machineCatalog.error ? html`<p class="note" role="alert">${tr("machineFailed")}</p>` : null}
      <a class="note runtime-manage-link" href="/settings/runtimes">${tr("manage")}</a>
      ${runtime ? html`<div class="agent-create-cli">${backendField}</div>` : null}
    </section>` : step === 2 ? html`<section class="agent-create-stage"><h3 ref=${heading} tabindex="-1">${tr("configureStep")}</h3><p class="note">${tr("configureLead")}</p>
    <div class="agent-create-selection"><${Icon} name=${windows ? "view" : "code"} size=${19} /><div><strong>${runtimeLabel}</strong><span>${cliLabel}</span></div><button type="button" class="btn btn-ghost btn-sm" disabled=${assistBusy} onClick=${() => setStep(1)}>${tr("changeRuntime")}</button></div>
    ${machineId ? html`<p class="note">${tr("remoteDraft")}</p>` : windowsCli ? html`<${AgentDraftAssistant} key=${targetKey} runtime=${runtime} probe=${native} initialGoal=${draftGoals.current[targetKey] || ""} onGoalChange=${value => { draftGoals.current[targetKey] = value; }} onBusy=${setAssistBusy} onDraft=${draft => setF(x => ({...x,topic:draft.name,dir:draft.cwd,desc:draft.description,prompt:draft.instructions}))} />` : null}
    <fieldset class="form agent-runtime-fields" disabled=${assistBusy}>
    ${field(machineId ? t("runtime.remoteDirectory",machine?.name || machineId) : windows ? tr("directory") : t("fleet.directory"), html`<input value=${f.dir} onInput=${set("dir")} placeholder=${windows ? tr("directoryHint") : t("fleet.directoryHint")} />`)}
    ${field(`${t("fleet.topic")}${f.dir.trim() ? "" : " *"}`, html`<input value=${f.topic} onInput=${set("topic")} placeholder=${windows ? tr("nameHint") : t("fleet.topicHint")} />`)}
    ${field(t("fleet.description"), html`<input value=${f.desc} onInput=${set("desc")} placeholder=${t("fleet.descriptionHint")} />`)}
    ${windows ? html`${field(tr("adapter"),html`<select id="native-create-adapter" value=${nativeAdapter} onChange=${e=>setNativeAdapter(e.target.value)}><option value="exec">${tr("adapterExec")}</option><option value="pane" disabled=${!["codex","claude-code"].includes(f.backend)}>${tr("adapterPane")}</option></select>`)}<p class="note">${tr(nativeAdapter==="pane"?"paneTopic":"execTopic")}</p>${field(t("fleet.model"),html`<${ModelSelect} key=${`${targetKey}:${f.backend}`} value=${f.model} onChange=${value => setF(x => ({...x,model:value}))} backend=${f.backend} runtime="windows" machineId=${machineId} profile=${credentialProfile} inherit=${tr("model")} />`)}${field(tr("access"),html`<select id="native-create-sandbox" value=${sandbox} onChange=${e => setSandbox(e.target.value)}><option value="read-only" disabled=${nativeCli?.readOnlySupport === false}>${tr("read")}</option><option value="workspace-write">${tr("write")}</option></select>`)}<p class="note">${!permissionReady ? tr("noReadOnly") : sandbox === "workspace-write" ? tr(nativeAdapter==="pane"?"panePolicy":nativeCli?.id === "claude-code" ? "nativePolicyClaude" : "nativePolicy") : ""}</p><${NativeAgendToolsHint} cli=${nativeCli} sandbox=${sandbox} />` : html`
      ${field(t("fleet.model"), html`<${ModelSelect} value=${f.model} onChange=${(v) => setF(x => ({ ...x, model: v }))} backend=${f.backend || defaultBackend} inherit=${t("fleet.fleetDefault")} />`)}
      ${field(t("fleet.branch"), html`<input value=${f.branch} onInput=${set("branch")} placeholder=${t("fleet.branchHint")} />`)}
      ${field(t("fleet.tags"), html`<input value=${f.tags} onInput=${set("tags")} placeholder=${t("fleet.tagsHint")} />`)}
    `}
    ${field(t("fleet.systemPrompt"), html`<textarea rows="3" value=${f.prompt} onInput=${set("prompt")} placeholder=${t("fleet.systemPromptHint")}></textarea>`)}
    </fieldset></section>` : html`<section class="agent-create-stage agent-create-success"><span class="agent-create-success-icon"><${Icon} name="check" size=${28} /></span><h3 ref=${heading} tabindex="-1">${tr("success")}</h3><p class="note">${tr("successLead")}</p><dl><dt>${t("fleet.topic")}</dt><dd>${createdName}</dd><dt>Runtime</dt><dd>${runtimeLabel} · ${cliLabel}</dd><dt>${t("fleet.directory")}</dt><dd><code>${created?.agent?.cwd || created?.worktree_path || f.dir || tr("autoWorkspace")}</code></dd></dl></section>`}
    </div>
  </${FormDialog}>`;
}

// #2072: a backend this host cannot run is shown, disabled, with why; one not checked yet stays selectable.
const backendState = (b) => b.state ?? (b.installed ? "usable" : b.unknown ? "unknown" : "not_installed");
function backendBlocked(b) { return ["not_installed", "not_signed_in", "too_old"].includes(backendState(b)); }
function backendNote(b) {
  const s = backendState(b);
  return s === "not_installed" ? ` ${t("fleet.notInstalled")}` : s === "not_signed_in" ? ` ${t("fleet.notSignedIn")}`
    : s === "too_old" ? ` ${t("fleet.tooOld", b.minVersion ?? "?")}` : s === "unknown" ? ` ${t("fleet.unchecked")}` : "";
}

// ── Cron in words (#1724: in the page's language) ──
/**
 * A cron expression as a person says it — "Weekdays 18:00", 「每週一到五 18:00」, "Every 15 minutes" — or the expression
 * itself when it is not one of these shapes. Never "" for an expression; "" only for none.
 */
export function cronDesc(expr) {
  if (!expr || typeof expr !== "string") return "";
  const p = expr.trim().split(/\s+/);
  if (p.length !== 5) return expr.trim();
  const [min, hr, dom, mon, dow] = p;
  const num = (s) => /^\d{1,2}$/.test(s);
  const time = num(hr) && num(min) ? `${hr.padStart(2, "0")}:${min.padStart(2, "0")}` : null;
  if (mon !== "*") return expr.trim();
  if (min === "*" && hr === "*" && dom === "*" && dow === "*") return t("fleet.cronEveryMinute");
  if (/^\*\/\d+$/.test(min) && hr === "*" && dom === "*" && dow === "*") return t("fleet.cronEveryMinutes", min.slice(2));
  if (num(min) && /^\*\/\d+$/.test(hr) && dom === "*" && dow === "*") return t("fleet.cronEveryHours", hr.slice(2));
  if (!time) return expr.trim();
  if (dom === "*" && dow === "*") return t("fleet.cronDaily", time);
  if (dom === "*" && dow === "1-5") return t("fleet.cronWeekdays", time);
  if (dom === "*" && /^[0-7](,[0-7])*$/.test(dow)) {
    const names = t("fleet.dayNames").split(",");
    return t("fleet.cronDays", dow.split(",").map((d) => names[Number(d) % 7]).join(t("fleet.dayJoin")), time);
  }
  if (num(dom) && dow === "*") return t("fleet.cronMonthly", String(Number(dom)), time);
  return expr.trim();
}
