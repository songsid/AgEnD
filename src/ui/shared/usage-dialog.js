// #1523 N3 (§3.4): the AI usage dialog, opened from every page's header (◔). Moved from panel-view.js. Public
// (/assets/): View's anonymous reader opens it too. It reads /api/ai-usage every 60 s while open (passive, #1374).
// #1673: its body (UsageBody) is also the wide screen's right rail (header-tools.js UsageRail) — one read, one view.
import { html, useEffect, useLayoutEffect, useMemo, useRef, useState } from "./app-html.js";
import { register, t } from "./app-i18n.js";
import { createLease, useLease } from "./app-ctx.js";
import { createStore, guestPage, useStore } from "./app-store.js";
import { onPrefsChanged, prefInForce, savePref } from "./app-prefs.js";
import { readStream } from "./read-stream.js";
import { Dialog } from "./ui-dialog.js";
import { ErrorState, Skeleton } from "./ui-states.js";
import { Icon } from "./ui-icons.js";
import { AgentsTip } from "./usage-agents.js";
// M-4801: a namespace import with a feature check (M-4548): a tab still on an older usage-agents.js lacks accountAnchor,
// and a named import of it would stop this module linking. Without it the panel simply offers no Settings link.
import * as usageAgents from "./usage-agents.js";
const accountAnchor = (backend, profile) => typeof usageAgents.accountAnchor === "function" ? usageAgents.accountAnchor(backend, profile) : null;
import { sectionPath } from "./app-route.js";
import { accountUsageQuery, accountWindows } from "./usage-window.js";
import "./view-strings.js";
import * as meter from "./usage-meter.js";
import { CompactMeter, level, resetClock, resetText, tn, usageClock, usageDuration, usageText, windowTag } from "./usage-meter.js";
import { dateTimeText, timeText } from "./clock-text.js";
import { everyShown } from "./idle-work.js";
// What this file exported before the meter moved out of it (#3321), for what imports it from here.
export { usageClock, windowTag, soonestReset } from "./usage-meter.js";

// Register these messages here so a tab retaining the older shared view dictionary can render it.
register("usagePanel", {
  en: {
    requested: "Requested {0}",
    checked: "Last successful service check {0}",
    recorded: "Recorded {0}",
    service: "Service",
    signin: "Usage sign-in",
    statusline: "Agent status line",
    reply: "Agent reply",
    empty: "No reading yet",
    read: "Usage read",
    saved: "Last known usage",
    unchanged: "No newer record",
    same: "Checked just now. Usage is unchanged.",
    checkRecord: "Check the latest record for {account}",
    newRecord: "New usage record received.",
    failed: "Couldn’t read usage",
    cooldown: "Waiting between refreshes",
    rate: "The service limited requests.",
    renew: "Renew usage sign-in",
    renewHint: "AgEnD checks the usage sign-in first. If it hasn't renewed, Claude Haiku gets one request to reply OK.",
    cost: "This may use a little of your quota.",
    noReading: "No new usage reading.",
    updated: "Usage updated.",
    loginEnded: "Sign in again in AI accounts & keys to see subscription limits.",
    mismatch: "The usage sign-in looks like a different account. In AI accounts & keys, sign in again with the agent's account or disconnect the usage sign-in.",
    agentReading: "Showing the agent’s reading from {0}.",
    statuslineRefreshFailed: "Couldn’t refresh usage. The last reading came from an agent. Check the usage sign-in in Settings → AI accounts & keys → Accounts.",
    wait: "Try refreshing again in {0} seconds.",
    waitOne: "Try refreshing again in 1 second.",
    inProgress: "Another refresh is in progress.",
    reading: "Showing the reading from {0}.",
    usageAddSignin: "To see your plan and model limits, add a usage sign-in in Settings → AI accounts & keys → Accounts.",
    manageAccount: "Manage this account",   // M-4801: the row's ⓘ → its Settings row
    notListed: "AI subscription usage doesn't list this account.",   // M-4801: opened from Settings for an account it doesn't list
  },
  "zh-TW": {
    requested: "要求時間 {0}",
    checked: "上次成功查詢服務的時間 {0}",
    recorded: "紀錄時間 {0}",
    service: "服務",
    signin: "用量登入",
    statusline: "Agent 狀態列",
    reply: "Agent 回覆",
    empty: "還沒有讀數",
    read: "已讀取用量",
    saved: "上次的用量",
    unchanged: "沒有較新的紀錄",
    same: "剛剛已查詢，用量沒有變化。",
    checkRecord: "查看 {account} 的最新紀錄",
    newRecord: "已收到新的用量紀錄。",
    failed: "無法讀取用量",
    cooldown: "等待下次重新整理",
    rate: "服務限制了查詢次數。",
    renew: "立即更新用量登入",
    renewHint: "AgEnD 會先檢查用量登入。如果還沒更新，會請 Claude Haiku 回覆一次 OK。",
    cost: "這可能會用掉少量額度。",
    noReading: "這次未取得新用量。",
    updated: "用量已更新。",
    loginEnded: "請到「AI 帳號與金鑰」重新登入，查看訂閱額度。",
    mismatch: "用量登入看起來是另一個帳號。請到「AI 帳號與金鑰」用 Agent 的帳號重新登入，或中斷用量登入的連接。",
    agentReading: "顯示的是 Agent 在 {0} 的用量。",
    statuslineRefreshFailed: "無法更新用量。上次的數據來自 Agent。請到「設定」→「AI 帳號與金鑰」→「帳號」檢查用量登入。",
    wait: "請在 {0} 秒後再重新整理。",
    waitOne: "請在 1 秒後再重新整理。",
    inProgress: "另一次重新整理正在進行中。",
    reading: "顯示的是 {0} 的用量。",
    usageAddSignin: "要查看方案和模型限額，請到設定 →「AI 帳號與金鑰」→「帳號」新增用量登入。",
    manageAccount: "管理這個帳號",   // M-4801: the row's ⓘ → its Settings row
    notListed: "AI 訂閱用量沒有列出這個帳號。",   // M-4801: opened from Settings for an account it doesn't list
  },
});

// A poll can replace the meters under the same account ID while a notice is visible.
function readingKey(row) {
  return JSON.stringify([row.observedAt, row.cachedAt, row.status, row.stale, row.transient, row.metrics]);
}

// A rejected request has no new provider data. Explain only what the displayed row proves.
function refreshFailure(row) {
  if (row.metrics?.length && row.hintI18n?.key?.startsWith("usage.hint.statusline_token_")) {
    return { failed: true, message: "usagePanel.statuslineRefreshFailed" };
  }
  return { failed: true, message: "view.usageRefreshFailed" };
}

function readingTime(timestamp) {
  const observed = new Date(timestamp ?? NaN);
  if (!Number.isFinite(observed.getTime())) return null;
  const hm = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
  return observed.toDateString() === new Date().toDateString() ? timeText(observed, hm)
    : dateTimeText(observed, { year: "numeric", month: "numeric", day: "numeric", ...hm });
}

function remaining(row, now) {
  const until = Date.parse(row.read?.retryAt);
  return Number.isFinite(until) ? Math.max(0, Math.ceil((until - now) / 1000)) : 0;
}

// A passive poll can return the same underlying reading while the press is cooling down.
// Keep only the wait for that exact reading. Never carry old meters or capability flags.
function keepWait(previous, next) {
  if (!previous?.providers) return next;
  const waits = new Map(previous.providers.filter(p => remaining(p, Date.now())).map(p => [p.id, p]));
  if (!waits.size) return next;
  return { ...next, providers: next.providers.map(row => {
    const old = waits.get(row.id);
    if (!old || !row.read || row.read.retryAt || row.read.source !== old.read.source ||
        row.read.recordedAt !== old.read.recordedAt || row.read.requestedAt > old.read.requestedAt ||
        readingKey(row) !== readingKey(old)) return row;
    return { ...row, read: { ...row.read, retryAt: old.read.retryAt, reason: old.read.reason } };
  }) };
}

