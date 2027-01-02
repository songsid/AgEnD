// #3212 PR 1: Settings → Agents → Accounts — one card per CLI: its default sign-in and its named credential profiles
// (the ones agents use, and the ones only on this host), which account each is (masked, #3190), who uses it and its
// weekly usage. From GET /ui/accounts (the local admin session only; nothing about a credential reaches this page).
// - Sign in / Sign in again: the existing dialogs (backend-signin.js: one implementation, the same login flows).
// - Move agents here: stages each chosen agent's `backend_options.<cli>.credential_profile`, through Settings' own
//   staging and Save (a change of account waits for the same confirmation as any credential setting, and restarts).
// - Fleet default: the same, for `defaults.backend_options.<cli>.credential_profile`.
// - AccountSelect: the Agent dialog's Account field (settings-dialogs.js), from the same view.
// Rows carry a `scope`: `host`, and (#3190 Part 3c) a paired computer's `machine` rows under its name — Claude Code first. A computer's account is signed in, signed
// out and removed here only where its Runtime allows it (its owner turned `accounts` on there, and the profile is one that Runtime created); every other row is
// read-only with the reason (a code from the server, worded here) and the command to run on that computer.
// Words are registered here (a new module: an older cached strings file never leaves a raw key).
import { html, useEffect, useRef, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { appStore, createStore, useStore } from "/assets/app-store.js";
import { Dialog } from "/assets/ui-dialog.js";
import { Icon } from "/assets/ui-icons.js";
import { Menu } from "/assets/ui-menu.js";
import { ErrorState, Skeleton } from "/assets/ui-states.js";
import { CompactMeter } from "/assets/usage-meter.js";   // #3321: the Usage panel's meter, not a second one (its own module: a tab that kept an older usage-dialog.js still links)
import { CliProductMark, cliLabel } from "./cli-picker.js";
import { identityText } from "./account-identity.js";
import { UsageBlock } from "./usage-pool.js";   // AGEND-113: every pool and window an account reports, as the server sends them
import { credentialText, credentialRequestState, credentialStatusText, credentialVerificationTime, credentialRequestHint, removeClaudeCredential } from "./claude-credentials.js";
import { openSignIn, refreshSignIn, signInStore } from "./backend-signin.js";
import { capsOf } from "./cli-caps.js";
import { toast } from "/assets/ui-toast.js";
import { shellStore } from "/assets/app-shell.js";
import { AddAccountDialog, RemoveAccountDialog, SignOutDialog, SIGN_OUT_CLIS, manageWords } from "./accounts-manage.js";   // #3212 PR 2, PR 3
import { machineSignInStore, openMachineSignIn } from "./machine-signin.js";   // #3190 Part 3c
import { KeepAliveControl } from "./accounts-keepalive.js";   // #3292
import { UsageSigninLine } from "./accounts-usage-signin.js";   // M-4298
import { dateTimeText } from "/assets/clock-text.js";   // M-4297
// AGEND-133 (#3521). AGEND-144 (Prism on #3539, P2-5): `VersionLine` is new in #3539's host-install.js. A static named import of it fails to LINK against a retained older host-install.js (a tab or
// cache that still holds #3536's module: "does not provide an export named 'VersionLine'") and takes the whole page with it. A namespace import links with either; the names both modules
// have are read as before, and a copy of host-install.js without the version line simply shows no version line (the Install button and the run are all it ever had).
import * as hostInstall from "./host-install.js";
import { assetUrl } from "/assets/asset-url.js";
const { HostInstallRun, InstallButton, hostInstallStore, hostInstallText, refreshHostInstall, runFor } = hostInstall;
const VersionLine = typeof hostInstall.VersionLine === "function" ? hostInstall.VersionLine : () => null;

register("accounts", {
  en: {
    title: "Accounts", hint: "Each CLI's connections on the AgEnD computer and on paired computers: the default one and named accounts (credential profiles), who uses them and their weekly usage.",
    copies: "Old Claude conversation copies", reviewCopies: "Review copies", copiesTotal: "{0} copies · {1} total",
    copiesReason: "The current account has a newer copy of each conversation below.",
    copiesClean: "Clean up", copiesConfirm: "Clean up this copy? You can restore it for 7 days.",
    copiesKept: "Kept until you restore it", copiesRestore: "Restore", copiesUntil: "Restore by {0}", copiesModified: "Last modified {0}",
    copiesEmpty: "No old copies to clean up.", copiesHeld: "Nothing left to clean up. You can still restore the copies below.", copiesError: "Couldn’t update the list. Review the copies again.",
    loading: "Reading accounts…", failed: "Could not read the accounts.", empty: "No CLI is installed or used by an agent on the AgEnD computer.",
    setupTokenBadge: "Agents: setup-token", usageConnected: "Usage: signed in", usageMissing: "Usage: not signed in",
    usageEnded: "Usage needs a sign-in", signInForUsage: "Sign in for usage",
    def: "Default connection", profile: "Account “{0}”", state_usable: "connected", state_not_signed_in: "not connected", state_reconnect: "needs reconnecting", state_unknown: "not checked",
    state_not_installed: "not installed", state_too_old: "too old",
    usedBy: "used by {0}", usedByNone: "used by no agent", agents: "{0} agents", agent: "1 agent", channels: "{0} ClassicBot rooms", channel: "1 ClassicBot room",
    fleetDefaultTag: "fleet default",
    usageLabel: "Usage", winHours: "{0}h", winDays: "{0}d", winWeek: "7d", winStale: "(stale)",
    signIn: "Connect", signInAgain: "Reconnect", hostCommand: "Connect from chat", hostCommandHint: "This row cannot be connected from the dashboard. Send /login in chat, or ask General.",
    moveHere: "Move agents here", moveTitle: "Move to {0}", moveLead: "Choose the {0} agents and ClassicBot rooms that should use {1}. Each restarts on it when you Save:",
    moveRooms: "ClassicBot rooms",
    updateHint: "{0} needs a newer version before it can be connected from here. Update it on the AgEnD computer:",
    carry_claude: "Claude Code carries its conversation over.", carry_codex: "{0} keeps its conversation.", carry_kiro: "Kiro starts a new conversation, with a handover.",
    moveNone: "Every {0} agent and ClassicBot room already uses this account.", moveStage: "Stage", cancel: "Cancel", current: "now: {0}",
    fleetDefault: "Fleet default for {0} agents", fleetDefaultHint: "Agents that don't choose an account use this one.",
    machine: "On {0}", machineReadOnly: "Read-only here", machineOnline: "online", machineOffline: "offline", machineDefaultTag: "this computer's default",
    machineNoUsage: "—", machineNoUsageHint: "That computer does not report usage.",
    machineCommand: "Connect on that computer", machineCommandHint: "Run this in a terminal on {0}.",
    why_offline: "{0} is offline. Start its Runtime to manage its accounts.",
    why_runtime_old: "{0}'s Runtime is too old to manage accounts from here. Update the Runtime on that computer.",
    why_accounts_off: "The owner of {0} has not allowed account changes from AgEnD. On that computer run: agend-runtime remote-setup accounts on",
    why_switch_unreadable: "{0} did not say whether account changes are allowed. Check its Runtime window.",
    why_not_installed: "Claude Code is not installed on {0}. Install it from Settings → Runtime.",
    why_not_created: "This account was not created by AgEnD's Runtime, so it can only be handled on {0}.",
    why_default_login: "This is the Windows user's own connection on {0}. It is never changed from here: add an account instead.",
    acctLabel: "Account", acctInherit: "Fleet default ({0})", acctInheritDefault: "Fleet default (default connection)", acctNotSignedIn: "{0} — not connected",
    acctHint: "Changing the account restarts the agent. A disconnected account can't be chosen: connect it under Accounts first.",
    acctHintCreate: "The new agent connects with this account from its first start. A disconnected account can't be chosen: connect it under Accounts first.",
    why_cli_old: "{1} on {0} is too old to connect from here (it needs {2} or newer). Update it on that computer.",
    why_cli_missing: "{1} is not installed on {0}.",
    machineOneLogin: "This is the Windows user's one default {1} connection on {0}. Connecting here replaces it; named accounts (+ Add account) are separate and are not affected.",
    acctDefaultBlocked: "This fleet's default for {0} is “{1}”, so an agent follows it unless it names another account.",
    usedPopTitle: "Agents using this account — choose one to open its settings",
  },
  "zh-TW": {
    title: "帳號", hint: "AgEnD 電腦與已配對電腦上各 CLI 的連接：預設連接與具名帳號、誰在使用，以及每週用量。",
    copies: "舊的 Claude 對話副本", reviewCopies: "查看副本", copiesTotal: "{0} 份副本，共 {1}",
    copiesReason: "目前的帳號已有下列對話的較新副本。",
    copiesClean: "清理", copiesConfirm: "要清理這份副本嗎？你可以在 7 天內還原。",
    copiesKept: "保留到你還原為止", copiesRestore: "還原", copiesUntil: "請在 {0} 前還原", copiesModified: "上次修改時間：{0}",
    copiesEmpty: "沒有可清理的舊副本。", copiesHeld: "沒有要清理的副本了。下面的副本仍可還原。", copiesError: "無法更新清單，請重新查看副本。",
    loading: "正在讀取帳號…", failed: "無法讀取帳號。", empty: "AgEnD 電腦上沒有安裝或被 Agent 使用的 CLI。",
    setupTokenBadge: "Agent：setup-token", usageConnected: "用量：已登入", usageMissing: "用量：尚未登入",
    usageEnded: "查看用量需要登入", signInForUsage: "登入以查看用量",
    def: "預設連接", profile: "帳號「{0}」", state_usable: "已連接", state_not_signed_in: "尚未連接", state_reconnect: "需要重新連接", state_unknown: "未確認",
    state_not_installed: "未安裝", state_too_old: "版本太舊",
    usedBy: "使用中：{0}", usedByNone: "沒有 Agent 使用", agents: "{0} 個 Agent", agent: "1 個 Agent", channels: "{0} 個 ClassicBot 房間", channel: "1 個 ClassicBot 房間",
    fleetDefaultTag: "Fleet 預設",
    usageLabel: "用量", winHours: "{0}h", winDays: "{0}天", winWeek: "本週", winStale: "（未更新）",
    signIn: "連接", signInAgain: "重新連接", hostCommand: "從聊天連接", hostCommandHint: "這一列無法從儀表板連接。請在聊天傳 /login，或請 General。",
    moveHere: "移入 Agent", moveTitle: "移到 {0}", moveLead: "選擇要改用 {1} 的 {0} Agent 與 ClassicBot 房間。按「儲存」後，各自會以它重新啟動：",
    moveRooms: "ClassicBot 房間",
    updateHint: "{0} 需要更新到較新的版本，才能從這裡連接。請在 AgEnD 電腦上更新：",
    carry_claude: "Claude Code 會帶著對話過去。", carry_codex: "{0} 保留原本的對話。", carry_kiro: "Kiro 會開新對話並附上交接。",
    moveNone: "所有 {0} Agent 與 ClassicBot 房間都已經使用這個帳號。", moveStage: "加入待儲存", cancel: "取消", current: "目前：{0}",
    fleetDefault: "{0} Agent 的 Fleet 預設帳號", fleetDefaultHint: "沒有指定帳號的 Agent 會使用這個。",
    machine: "在 {0}", machineReadOnly: "這裡只能檢視", machineOnline: "在線", machineOffline: "離線", machineDefaultTag: "這台電腦的預設",
    machineNoUsage: "—", machineNoUsageHint: "那台電腦不回報用量。",
    machineCommand: "在那台電腦上連接", machineCommandHint: "請在 {0} 的終端機執行。",
    why_offline: "{0} 離線了。請先啟動它的 Runtime，才能管理它的帳號。",
    why_runtime_old: "{0} 的 Runtime 太舊，無法從這裡管理帳號。請更新那台電腦上的 Runtime。",
    why_accounts_off: "{0} 的擁有者尚未允許從 AgEnD 變更帳號。請在那台電腦上執行：agend-runtime remote-setup accounts on",
    why_switch_unreadable: "{0} 沒有回報是否允許變更帳號。請檢查它的 Runtime 視窗。",
    why_not_installed: "{0} 上沒有安裝 Claude Code。請從「設定 → Runtime」安裝。",
    why_not_created: "這個帳號不是 AgEnD 的 Runtime 建立的，只能在 {0} 上處理。",
    why_default_login: "這是 {0} 上 Windows 使用者自己的連接，永遠不會從這裡更改：請改用新增帳號。",
    acctLabel: "帳號", acctInherit: "Fleet 預設（{0}）", acctInheritDefault: "Fleet 預設（預設連接）", acctNotSignedIn: "{0}——尚未連接",
    acctHint: "更換帳號會重新啟動 Agent。尚未連接的帳號不能選，請先在「帳號」連接。",
    acctHintCreate: "新 Agent 從第一次啟動就會使用這個帳號。尚未連接的帳號不能選，請先在「帳號」連接。",
    why_cli_old: "{0} 上的 {1} 版本太舊，無法從這裡連接（需要 {2} 或更新）。請在那台電腦上更新它。",
    why_cli_missing: "{0} 上沒有安裝 {1}。",
    machineOneLogin: "這是 {0} 上 Windows 使用者的唯一一個預設 {1} 連接。在這裡連接會取代它；具名帳號（「＋新增帳號」）是分開的，不受影響。",
    acctDefaultBlocked: "這個 Fleet 的 {0} 預設帳號是「{1}」，Agent 除非指定其他帳號，否則會使用它。",
    usedPopTitle: "使用此帳號的 Agent（點擊跳轉設定）",
  },
});
const tx = (k, ...v) => t(`accounts.${k}`, ...v);
/** The reasons that apply to a whole computer (the heading says them once); the others belong to one row. A code a newer server sends that this page does not know is shown as it is. */
const MACHINE_LEVEL = new Set(["offline", "runtime_old", "accounts_off", "switch_unreadable", "not_installed"]);
const reasonText = (code, name, ...more) => { const key = `why_${code}`, text = tx(key, name, ...more); return text === `accounts.${key}` ? String(code) : text; };
/** This view's stylesheet, linked once (a tab opened before an upgrade has an app.css without these rules). */
function linkAccountsCss(doc = typeof document !== "undefined" ? document : null) {
  try {
    if (!doc || !doc.head || doc.querySelector('link[data-accounts-css="1"]')) return;
    const link = doc.createElement("link");
    link.setAttribute("rel", "stylesheet"); link.setAttribute("href", assetUrl("/assets/accounts.css")); link.setAttribute("data-accounts-css", "1");
    doc.head.appendChild(link);
  } catch { /* the view still works without it */ }
}
/** How a Move words what happens to the conversation: the registry says which of the three a CLI is (cli-caps.js: `carry`); these are this page's words for them. */
const CARRY_WORDS = { carries: "carry_claude", keeps: "carry_codex", handover: "carry_kiro" };

export const accountsStore = createStore({ loaded: false, failed: false, view: null });
/**
 * #3313 review P2-7: the server says sign-ins changed (`backend_login`: a sign-in moved, an account was learned, a Keep
 * sign-in alive check finished): a page showing the accounts reads them again, fresh. Listened to once per page. The
 * existing event, so a tab whose cached shell (app-stream.js) predates this still delivers it.
 */
let accountsEventOff = null;
export function listenAccountsEvent() {
  if (accountsEventOff) return;
  const on = appStore.get().streamOn;
  if (typeof on !== "function") return;
  // AGEND-133: the same event moves a dashboard install (started, ended): its run is read again with the accounts, on this one listener.
  window.addEventListener("agend-credentials-changed",()=>{void refreshAccounts({fresh:true});void refreshSignIn();});
  accountsEventOff = on("backend_login", () => { if (accountsStore.get().loaded) { void refreshAccounts({ fresh: true }); void refreshHostInstall(); } }) || (() => {});
}
let reading = null, started = 0, applied = 0;
/** #4957: the usage key generation this page has text for — src/usage/key-generation.ts USAGE_KEYS_GENERATION (a test pins them equal). Its own
 * constant, not an import: a tab that kept an older shared module would fail to link a new named import (#3321). */
const USAGE_KEYS = 5;
/**
 * Read GET /ui/accounts. A read already running is joined — unless `fresh` (#3291 review, Prism P2-4: after a write, the
 * view must come from a read that began after it): then a new read starts, and an older one that answers later never
 * replaces a newer answer. Resolves true only when THIS read's view was applied (#3313 review r2: what a write's follow-up
 * read needs to know).
 */
export function refreshAccounts({ fresh = false } = {}) {
  if (reading && !fresh) return reading;
  const mine = ++started;
  const apply = (next) => { if (mine > applied) { applied = mine; accountsStore.set(next); return true; } return false; };
  const p = fetch(`/ui/accounts?keys=${USAGE_KEYS}`, { credentials: "same-origin", cache: "no-store" })   // #4957: the usage keys this page has text for
    .then(async (r) => { const v = r.ok ? await r.json() : null; return apply({ loaded: true, failed: !v, view: v }) && !!v; })
    .catch(() => { apply({ loaded: true, failed: true, view: accountsStore.get().view }); return false; })
    .finally(() => { if (reading === p) reading = null; });
  reading = p;
  return p;
}
const rowName = (row) => (row.profile ? tx("profile", row.profile) : tx("def"));
const usedText = (row) => {
  const parts = [];
  const n = row.usedBy.agents.length, c = row.usedBy.classic.length;
  if (n) parts.push(n === 1 ? tx("agent") : tx("agents", n));
  if (c) parts.push(c === 1 ? tx("channel") : tx("channels", c));
  return parts.length ? tx("usedBy", parts.join(" · ")) : tx("usedByNone");
};
/** A usage window's name, from its length: "5h" for hours, the week's own word near seven days, else "30d". `fallback`: what a window of unknown length is. */
const winLabel = (u, fallback = "") => {
  const ms = Number(u && u.windowMs);
  if (!(ms > 0)) return fallback;
  const h = ms / 3_600_000;
  if (h < 48) return tx("winHours", Math.max(1, Math.round(h)));
  const d = Math.round(h / 24);
  return d >= 6 && d <= 8 ? tx("winWeek") : tx("winDays", d);
};
/**
 * A window's short name for the usage block's meter ("5h", "本週", "30d", "—"): by its length when the CLI gives one, else by its kind; one number with no window is a dash. The meter itself
 * is the Usage panel's (usage-pool.js).
 */
const usageTag = (w) => (w.kind === "unwindowed" ? "—" : winLabel(w, w.kind === "weekly" ? tx("winWeek") : w.kind === "monthly" ? tx("winDays", 30) : ""));

/**
 * The fleet default's `backend_options` after choosing `profile` (null: none) for `backend`: the whole map, because the
 * defaults write replaces a nested map whole (the Advanced editor relies on that to remove a key). Built on what is
 * already staged, so two CLIs' choices add up in one change; null when it comes back to what is saved.
 */
export function defaultsBackendOptions(saved, staged, backend, profile) {
  const copy = (m) => Object.fromEntries(Object.entries(m && typeof m === "object" ? m : {}).filter(([, o]) => o && typeof o === "object" && !Array.isArray(o)).map(([b, o]) => [b, { ...o }]));
  const out = copy(staged || saved);
  const next = { ...(out[backend] || {}) };
  if (profile) next.credential_profile = profile; else delete next.credential_profile;
  if (Object.keys(next).length) out[backend] = next; else delete out[backend];
  const same = (a, b) => JSON.stringify(Object.keys(a).sort().map((k) => [k, Object.keys(a[k]).sort().map((j) => [j, a[k][j]])]))
    === JSON.stringify(Object.keys(b).sort().map((k) => [k, Object.keys(b[k]).sort().map((j) => [j, b[k][j]])]));
  return same(out, copy(saved)) ? null : out;
}

/** The choices for an agent's Account field: its CLI's shared and named host profiles (signed-out ones listed, not choosable). */
export function accountChoices(view, backend) {
  const cli = view && Array.isArray(view.clis) ? view.clis.find((c) => c.backend === backend) : null;
  if (!cli || !cli.profiles) return null;
  const host = cli.rows.filter((r) => r.scope?.kind === "host");
  return { fleetDefault: cli.fleetDefault, shared: host.find(r => r.profile === null), rows: host.filter(r => r.profile) };
}

/**
 * Settings → Agents → Accounts. `stageAgent(name, inst, patch)` and `stageDefault(backend, profile | null)` stage changes;
 * `openAgent(name)` (#3212 PR 2) opens an agent's own dialog, where its Account is chosen (Remove's Move…).
 */
// Ridge #3321 S08: the host's own group head, beside paired computers' "On <computer>".
register("accounts", {
  en: { onHost: "On the AgEnD computer" },
  "zh-TW": { onHost: "在 AgEnD 電腦上" },
});
// M-4801: the links between an account's row here and its row in AI subscription usage.
// The id both sides share — usage-agents.js `accountAnchor`, kept here too: a tab opened before an upgrade holds its old shared
// modules, and a named import this file needs from them would break the link of all of Settings (#3321 review).
export function accountAnchor(backend, profile) {
  return `account:${backend}:${typeof profile === "string" && profile ? profile : ""}`;
}
register("accounts", {
  en: { viewUsage: "View usage", accountGone: "That account isn't on this computer any more. These are the accounts it has now." },
  "zh-TW": { viewUsage: "查看用量", accountGone: "這台電腦上已經沒有那個帳號。以下是目前的帳號。" },
});
// M-4297: a Team or Enterprise Claude login near its stored end date, in the CLI's words (never that it ended).
register("accounts", {
  en: {
    endsBetween: "This sign-in may end between {0} and {1}. Renewing it does not move those dates. Connect the account again before then.",
    endsUntil: "This sign-in can end at any time until {0}. Renewing it does not move that date. Connect the account again before then.",
  },
  "zh-TW": {
    endsBetween: "這個登入可能在 {0} 到 {1} 之間結束。續期不會改變這些日期。請在那之前重新連接帳號。",
    endsUntil: "這個登入隨時可能結束，最晚在 {0}。續期不會改變這個日期。請在那之前重新連接帳號。",
  },
});
/** M-4297: the row's "may end" note: between the two dates, then (once the first has passed) at any time until the second. */
function loginEndsText(ends, now = Date.now()) {
  const from = new Date(ends?.from), to = new Date(ends?.to);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || now >= to.getTime()) return "";
  return now >= from.getTime() ? tx("endsUntil", dateTimeText(to)) : tx("endsBetween", dateTimeText(from), dateTimeText(to));
}