// Keep this outside the clickable compact row. Details must work without hover.
// `asked`: a press asked about this account, so its receipt is there; `reveal`: and it opens by itself (that account's own refresh).
function ReadDetails({ row, wait, asked = false, reveal, notice }) {
  const r = row.read;
  if (!r || (renewable(row) && r.result === "empty" && !row.metrics?.length && !wait)) return null;
  // #5714: a failure the server keeps quiet changes nothing until asked: a press reveals its receipt, never a passive
  // read (nor a passive 429's countdown).
  if (quiet(row) && !asked) return null;
  // A passive read never opens a healthy row, nor does Refresh (#5830: it says its result once, beside the button). One account's
  // own refresh opens that account's, for its notice's six seconds.
  const problem = row.status !== "ok" || row.stale || row.transient || row.usageSigninMismatch ||
    (!row.metrics?.length && !row.unlimited) || r.reason === "expired" ||
    ["failed", "empty", "saved"].includes(r.result);
  if (!problem && !asked) return null;
  const source = r.source === "none" ? "" : t("usagePanel." + r.source);
  const result = notice === "usagePanel.newRecord" ? "read" : notice === "usagePanel.unchanged" ? "unchanged"
    : r.result === "waiting" ? (wait ? r.reason : "noReading")
    : r.result === "busy" ? "inProgress" : r.result === "record" ? "read" : r.result;
  const summary = [source, t("usagePanel." + result)].filter(Boolean);
  if (wait && r.result !== "waiting") summary.push(t("usagePanel." + r.reason));
  if (wait) summary.push(t(wait === 1 ? "usagePanel.waitOne" : "usagePanel.wait", wait));
  const detail = marked(row) ? staleNote(row).detail || staleNote(row).mark
    : row.status === "error" ? usageText(row.error || "", row.errorI18n)
    : !row.metrics?.length ? usageText(row.hint || "", row.hintI18n) : "";
  return html`<details class="u-read-details note" open=${reveal}>
    <summary>${summary.join(" · ")}</summary>
    <div>${t("usagePanel.requested", readingTime(r.requestedAt) || "—")}</div>
    <div>${t("usagePanel.checked", readingTime(r.serviceAt) || "—")}</div>
    <div>${t("usagePanel.recorded", readingTime(r.recordedAt) || "—")}</div>
    ${detail && html`<div>${usageHint(detail)}</div>`}
  </details>`;
}

const recordOnly = row => row.recordOnly || row.id === "muse";
const renewable = row => row.canRenewUsageSignin === true && !row.usageSigninMismatch && !recordOnly(row);

// Observation clocks and reset countdowns change independently of the numbers.
function numbers(row) {
  return JSON.stringify([row.plan, row.metrics.map(m => [m.label, m.type, m.scope, m.used, m.value, m.limit, m.unit])]);
}

function refreshNotice(answer, row, previous) {
  const renewal = { renewed: "view.usageRenewed", pending: "view.usageStillPending", ended: "view.usageEnded" }[answer.result];
  return { ...readNotice(answer, row, previous), renewal };
}

function readNotice(answer, row, previous) {
  if (answer.inProgress) return { message: "usagePanel.inProgress" };
  if (answer.retryAfterSec > 0 && row.read?.retryAt) return { message: null };
  if (answer.retryAfterSec > 0) return { message: answer.retryAfterSec === 1 ? "usagePanel.waitOne" : "usagePanel.wait", value: answer.retryAfterSec };
  // #5714: this press's read failed; the numbers on screen stay, with this brief note (never the error card).
  if (answer.failed && row.metrics?.length) return refreshFailure(row);
  const r = row.read;
  if (r && !row.stale && row.metrics?.length) {
    if (recordOnly(row) && ["record", "unchanged"].includes(r.result)) {
      const before = Date.parse(previous?.read?.recordedAt ?? previous?.observedAt);
      const newer = Date.parse(r.recordedAt) > (Number.isFinite(before) ? before : -Infinity);
      return { message: newer ? "usagePanel.newRecord" : "usagePanel.unchanged", reading: readingKey(row) };
    }
    if (r.result === "read" && r.serviceAt && previous?.metrics?.length &&
        previous.read?.source === r.source && numbers(previous) === numbers(row)) {
      return { message: "usagePanel.same", reading: readingKey(row) };
    }
  }
  if (answer.updated) return { message: "usagePanel.updated", reading: readingKey(row) };
  const value = readingTime(row.read?.recordedAt ?? row.observedAt ?? row.cachedAt);
  if (value && row.metrics?.length) return { message: "usagePanel.reading", value, reading: readingKey(row) };
  return answer.result || row.needsUsageSignin ? { message: "usagePanel.noReading" } : refreshFailure(row);
}

/** #5830: one account's part of what Refresh says for all. A reading an agent reported says only its time: here, whether it is a newer one. */
function refreshPart(notice, row, previous) {
  if (notice.message !== "usagePanel.reading") return notice.message;
  const before = Date.parse(previous?.read?.recordedAt ?? previous?.observedAt), recorded = Date.parse(row.read?.recordedAt ?? row.observedAt);
  return recorded > (Number.isFinite(before) ? before : -Infinity) ? "usagePanel.newRecord" : "usagePanel.unchanged";
}

/** #5830: what Refresh says once for all accounts. `messages`: the accounts' own notices; `wait`: seconds until the last one can be read again. */
function refreshSummary(messages, wait) {
  const has = (...keys) => keys.some((k) => messages.includes("usagePanel." + k));
  const parts = [has("updated", "newRecord") ? t("usagePanel.updated") : has("same", "unchanged") ? t("usagePanel.same") : "",
    has("inProgress") ? t("usagePanel.inProgress") : "",
    wait > 0 ? t(wait === 1 ? "usagePanel.waitOne" : "usagePanel.wait", wait) : ""].filter(Boolean);
  // Nothing new is worth saying only when it is all there is to say. Chinese sentences take no space between them.
  return parts.length ? parts.join(" ").replaceAll("。 ", "。") : has("noReading") ? t("usagePanel.noReading") : "";
}

const stored = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const store = (k, v) => { try { localStorage.setItem(k, v); } catch { /* this page only */ } };

// A tab open across an upgrade may still have the previous meter module.
const usageHint = meter.usageHint ?? (text => text);

// ── AI usage ── Every provider the fleet's logins report; refreshed every 60 s while this dialog is open (passive).
/** #4957: the usage key generation this page has text for — src/usage/usage-api.ts USAGE_KEYS_GENERATION (a test pins them equal). */
export const USAGE_KEYS = 5;
const USAGE_ORDER_KEY = "agend_view_usage_order";
/**
 * A row showing its last known numbers (the live read failed; #2236 follow-up): "已過期 · 快取於 14:05" and, for an expiry
 * or another failure, what to do on a second line (its full text is the mark's tooltip too). A row from an older
 * server (no `cachedAt`) says its hint, as before.
 */
/**
 * #5714: the server keeps a failed read quiet for an account's first 15 minutes of failures (`quietFailure` on a stale
 * row): its numbers show as before, unmarked. After that, or for an old reading, the row is marked stale.
 */
const quiet = p => !!p.stale && p.quietFailure === true;
const marked = p => !!p.stale && !quiet(p);

export function staleNote(p) {
  if (!marked(p)) return null;
  if (!p.cachedAt || !p.staleCause) return { mark: usageText(p.hint || "", p.hintI18n), detail: "" };
  const detail = p.staleCause !== "transient" && (p.hint || p.hintI18n) ? usageText(p.hint || "", p.hintI18n) : "";
  return { mark: usageText("", { key: `usage.stale.${p.staleCause}`, args: [usageClock(p.cachedAt)] }), detail };
}
function expiryText(iso) {
  if (!iso) return "";
  const at = new Date(iso), ms = at.getTime() - Date.now();
  if (!(ms > 0)) return "";
  return usageText("", { key: "usage.ticket_expiry", args: [`${at.getMonth() + 1}/${at.getDate()}`, usageDuration(ms)] });
}
/**
 * #3066 §1: a server line ({ text, i18n }) in this page's language — or, when this tab's strings predate the key (a
 * stale tab), the server's own English text, never the bare key. M-2815: the card no longer draws capacity; kept
 * exported so a module from another release that imports it still links (settings-stale-module-link-3321).
 */
export function capacityLine(x) {
  if (!x || typeof x.text !== "string") return "";
  const key = x.i18n && typeof x.i18n.key === "string" ? `view.${x.i18n.key}` : null;
  return key && t(key) !== key ? usageText(x.text, x.i18n) : x.text;
}
// M-2815 (the user): the card shows no measured capacity ("100% ≈ …" and its fleet-only note) — get_usage and the usage
// report keep it (#3066 §1); a weekly metric's `capacity` is left unread here.
export function UsageMetric({ m }) {
  const bar = useRef(null);
  const label = usageText(m.label, m.labelI18n);
  // Its window has reset since these numbers were read: no number and no bar — an old one is never shown as current.
  if (m.resetPassed) return html`<div class="u-metric u-reset-since"><div class="u-row"><span class="u-label">${label}</span><span class="u-val">${usageText("", { key: "usage.metric.reset_since", args: [usageClock(m.resetsAt)] })}</span></div></div>`;
  const note = m.note ? usageText(m.note, m.noteI18n) : "";
  const pct = m.type === "percent" ? Math.min(100, Math.max(0, m.used ?? 0)) : 0;
  useLayoutEffect(() => { if (bar.current) bar.current.style.width = `${pct}%`; }, [pct]);   // CSSOM (#1300)
  if (m.type === "percent") {
    const cls = pct >= 90 ? "crit" : pct >= 70 ? "warn" : "";
    const word = pct >= 90 ? tn("usageNear") : pct >= 70 ? tn("usageHigh") : "";
    const sub = [note, resetText(m.resetsAt)].filter(Boolean).join(" · ");
    return html`<div class="u-metric"><div class="u-row"><span class="u-label">${label}</span>${word ? html`<span class=${`u-status ${cls}`}>${word}</span>` : null}
      <span class=${`u-pct ${cls}`}>${pct.toFixed(0)}<span class="u-unit">%</span></span></div>
      <div class="u-meter"><div ref=${bar} class=${`u-fill ${cls}`} data-zero=${pct <= 0 ? "" : undefined}></div></div>${sub ? html`<div class="u-sub">${sub}</div>` : null}</div>`;
  }
  if (m.type === "dollars") {
    const val = m.limit ? `$${(m.used ?? 0).toFixed(2)} / $${m.limit.toFixed(2)}` : `$${(m.used ?? 0).toFixed(2)}`;
    return html`<div class="u-metric"><div class="u-row"><span class="u-label">${label}</span><span class="u-val">${val}</span></div>${note ? html`<div class="u-sub">${note}</div>` : null}</div>`;
  }
  const val = `${usageText(m.value ?? "", m.valueI18n)} ${usageText(m.unit ?? "", m.unitI18n)}`.trim();
  const sub = [note, expiryText(m.expiresAt)].filter(Boolean).join(" · ");
  return html`<div class="u-metric"><div class="u-row"><span class="u-label">${label}</span><span class="u-val">${val}</span></div>${sub ? html`<div class="u-sub">${sub}</div>` : null}</div>`;
}
/**
 * #2014: a row's title. A credential profile's row (`profile`; its API `name` is "Claude (<profile>)") shows the
 * provider name on the title line beside the plan badge, and the profile on its own full-width muted line under it;
 * the full name is the tooltip, and the dialog shows the profile unclipped. The default login's row beside profiles
 * (`defaultLogin`; "Claude (default)", #2236) does the same with "default" in the page's language, never a clipped
 * "Claude (d…". Any other row: its name.
 */
export function providerTitle(p) {
  const name = String((p && p.name) || ""), profile = p && typeof p.profile === "string" && p.profile ? p.profile : "";
  if (!profile && p && p.defaultLogin === true && name.endsWith(" (default)")) return { base: name.slice(0, -" (default)".length), profile: tn("usage.default_login") };
  const suffix = ` (${profile})`;
  return profile && name.endsWith(suffix) ? { base: name.slice(0, -suffix.length), profile } : { base: name, profile };
}

/**
 * #1749: a plan as its badge reads — one short line. "Name [Tier] (N×)" (Claude's "Team Premium (6.25x)", "Max (20x)")
 * becomes "Name ×N"; anything else (Pro, Codex's and muse's labels) as it is. The full name stays on the badge's
 * tooltip and for a screen reader.
 */
export function planBadge(plan) {
  const text = String(plan || "").trim();
  const m = /^(\S+)(?: [^()]+)? \((\d+(?:\.\d+)?)x\)$/i.exec(text);
  if (m) return `${m[1]} ×${m[2]}`;
  // #2412: a long name ("Self Serve Business Usage Based", Codex's plan_type spelled out) says only its kind, so the badge
  // never takes the row from the provider's name; the full name is the badge's tooltip.
  if (text.length > PLAN_BADGE_MAX) {
    for (const [word, short] of PLAN_KINDS) if (word.test(text)) return short;
  }
  return text;
}
const PLAN_BADGE_MAX = 14;
/** The kinds a long plan name is shortened to, the most specific first. */
const PLAN_KINDS = [[/\benterprise\b/i, "Enterprise"], [/\bbusiness\b/i, "Business"], [/\bteam\b/i, "Team"], [/\bedu(?:cation)?\b/i, "Edu"],
  [/\bpro\+/i, "Pro+"], [/\bpro\b/i, "Pro"], [/\bplus\b/i, "Plus"], [/\bmax\b/i, "Max"], [/\bfree\b/i, "Free"]];
/** "Updated 3 min ago" (#1585): how old the numbers are — the panel may show the last snapshot while a fresh one comes. */
export function updatedAgo(fetchedAt, now = Date.now()) {
  const ms = now - new Date(fetchedAt).getTime();
  if (!Number.isFinite(ms) || ms < 60_000) return tn("usageUpdatedJustNow");
  const min = Math.floor(ms / 60_000);
  return tn("usageUpdatedAgo", { age: min < 60 ? tn("usageMinutes", { n: min }) : tn("usageHours", { n: Math.floor(min / 60) }) });
}

// ── Compact: one line per login (a synced preference, "usage.compact"; the dialog and the rail alike) ──
const COMPACT_KEY = "agend_usage_compact";
function readCompact() {
  const p = prefInForce("usage.compact");
  return (p ? p.value : stored(COMPACT_KEY) === "on" ? true : undefined) === true;
}
export const usageViewStore = createStore({ compact: readCompact() });
export function setUsageCompact(on) {
  usageViewStore.set({ compact: !!on });
  savePref("usage.compact", on ? true : null);   // the full cards are the default: switching back clears it
}
onPrefsChanged((keys) => { if (keys.has("usage.compact")) usageViewStore.set({ compact: readCompact() }); });
/** The header's switch between one line per login and the full cards (beside the title: the dialog's and the rail's). */
export function UsageCompactToggle() {
  const { compact } = useStore(usageViewStore);
  const [label, title] = compact ? [tn("usageFull"), tn("usageFullTitle")] : [tn("usageCompact"), tn("usageCompactTitle")];
  return html`<button type="button" class="btn btn-ghost btn-sm u-compact-toggle" aria-pressed=${compact ? "true" : "false"} title=${title}
    onClick=${() => setUsageCompact(!compact)}>${label}</button>`;
}
const TWO_DAYS = 48 * 3_600_000;
/**
 * A login's two columns on its compact line: `short`, its shortest percent window under two days (the session), and
 * `long`, its longest of two days or more (the week, the month) — null when it has none (a dash in that column). A window
 * that reset since the numbers were read is left out (its full card shows no number); one of unknown length is a long one.
 */
export function compactSlots(p) {
  const pct = ((p && p.metrics) || []).filter((m) => m && m.type === "percent" && !m.resetPassed);
  const isShort = (m) => Number(m.windowMs) > 0 && m.windowMs < TWO_DAYS;
  const short = pct.filter(isShort).sort((a, b) => a.windowMs - b.windowMs)[0] || null;
  // M-2815: the long column is the account's own week; a per-model one (scope "model") only when it has nothing else.
  const longest = (list) => list.map((m, i) => ({ m, i }))
    .sort((a, b) => ((Number(b.m.windowMs) || -1) - (Number(a.m.windowMs) || -1)) || a.i - b.i)[0]?.m || null;
  const longs = pct.filter((m) => !isShort(m));
  const long = longest(longs.filter((m) => m.scope !== "model")) || longest(longs);
  return { short, long };
}
/**
 * The windows a compact line shows, short first; then (M-2815, the user) each per-model weekly ("Fable (weekly)") the
 * server sends, on its own labelled bar — a per-model window under two days stays in the full card.
 */