function TranscriptCopies() {
  const [inventory, setInventory] = useState(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState(null);
  async function request(action, id) {
    if (busy) return;
    setSelected(null);
    setBusy(true);
    setFailed(false);
    try {
      const response = await fetch("/ui/accounts/transcript-copies", {
        method: "POST", credentials: "same-origin", cache: "no-store",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, id }),
      });
      if (!response.ok) throw Error();
      setInventory(await response.json());
    } catch { setFailed(true); setInventory(null); }
    finally { setBusy(false); }
  }
  const size = n => n < 1024 ? n + " B" : n < 1048576 ? (n / 1024).toFixed(1) + " KiB" : (n / 1048576).toFixed(1) + " MiB";
  const count = inventory?.rows.filter(row => !row.until).length;
  return html`<section class="s-account-rows" aria-busy=${busy} data-transcript-copies>
    <div class="s-row s-account-row">
      <div class="s-account-title-bar">
        <strong>${tx("copies")}</strong>
        <button type="button" class="btn btn-sm" disabled=${busy} onClick=${() => request("list")}>${busy ? tx("loading") : tx("reviewCopies")}</button>
      </div>
      <div role="status" class="note">${failed ? tx("copiesError") : !inventory ? null :
        count ? tx("copiesTotal", count, size(inventory.total)) + " · " + tx("copiesReason")
          // M-4665 (#5329 nit): with nothing left to clean but a cleaned copy still listed, the summary must not say there is none.
          : inventory.rows.length ? tx("copiesHeld") : tx("copiesEmpty")}</div>
    </div>
    ${inventory?.rows.map(row => html`<div key=${row.id} class="s-row s-account-row">
      <div class="s-account-title-bar">
        <strong>${row.agent} · ${row.profile} · ${size(row.bytes)}</strong>
        <button type="button" class="btn btn-sm" disabled=${busy} onClick=${() => row.until ? request("restore", row.id) : setSelected(row)}>
          ${tx(row.until ? "copiesRestore" : "copiesClean")}
        </button>
      </div>
      <div class="note">${tx("copiesModified", dateTimeText(new Date(row.modified)))}
        ${row.until === "retained" ? " · " + tx("copiesKept") : row.until ? " · " + tx("copiesUntil", dateTimeText(new Date(row.until))) : null}</div>
    </div>`)}
    ${selected ? html`<${Dialog} title=${tx("copies")} onClose=${() => setSelected(null)} actions=${html`
      <button type="button" class="btn" onClick=${() => setSelected(null)}>${tx("cancel")}</button>
      <button type="button" class="btn btn-primary" onClick=${() => request("clean", selected.id)}>${tx("copiesClean")}</button>`}>
      <p>${selected.agent} · ${selected.profile} · ${size(selected.bytes)}</p><p>${tx("copiesConfirm")}</p>
    </${Dialog}>` : null}
  </section>`;
}

export function AccountsView({ instances, stageAgent, stageDefault, openAgent, rooms, stageClassic, openRoom }) {
  const { loaded, failed, view } = useStore(accountsStore);
  // Settings read its data again (after a Save): so does this view.
  useEffect(() => { if (loaded) void refreshAccounts(); }, [instances]);
  const { structured, login } = useStore(signInStore);
  const machineLogin = useStore(machineSignInStore);   // #3190 Part 3c: the open sign-in dialog of a computer's account
  const [move, setMove] = useState(null);           // { cli, row }
  const [adding, setAdding] = useState(null);       // #3212 PR 2: the card whose + Add account is open; #3190 Part 3c: { cli, machine } for a computer's
  const [removing, setRemoving] = useState(null);   // { cli, row }
  const [signingOut, setSigningOut] = useState(null);   // #3212 PR 3: { cli, row, mode: "signout" | "switch" }
  const [usageFor, setUsageFor] = useState(null);    // M-4801: View usage — { anchor, Dialog }: the usage dialog at that account
  const [gone, setGone] = useState(false);           // M-4801: the panel linked to an account that is not here any more
  const target = useRef("");
  // M-4801 (agy): a revisit draws the cached list first; the target is settled only against this mount's own read.
  const [fresh, setFresh] = useState(false);
  // Loaded when asked (never a static import: see accountAnchor). A tab's older usage-dialog.js opens without the focus.
  const viewUsage = async (anchor) => {
    let mod = null;
    try { mod = await import("/assets/usage-dialog.js"); } catch { mod = null; }
    if (mounted.current && mod && typeof mod.UsageDialog === "function") setUsageFor({ anchor, Dialog: mod.UsageDialog });
  };
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);
  // #3291 review (Prism P2-5 remainder): each dialog this view opens is a new interaction. Add's follow-up (the read,
  // then Sign in) belongs to the interaction it came from: any later one — another Add, a Remove, Move agents — makes it
  // do nothing.
  const interaction = useRef(0);
  const begin = (fn) => (...a) => { interaction.current++; fn(...a); };
  // The sign-in controllers' state too (a sign-in already running disables Sign in, as the old list did).
  useEffect(() => { linkAccountsCss(); listenAccountsEvent(); void refreshAccounts().finally(() => { if (mounted.current) setFresh(true); }); void refreshSignIn(); void refreshHostInstall(); }, []);
  // A sign-in that ends may be another account now: read again.
  const install = useStore(hostInstallStore);
  const phase = `${(login && login.phase) || ""}:${(structured && structured.login && structured.login.phase) || ""}:${machineLogin.phase || ""}:${(install.run && install.run.phase) || ""}`;
  useEffect(() => { if (loaded) void refreshAccounts(); }, [phase]);
  const active = structured && structured.login;
  const machineActive = !!machineLogin.phase && machineLogin.phase !== "done" && !(machineLogin.phase === "failed" && machineLogin.reason);
  // AGEND-203: the login window is one PER BACKEND (login-window-lock.ts) — a sign-in or install on one AI holds only that AI's buttons. `busyBackends` names them; the rest stay pressable:
  //   - the terminal sign-in (`login`, also another tab's) and the structured one (`active`, also another tab's) hold the backend they run on;
  //   - an install or update holds its backend's sign-in buttons, and every Install/Update button (one installer on the host: InstallButton/VersionLine read hostInstallStore themselves);
  //   - a computer's account sign-in (the open dialog) holds the backend the dialog is for (Claude Code's, or Antigravity's).
  // Not here, on purpose: the terminal sign-in is one at a time too, so a second terminal AI (Grok while another is running) is refused by the server (`busy`), which the dialog's cancel flow handles.
  const busyBackends = new Set();
  if (login && login.phase === "running" && login.backend) busyBackends.add(login.backend);
  if (active && active.phase !== "done" && !(active.phase === "failed" && active.reason) && active.backend) busyBackends.add(active.backend);
  if (machineActive) busyBackends.add(machineLogin.backend || "claude-code");   // AGEND-250: the dialog's own backend (a store from an older tab has none: Claude Code, as before)
  if (install.starting) busyBackends.add(install.starting);
  if (install.run && install.run.phase === "running" && install.run.backend) busyBackends.add(install.run.backend);
  const running = (backend) => busyBackends.has(backend);
  // M-4801: the usage panel's "Manage this account" (`/settings/accounts#account:<cli>:<profile>`): that row, scrolled to and
  // focused once the accounts are read; when it is gone, this list with a note — never another account. Every render: a
  // later link to another account (same page) is read too.
  useEffect(() => {
    if (!fresh || !loaded || !view || typeof location === "undefined" || typeof document === "undefined") return;
    let id = "";
    try { id = decodeURIComponent(location.hash.slice(1)); } catch { id = ""; }
    if (!id.startsWith("account:")) { target.current = ""; if (gone) setGone(false); return; }
    if (target.current === id) return;
    target.current = id;
    const el = document.getElementById(id);
    setGone(!el);
    if (!el) return;
    if (typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "center" });
    if (typeof el.focus === "function") el.focus({ preventScroll: true });
  });
  if (!loaded) return html`<section class="s-group s-accounts" aria-label=${tx("title")}>
    <header class="s-auth-section-head"><div><h3>${tx("title")}</h3><p>${tx("hint")}</p></div></header>
    <${Skeleton} variant="cards" lines=${2} label=${tx("loading")} /></section>`;
  // Ridge #3321 S07: a first read that fails keeps the section's heading and says so with Retry (the shared ErrorState).
  if (failed && !view) return html`<section class="s-group s-accounts" aria-label=${tx("title")}>
    <header class="s-auth-section-head"><div><h3>${tx("title")}</h3><p>${tx("hint")}</p></div></header>
    <${ErrorState} message=${tx("failed")} onRetry=${() => void refreshAccounts({ fresh: true })} /></section>`;
  const clis = (view && view.clis) || [];
  return html`<section class="s-group s-accounts" aria-label=${tx("title")}>
    <header class="s-auth-section-head"><div><h3>${tx("title")}</h3><p>${tx("hint")}</p></div></header>
    ${gone ? html`<p class="note s-account-gone" role="status">${tx("accountGone")}</p>` : null}
    ${!clis.length ? html`<p class="note">${tx("empty")}</p>` : clis.map((cli) => html`<${Card} key=${cli.backend} cli=${cli} running=${running(cli.backend)} openAgent=${openAgent} onMove=${begin((row) => setMove({ cli, row }))} stageDefault=${stageDefault}
      onAdd=${begin((machine) => setAdding(machine ? { cli, machine } : cli))} onRemove=${begin((row) => setRemoving({ cli, row }))} onSignIn=${begin((target) => (target.machine ? openMachineSignIn(target) : openSignIn(target)))}
      onSignOut=${begin((row, mode) => setSigningOut({ cli, row, mode }))} onViewUsage=${(row) => void viewUsage(accountAnchor(row.backend || cli.backend, row.profile))} />`)}
    <${TranscriptCopies} />
    ${usageFor ? html`<${usageFor.Dialog} owner="settings-accounts" focus=${usageFor.anchor} onClose=${() => setUsageFor(null)} />` : null}
    ${move ? html`<${MoveDialog} cli=${move.cli} row=${move.row} instances=${instances} stageAgent=${stageAgent} rooms=${rooms} stageClassic=${stageClassic} onClose=${() => setMove(null)} />` : null}
    ${adding ? html`<${AddAccountDialog} cli=${adding.machine ? adding.cli : adding} machine=${adding.machine || null} label=${cliLabel((adding.machine ? adding.cli : adding).backend)} onClose=${() => setAdding(null)}
      onAdded=${(name) => { const mine = ++interaction.current, a = adding; void (a.machine ? machineAdded(a.machine, name, () => mounted.current && interaction.current === mine, a.cli.backend) : accountAdded(a.backend, name, () => mounted.current && interaction.current === mine)); }} />` : null}
    ${signingOut ? html`<${SignOutDialog} cli=${signingOut.cli} row=${signingOut.row} mode=${signingOut.mode} label=${cliLabel(signingOut.cli.backend)}
      onClose=${() => setSigningOut(null)} onMove=${(user) => moveUser(signingOut.cli.backend, user, openAgent, openRoom)}
      onDone=${() => { const s = signingOut, mine = ++interaction.current; void signedOut(s, () => mounted.current && interaction.current === mine); }} />` : null}
    ${removing ? html`<${RemoveAccountDialog} cli=${removing.cli} row=${removing.row} label=${cliLabel(removing.cli.backend)} onClose=${() => setRemoving(null)}
      onRemoved=${() => void refreshAccounts({ fresh: true })} onMove=${(user) => moveUser(removing.cli.backend, user, openAgent, openRoom)} canMoveRooms=${typeof openRoom === "function"} />` : null}
  </section>`;
}