export const compactMetrics = (p) => {
  const { short, long } = compactSlots(p);
  const models = ((p && p.metrics) || []).filter((m) => m && m.type === "percent" && !m.resetPassed && m.scope === "model"
    && m !== long && Number(m.windowMs) >= TWO_DAYS);
  return [short, long, ...models].filter(Boolean);
};
/** A per-model window's tag on the compact line: the model's name ("Fable"), the window's full name in its tooltip. */
export function modelTag(m) {
  const arg = m && m.labelI18n && Array.isArray(m.labelI18n.args) ? m.labelI18n.args[0] : null;
  return typeof arg === "string" && arg ? arg : String((m && m.label) || "").replace(/\s*\(weekly\)$/i, "");
}
/**
 * The logins grouped by provider for the compact view (nine logins, five of them Claude's: the provider once, then a
 * line per login), in the order the person set (↑↓): a group where its first login is, its logins in their order.
 */
export function compactGroups(providers) {
  const groups = new Map();
  providers.forEach((p, i) => {
    const base = providerTitle(p).base;
    if (!groups.has(base)) groups.set(base, { base, items: [] });
    groups.get(base).items.push({ p, i });
  });
  return [...groups.values()];
}
/**
 * #2240: an account whose percent windows come from several pools (agy: Gemini, Claude & others, Gemini 4 Argon) — each
 * pool with its windows and the tighter one (the most used); null for an account of one pool (its 5h / 7d lines).
 */
export function compactPools(p) {
  const pct = ((p && p.metrics) || []).filter((m) => m && m.type === "percent" && !m.resetPassed);
  const pools = new Map();
  for (const m of pct) {
    if (!m.pool || typeof m.pool.label !== "string") return null;
    if (!pools.has(m.pool.label)) pools.set(m.pool.label, { pool: m.pool, metrics: [] });
    pools.get(m.pool.label).metrics.push(m);
  }
  if (pools.size < 2) return null;
  return [...pools.values()].map((x) => ({ ...x, worst: x.metrics.reduce((a, b) => ((b.used ?? 0) > (a.used ?? 0) ? b : a)) }));
}
const pctOf = (m) => Math.min(100, Math.max(0, m.used ?? 0));
function waitingForUsage(p) {
  return !p.usageSigninMismatch && p.hintI18n?.key === "usage.hint.claude_token_waiting";
}
/** What a login says instead of numbers (not logged in, an error), or "" when it has numbers. */
function rowNote(p) {
  if (p.status === "error") return usageText(p.error || tn("usage.error_fallback"), p.errorI18n);
  if (p.status === "no-credentials") return tn("usage.not_logged_in");
  if (waitingForUsage(p)) return usageText(p.hint, p.hintI18n);
  return "";
}
/**
 * M-3248 → M-4002 (the user): every login's row has the one info icon (info-tip.js), whose bubble lists the agents on that
 * login, or says none is (usage-agents.js; M-3248's "No agents on this profile" ⓘ is that bubble's empty case). In a compact
 * row it sits after the name and the plan's badge. The row is a box whose click opens the login's full card; the name is
 * that action's button (Tab, Enter, a screen reader), and the ⓘ is a control of its own beside it — never one inside
 * another (its press stops there: info-tip.js).
 */
/**
 * A login in three short lines, under its provider's name (the user's pick, 2026-10-22): its name and plan; then its
 * short window and its long one, each a labelled full-width bar, the percent and that window's own reset.
 * Numbers not current, a failed read or no login: one muted line in place of the bars, what is wrong as its tooltip.
 * Pressed, it opens its full card.
 */
export function CompactRow({ p, onExpand, one = false, reportFor, refresh, manage = null }) {
  const title = providerTitle(p), failed = p.status === "error" || p.status === "no-credentials";
  // Last known numbers (stale, e.g. an expired token) show as the others do (the user, 2026-10-23; the full card has since
  // #2386), with a small "cached at 07:47" on the name line; a window that reset since is left out (compactSlots).
  // M-3241: `one` — its group shows one line per login: the binding window (the most used) beside the name.
  // M-3288 (the user): there the name, the ⓘ (M-3248) and the cached mark share a third of the line — the cached mark is a
  // clock there, its words its tooltip and read aloud (the visible words were what ran into the bar and hid the name).
  const binding = one && !failed ? bindingMetric(p) : null;
  const pools = failed || one ? null : compactPools(p);
  const metrics = failed ? [] : one ? (binding ? [binding] : []) : pools ? pools.flatMap((x) => x.metrics) : compactMetrics(p);
  const note = rowNote(p), stale = staleNote(p);
  const say = stale ? stale.mark : note || tn("usage.no_data");
  const detail = usageHint(stale ? [stale.mark, stale.detail].filter(Boolean).join(" — ") : say, true);
  const name = title.profile || title.base;
  const models = !pools && metrics.some((m) => m.scope === "model");
  // M-4002: the row is a box whose click opens the full card (the name's button is that action for a keyboard and a screen
  // reader; its click reaches the box); the agents' ⓘ after the name and the plan's badge is a control of its own.
  const open = (e) => { if (!(e && e.target && typeof e.target.closest === "function" && e.target.closest(".info-tip"))) onExpand(); };
  return html`<div class=${`u-crow${marked(p) ? " is-stale" : ""}${p.noAgents ? " is-unused" : ""}${pools ? " is-pooled" : ""}${models ? " has-models" : ""}${one ? " is-one" : ""}`} title=${`${p.name} — ${tn("usageExpand")}`} onClick=${open}>
    <span class="u-crow-head"><button type="button" class="u-crow-open" aria-expanded="false"><span class="u-crow-name">${name}</span></button>
      ${p.plan ? html`<span class="pill u-plan" title=${p.plan}><span aria-hidden="true">${planBadge(p.plan)}</span><span class="sr-only">${p.plan}</span></span>` : null}
      <${AgentsTip} reportFor=${reportFor} p=${p} name=${name} manage=${manage} />${refresh}
      ${stale && metrics.length ? html`<span class="u-crow-stale" title=${detail}><span class="u-crow-stale-icon" aria-hidden="true"><${Icon} name="clock" size=${13} /></span><span class="u-crow-stale-text">${p.cachedAt ? tn("usageCachedAt", { at: usageClock(p.cachedAt) }) : usageHint(stale.mark)}</span><span class="sr-only"> (${detail})</span></span>` : null}</span>
    ${pools ? pools.map((x) => html`<${CompactMeter} key=${x.pool.label} m=${x.worst} tag=${usageText(x.pool.label, x.pool.labelI18n)}
        title=${x.metrics.map((m) => { const c = resetClock(m); return `${usageText(m.label, m.labelI18n)}: ${pctOf(m).toFixed(0)}%${c ? ` (${c})` : ""}`; }).join(" · ")} />`)
      : metrics.length ? metrics.map((m, j) => html`<${CompactMeter} key=${j} m=${m} tag=${m.scope === "model" ? modelTag(m) : undefined} />`)
      : p.noAgents ? null
      : html`<span class=${`u-crow-note${(stale || (p.status === "error" && !p.transient)) ? " is-alert" : ""}`} title=${detail}>${usageHint(say)}</span>`}
  </div>`;
}
// ── M-3241 (the user): a provider of two or more logins folds — −/+ on its header cycles every window of each login →
// one line per login (its binding window: the most used) → the header alone, with the highest percent. Warning colours
// stay in each. This browser's choice (localStorage), per provider; another tab's follows. ──
const GROUP_MODE_KEY = "agend_usage_group_modes";
const GROUP_MODES = ["expanded", "compact", "collapsed"];
function readGroupModes() {
  try { const o = JSON.parse(stored(GROUP_MODE_KEY) || "{}"); return o && typeof o === "object" && !Array.isArray(o) ? Object.fromEntries(Object.entries(o).filter(([, v]) => GROUP_MODES.includes(v))) : {}; }
  catch { return {}; }
}
export const usageGroupStore = createStore({ modes: readGroupModes() });
export function setGroupMode(base, mode) {
  const modes = { ...usageGroupStore.get().modes };
  if (mode === "expanded") delete modes[base]; else modes[base] = mode;
  usageGroupStore.set({ modes });
  store(GROUP_MODE_KEY, JSON.stringify(modes));
}
if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("storage", (e) => { if (!e || e.key === GROUP_MODE_KEY || e.key === null) usageGroupStore.set({ modes: readGroupModes() }); });
}
function isAntigravity(p) {
  if (!p) return false;
  if (p.backend === "antigravity") return true;
  const id = typeof p.id === "string" ? p.id : "";
  return id === "antigravity" || id.startsWith("antigravity:") || providerTitle(p).base === "Antigravity";
}
function isAgyClaudeOthers(m) {
  if (m.pool?.label === "Claude & others" || m.pool?.labelI18n?.key === "usage.metric.agy_claude_others") return true;
  const key = m.labelI18n?.key;
  if (key === "usage.metric.agy_claude_others" || key === "usage.metric.agy_claude_others_session" || key === "usage.metric.agy_claude_others_weekly") return true;
  return /^Claude & others\b/i.test(String(m.label || ""));
}
function isAgyGemini(m) {
  if (m.pool && typeof m.pool.label === "string") return m.pool.label === "Gemini";
  const args = m.labelI18n?.args;
  if (Array.isArray(args) && args[0] === "Gemini") return true;
  return /^Gemini\s*(?:\((?:session|weekly)\)|$)/i.test(String(m.label || ""));
}
/**
 * The window that binds a login: its most used percent window (any pool, any model), or null.
 * #5676: for Antigravity, the collapsed row and collapsed group header follow the Gemini limit (weekly, or session when
 * that is the binding Gemini window) and never surface Claude & others.
 */