/**
 * After + Add account: the view read again (a read begun after the write), then Sign in at once where the dashboard can
 * sign it in (else its row shows the host command) — only while this is still the person's current interaction
 * (`current()`: the view on screen, no dialog opened since) and no other dialog is open on the page.
 */
async function accountAdded(backend, name, current) {
  await refreshAccounts({ fresh: true });
  if (!current() || shellStore.get().dialog) return;
  const v = accountsStore.get().view, cli = v && Array.isArray(v.clis) ? v.clis.find((c) => c.backend === backend) : null;
  const row = cli ? cli.rows.find((r) => r.scope && r.scope.kind === "host" && r.profile === name) : null;
  if (row && row.signIn) { toast(manageWords.added(name), true); openSignIn({ backend, profile: name }); }
  else toast(manageWords.addedHost(name), true);
}
/**
 * #3190 Part 3c: after + Add account on a computer: the server only checked the name (the folder is made by that computer's Runtime when the first sign-in starts), so
 * Sign in opens at once for the new name — while this is still the person's current interaction and no other dialog is open.
 */
async function machineAdded(machine, name, current, backend) {
  await refreshAccounts({ fresh: true });
  if (!current() || shellStore.get().dialog) return;
  openMachineSignIn({ machine, profile: name, ...(backend ? { backend } : {}) });
}
/**
 * #3212 PR 3: after Sign out — the view and the sign-ins read again (reads begun after it); Switch account then opens
 * Sign in for the same CLI's default sign-in, while that is still the person's current interaction and no other dialog
 * is open.
 */
async function signedOut({ cli, row, mode }, current) {
  await Promise.all([refreshAccounts({ fresh: true }), refreshSignIn()]);
  if (mode !== "switch" || !current() || shellStore.get().dialog) return;
  openSignIn({ backend: cli.backend, ...(row.profile ? { profile: row.profile } : {}) });
}
/** Remove's Move…: an agent's own dialog (its Account field), or the card's fleet-default selector. */
function moveUser(backend, user, openAgent, openRoom) {
  if (user.kind === "agent" && typeof openAgent === "function") { openAgent(user.name); return; }
  // M-2909: a ClassicBot room's account is chosen in its own settings (Runtime & model → Account).
  if (user.kind === "room" && typeof openRoom === "function") { openRoom(user.key); return; }
  if (user.kind === "default" && typeof document !== "undefined") {
    const sel = document.querySelector(`.s-account-card[data-backend="${backend}"] .s-account-default select`);
    if (sel) { sel.scrollIntoView?.({ block: "center" }); sel.focus(); }
  }
}

function Card({ cli, running, openAgent, onMove, stageDefault, onAdd, onRemove, onSignIn, onSignOut, onViewUsage }) {
  const [picked, setPicked] = useState(undefined);   // a staged fleet default, shown until Save reads it back
  useEffect(() => setPicked(undefined), [cli.fleetDefault]);
  const host = cli.rows.filter((r) => r.scope && r.scope.kind === "host");
  const machines = new Map();
  for (const r of cli.rows) if (r.scope && r.scope.kind === "machine") { const k = r.scope.id; if (!machines.has(k)) machines.set(k, { scope: r.scope, rows: [] }); machines.get(k).rows.push(r); }
  const signedIn = host.filter((r) => r.profile && r.state !== "not_signed_in");
  // AGEND-133: a CLI with no account card of its own (OpenCode) is listed only to be installed: its state, Install, and the install's progress and verdict.
  if (cli.installOnly) {
    const row = host[0];
    return html`<div class="card s-account-card s-account-install-only" data-backend=${cli.backend}>
      <div class="s-account-head"><${CliProductMark} id=${cli.backend} size=${24} /><strong>${cliLabel(cli.backend)}</strong></div>
      <div class="s-account-rows"><${InstallOnlyRow} row=${row} running=${running} /></div></div>`;
  }
  return html`<div class="card s-account-card" data-backend=${cli.backend}>
    <div class="s-account-head"><${CliProductMark} id=${cli.backend} size=${24} /><strong>${cliLabel(cli.backend)}</strong>
      ${cli.profiles && typeof onAdd === "function" ? html`<button type="button" class="btn btn-sm s-account-add" onClick=${() => onAdd()}>${manageWords.add()}</button>` : null}</div>
    ${/* Ridge #3321 S08: beside paired computers' "On <computer>" groups, the host's rows are named as the host's too. */ ""}
    ${machines.size && host.length ? html`<div class="s-account-machine-head s-account-host-head"><strong>${tx("onHost")}</strong></div>` : null}
    <div class="s-account-rows">${host.map((row) => html`<${Row} key=${row.profile || ""} cli=${cli} row=${row} running=${running} openAgent=${openAgent} onMove=${onMove} onRemove=${onRemove} onSignIn=${onSignIn} onSignOut=${onSignOut} onViewUsage=${onViewUsage} />`)}</div>
    ${[...machines.values()].map((m) => html`<${MachineSection} key=${m.scope.id} cli=${cli} m=${m} running=${running} openAgent=${openAgent} onAdd=${onAdd} onSignIn=${onSignIn} onSignOut=${onSignOut} onRemove=${onRemove} />`)}
    ${cli.profiles && typeof stageDefault === "function" ? html`<label class="field s-account-default"><span>${tx("fleetDefault", cliLabel(cli.backend))}</span>
      <select value=${(picked !== undefined ? picked : cli.fleetDefault) || ""} onChange=${(e) => { setPicked(e.target.value || null); stageDefault(cli.backend, e.target.value || null); }}>
        <option value="">${tx("def")}</option>
        ${signedIn.map((r) => html`<option value=${r.profile}>${r.profile}</option>`)}
        ${cli.fleetDefault && !signedIn.some((r) => r.profile === cli.fleetDefault) ? html`<option value=${cli.fleetDefault}>${cli.fleetDefault}</option>` : null}
      </select><small class="note">${tx("fleetDefaultHint")}</small></label>` : null}
  </div>`;
}