export function bindingMetric(p) {
  const agy = isAntigravity(p);
  let pct = ((p && p.metrics) || []).filter((m) => m && m.type === "percent" && !m.resetPassed);
  if (agy) {
    const cap = pct.find((m) => m.labelI18n?.key === "usage.metric.agy_account_cap");
    if (cap) return cap;
    const gemini = pct.filter(isAgyGemini);
    pct = gemini.length ? gemini : pct.filter((m) => !isAgyClaudeOthers(m));
  }
  if (!pct.length) return null;
  return pct.reduce((a, b) => {
    const au = a.used ?? 0, bu = b.used ?? 0;
    if (bu !== au) return bu > au ? b : a;
    return agy && (Number(b.windowMs) || 0) > (Number(a.windowMs) || 0) ? b : a;
  });
}
/**
 * A group's most used window, and whose: the collapsed header's number. A failed login has none. A stale login's cached
 * number (#4054 review) counts only when no current login has one, and is then muted and marked cached, as its row is.
 */
function groupTop(group) {
  let top = null, cached = null;
  for (const { p } of group.items) {
    const m = p.status === "error" || p.status === "no-credentials" ? null : bindingMetric(p);
    if (!m) continue;
    if (marked(p)) { if (!cached || (m.used ?? 0) > (cached.m.used ?? 0)) cached = { m, p }; }
    else if (!top || (m.used ?? 0) > (top.m.used ?? 0)) top = { m, p };
  }
  return top || cached;
}
/**
 * A provider's logins: its name once (×N), in small capitals, then each login (or the full card of one opened). Two or
 * more (M-3241): −/+ on the right cycles `mode` — every window, one line each, the header alone with the highest percent.
 */
export function CompactGroup({ group, line, mode = "expanded", onCycle }) {
  const many = group.items.length > 1 && typeof onCycle === "function";
  const shown = many ? mode : "expanded";
  const top = many && shown === "collapsed" ? groupTop(group) : null;
  const pct = top ? Math.min(100, Math.max(0, top.m.used ?? 0)) : null;
  const next = shown === "expanded" ? "usageGroupToOne" : shown === "compact" ? "usageGroupToHeader" : "usageGroupToAll";
  const who = top ? `${providerTitle(top.p).profile || providerTitle(top.p).base} · ${top.m.scope === "model" ? modelTag(top.m) : windowTag(top.m)}` : "";
  return html`<section class=${`u-cgroup${many ? ` is-${shown}` : ""}`} data-group=${group.base}>
    <div class="u-cg-head"><span class="u-cg-name" title=${group.base}>${group.base}</span>${group.items.length > 1 ? html`<span class="u-cg-count">×${group.items.length}</span>` : null}
      ${many ? html`<span class="u-cg-tools">
        ${top ? html`<span class=${`u-cg-top u-cm-pct ${level(pct)}${marked(top.p) ? " is-stale" : ""}`} title=${tn("usageGroupTop", { pct: pct.toFixed(0), who }) + (marked(top.p) && top.p.cachedAt ? ` · ${tn("usageCachedAt", { at: usageClock(top.p.cachedAt) })}` : "")}>${pct.toFixed(0)}%<span class="sr-only"> (${who})</span></span>` : null}
        <button type="button" class="icon-btn u-cg-toggle" aria-expanded=${shown === "collapsed" ? "false" : "true"} aria-label=${`${group.base}: ${tn(next)}`} title=${tn(next)}
          onClick=${() => onCycle(GROUP_MODES[(GROUP_MODES.indexOf(shown) + 1) % GROUP_MODES.length])}><${Icon} name=${shown === "collapsed" ? "plus" : "minus"} size=${14} /></button></span>` : null}</div>
    ${shown === "collapsed" ? null : group.items.map(line)}
  </section>`;
}

/**
 * The usage read and its rows: the dialog's body and the rail's (#1673). `owner`: its lease's key — the reads and the
 * minute's timer live and end with it.
 */
const WINDOW_TTL_MS = 60_000;
// A rolling window moves on each read. Cache its duration, while fixed windows key on their real start.
const windowKey = ({ hours: { fromMs, toMs, backend, profile, pool }, rolling }) =>
  JSON.stringify([backend, profile, pool, rolling ? "rolling" : "fixed", rolling ? toMs - fromMs : fromMs]);

/** Reports belong to this usage surface's lease, including when its row is collapsed or its info bubble is closed. */
function useAccountReports(providers, lease) {
  const cache = useMemo(() => new Map(), [lease]);
  const [version, update] = useState(0);
  const now = Date.now();
  const windows = new Map();
  for (const provider of providers ?? []) {
    for (const window of accountWindows(provider, now)) {
      if (window.hours) windows.set(windowKey(window), window);
    }
  }
  const keys = JSON.stringify([...windows.keys()].sort());
  useEffect(() => {
    for (const key of cache.keys()) if (!windows.has(key)) cache.delete(key);
    if (!windows.size) return undefined;
    const requests = createLease();
    let running = false;
    const refresh = async () => {
      if (running || !requests.current() || !lease.current()) return;
      running = true;
      const at = Date.now();
      const needed = [...windows].filter(([key, { reset }]) => at < reset && at >= (cache.get(key)?.until ?? 0));
      // A fleet with many accounts should not start all of its ledger reads in one burst.
      for (let i = 0; i < needed.length && requests.current() && lease.current(); i += 3) {
        await Promise.all(needed.slice(i, i + 3).map(async ([key, { hours, reset, rolling }]) => {
          const toMs = Date.now();
          if (toMs >= reset) return;
          const fromMs = rolling ? toMs - (hours.toMs - hours.fromMs) : hours.fromMs;
          const query = accountUsageQuery({ ...hours, fromMs, toMs });
          let report = null;
          try {
            const response = await requests.fetch(`/ui/usage-report?${query}`);
            if (response.ok) {
              const answer = await response.json();
              if (answer.range?.hours && accountUsageQuery(answer.range.hours) === query && Array.isArray(answer.rows)) report = answer;
            }
          } catch { /* No local token totals are available. */ }
          if (!requests.current() || !lease.current() || Date.now() >= reset) return;
          cache.set(key, { report, query, fromMs, until: at + WINDOW_TTL_MS });
          update(v => v + 1);
        }));
      }
      running = false;
    };
    void refresh();
    const stop = everyShown(() => { void refresh(); update(v => v + 1); }, WINDOW_TTL_MS, lease);
    const resets = new Set([...windows.values()].map(({ reset }) => reset).filter(Number.isFinite));
    const resetTimers = [...resets].map(reset => lease.timeout(() => update(v => v + 1), Math.max(1, reset - now)));
    return () => { requests.dispose(); stop(); for (const timer of resetTimers) lease.clear(timer); };
  }, [lease, keys, cache]);
  return useMemo(() => window => cache.get(windowKey(window)), [cache, version]);
}