/** AGEND-133: the row of a CLI that has no sign-in to show (OpenCode): not installed → Install; the install's progress and verdict under it. */
function InstallOnlyRow({ row, running }) {
  const state = useStore(hostInstallStore);
  const run = runFor(state, row.backend);
  const installingNow = !!run && run.phase === "running";
  const canInstall = row.state === "not_installed" && !!row.install;
  return html`<div class="s-row s-account-row" data-account="default">
    <div class="s-account-title-bar">
      <div class="s-account-title-left"><span class=${`tag s-auth-state is-${row.state || "unknown"}`}>${installingNow ? hostInstallText(run.mode === "update" ? "updating" : "installing") : tx(row.reconnect ? "state_reconnect" : `state_${row.state || "unknown"}`)}</span></div>
      <span class="s-actions">${canInstall ? html`<${InstallButton} backend=${row.backend} blocked=${running} />` : null}</span>
    </div>
    ${canInstall && !run ? html`<p class="note s-account-why">${hostInstallText("notInstalled")}</p>` : null}
    <${VersionLine} row=${row} label=${cliLabel(row.backend)} blocked=${running} />
    <${HostInstallRun} backend=${row.backend} label=${cliLabel(row.backend)} />
  </div>`;
}

/**
 * #3190 Part 3c: one paired computer's accounts under its name: online or not, why nothing can be changed there when that is so (said once, for the whole
 * computer), + Add account where its Runtime will take one, and its rows.
 */
function MachineSection({ cli, m, running, openAgent, onAdd, onSignIn, onSignOut, onRemove }) {
  const level = m.rows.map((r) => r.scope.readOnlyReason).find((code) => code && MACHINE_LEVEL.has(code));
  const online = !!m.scope.online;
  return html`<div class="s-account-machine" data-machine=${m.scope.id}>
    <div class="s-account-machine-head"><strong>${tx("machine", m.scope.name)}</strong>
      <span class=${`tag s-auth-state is-${online ? "usable" : "unknown"}`}>${online ? tx("machineOnline") : tx("machineOffline")}</span>
      ${cli.profiles && cli.machineProfiles !== false && !level && !m.rows.some((r) => r.scope.namedAccounts === false) && typeof onAdd === "function" ? html`<button type="button" class="btn btn-sm s-account-add" disabled=${running} onClick=${() => onAdd(m.scope)}>${manageWords.add()}</button>` : null}</div>
    ${level ? html`<p class="note s-account-why" role="status">${reasonText(level, m.scope.name)}</p>` : null}
    ${m.rows.map((row) => html`<${Row} key=${`m:${m.scope.id}:${row.profile || ""}`} cli=${cli} row=${row} running=${running} openAgent=${openAgent} onSignIn=${onSignIn} onSignOut=${onSignOut} onRemove=${onRemove} />`)}
  </div>`;
}

/**
 * "used by …" (#3212 box layout): a pill. When agents use the account it is a `Menu` (ui-menu.js: arrow keys, Enter, Esc, closes on a click outside,
 * placed clear of the window's edge): one item per agent, and choosing one opens that agent's own settings (`openAgent`). Nobody using it: just the pill.
 */
function UsedBy({ row, label, openAgent }) {
  const agents = row.usedBy.agents;
  if (!agents.length) return html`<span class="tag s-account-used">${label}</span>`;
  const items = [{ key: "title", heading: true, label: tx("usedPopTitle") },
    ...agents.map((name) => ({ key: name, label: name, disabled: typeof openAgent !== "function", onSelect: () => openAgent(name) }))];
  return html`<${Menu} cls="s-account-used-menu" items=${items} label=${label} fit=${true} triggerClass="tag s-account-used has-users"
    trigger=${html`<span>${label}</span><${Icon} name="chevron" size=${12} />`} />`;
}

function Row({ cli, row, onMove, onRemove, onSignIn = openSignIn, onSignOut, onViewUsage, openAgent, running = false, readOnly = false }) {
  // #3212 PR 3: a signed-in account of a CLI whose own logout the dashboard runs; Switch account on the default sign-in.
  // #3190 Part 3c: a computer's row is changed only where its Runtime allows it (`signIn`); never its default (the Windows user's own sign-in), never Move or Switch.
  const machine = row.scope && row.scope.kind === "machine" ? row.scope : null;
  // AGEND-124: the computer's OWN login of a CLI whose Runtime signs it out (Antigravity: `signOutOwn`) is signed out from here too; Claude Code's never is.
  const manageable = !machine || (row.signIn && (!!row.profile || row.signOutOwn === true));
  const managed=!!row.credentialUnavailable||row.credential?.source==="managed";
  const canSignOut = !row.envSetupToken && !managed && manageable && typeof onSignOut === "function" && row.state === "usable" && SIGN_OUT_CLIS.has(row.backend);
  const who = managed ? "" : identityText(row.identity);
  // AGEND-133 (#3521): a CLI that is not installed on the host gets Install on its default row (the server looks up the command; the page sends the CLI's id).
  const canInstall = !machine && !row.profile && row.state === "not_installed" && !!row.install;
  const installState = useStore(hostInstallStore);
  const installRun = !machine && !row.profile ? runFor(installState, row.backend) : null;
  const installingNow = !!installRun && installRun.phase === "running";
  // Every pool and every window the account reports, as the server gives them (accounts-view.ts `accountUsage`); the page lays them out, it does not pick.
  const usageGroups = (!managed || row.usageSignin?.meterSource) && Array.isArray(row.usageGroups) ? row.usageGroups.filter((g) => g && Array.isArray(g.windows) && g.windows.length) : [];
  const why = machine && machine.readOnlyReason && !MACHINE_LEVEL.has(machine.readOnlyReason) ? reasonText(machine.readOnlyReason, machine.name, cliLabel(row.backend), (capsOf(row.backend) && capsOf(row.backend).structuredMinVersion) || "") : "";
  // Four layers in one box: the title bar (name, state, default tag · the buttons), the meta bar (who, used by), the usage block (every pool and window it reports) and Keep connection alive as the box's foot.
  // M-4801: this host's row is the usage panel's "Manage this account" target (its id) and links back with View usage.
  const anchor = machine ? null : accountAnchor(row.backend || cli.backend, row.profile);
  const canViewUsage = !!anchor && typeof onViewUsage === "function" && row.state !== "not_signed_in" && row.state !== "not_installed";
  const canSwitch = canSignOut && !machine && !row.profile && !!row.signIn;
  const canManagedRemove = managed && !!row.credential?.kind;
  const canNamedRemove = manageable && !!row.profile && typeof onRemove === "function";
  const earlyMenuItems = [
    canSwitch ? { key: "switch", label: manageWords.switchAccount(), icon: "refresh", itemClass: "s-account-switch", disabled: running, onSelect: () => onSignOut(row, "switch") } : null,
    canManagedRemove ? { key: "remove-managed", label: credentialText("remove"), icon: "trash", danger: true, itemClass: "s-account-remove-managed", disabled: running, onSelect: () => removeClaudeCredential(row.profile) } : null,
    canNamedRemove ? { key: "remove", label: manageWords.remove(), icon: "trash", danger: true, itemClass: "s-account-remove", onSelect: () => onRemove(row) } : null,
  ].filter(Boolean);
  const menuItems = [
    ...earlyMenuItems,
    canSignOut ? { key: "signout", label: manageWords.signOut(), icon: "close", danger: true, divider: earlyMenuItems.length > 0, itemClass: "s-account-signout", disabled: running, onSelect: () => onSignOut(row, "signout") } : null,
  ].filter(Boolean);
  return html`<div class="s-row s-account-row" data-account=${row.profile || "default"} id=${anchor || undefined} tabIndex=${anchor ? -1 : undefined}>
    <div class="s-account-title-bar">
      <div class="s-account-title-left"><strong>${rowName(row)}</strong>
        <span class=${`tag s-auth-state is-${managed?(credentialRequestState(row.credential)==="verified"?"usable":credentialRequestState(row.credential)==="needs-replacement"?"not_signed_in":"unknown"):row.state || "unknown"}`}>${managed?(row.credential?.kind?credentialStatusText(row.credential):tx("state_not_signed_in")):installingNow ? hostInstallText(installRun.mode === "update" ? "updating" : "installing") : tx(row.reconnect ? "state_reconnect" : `state_${row.state || "unknown"}`)}</span>
        ${row.usedBy.fleetDefault && cli.profiles ? html`<span class="tag s-account-default-tag">${machine ? tx("machineDefaultTag") : tx("fleetDefaultTag")}</span>` : null}</div>
      ${readOnly ? null : html`<span class="s-actions">
        ${canInstall ? html`<${InstallButton} backend=${row.backend} blocked=${running} />` : null}
        ${row.signIn && typeof onSignIn === "function" ? html`<button type="button" class=${row.state === "not_signed_in" ? "btn btn-sm btn-primary" : "btn btn-sm"} disabled=${running} onClick=${() => onSignIn({ backend: row.backend, ...(row.profile ? { profile: row.profile } : {}), ...(machine ? { machine } : {}),...(managed?{method:row.credential?.kind==="setup-token"?"oauth":"api"}:{}) })}>${row.credential?.kind?credentialText("replace"):row.envSetupToken ? tx("signInForUsage") : row.state === "usable" ? tx("signInAgain") : tx("signIn")}</button>` : null}
        ${!machine && cli.profiles && row.state !== "not_signed_in" && row.state !== "not_installed" && typeof onMove === "function" ? html`<button type="button" class="btn btn-sm" onClick=${() => onMove(row)}>${tx("moveHere")}</button>` : null}
        ${canViewUsage ? html`<button type="button" class="btn btn-sm btn-ghost s-account-view-usage" onClick=${() => onViewUsage(row)}>${tx("viewUsage")}</button>` : null}
        ${menuItems.length ? html`<${Menu} cls="s-account-menu" fit=${true} label=${t("app.more")} items=${menuItems} />` : null}
      </span>`}
    </div>
    <div class="s-account-meta-bar">
      ${row.envSetupToken ? html`<span class="tag">${tx("setupTokenBadge")}</span>
        <span class="tag" data-usage-subscription>${tx(row.usageSubscription === "connected" ? "usageConnected" : row.usageSubscription === "ended" ? "usageEnded" : "usageMissing")}</span>` : null}
      ${managed?html`<span class="tag">${row.credential?.kind?credentialText(row.credential.kind==="setup-token"?"tokenTag":"apiTag"):tx("state_not_signed_in")}</span>`:null}
      ${managed&&credentialVerificationTime(row.credential)?html`<small data-credential-verified-at>${credentialVerificationTime(row.credential)}</small>`:null}
      ${who ? html`<span class="tag s-account-identity">${who}</span>` : null}
      <${UsedBy} row=${row} label=${usedText(row)} openAgent=${openAgent} />
      ${machine ? html`<small class="s-account-usage is-none" title=${tx("machineNoUsageHint")}>${tx("machineNoUsage")}</small>` : null}
    </div>
    ${!managed && !machine && !row.reconnect && row.loginEnds && loginEndsText(row.loginEnds) ? html`<p class="note s-account-ends" data-login-ends>${loginEndsText(row.loginEnds)}</p>` : null}
    ${managed && !row.usageSignin?html`<p class="note">${credentialText("usage")}</p>`:null}
    ${managed&&credentialRequestHint(row.credential)?html`<p class="note" data-credential-request-hint>${credentialRequestHint(row.credential)}</p>`:null}
    ${managed && !readOnly && row.usageSignin ? html`<${UsageSigninLine} row=${row} blocked=${running} onSaved=${() => refreshAccounts({ fresh: true })} />` : null}
    ${usageGroups.length ? html`<${UsageBlock} groups=${usageGroups} stale=${row.usageStale === true} staleInfo=${row.usageStaleInfo} tagOf=${usageTag} label=${tx("usageLabel")} staleText=${tx("winStale")} />` : null}
    ${why ? html`<p class="note s-account-why">${why}</p>` : null}
    ${canInstall && !installRun ? html`<p class="note s-account-why">${hostInstallText("notInstalled")}</p>` : null}
    ${machine && capsOf(row.backend) && capsOf(row.backend).runtimeDefaultLogin && !row.profile && row.signIn && !readOnly ? html`<p class="note s-account-why">${tx("machineOneLogin", machine.name, cliLabel(row.backend))}</p>` : null}
    ${!readOnly && !machine && !row.signIn && row.update && row.state !== "too_old" ? html`<p class="note s-account-why">${tx("updateHint", cliLabel(row.backend))} <code>${row.update}</code></p>` : null}
    ${!machine && !row.profile && !readOnly ? html`<${VersionLine} row=${row} label=${cliLabel(row.backend)} blocked=${running} />` : null}
    ${!machine && !row.profile ? html`<${HostInstallRun} backend=${row.backend} label=${cliLabel(row.backend)} />` : null}
    ${!readOnly && !row.signIn && row.hostCommand ? html`<details class="s-host-cli-help"><summary>${machine ? tx("machineCommand") : tx("hostCommand")}</summary><p class="note">${machine ? tx("machineCommandHint", machine.name) : tx("hostCommandHint")}</p>${machine ? html`<p class="s-host-cli-command"><code>${row.hostCommand}</code></p>` : null}</details>` : null}
    ${!managed && !readOnly && row.keepAlive && row.state !== "not_installed" && (!row.scope || row.scope.kind === "host") ? html`<${KeepAliveControl} row=${row} onSaved=${() => refreshAccounts({ fresh: true })} />` : null}
  </div>`;
}