export function UsageBody({ owner, focus = "" }) {
  const lease = useLease(owner);
  const [data, setData] = useState(undefined);       // undefined: loading; null: failed, with nothing read before
  const showReports = byAgent();
  const accountReport = useAccountReports(showReports ? data?.providers : undefined, lease);
  const reportFor = showReports ? accountReport : undefined;
  // The last read failed while numbers were already shown: they stay, with a quiet note (#2236/#2289 for the server's
  // rows; here for the read itself — a dropped or failed read must not flash the error over numbers already on screen).
  const [failed, setFailed] = useState(false);
  const [order, setOrder] = useState(() => { try { const a = JSON.parse(stored(USAGE_ORDER_KEY) || "[]"); return Array.isArray(a) ? a.filter((x) => typeof x === "string") : []; } catch { return []; } });
  const reads = useMemo(() => readStream(lease), [lease]);
  // Compact (one line per login): a line pressed opens its full card here, until folded or the mode changes.
  // M-4801: opened from Settings at one account (`focus`, its accountAnchor): full cards, so that row is never in a folded group.
  const { compact: compactPref } = useStore(usageViewStore);
  const compact = focus ? false : compactPref;
  const { modes } = useStore(usageGroupStore);   // M-3241
  const [expanded, setExpanded] = useState(() => new Set());
  useEffect(() => { setExpanded(new Set()); }, [compact]);
  const toggleOne = (id) => setExpanded((was) => { const next = new Set(was); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const [busy, setBusy] = useState(() => new Set());
  const [now, setNow] = useState(Date.now);
  // One timer for this panel, armed only while a retry is pending. Never retry automatically.
  const retryUntil = Math.max(0, ...(data?.providers || []).map(p => Date.parse(p.read?.retryAt) || 0));
  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    if (retryUntil <= Date.now()) return;
    const timer = lease.interval(() => {
      tick();
      if (Date.now() >= retryUntil) lease.clear(timer);
    }, 1000);
    return () => lease.clear(timer);
  }, [lease, retryUntil]);
  const active = useMemo(() => new Set(), [lease]);
  const [feedback, setFeedback] = useState(() => new Map());
  const [summary, setSummary] = useState(null);   // #5830: Refresh's one line for all accounts, for as long as an account's notice
  const summarize = (messages, until) => {
    const at = Date.now(), text = refreshSummary(messages, Math.max(0, Math.ceil((until - at) / 1000)));
    const said = text ? { messages, until, text } : null;   // `text`: as first said, for the status region (a countdown there would be read out every second)
    setNow(at); setSummary(said);
    if (said) lease.timeout(() => setSummary((was) => (was === said ? null : was)), 6_000);
  };
  const summaryText = summary ? refreshSummary(summary.messages, Math.max(0, Math.ceil((summary.until - now) / 1000))) : "";
  // The footer ends the scrolling list: a sentence that wraps there must not push the button just pressed out of view. Someone who
  // scrolled away meanwhile stays where they are.
  const foot = useRef(null);
  useLayoutEffect(() => {
    const el = foot.current, list = summary && el?.closest?.(".u-rail-body, .dlg-body");
    if (!list || typeof el.scrollIntoView !== "function" || typeof el.getBoundingClientRect !== "function") return;
    if (el.getBoundingClientRect().top < list.getBoundingClientRect().bottom) el.scrollIntoView({ block: "nearest" });
  }, [summary]);
  const updateRow = (id, notice) => {
    setFeedback(old => new Map(old).set(id, notice));
    lease.timeout(() => setFeedback(old => {
      if (old.get(id) !== notice) return old;
      const next = new Map(old);
      next.delete(id);
      return next;
    }), 6_000);
  };
  // Refresh (force) supersedes a read on its way; the minute's tick waits for it.
  const load = async (force) => {
    if (active.size) return;
    const token = reads.begin(force);
    if (!token) return;
    try {
      const r = await lease.fetch(`/api/ai-usage?keys=${USAGE_KEYS}${force ? "&force=1" : ""}`)   // #4957: the usage keys this page has text for;
      if (!reads.live(token)) return;
      // A refused or failed answer (a 500, a proxy's 502 page, a session that lapsed) is a failed read, not numbers.
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const d = await r.json();
      if (!d || !Array.isArray(d.providers)) throw new Error("no providers");
      if (reads.live(token)) {
        setData(previous => {
          const next = force ? d : keepWait(previous, d);
          // Retain positions only. Missing accounts disappear and new ones
          // follow survivors. Explicit moves still win at render time.
          return previous?.providers
            ? { ...next, providers: ordered(next.providers, previous.providers.map(key)) }
            : next;
        });
        setFailed(false);
        setFeedback(old => new Map([...old].filter(([id, notice]) => {
          const row = d.providers.find(item => item.id === id);
          return row && (!notice.reading || (!force && notice.reading === readingKey(row))) && !notice.failed &&
            (notice.renewal !== "view.usageStillPending" || row.via !== "usage-signin" || row.stale);
        })));
        if (force) {
          // #5830: every account stays as it was; what they have in common is said once. Only one that differs gets its own note.
          const messages = [];
          let until = 0;                                      // when the last waiting account can be read again
          for (const row of d.providers) {
            const result = row.read?.result;
            if (result === "waiting") {
              if (remaining(row, Date.now())) until = Math.max(until, Date.parse(row.read.retryAt)); else messages.push("usagePanel.noReading");
            } else if (result === "busy") messages.push("usagePanel.inProgress");
            else if (["record", "unchanged", "read"].includes(result)) {
              const previous = data?.providers.find(p => p.id === row.id), notice = refreshNotice({ updated: result === "read" }, row, previous);
              if (notice.failed) updateRow(row.id, { ...notice, all: true }); else messages.push(refreshPart(notice, row, previous));
            } else if (result === "saved" && quiet(row) && row.metrics?.length) {
              // #5714: Refresh all read this account and failed; its numbers stay unmarked, so say it briefly.
              updateRow(row.id, { ...refreshFailure(row), reading: readingKey(row), all: true });
            }
          }
          summarize(messages, until);
        }
      }
    } catch {
      if (!reads.live(token)) return;
      setData((had) => (had && Array.isArray(had.providers) ? had : null));   // the last numbers stay; none: the error
      setFailed(true);
      if (force) setSummary(null);
    }
    finally { reads.end(token); }
  };
  useEffect(() => { setBusy(new Set()); setFeedback(new Map()); setSummary(null); load(false); return everyShown(() => load(false), 60_000, lease); }, [lease]);
  // #1585: the server answered with the last snapshot while it fetches a fresh one — read again shortly (the same
  // cache: no vendor call of its own) so the fresh numbers replace it without waiting for the minute's tick.
  useEffect(() => {
    if (!data || !data.refreshing || failed) return undefined;
    const timer = setTimeout(() => load(false), 4_000);
    return () => clearTimeout(timer);
  }, [data, failed]);
  const key = (p) => String(p.id || p.name || "");
  // M-4801: the row's Settings → AI accounts & keys row, where the dashboard can manage it (an event row or Muse's relay has none).
  const manageFor = (p) => {
    const anchor = showReports && !focus && typeof p.backend === "string" && p.backend && p.id !== "muse" && p.id !== "opencode2-ultra"
      ? accountAnchor(p.backend, p.profile) : null;
    return anchor ? `${sectionPath("accounts")}#${encodeURIComponent(anchor)}` : null;
  };
  const focused = (p) => !!focus && typeof p.backend === "string" && accountAnchor(p.backend, p.profile) === focus;
  const focusDone = useRef(false);
  useEffect(() => {
    if (!focus || focusDone.current || !data || !Array.isArray(data.providers) || typeof document === "undefined") return;
    focusDone.current = true;   // once: later polls never move the person's place or focus
    const el = document.querySelector("[data-usage-focus]");
    if (!el) return;            // not listed: the note says so
    if (typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "center" });
    if (typeof el.focus === "function") el.focus({ preventScroll: true });
  });
  const request = async (p, renew = false) => {
    if (!lease.current() || active.has(p.id)) return;
    // Invalidate a pending poll once. Independent presses may finish in either order.
    if (!active.size) reads.end(reads.begin(true));
    active.add(p.id);
    setBusy(new Set(active));
    try {
      const r = await lease.fetch(`/ui/accounts/usage-refresh?keys=${USAGE_KEYS}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: p.id, ...(renew ? { action: "renew-usage-signin" } : {}) }),
      });
      if (!lease.current()) return;
      if (!r.ok) throw new Error("usage");
      const answer = await r.json();
      if (!lease.current()) return;
      const row = answer.providers?.[0];
      if (row?.id !== p.id) throw new Error("usage");
      setData(old => ({ ...old, providers: old.providers.map(item => item.id === p.id ? row : item) }));
      updateRow(p.id, refreshNotice(answer, row, p));
    } catch {
      if (lease.current()) updateRow(p.id, refreshFailure(p));
    } finally {
      active.delete(p.id);
      if (lease.current()) setBusy(new Set(active));
    }
  };
  const refresh = p => {
    if (!showReports || !p.id) return null;
    const renew = !compact && renewable(p) && t("usagePanel.cost") !== "usagePanel.cost" && t("usagePanel.renew") !== "usagePanel.renew";
    const refreshLabel = recordOnly(p) ? t("usagePanel.checkRecord").replace("{account}", () => p.name)
      : tn("usageRefreshAccount", { account: p.name });
    const label = renew ? [refreshLabel, t("usagePanel.renew"), t("usagePanel.cost")].join(" · ") : refreshLabel;
    return html`<button type="button" class="icon-btn u-account-refresh" aria-label=${label}
      title=${renew ? label + (label.endsWith("。") ? "" : " ") + t("usagePanel.renewHint") : label}
      aria-busy=${busy.has(p.id)} disabled=${busy.has(p.id) || remaining(p, now) > 0} onClick=${e => { e.stopPropagation(); request(p, renew); }}>
      <${Icon} name="refresh" size=${15} /></button>`;
  };
  const result = p => html`<${ReadDetails} row=${p} wait=${remaining(p, now)} asked=${feedback.has(p.id)} reveal=${feedback.has(p.id) && !feedback.get(p.id).all} notice=${feedback.get(p.id)?.message} />
    ${outcome(p)}`;
  // M-5807: in compact mode, a profile with no agents stays a quiet greyed row with no passive or batch note;
  // only an explicit press of that row's own refresh button shows its brief feedback.
  const compactResult = p => (!p.noAgents || busy.has(p.id) || (feedback.has(p.id) && !feedback.get(p.id).all)) ? result(p) : null;
  const outcome = p => {
    const status = busy.has(p.id) ? { message: "view.usageRefreshing" } : feedback.get(p.id);
    const renewal = !compact && status?.renewal;
    if (p.id === "claude" && p.needsUsageSignin && !status) return html`<div class="u-account-result note" role="status">${t("usagePanel.loginEnded")}</div>`;
    if (p.usageSigninMismatch) {
      const time = p.metrics?.length && p.hintI18n?.key?.startsWith("usage.hint.statusline_token_") && readingTime(p.observedAt);
      const progress = status && ["view.usageRefreshing", "usagePanel.inProgress", "usagePanel.wait", "usagePanel.waitOne"].includes(status.message);
      return html`<div class="u-account-result note" role="status">
        ${renewal && t(renewal)}
        ${progress ? t(status.message, status.value) + " " : ""}${t("usagePanel.mismatch")}
        ${time ? t("usagePanel.agentReading", time) : ""}
      </div>`;
    }
    if (!status) return null;
    if (!status.message && !renewal) return null;
    return html`<div class="u-account-result note" role="status">
      ${renewal ? t(renewal) + " " : ""}${status.message && t(status.message, status.value)}
    </div>`;
  };
  const ordered = (providers, ids = order) => {
    const rank = new Map(ids.map((id, i) => [id, i]));
    return providers.map((p, i) => ({ p, i })).sort((a, b) => {
      const ar = rank.has(key(a.p)) ? rank.get(key(a.p)) : Infinity, br = rank.has(key(b.p)) ? rank.get(key(b.p)) : Infinity;
      return ar === br ? a.i - b.i : ar - br;
    }).map((e) => e.p);
  };
  const move = (id, delta, providers) => {
    const ids = ordered(providers).map(key);
    const from = ids.indexOf(id), to = from + delta;
    if (from < 0 || to < 0 || to >= ids.length) return;
    [ids[from], ids[to]] = [ids[to], ids[from]];
    setOrder(ids); store(USAGE_ORDER_KEY, JSON.stringify(ids));
  };
  let content;
  if (data === undefined) content = html`<${Skeleton} lines=${4} />`;
  else if (!data || !Array.isArray(data.providers)) content = html`<${ErrorState} message=${tn("usageFail")} onRetry=${() => load(true)} />`;
  else {
    const providers = ordered(data.providers);
    const card = (p, i) => html`<section key=${key(p)} class=${marked(p) ? "u-provider is-stale" : "u-provider"} data-usage-focus=${focused(p) ? "" : undefined} tabIndex=${focused(p) ? -1 : undefined}>
        <div class="u-head"><strong title=${p.name}>${providerTitle(p).base}</strong>${p.plan ? html`<span class="pill u-plan" title=${p.plan}><span aria-hidden="true">${planBadge(p.plan)}</span><span class="sr-only">${p.plan}</span></span>` : null}${!providerTitle(p).profile ? html`<${AgentsTip} reportFor=${reportFor} p=${p} name=${providerTitle(p).base} manage=${manageFor(p)} />${refresh(p)}` : null}
          <span class="u-order">${compact ? html`<button type="button" class="icon-btn u-collapse" aria-expanded="true" aria-label=${tn("usageCollapse")} title=${tn("usageCollapse")}
              onClick=${() => toggleOne(key(p))}><${Icon} name="minus" size=${14} /></button>` : null}
            <button type="button" class="icon-btn" disabled=${i === 0} aria-label=${tn("usageMoveUp")} title=${tn("usageMoveUp")} onClick=${() => move(key(p), -1, data.providers)}><${Icon} name="up" size=${14} /></button>
            <button type="button" class="icon-btn" disabled=${i === providers.length - 1} aria-label=${tn("usageMoveDown")} title=${tn("usageMoveDown")} onClick=${() => move(key(p), 1, data.providers)}><${Icon} name="down" size=${14} /></button>
          </span></div>
        ${providerTitle(p).profile ? html`<div class="u-profile has-na" title=${p.name}><span class="u-profile-name">${providerTitle(p).profile}</span><${AgentsTip} reportFor=${reportFor} p=${p} name=${providerTitle(p).profile} manage=${manageFor(p)} />${refresh(p)}</div>` : null}
        ${marked(p) ? html`<p class="note u-stale" title=${usageHint(staleNote(p).detail, true) || null}>${usageHint(staleNote(p).mark)}</p>${staleNote(p).detail ? html`<p class="note u-stale-detail">${usageHint(staleNote(p).detail)}</p>` : null}` : null}
        ${p.status === "error" && !p.transient ? html`<p class="u-err">${usageHint(usageText(p.error || tn("usage.error_fallback"), p.errorI18n))}</p>`
          : p.status === "error" && p.transient ? html`<p class="note">${usageHint(usageText(p.error || tn("usage.error_fallback"), p.errorI18n))}</p>`
          : p.status === "no-credentials" ? html`<p class="note">${tn("usage.not_logged_in")}</p>${p.hint ? html`<p class="note">${usageHint(usageText(p.hint, p.hintI18n))}</p>` : null}`
          : html`${(p.metrics || []).map((m, j) => html`<${UsageMetric} key=${j} m=${m} />`)}
            ${p.usageSigninMismatch || (p.needsUsageSignin && !p.metrics?.length && !waitingForUsage(p)) ? null : !p.stale && p.hint ? html`<p class="note">${usageHint(usageText(p.hint, p.hintI18n))}</p>` : !(p.metrics || []).length ? html`<p class="note">${tn("usage.no_data")}</p>` : null}`}
      ${result(p)}</section>`;
    content = html`${!providers.length ? html`<p class="note">${tn("usage.empty_active")}</p>` : null}
      ${focus && !providers.some(focused) ? html`<p class="note u-not-listed" role="status">${t("usagePanel.notListed")}</p>` : null}
      ${compact ? compactGroups(providers).map((g) => html`<${CompactGroup} key=${g.base} group=${g} mode=${modes[g.base] || "expanded"} onCycle=${(m) => setGroupMode(g.base, m)}
          line=${({ p, i }) => (expanded.has(key(p)) ? card(p, i) : html`<${CompactRow} key=${key(p)} refresh=${refresh(p)} manage=${manageFor(p)} reportFor=${reportFor} p=${p} one=${(modes[g.base] || "expanded") === "compact" && g.items.length > 1} onExpand=${() => toggleOne(key(p))} />${compactResult(p)}`)} />`)
        : providers.map((p, i) => card(p, i))}
      <div class="u-foot" ref=${foot}><span class="note" title=${dateTimeText(data.fetchedAt)}><span class="sr-only u-refresh-said" role="status">${summary ? summary.text : ""}</span>${summaryText ? html`<span class="u-refresh-all" aria-hidden="true">${summaryText}</span>` : failed ? html`${updatedAgo(data.fetchedAt)} · <span class="u-refresh-failed" role="status">${tn("usageRefreshFailed")}</span>` : data.refreshing ? html`<span class="u-refreshing">${tn("usageRefreshing")}</span>` : updatedAgo(data.fetchedAt)}</span>
        ${byAgent() ? html`<a class="btn btn-ghost btn-sm u-by-agent" href="/ui/fleet/usage" title=${tn("usageByAgentTitle")}>${tn("usageByAgent")}</a>` : null}
        ${guestPage() ? null : html`<button type="button" class="btn btn-sm" disabled=${busy.size > 0} onClick=${() => load(true)}>${tn("usageRefresh")}</button>`}</div>`;
  }
  return content;
}

/**
 * #2122: the plans above are per login; each agent's own tokens and API-equivalent are Fleet → Usage — linked from the
 * app (not View's anonymous reader, not a guest, who has no Fleet).
 */
const byAgent = () => !guestPage() && typeof location !== "undefined" && location.pathname.startsWith("/ui");

const PHONE_SHEET_MEDIA = "(max-width: 899px), (pointer: coarse) and (max-height: 500px) and (max-width: 1023px)";

/**
 * #5694: On iPhone / phone viewports, keep the usage sheet below the safe area and header, track the visible viewport
 * (including when the iOS toolbar collapses), and contain touch/wheel scroll inside .dlg-body so the page behind never moves.
 */
export function bindUsageSheetPhone(dlg, win = typeof window !== "undefined" ? window : null) {
  const doc = dlg?.ownerDocument || (typeof document !== "undefined" ? document : null);
  if (!dlg || !doc) return () => {};
  const mq = typeof win?.matchMedia === "function" ? win.matchMedia(PHONE_SHEET_MEDIA) : null;
  const isPhone = () => !!mq?.matches;
  const rootEl = doc.documentElement;
  const vv = win?.visualViewport || null;

  const sync = () => {
    if (!isPhone()) {
      rootEl?.classList?.remove("u-sheet-open");
      dlg.style?.removeProperty("--u-sheet-vh");
      dlg.style?.removeProperty("--u-sheet-top");
      return;
    }
    rootEl?.classList?.add("u-sheet-open");
    if (vv && vv.height > 0 && Math.abs((Number(vv.scale) || 1) - 1) < 0.01) {
      dlg.style?.setProperty("--u-sheet-vh", `${Math.round(vv.height)}px`);
    } else {
      dlg.style?.removeProperty("--u-sheet-vh");
    }
    const head = typeof doc.querySelector === "function" ? doc.querySelector(".panel-head") : null;
    const headRect = typeof head?.getBoundingClientRect === "function" ? head.getBoundingClientRect() : null;
    if (headRect && headRect.height > 0 && headRect.bottom > 0) {
      dlg.style?.setProperty("--u-sheet-top", `${Math.ceil(headRect.bottom) + 8}px`);
    } else {
      dlg.style?.removeProperty("--u-sheet-top");
    }
  };

  const findScroller = (target) => {
    const body = typeof dlg.querySelector === "function" ? dlg.querySelector(".dlg-body") : null;
    if (!body || !target || (typeof body.contains === "function" && !body.contains(target))) return null;
    const nested = typeof target.closest === "function" ? target.closest(".u-tip-panel, .info-tip-body") : null;
    if (nested && body.contains(nested) && nested.scrollHeight - nested.clientHeight > 1) return nested;
    return body;
  };

  const SLOP = 6;
  let x0 = 0, y0 = 0, y = null, axis = "", scroller = null;
  const onTouchStart = (e) => {
    if (!isPhone() || !e.touches || e.touches.length !== 1) { y = null; scroller = null; axis = ""; return; }
    x0 = e.touches[0].clientX ?? 0;
    y0 = y = e.touches[0].clientY;
    axis = "";
    scroller = findScroller(e.target);
  };
  const onTouchMove = (e) => {
    if (!isPhone() || y == null || !e.cancelable || !e.touches || e.touches.length !== 1) return;
    if (!scroller) { e.preventDefault(); return; }
    const tx = e.touches[0].clientX ?? x0, ty = e.touches[0].clientY;
    if (!axis) {
      const ax = Math.abs(tx - x0), ay = Math.abs(ty - y0);
      if (Math.max(ax, ay) < SLOP) return;
      axis = ay > ax ? "y" : "x";
    }
    if (axis !== "y") return;
    const dy = ty - y;
    y = ty;
    if (!dy) return;
    const room = scroller.scrollHeight - scroller.clientHeight;
    if (room <= 1 || (dy > 0 && scroller.scrollTop <= 0) || (dy < 0 && scroller.scrollTop >= room - 1)) e.preventDefault();
  };
  const onTouchEnd = () => { y = null; scroller = null; axis = ""; };
  const onWheel = (e) => {
    if (!isPhone() || !e.cancelable || e.ctrlKey) return;
    const targetScroller = findScroller(e.target);
    if (!targetScroller) { e.preventDefault(); return; }
    const room = targetScroller.scrollHeight - targetScroller.clientHeight;
    if (room <= 1 || (e.deltaY < 0 && targetScroller.scrollTop <= 0) || (e.deltaY > 0 && targetScroller.scrollTop >= room - 1)) {
      e.preventDefault();
    }
  };

  sync();
  mq?.addEventListener?.("change", sync);
  win?.addEventListener?.("resize", sync);
  vv?.addEventListener?.("resize", sync);
  vv?.addEventListener?.("scroll", sync);
  dlg.addEventListener?.("touchstart", onTouchStart, { passive: true });
  dlg.addEventListener?.("touchmove", onTouchMove, { passive: false });
  dlg.addEventListener?.("touchend", onTouchEnd, { passive: true });
  dlg.addEventListener?.("touchcancel", onTouchEnd, { passive: true });
  dlg.addEventListener?.("wheel", onWheel, { passive: false });

  return () => {
    mq?.removeEventListener?.("change", sync);
    win?.removeEventListener?.("resize", sync);
    vv?.removeEventListener?.("resize", sync);
    vv?.removeEventListener?.("scroll", sync);
    dlg.removeEventListener?.("touchstart", onTouchStart, { passive: true });
    dlg.removeEventListener?.("touchmove", onTouchMove, { passive: false });
    dlg.removeEventListener?.("touchend", onTouchEnd, { passive: true });
    dlg.removeEventListener?.("touchcancel", onTouchEnd, { passive: true });
    dlg.removeEventListener?.("wheel", onWheel, { passive: false });
    rootEl?.classList?.remove("u-sheet-open");
    dlg.style?.removeProperty("--u-sheet-vh");
    dlg.style?.removeProperty("--u-sheet-top");
  };
}

/** `owner`: the navigation that opened it — its reads and the minute's timer live and end with it. */
export function UsageDialog({ onClose, owner = "", focus = "" }) {
  useEffect(() => {
    if (typeof document === "undefined" || typeof document.querySelector !== "function") return undefined;
    const dlg = document.querySelector("dialog.u-dlg[open]") || document.querySelector("dialog.u-dlg");
    return dlg ? bindUsageSheetPhone(dlg) : undefined;
  }, []);
  // M-4801 `focus`: Settings' View usage — that account's card, scrolled to and focused (full cards: no compact toggle).
  return html`<${Dialog} cls="u-dlg" title=${tn("usage.title")} tools=${focus ? null : html`<${UsageCompactToggle} />`} onClose=${onClose} wide=${true}><${UsageBody} owner=${`usage-dialog:${owner}`} focus=${focus} /></${Dialog}>`;
}