/**
 * The CLI's agents and (M-2909) ClassicBot rooms not on this account; the chosen ones are staged onto it (Settings' Save
 * applies them — a room through its own PATCH, as its settings would). An older server sends no `rooms`: agents only.
 */
function MoveDialog({ cli, row, instances, stageAgent, rooms, stageClassic, onClose }) {
  const others = cli.agents.filter((a) => a.profile !== row.profile && instances && Object.hasOwn(instances, a.name));
  const roomList = typeof stageClassic === "function" && rooms ? (cli.rooms || []).filter((r) => r.profile !== row.profile && Object.hasOwn(rooms, r.key) && rooms[r.key]) : [];
  const [chosen, setChosen] = useState(() => new Set());
  const [chosenRooms, setChosenRooms] = useState(() => new Set());
  const label = rowName(row);
  const stage = () => {
    for (const name of chosen) {
      const inst = instances[name];
      const opts = { ...(inst.backend_options || {}) };
      opts[cli.backend] = { ...(opts[cli.backend] || {}), credential_profile: row.profile ?? "default" };
      stageAgent(name, inst, { backend_options: opts });
    }
    for (const key of chosenRooms) {
      const room = rooms[key];
      const own = room.backend_options && typeof room.backend_options === "object" && !Array.isArray(room.backend_options) ? room.backend_options : {};
      stageClassic({ key, ...room }, { backend_options: { ...own, [cli.backend]: { ...(own[cli.backend] || {}), credential_profile: row.profile ?? "default" } } });
    }
    onClose();
  };
  const toggle = (set) => (id, on) => set((s) => { const n = new Set(s); if (on) n.add(id); else n.delete(id); return n; });
  const roomName = (key) => (rooms && rooms[key] && (rooms[key].name || rooms[key].display_name)) || key;
  return html`<${Dialog} title=${tx("moveTitle", label)} onClose=${onClose} actions=${html`<button type="button" class="btn" onClick=${onClose}>${tx("cancel")}</button>
    <button type="button" class="btn btn-primary" disabled=${!chosen.size && !chosenRooms.size} onClick=${stage}>${tx("moveStage")}</button>`}>
    ${!others.length && !roomList.length ? html`<p class="note">${tx("moveNone", cliLabel(cli.backend))}</p>` : html`<p>${tx("moveLead", cliLabel(cli.backend), label)}</p>
      <p class="note">${tx(CARRY_WORDS[capsOf(cli.backend)?.carry] || "carry_claude", cliLabel(cli.backend))}</p>
      ${others.length ? html`<ul class="s-account-move">${others.map((a) => html`<li><label class="check"><input type="checkbox" checked=${chosen.has(a.name)}
        onChange=${(e) => toggle(setChosen)(a.name, e.target.checked)} />
        <span>${a.name}</span><small class="note">${tx("current", a.profile || tx("def"))}</small></label></li>`)}</ul>` : null}
      ${roomList.length ? html`<p class="s-account-move-head"><strong>${tx("moveRooms")}</strong></p><ul class="s-account-move s-account-move-rooms">${roomList.map((r) => html`<li><label class="check"><input type="checkbox" checked=${chosenRooms.has(r.key)}
        onChange=${(e) => toggle(setChosenRooms)(r.key, e.target.checked)} />
        <span>${roomName(r.key)}</span><small class="note">${tx("current", r.profile || tx("def"))}</small></label></li>`)}</ul>` : null}`}
  </${Dialog}>`;
}

/**
 * The Agent dialog's Account field (host agents of a CLI with credential profiles). `value`: the agent's own profile
 * ("" = it names none and follows the fleet default). A signed-out account is listed but disabled.
 */
export function AccountSelect({ id, backend, value, onChange, creating = false, disabled = false }) {
  const { loaded, view } = useStore(accountsStore);
  useEffect(() => { if (!loaded) void refreshAccounts(); }, []);
  const choices = accountChoices(view, backend);
  if (!choices) return null;
  const inherit = choices.fleetDefault ? tx("acctInherit", choices.fleetDefault) : tx("acctInheritDefault");
  return html`<div class="field s-account-select"><label for=${id}>${tx("acctLabel")}</label>
    <select id=${id} value=${value || ""} disabled=${disabled} onChange=${(e) => onChange(e.target.value)}>
      <option value="">${inherit}</option>
      ${choices.shared ? html`<option value="default" disabled=${choices.shared.state === "not_signed_in" && value !== "default"}>${tx("def")}</option>` : null}
      ${choices.rows.map((r) => html`<option value=${r.profile} disabled=${r.state === "not_signed_in" && r.profile !== value}>${r.state === "not_signed_in" ? tx("acctNotSignedIn", r.profile) : r.profile}</option>`)}
    </select>
    <p class="note">${tx(creating ? "acctHintCreate" : "acctHint")}${choices.fleetDefault ? ` ${tx("acctDefaultBlocked", cliLabel(backend), choices.fleetDefault)}` : ""}</p></div>`;
}
