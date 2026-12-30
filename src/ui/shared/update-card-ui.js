// M-3770 slice 1.4 (design #4480 §3.1, §3.2, §4.1, §6): the one update card on the web — its line on the banner, its
// answers (Update when idle, Pick a time, Not now, Update now, Cancel), the pre-flight result ("Updates on this
// machine"), and Settings → Version and update's controls (when not to update; Advanced: pin, longest wait). A module of
// its own (the module-skew rule): app-update.js and settings-update.js import it; an older cached copy of either simply
// does not show the card (it never meets a missing export). The server's words: GET /ui/update's `card` and `preflight`
// (S-234 / S-235 / S-236), POST /ui/update/answer, PUT /api/settings/fleet/updates.
import { html, useEffect, useState } from "./app-html.js";
import { register, t } from "./app-i18n.js";
import { confirmDialog } from "./ui-confirm.js";
import { Dialog } from "./ui-dialog.js";
import { toast } from "./ui-toast.js";
import { Icon } from "./ui-icons.js";
import { dateTimeText, zoneWallClock } from "./clock-text.js";

register("updatecard", {
  en: {
    ready: "AgEnD {0} is ready.",
    continues: "Your work continues.",
    backPhase1: "Your work continues; if the new version won't start, AgEnD tries to roll back to {0}.",
    noWayBack: "Your work continues; this setup needs AgEnD restarted by hand, so check on it after the update.",
    howTo: "How to update", pressOnlyLine: "AgEnD can't update itself here; update it by hand.", sep: ", ", more: " and {0} more",
    whenIdle: "Update when idle", pickTime: "Pick a time", notNow: "Not now", updateNow: "Update now", cancel: "Cancel",
    waiting: "Updating to {0} as soon as your agents are idle.", waitingFor: "Waiting for: {0}", waitingSince: "Waiting since {0}",
    scheduled: "Updating to {0} at {1}, when your agents are idle.", notNowUntil: "You chose Not now. The card comes back on {0}.",
    waitingShort: "AgEnD updates when idle", scheduledShort: "AgEnD updates {0}", foldOpen: "Change", foldClose: "Hide",
    starting: "Starting the update to {0}…", cantTitle: "AgEnD can't update itself here.",
    nowTitle: "Update AgEnD to {0} now?", nowBody: "{0} agents are working ({1}). They stop for a few minutes while AgEnD restarts. Some may need you to tell them to continue afterwards.", nowBodyOne: "1 agent is working ({1}). It stops for a few minutes while AgEnD restarts. You may need to tell it to continue afterwards.",
    nowBodyIdle: "AgEnD restarts for a few minutes; your agents pick up where they were.", nowGo: "Update now",
    pickTitle: "When should AgEnD update?", pickTonight: "Tonight", pickMorning: "Tomorrow morning", pickOther: "Another time", pickDay: "Day", pickAt: "Time",
    pickHint: "It still waits until your agents are idle at that time. Within the next 7 days.", pickGo: "Schedule", pickBad: "Pick a time in the next 7 days.",
    pickPaused: "That time is in a \"Don't update during\" window, so the update can start at {0} at the earliest.",
    pickPausedAsk: "That time is in a \"Don't update during\" window longer than the \"Longest wait for idle\" ({0} hours). The window ends {1}. You'll be asked to choose a time again.",
    pickPausedAskOne: "That time is in a \"Don't update during\" window longer than the \"Longest wait for idle\" (1 hour). The window ends {1}. You'll be asked to choose a time again.",
    pickPausedAskOpen: "That time is in a \"Don't update during\" window longer than the \"Longest wait for idle\" ({0} hours). You'll be asked to choose a time again.",
    pickPausedAskOpenOne: "That time is in a \"Don't update during\" window longer than the \"Longest wait for idle\" (1 hour). You'll be asked to choose a time again.",
    changed: "The update changed while you were looking. Here it is again.", running: "An update is already running.",
    failedAnswer: "That didn't work: {0}",
    loginPathMissing: "Your login shell cannot find AgEnD. On the AgEnD computer, run {0}.",
    loginPathDifferent: "Your login shell selects a different launcher. On the AgEnD computer, run {0}.",
    loginPathNvm: " nvm default is {0}. This copy is installed under Node {1}.",
    loginPathUnavailable: "The PATH check didn't finish this time. Run `agend doctor` in a terminal to check.",
    machine: "Updates on the AgEnD computer", self: "AgEnD can update itself here.", adminOnly: "Updates here need you:",
    stop: "AgEnD can't update here until this is fixed.", notChecked: "not checked yet", checking: "Not checked yet: it's checked when AgEnD starts and once a day.",
    pauseTitle: "Don't update during", pauseHint: "Days and hours when AgEnD never updates (a waiting update waits for the window to end).",
    pauseAdd: "Add a time", pauseRemove: "Remove", from: "From", to: "To", endOfDay: "End of day", save: "Save", saved: "Saved.", saveFailed: "Couldn't save: {0}",
    noChange: "Nothing changed.", readFailed: "Couldn't read the update settings, so they can't be changed here right now.", readRetry: "Try again",
    settingsLabel: "When AgEnD updates", pending: "Waiting for confirmation: this lets updates go ahead sooner.", applied: "Confirmed and saved.",
    advanced: "Advanced", pin: "Pin to a version", pinHint: "No update is offered while a version is pinned. Leave empty for none.",
    compatibility: "Automatic compatibility updates",
    compatibilityHint: "If Claude Code has a serious compatibility issue, AgEnD updates on your channel after waiting up to six hours for the Fleet to go idle. AgEnD also updates outdated Codex versions. Pinning AgEnD pauses both updates.",
    maxWait: "Longest wait for idle (hours)", maxWaitHint: "After this, AgEnD asks again instead of waiting (1–168, default 24).",
    days: "Sun,Mon,Tue,Wed,Thu,Fri,Sat",
    c_checkout: "AgEnD runs from a source checkout, not from an install npm updates. Update it with git.",
    c_other_copy: "Another copy of AgEnD ({path}) is the one npm would update, not the one running. Run the fleet from the global install.",
    c_path_shadow: "Another agend on the PATH ({path}) would run instead of this one. Remove it or fix the PATH.",
    c_unreadable: "AgEnD can't read where it's installed right now. Try again in a minute.",
    c_shared_home: "Another AgEnD install uses the same home folder. Give each its own home, or remove one.",
    c_unknown_owner: "AgEnD can't prove which install runs this fleet. Restart it as a service and check again.",
    c_other_install: "Another AgEnD install lives under this user. Updating one could affect the other.",
    c_not_service: "AgEnD isn't running as a service, so it can't bring itself back after an update.",
    c_service_unknown: "AgEnD can't confirm that its service will bring it back after an update.",
    notAllChecked: "Some checks haven't run yet; they run when AgEnD starts and once a day.",
    c_linger_off: "AgEnD stops when the {user} account signs out, so it can't restart itself. To fix it, run `sudo loginctl enable-linger {user}`.",
    c_system_unit_not_root: "AgEnD runs as a system service; updating it needs root.",
    c_unit_reload_pending: "The service definition changed and hasn't been reloaded. Run `systemctl --user daemon-reload`.",
    c_no_write: "Updating needs write access to {path}. Run `sudo agend update` in a terminal on the computer AgEnD runs on, or reinstall with the one-line installer.",
    c_linked: "This AgEnD is linked from a development folder ({path}); an update replaces the link.",
    c_vendored: "This AgEnD sits inside another project ({path}).",
    c_low_disk: "Updating needs about {need} free on {path}; there's {have}.",
    c_npm_unreachable: "The update source can't be reached from the AgEnD computer (network or proxy).",
    c_rehearsal: "A rehearsal or test is running here; updates wait until it ends.",
    c_update_running: "An update is already running.",
    c_container: "AgEnD runs in a container; update the image.",
    c_windows_runtime: "This computer's AgEnD Runtime updates itself.",
    c_node_too_old: "AgEnD {0} needs Node {needs}; the AgEnD computer has {node}.",
    c_other: "A check didn't pass ({0}).",
    fixIt: "Keep AgEnD running after sign-out", fixing: "Turning it on…", fixedLinger: "Done: AgEnD keeps running after the {0} account signs out.",
    fixHint: "AgEnD turns it on for you; nothing restarts and your agents keep working. If the AgEnD computer doesn't allow it, run the command yourself.",
    fixFailed: "AgEnD couldn't turn it on by itself. Run the command above in a terminal on the computer AgEnD runs on.", fixNotNeeded: "That's already fixed.",
    howToFix: "How to fix", serviceHow: "In a terminal on the computer AgEnD runs on, run `agend install` as the same user (no sudo). AgEnD restarts as a service: every agent stops briefly and comes back on its own.",
    serviceIt: "Install as a service", serviceBusy: "Installing…", serviceTitle: "Install AgEnD as a service?",
    serviceAsk: "AgEnD restarts as a service: every agent stops briefly, then picks up its conversations again, and this page reconnects by itself.\n\nAfter that, AgEnD can bring itself back after an update. To go back, run agend uninstall.",
    serviceGo: "Install and restart", serviceRestarting: "AgEnD is installing the service and restarting. This page reconnects when it's back.",
    serviceBack: "AgEnD is back, running as a service.",
    "serviceFailed_user-manager": "The service couldn't be installed: the AgEnD computer's user service manager can't be reached. AgEnD keeps running as before.",
    serviceFailed_other: "AgEnD couldn't install the service. AgEnD keeps running as before.",
    serviceDetails: "Details: `{0}`",
    "serviceNext_user-manager-wsl": "On WSL this is a known issue in WSL versions before 2.6.0: run `wsl --update` in Windows, then reopen WSL. Then press Check for updates; the Install as a service button comes back once the check finds the service manager.",
    "serviceNext_user-manager": "Check that this user's service manager is running (`systemctl --user status`), then press Check for updates; the Install as a service button comes back once the check finds it.",
    serviceNext_other: "What happened is in service-install.log in the AgEnD folder. Press Check for updates to try again.",
    servicePending: "AgEnD is still setting up the service. Check again in a minute: once it has gone through, this line turns ✓.",
    serviceUnverified: "AgEnD could not verify the service installation. Check again in a minute.",
    serviceStill: "AgEnD isn't running as a service yet. What happened is in service-install.log in the AgEnD folder.",
  },
  "zh-TW": {
    ready: "AgEnD {0} 可以更新了。",
    continues: "工作不會中斷。",
    backPhase1: "工作照常進行；新版起不來時，AgEnD 會嘗試退回 {0}。",
    noWayBack: "工作照常進行。AgEnD 需要手動重新啟動，更新後請確認一下。",
    howTo: "如何更新", pressOnlyLine: "AgEnD 無法在這裡自行更新，請手動更新。", sep: "、", more: "，另有 {0} 個",
    whenIdle: "閒置時更新", pickTime: "選個時間", notNow: "先不要", updateNow: "立即更新", cancel: "取消",
    waiting: "Agent 一閒置就更新到 {0}。", waitingFor: "正在等：{0}", waitingSince: "從 {0} 開始等",
    scheduled: "排定在 {1}，等 Agent 閒置後更新到 {0}。", notNowUntil: "你選了「先不要」，{0} 會再提醒。",
    waitingShort: "AgEnD 閒置時更新", scheduledShort: "AgEnD {0} 更新", foldOpen: "變更", foldClose: "收起",
    starting: "正在開始更新到 {0}…", cantTitle: "AgEnD 無法在這裡自行更新。",
    nowTitle: "現在就把 AgEnD 更新到 {0}？", nowBody: "有 {0} 個 Agent 正在工作（{1}）。AgEnD 重新啟動時會停下幾分鐘。更新後，有些可能需要你請它繼續。", nowBodyOne: "有 1 個 Agent 正在工作（{1}）。AgEnD 重新啟動時會停下幾分鐘。更新後，可能需要你請它繼續。",
    nowBodyIdle: "AgEnD 會重新啟動幾分鐘，Agent 之後從原處繼續。", nowGo: "立即更新",
    pickTitle: "要在什麼時候更新？", pickTonight: "今晚", pickMorning: "明天早上", pickOther: "其他時間", pickDay: "日期", pickAt: "時間",
    pickHint: "到了那個時間，仍會等 Agent 閒置才開始。可排定在未來 7 天內。", pickGo: "排定", pickBad: "請選擇未來 7 天內的時間。",
    pickPaused: "這個時間在「這些時段不更新」內，所以最快 {0} 才會開始更新。",
    pickPausedAsk: "這個時間所在的「這些時段不更新」比「等 Agent 閒下來的上限」（{0} 小時）還長，要到 {1} 才結束。到時會再請你選擇時間。",
    pickPausedAskOne: "這個時間所在的「這些時段不更新」比「等 Agent 閒下來的上限」（1 小時）還長，要到 {1} 才結束。到時會再請你選擇時間。",
    pickPausedAskOpen: "這個時間所在的「這些時段不更新」比「等 Agent 閒下來的上限」（{0} 小時）還長，到時會再請你選擇時間。",
    pickPausedAskOpenOne: "這個時間所在的「這些時段不更新」比「等 Agent 閒下來的上限」（1 小時）還長，到時會再請你選擇時間。",
    changed: "這個更新剛剛有變動，以下是最新狀態。", running: "已經有一個更新在進行中。",
    failedAnswer: "沒有成功：{0}",
    loginPathMissing: "登入 shell 找不到 AgEnD。請在 AgEnD 電腦執行 {0}。",
    loginPathDifferent: "登入 shell 會選到不同的啟動程式。請在 AgEnD 電腦執行 {0}。",
    loginPathNvm: "nvm 的預設版本是 {0}，這份 AgEnD 安裝在 Node {1} 下。",
    loginPathUnavailable: "這次的 PATH 檢查沒有完成，請在終端機執行 `agend doctor` 檢查。",
    machine: "AgEnD 電腦的更新", self: "AgEnD 可以在這裡自行更新。", adminOnly: "這裡的更新需要你來進行：",
    stop: "這個問題解決前，AgEnD 無法在這裡更新。", notChecked: "尚未檢查", checking: "尚未檢查：AgEnD 啟動時和每天會檢查一次。",
    pauseTitle: "這些時段不更新", pauseHint: "AgEnD 絕不會在這些日子和時段更新（等待中的更新會等時段結束）。",
    pauseAdd: "新增時段", pauseRemove: "移除", from: "從", to: "到", endOfDay: "一天結束", save: "儲存", saved: "已儲存。", saveFailed: "無法儲存：{0}",
    noChange: "沒有變更。", readFailed: "讀不到更新設定，所以現在無法在這裡修改。", readRetry: "再試一次",
    settingsLabel: "AgEnD 何時更新", pending: "等待確認中：這項變更會讓更新提早進行。", applied: "已確認並儲存。",
    advanced: "進階", pin: "固定在某個版本", pinHint: "固定版本時不會提供任何更新。留空表示不固定。",
    compatibility: "自動相容性更新",
    compatibilityHint: "當 Claude Code 有嚴重的相容性問題時，AgEnD 會等 Fleet 閒置後（最多等六小時），在你目前的管道更新到新版。過舊的 Codex 也會一併更新。固定 AgEnD 版本會暫停這兩種自動更新。",
    maxWait: "等 Agent 閒下來的上限（小時）", maxWaitHint: "超過之後，AgEnD 會再問你，而不是繼續等（1–168，預設 24）。",
    days: "日,一,二,三,四,五,六",
    c_checkout: "AgEnD 是從原始碼資料夾執行的，不是 npm 會更新的安裝。請用 git 更新。",
    c_other_copy: "npm 會更新的是另一份 AgEnD（{path}），不是正在執行的這份。請改用全域安裝執行 Fleet。",
    c_path_shadow: "PATH 上的另一個 agend（{path}）會被優先執行。請移除它或修正 PATH。",
    c_unreadable: "AgEnD 目前讀不到自己的安裝位置，請稍後再試。",
    c_shared_home: "另一份 AgEnD 使用同一個 home 資料夾。請讓每份各用自己的 home，或移除其中一份。",
    c_unknown_owner: "AgEnD 無法確認是哪一份安裝在執行這個 Fleet。請以服務方式重新啟動後再檢查。",
    c_other_install: "這個使用者底下還有另一份 AgEnD。更新其中一份可能影響另一份。",
    c_not_service: "AgEnD 不是以服務方式執行，更新後無法自己回來。",
    c_service_unknown: "AgEnD 無法確認它的服務在更新後會讓它重新啟動。",
    notAllChecked: "有些檢查還沒跑完；AgEnD 啟動時和每天會檢查一次。",
    c_linger_off: "{user} 這個帳號登出後 AgEnD 會停止，所以無法自行重新啟動。修正方式：執行 `sudo loginctl enable-linger {user}`。",
    c_system_unit_not_root: "AgEnD 以系統服務執行，更新需要 root。",
    c_unit_reload_pending: "服務定義已變更但尚未重新載入。請執行 `systemctl --user daemon-reload`。",
    c_no_write: "更新需要 {path} 的寫入權限。請在執行 AgEnD 的那台電腦上，用終端機執行 `sudo agend update`，或用單行安裝指令重新安裝。",
    c_linked: "這份 AgEnD 是從開發資料夾連結的（{path}），更新會取代這個連結。",
    c_vendored: "這份 AgEnD 位於另一個專案裡（{path}）。",
    c_low_disk: "更新需要 {path} 約 {need} 的可用空間，目前只有 {have}。",
    c_npm_unreachable: "AgEnD 電腦連不到更新來源（網路或 Proxy 設定）。",
    c_rehearsal: "這裡正在進行演練或測試，更新會等它結束。",
    c_update_running: "已經有一個更新在進行中。",
    c_container: "AgEnD 在容器裡執行，請更新映像檔。",
    c_windows_runtime: "這台電腦的 AgEnD Runtime 會自行更新。",
    c_node_too_old: "AgEnD {0} 需要 Node {needs}，AgEnD 電腦上是 {node}。",
    c_other: "有一項檢查沒有通過（{0}）。",
    fixIt: "登出後讓 AgEnD 繼續執行", fixing: "開啟中…", fixedLinger: "完成：{0} 這個帳號登出後，AgEnD 仍會繼續執行。",
    fixHint: "AgEnD 會替你開啟。不會重新啟動，Agent 照常工作。若 AgEnD 電腦不允許，請自己執行上面的指令。",
    fixFailed: "AgEnD 無法自行開啟。請在執行 AgEnD 的那台電腦上，用終端機執行上面的指令。", fixNotNeeded: "這項已經修正了。",
    howToFix: "修正方式", serviceHow: "在執行 AgEnD 的那台電腦上，用同一個使用者在終端機執行 `agend install`（不需要 sudo）。AgEnD 會改以服務方式重新啟動：每個 Agent 會短暫停止，之後自動回來。",
    serviceIt: "安裝成服務", serviceBusy: "安裝中…", serviceTitle: "要把 AgEnD 安裝成服務嗎？",
    serviceAsk: "AgEnD 會改以服務方式重新啟動：每個 Agent 會短暫停止，之後接著原本的對話繼續，這個頁面也會自動重新連線。\n\n之後每次更新完，AgEnD 都能自己重新啟動。要改回來，執行 agend uninstall。",
    serviceGo: "安裝並重新啟動", serviceRestarting: "AgEnD 正在安裝服務並重新啟動，回來後這個頁面會自動重新連線。",
    serviceBack: "AgEnD 回來了，現在以服務方式執行。",
    "serviceFailed_user-manager": "無法安裝服務：AgEnD 電腦的使用者服務管理員無法連線。AgEnD 仍照原本的方式執行。",
    serviceFailed_other: "AgEnD 無法安裝服務。AgEnD 仍照原本的方式執行。",
    serviceDetails: "詳細訊息：`{0}`",
    "serviceNext_user-manager-wsl": "在 WSL 上，這是 WSL 2.6.0 之前版本的已知問題：在 Windows 執行 `wsl --update`，再重新開啟 WSL。之後按「檢查更新」，找到服務管理員後，「安裝成服務」按鈕就會回來。",
    "serviceNext_user-manager": "請確認這個使用者的服務管理員有在執行（`systemctl --user status`），再按「檢查更新」；找到服務管理員後，「安裝成服務」按鈕就會回來。",
    serviceNext_other: "詳細情形記錄在 AgEnD 資料夾的 service-install.log。按「檢查更新」可以再試一次。",
    servicePending: "AgEnD 還在設定服務。過一分鐘再檢查一次：完成後，這一行會變成 ✓。",
    serviceUnverified: "無法確認 AgEnD 的服務安裝狀態。請稍候一分鐘再檢查。",
    serviceStill: "AgEnD 還不是以服務方式執行。詳細情形記錄在 AgEnD 資料夾的 service-install.log。",
  },
});
const tc = (key, ...a) => t(`updatecard.${key}`, ...a);

/** A pre-flight check's sentence: its code's words with the detail filled in (never raw error text). */
export function checkSentence(check, version = "") {
  if (!check || !check.code) return "";
  const key = `c_${String(check.code).replace(/-/g, "_")}`;
  let s = t(`updatecard.${key}`, version);
  if (s === `updatecard.${key}`) return tc("c_other", String(check.code));
  const d = check.detail && typeof check.detail === "object" ? check.detail : {};
  return s.replace(/\{(path|user|need|have|node|needs)\}/g, (_, k) => (d[k] !== undefined ? String(d[k]).replace(/`/g, "'") : "…"));
}
/** A check's sentence as plain text (a toast): the command marks dropped. */
export function checkText(check, version = "") { return checkSentence(check, version).replace(/`/g, ""); }
/** A check's sentence for the page: a `command` in it is shown as copyable code (#4487 UX look). */
export function checkRich(check, version = "") { return richText(checkSentence(check, version)); }
const richText = (text) => String(text).split("`").map((part, i) => (i % 2 ? html`<code class="uc-cmd">${part}</code>` : part));

/**
 * M-3770 1.6: the fix a failing check offers here (the server's update-fix.ts `fixFor`): lingering off → "linger";
 * not a service → "service" (S-246: AgEnD restarts as a service, after the admin confirms).
 */
export function fixFor(check) {
  if (!check || check.ok !== false || check.id !== "P3") return null;
  return check.code === "linger-off" ? "linger" : check.code === "not-service" ? "service" : null;
}
/** The body's `confirm` for "service" (update-fix.ts SERVICE_FIX_CONFIRM). */
const SERVICE_CONFIRM = "restart-as-service";
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/**
 * S-246: the hand-over has begun. Wait for AgEnD to answer again after it was gone (every 3 s, up to 6 minutes), then
 * have it look again and say whether it is a service now. A fleet that never went away is judged at the end.
 */
export async function waitForService(deps, { sleep = pause, tries = 120 } = {}) {
  let gone = false;
  for (let i = 0; i < tries; i++) {
    await sleep(3000);
    let r = null;
    try { r = await fetch("/ui/update", { cache: "no-store" }); } catch { r = null; }
    if (!r || !r.ok) { gone = true; continue; }
    if (gone) break;
  }
  let check;
  try {
    const response = await fetch("/ui/update/check", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    if (response.ok) {
      const info = await response.json();
      const p3 = info?.preflight?.checks?.find(row => row.id === "P3");
      // Both timestamps are from the server. A successful POST can still return a cached preflight.
      if (Number.isFinite(info.checkStartedAt) && Number.isFinite(p3?.checkedAt) && p3.checkedAt > info.checkStartedAt) check = p3;
    }
  } catch { /* The check could not be verified. */ }
  const view = await deps.refresh();
  // A missing or newly passing row removes the inline status with its button.
  if (check?.ok !== true && !failedChecks(view?.preflight).some(row => fixFor(row) === "service")) {
    toast(tc("serviceUnverified"), false, { detail: true });
  }
  if (check?.ok === true) toast(tc("serviceBack"), true, { detail: true });
  return { service: check?.ok === true, stillNotService: check?.ok === false && check.code === "not-service" };
}
/**
 * POST /ui/update/fixes: the server runs its pre-flight again, makes the fix if it is still asked for, and answers with the
 * fresh pre-flight (which replaces the store's, so the line and its button go once the check passes).
 */
export async function fixCheck(fix, check, deps, opts = {}) {
  const { refresh, setInfo, getInfo } = deps;
  const key = `fix-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  let res = null, out = null;
  try {
    const body = fix === "service" ? { fix, confirm: SERVICE_CONFIRM } : { fix };
    res = await fetch("/ui/update/fixes", { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": key }, body: JSON.stringify(body) });
    try { out = await res.json(); } catch { out = null; }
  } catch { res = null; }
  const info = getInfo();
  if (out && out.preflight && info) setInfo({ ...info, preflight: out.preflight });
  if (fix === "service") {
    // 202: the hand-over began. No answer at all: AgEnD stopped before it could answer — the same.
    // Said in the check's own block, never a toast over the page (#4557 look): restarting, refused, or still not a service.
    const say = typeof opts.onStatus === "function" ? opts.onStatus : () => {};
    // Still running after the server's wait: nothing may have stopped yet, and it can still refuse (#4564 review).
    if (res && res.status === 202 && out && out.pending) { say(tc("servicePending")); return { ok: false, refused: true }; }
    if (!res || res.ok) {
      const restarting = !res || res.status === 202;
      if (restarting) say(tc("serviceRestarting"));
      // The card's other buttons are off while AgEnD goes away and comes back (#4564 look); an older app-update.js has no setter.
      const starting = typeof deps.setStarting === "function" ? deps.setStarting : () => {};
      if (restarting) starting(true);
      let service, stillNotService;
      try { ({ service, stillNotService } = await waitForService(deps, restarting ? opts : { ...opts, tries: 0 })); } finally { if (restarting) starting(false); }
      if (!service) say(tc(stillNotService ? "serviceStill" : "serviceUnverified"));
      return { ok: service, refused: !service };
    }
    if (res.status === 422) {
      // The cause in the product's words, the command's own words after it as a detail, then the next step (#4564 look).
      const cause = out && out.cause === "user-manager" ? "user-manager" : "other";
      const raw = String((out && out.reason) || "").replace(/`/g, "").trim();
      const failed = tc(`serviceFailed_${cause}`), sep = /[。！？]$/.test(failed) ? "" : " ";   // no space after a zh full stop
      const next = cause === "user-manager" && out && out.where === "wsl" ? "user-manager-wsl" : cause;
      say([`${failed}${raw ? `${sep}${tc("serviceDetails", raw)}` : ""}`, tc(`serviceNext_${next}`)]);
      return { ok: false, refused: true };
    }
  }
  const user = check && check.detail && check.detail.user ? String(check.detail.user) : "";
  // Shown in full (a phone's toast is otherwise one line, cut): it names the user, and the failure says what to do.
  if (res && res.ok) toast(tc("fixedLinger", user), true, { detail: true });
  else if (res && res.status === 409 && out && out.error === "not_needed") toast(tc("fixNotNeeded"));
  else if (res && res.status === 422) { /* no toast: the check's own block says so and drops the button (#4557 UX look) */ }
  else { toast(tc("failedAnswer", (out && out.error) || (res ? String(res.status) : "network")), false); await refresh(); }
  return { ok: !!(res && res.ok), refused: !!(res && res.status === 422) };
}
/**
 * One check that did not pass: its sentence, and its fix — a button where AgEnD can make it (lingering: with a line saying
 * what it does; once the host refused it, the button goes and one line says to run the command), and for not a service
 * also how by hand.
 */
function CheckItem({ check, version, deps, checkedAt = null }) {
  const [busy, setBusy] = useState(false);
  // What a press left behind (refused / still working), kept for the check it answered: a later check (Check for updates)
  // has a newer `checkedAt`, so the button comes back then (#4564 look).
  const [mark, setMark] = useState(null);
  const [note, setNote] = useState([]);
  const fix = deps ? fixFor(check) : null;
  const press = async () => {
    // S-246: every agent stops briefly — asked first; Cancel sends nothing.
    if (fix === "service" && !(await confirmDialog({ title: tc("serviceTitle"), message: tc("serviceAsk"), confirmLabel: tc("serviceGo") }))) return;
    setBusy(true); setNote([]); setMark(null);
    try {
      const r = await fixCheck(fix, check, deps, { onStatus: (t) => setNote(Array.isArray(t) ? t : [t]) });
      const info = deps.getInfo && deps.getInfo();
      if (r.refused) setMark({ at: info && info.preflight ? info.preflight.checkedAt : checkedAt });
    } finally { setBusy(false); }
  };
  const refused = !!mark && mark.at === checkedAt;
  const lines = busy ? note : refused ? (note.length ? note : fix === "linger" ? [tc("fixFailed")] : []) : [];
  const label = fix === "service" ? tc(busy ? "serviceBusy" : "serviceIt") : tc(busy ? "fixing" : "fixIt");
  return html`<li>${checkRich(check, version)}
    ${fix && lines.length ? lines.map((l, i) => html`<p class=${i ? "uc-fix-next" : "uc-fix-refused"} role=${i ? undefined : "status"}>${richText(l)}</p>`) : null}
    ${fix && !refused ? html`<div class="uc-fix"><button type="button" class="btn btn-sm" disabled=${busy} onClick=${press}>${label}</button>
      ${fix === "linger" ? html`<span class="uc-fix-hint muted">${tc("fixHint")}</span>` : null}</div>` : null}
    ${check.code === "not-service" && !(fix === "service" && (refused || busy)) ? html`<details class="uc-how"><summary>${tc("howToFix")}</summary><p>${richText(tc("serviceHow"))}</p></details>` : null}
  </li>`;
}
/** The checks that did not pass, in P-order (absent checks are not failures: they were not run). */
export function failedChecks(preflight) {
  const checks = preflight && Array.isArray(preflight.checks) ? preflight.checks : [];
  return checks.filter((c) => c && c.ok === false).sort((a, b) => Number(String(a.id).slice(1)) - Number(String(b.id).slice(1)));
}
/** Whether this machine is a service install (P3 present and passing): the Phase 1 "tries to put it back" sentence is true. */
export function serviceInstall(preflight) {
  const p3 = preflight && Array.isArray(preflight.checks) ? preflight.checks.find((c) => c && c.id === "P3") : null;
  return !!(p3 && p3.ok);
}
/** May the admin press Update here (the server's `pressHere`; no pre-flight yet: as today, yes). */
export function pressHere(info) { return !info || !info.preflight || info.preflight.pressHere !== false; }

/** The card's second sentence (§3.1, Phase 1): only what is true on this machine; none before pre-flight has run. */
export function backSentence(info) {
  const pf = info && info.preflight;
  if (!pf || !Array.isArray(pf.checks) || !pf.checks.some((c) => c && c.id === "P3")) return tc("continues");
  return serviceInstall(pf) ? tc("backPhase1", info.current) : tc("noWayBack");
}
/** The busy agents, capped (the leader's copy pass): "A, B and 3 more" / 「A、B，另有 3 個」 (#4487 UX look). */
export function namesShown(names, max = 2) {
  const list = Array.isArray(names) ? names.filter(Boolean) : [];
  return list.length <= max ? list.join(tc("sep")) : `${list.slice(0, max).join(tc("sep"))}${tc("more", list.length - max)}`;
}

// M-3730: through the shared clock helper (24-hour in zh-TW); English is 24-hour here too, as the leader asked for this card.
const fmtTime = (ms) => dateTimeText(ms, { weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
/** The phone's one-line time: weekday and 24-hour time ("Thu 02:00"); the full time is in the opened line. */
const fmtShort = (ms) => dateTimeText(ms, { weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const fmtDay = (ms) => dateTimeText(ms, { weekday: "short", month: "short", day: "numeric" }).replace(/\s*\d{1,2}:\d{2}(:\d{2})?$/, "");
/** "HH:MM" every `step` minutes of a day: the 24-hour choices (never the browser's own time input, which shows AM/PM). */
export function dayTimes(step = 15) { const out = []; for (let m = 0; m < 24 * 60; m += step) out.push(`${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`); return out; }

/**
 * POST /ui/update/answer. The answer's card replaces the store's; 412 carries a fresh pre-flight; 409 card_changed reads
 * again. `refresh` is app-update.js's, `setInfo` writes the store (passed in: this module never imports app-update.js).
 */
export async function answerCard(body, { refresh, setInfo, getInfo, dismissed }) {
  const key = `answer-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  let res = null, out = null;
  try {
    res = await fetch("/ui/update/answer", { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": key }, body: JSON.stringify(body) });
    try { out = await res.json(); } catch { out = null; }
  } catch { res = null; }
  const info = getInfo();
  if (res && res.ok && out && "card" in out) {
    // A poll may already have shown a different attempt while the POST was in flight.
    if (body.action === "dismiss") {
      dismissed?.(body.failureId);
      if (info?.card?.failureId !== body.failureId) return { ok: true, card: info?.card };
    }
    if (info) setInfo({ ...info, card: out.card });
    return { ok: true, card: out.card };
  }
  if (res && res.status === 412 && out && out.preflight) {
    if (info) setInfo({ ...info, preflight: out.preflight });
    const first = failedChecks(out.preflight)[0];
    toast(first ? checkText(first, info && info.card ? info.card.version : "") : tc("stop"), false);
    return { ok: false, preflight: out.preflight };
  }
  if (res && res.status === 409) toast(out && out.key === "update_running" ? tc("running") : tc("changed"), false);
  else toast(tc("failedAnswer", (out && (out.key || out.error)) || (res ? String(res.status) : "network")), false);
  await refresh();
  return { ok: false };
}

/**
 * Update now: one question naming the version and the agents at work (the card's waitingFor, or its working while nothing
 * waits) — M-3967: the chat card's words exactly — then the answer. `deps.asking(true|false)` lets a dialog that holds the
 * card step aside while the question is open (no dialog over a dialog).
 */
export async function updateNow(info, deps) {
  const c = info && info.card;
  const names = c && Array.isArray(c.waitingFor) && c.waitingFor.length ? c.waitingFor : c && Array.isArray(c.working) ? c.working : [];
  if (deps && typeof deps.asking === "function") deps.asking(true);
  const yes = await confirmDialog({ title: tc("nowTitle", c ? c.version : ""), confirmLabel: tc("nowGo"),
    message: names.length ? tc(names.length === 1 ? "nowBodyOne" : "nowBody", names.length, namesShown(names)) : tc("nowBodyIdle") });
  if (deps && typeof deps.asking === "function") deps.asking(false, yes);
  if (!yes) return { ok: false };
  return answerCard({ action: "now", confirm: "update-agend" }, deps);
}

/** The next whole time at hh:00 local, today if it is still ahead (by 30 min), else tomorrow. */
export function nextAt(hour, now = new Date()) {
  const d = new Date(now); d.setHours(hour, 0, 0, 0);
  if (d.getTime() - now.getTime() < 30 * 60_000) d.setDate(d.getDate() + 1);
  return d.getTime();
}
/** hh:00 tomorrow (never a morning that has already begun or passed). */
export function tomorrowAt(hour, now = new Date()) { const d = new Date(now); d.setDate(d.getDate() + 1); d.setHours(hour, 0, 0, 0); return d.getTime(); }
const WEEK = 7 * 24 * 60 * 60_000;
/**
 * M-4194 (Lumen #4880 note 2): when a picked time falls in a "Don't update during" window, when the update can really
 * start. `plan` is the server's { pause, maxIdleWait, timeZone }: the windows are the updating machine's local time, read
 * here in its zone, by update-settings.ts inUpdatePause's rules (`to` exclusive, 23:59 = end of day, a window past midnight
 * also holds the early hours of a listed day, from === to is empty). null: not in a window, or nothing to go by (an older
 * server, an unknown zone). { kind: "after", at }: the first minute out of every window, within the longest wait for idle.
 * { kind: "ask", hours, ends }: the window outlasts that wait, so the card asks again (update-card.ts: the queue's wait runs
 * out); `ends` is when the windows let go (Lumen #4889: so the person can pick right the first time), null when they never do
 * within a week (every minute held).
 */
const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const hhmm = (v) => { const m = HHMM.exec(String(v)); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
/** A sentence with its time kept on one line (a phone wrapped 「12月7 / 日週一 07:00」 mid-date). */
const atSlot = (text, when) => { const [before, after = ""] = String(text).split("\u0001"); return html`${before}<span class="uc-when">${when}</span>${after}`; };
/** The ask-again line: with the window's end (kept on one line) when it has one, else the line without it. */
const askLine = (held) => held.ends === null
  ? (held.hours === 1 ? tc("pickPausedAskOpenOne") : tc("pickPausedAskOpen", held.hours))
  : atSlot(held.hours === 1 ? tc("pickPausedAskOne", 1, "\u0001") : tc("pickPausedAsk", held.hours, "\u0001"), fmtTime(held.ends));
export function pauseOutlook(at, plan) {
  if (!plan || typeof plan.timeZone !== "string" || !plan.timeZone || !Array.isArray(plan.pause) || !plan.pause.length || !Number.isFinite(at)) return null;
  const windows = plan.pause.map((w) => {
    const from = hhmm(w && w.from), end = hhmm(w && w.to);
    return from === null || end === null || from === end || !Array.isArray(w.days) ? null : { days: w.days, from, to: end === 23 * 60 + 59 ? 24 * 60 : end };
  }).filter(Boolean);
  const held = (day, min) => windows.some((w) => w.days.includes(day) && (w.from < w.to ? min >= w.from && min < w.to : min >= w.from || min < w.to));
  const start = zoneWallClock(at, plan.timeZone);
  if (!start || !held(start.day, start.min)) return null;
  const hours = Number.isInteger(plan.maxIdleWait) && plan.maxIdleWait >= 1 && plan.maxIdleWait <= 168 ? plan.maxIdleWait : 24;
  const base = at - (at % 60_000);
  // Minutes are counted from `at` on the wall clock while the zone keeps one offset over the whole walk (8 days later is
  // the same wall time: nearly always). Across a DST change (M-4198, Fable #4889: falling back held the start an hour
  // longer, springing forward showed it an hour late) every real minute is read in the zone instead.
  const SPAN = 8 * 24 * 60;
  const later = zoneWallClock(base + SPAN * 60_000, plan.timeZone);
  const steady = !!later && later.day === (start.day + 8) % 7 && later.min === start.min;
  const free = steady
    ? (k) => { const t = start.min + k; return !held((start.day + Math.floor(t / 1440)) % 7, t % 1440); }
    : (k) => { const real = zoneWallClock(base + k * 60_000, plan.timeZone); return !real || !held(real.day, real.min); };
  for (let k = 1; k < hours * 60; k++) if (free(k)) return { kind: "after", at: base + k * 60_000 };
  for (let k = hours * 60; k <= SPAN; k++) if (free(k)) return { kind: "ask", hours, ends: base + k * 60_000 };
  return { kind: "ask", hours, ends: null };
}
/** Pick a time: tonight, tomorrow morning, or another time in the next 7 days. Resolves to ms epoch or null.
 *  `note` and `title` replace the dialog's own hint and title (the Hub card's words: the Hub, its agents, its pause
 *  windows); left out, pickHint and pickTitle. */
let pickResolve = null, pickNote = null, pickHead = null, pickPlan = null;
const own = (v) => (typeof v === "string" && v ? v : null);
/** `plan`: the server's schedule plan (M-4194), for the line that says when a time inside a pause window really starts. */
export function pickTimeDialog({ note = null, title = null, plan = null } = {}) { return new Promise((resolve) => { pickResolve = resolve; pickNote = own(note); pickHead = own(title); pickPlan = plan && typeof plan === "object" ? plan : null; pickSignal.forEach((f) => f()); }); }
const pickSignal = new Set();
export function PickTimeHost() {
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState("tonight");
  const [day, setDay] = useState(0);
  const [time, setTime] = useState("20:00");
  // M-4034: every instant the dialog offers is reckoned from the moment it opened, so what is shown is what is sent even
  // when the clock passes a cutoff (Tonight's 30 minutes, midnight) with the dialog open; one now past is refused (pickBad).
  const [opened, setOpened] = useState(0);
  const [note, setNote] = useState(null);
  const [head, setHead] = useState(null);
  const [plan, setPlan] = useState(null);
  useEffect(() => { const f = () => { setChoice("tonight"); setDay(0); setTime("20:00"); setNote(pickNote); setHead(pickHead); setPlan(pickPlan); setOpened(Date.now()); setOpen(true); }; pickSignal.add(f); return () => pickSignal.delete(f); }, []);
  if (!open) return null;
  const close = (v) => { setOpen(false); const r = pickResolve; pickResolve = null; if (r) r(v); };
  const base = new Date(opened || Date.now());
  const tonight = nextAt(22, base), morning = tomorrowAt(8, base);
  const otherAt = () => { const d = new Date(base); d.setDate(d.getDate() + day); const [h, m] = time.split(":").map(Number); d.setHours(h, m, 0, 0); return d.getTime(); };
  const at = () => choice === "tonight" ? tonight : choice === "morning" ? morning : otherAt();
  const go = () => { const v = at(); if (!Number.isFinite(v) || v <= Date.now() || v > Date.now() + WEEK) { toast(tc("pickBad"), false); return; } close(v); };
  const radio = (id, label) => html`<label class="check uc-pick-row"><input type="radio" name="uc-pick" checked=${choice === id} onChange=${() => setChoice(id)} /><span>${label}</span></label>`;
  const days = Array.from({ length: 8 }, (_, i) => { const d = new Date(base); d.setDate(d.getDate() + i); return { i, label: fmtDay(d.getTime()) }; });
  const held = pauseOutlook(at(), plan);
  return html`<${Dialog} title=${head ?? tc("pickTitle")} onClose=${() => close(null)}
    actions=${html`<button type="button" class="btn" onClick=${() => close(null)}>${tc("cancel")}</button><button type="button" class="btn btn-primary" onClick=${go}>${tc("pickGo")}</button>`}>
    <div class="uc-pick">
      ${radio("tonight", `${tc("pickTonight")} · ${fmtTime(tonight)}`)}
      ${radio("morning", `${tc("pickMorning")} · ${fmtTime(morning)}`)}
      ${radio("other", tc("pickOther"))}
      ${choice === "other" ? html`<div class="uc-pick-frame">
        <label class="uc-pick-field"><span>${tc("pickDay")}</span><select class="input uc-pick-day" value=${String(day)} onChange=${(e) => setDay(Number(e.currentTarget.value))}>
          ${days.map((d) => html`<option value=${String(d.i)}>${d.label}</option>`)}</select></label>
        <label class="uc-pick-field"><span>${tc("pickAt")}</span><select class="input uc-pick-time" value=${time} onChange=${(e) => setTime(e.currentTarget.value)}>
          ${dayTimes(15).map((x) => html`<option value=${x}>${x}</option>`)}</select></label>
      </div>` : null}
      ${held ? html`<p class="uc-pick-paused" role="status">${held.kind === "after" ? atSlot(tc("pickPaused", "\u0001"), fmtTime(held.at)) : askLine(held)}</p>` : null}
      <p class="muted uc-pick-hint">${note ?? tc("pickHint")}</p>
    </div>
  </${Dialog}>`;
}
export async function pickTime(deps) {
  if (deps && typeof deps.asking === "function") deps.asking(true);
  const info = deps && typeof deps.getInfo === "function" ? deps.getInfo() : null;
  const at = await pickTimeDialog({ plan: info && info.schedule });
  if (deps && typeof deps.asking === "function") deps.asking(false, !!at);
  if (!at) return { ok: false };
  return answerCard({ action: "pick-time", at }, deps);
}

/**
 * The banner's line for the card (null: nothing to show — not-now, done, no card). `Line` is app-update.js's line
 * component and `busy` its starting flag (passed in). The progress and the failure lines stay app-update.js's own.
 */
/** Whether Pick a time is offered: the server takes a schedule only on a machine whose pre-flight says it can update itself
 *  (class self; no result yet: as today, yes) — an admin-only machine updates on a press only (#4487 review P2). */
export function canSchedule(info) {
  const pf = info && info.preflight;
  return pressHere(info) && (!pf || pf.class === "self");
}
/** One action policy for the banner and Settings (#4487 review P2): what an admin can do with the card in its state, on
 *  this machine. Update now is never the filled button once the admin has chosen to wait (#4487 UX look). */
export function cardActions(info, deps) {
  const c = info && info.card;
  if (!c || !info.admin) return [];
  const press = pressHere(info), sched = canSchedule(info);
  const act = (key, label, run, primary = false) => ({ key, label, primary, run });
  const whenIdle = act("when-idle", tc("whenIdle"), () => answerCard({ action: "when-idle" }, deps), true);
  const pick = act("pick-time", tc("pickTime"), () => pickTime(deps));
  const later = act("not-now", tc("notNow"), () => answerCard({ action: "not-now" }, deps));
  const cancel = act("cancel", tc("cancel"), () => answerCard({ action: "cancel" }, deps));
  const now = act("now", tc("updateNow"), () => updateNow(info, deps));
  // M-3967 (the user): an offer has Update now too, first, as the chat card does; Update when idle stays the filled one.
  if (c.state === "offered") return [press && now, press && whenIdle, sched && pick, later].filter(Boolean);
  if (c.state === "not-now") return [press && whenIdle, sched && pick].filter(Boolean);
  if (c.state === "waiting-idle") return [press && now, sched && pick, cancel].filter(Boolean);
  if (c.state === "scheduled") return [press && now, cancel].filter(Boolean);
  return [];
}
export function cardLine(info, { Line, busy, deps, full = false, brief, phone }) {
  const c = info && info.card;
  if (!c || !info.admin) return null;
  const press = pressHere(info), fails = failedChecks(info.preflight);
  // "Can't update here" (class stop): one line, in one place — Needs you (the leader's copy pass), not the banner too.
  if (info.preflight && info.preflight.class === "stop" && (c.state === "offered" || c.state === "cant")) return null;
  const buttons = cardActions(info, deps).map((a) => html`<button type="button" key=${a.key} class=${`btn btn-sm${a.primary ? " btn-primary" : ""}`} disabled=${busy} onClick=${() => { void a.run(); }}>${a.label}</button>`);
  const how = fails.length ? html`<details class="uc-how"><summary>${tc("howTo")}</summary>${fails.map((f) => html`<p>${checkRich(f, c.version)}</p>`)}</details>` : null;
  if (c.state === "offered") {
    const sub = press ? [backSentence(info)] : [tc("pressOnlyLine"), how];
    const manualRestart = info.preflight?.checks?.some(check => check?.id === "P3" && !check.ok);
    const summary = brief?.(!press ? "manual" : manualRestart ? "restart" : "available", c.version);
    return html`<${Line} summary=${summary} narrow=${press && !manualRestart && brief?.("short")} title=${tc("ready", c.version)} sub=${sub}>${buttons}</${Line}>`;
  }
  if (c.state === "waiting-idle") {
    const names = Array.isArray(c.waitingFor) && c.waitingFor.length ? tc("waitingFor", namesShown(c.waitingFor)) : null;
    // M-3967: `full` (the card in /update's dialog) is never folded to the phone's one line.
    if (full) return html`<${Line} key="waiting-idle" spinner title=${tc("waiting", c.version)} sub=${[names]}>${buttons}</${Line}>`;
    return html`<${AnsweredLine} key="waiting-idle" summary=${!phone && brief?.("waiting")} Line=${Line} spinner title=${tc("waiting", c.version)} short=${tc("waitingShort")} sub=${[names]} buttons=${buttons} />`;
  }
  if (c.state === "scheduled" && full) return html`<${Line} key="scheduled" icon="clock" title=${tc("scheduled", c.version, fmtTime(c.scheduledAt))}>${buttons}</${Line}>`;
  if (c.state === "scheduled") return html`<${AnsweredLine} key="scheduled" summary=${!phone && brief?.("scheduled", fmtShort(c.scheduledAt))} Line=${Line} icon="clock" title=${tc("scheduled", c.version, fmtTime(c.scheduledAt))}
    short=${tc("scheduledShort", fmtShort(c.scheduledAt))} buttons=${buttons} />`;
  if (c.state === "updating" && !(info.progress && info.progress.stage)) return html`<${Line} spinner summary=${brief?.("preparing")} title=${tc("starting", c.version)} />`;
  return null;
}

/**
 * S-241 (Lumen's point 8): once the admin has answered (waiting for idle, scheduled), a phone shows the banner as one line —
 * the short words and Change, which opens the full line (its words, who it waits for, and the buttons). The desk is
 * unchanged: the short words and Change are never shown there (app.css: the shell's own phone query, as app-shell.js
 * narrow() asks it, which includes a landscape touch screen). A new state starts closed.
 * The wrapper is `display: contents`, so the line lays out exactly as before.
 */
function AnsweredLine({ Line, summary, spinner, icon, title, short, sub = [], buttons }) {
  const [open, setOpen] = useState(false);
  const words = html`<span class="uc-long">${title}</span><span class="uc-short">${short}</span>`;
  const fold = html`<button type="button" key="fold" class="btn btn-sm uc-fold" aria-expanded=${open ? "true" : "false"}
    onClick=${() => setOpen(!open)}>${tc(open ? "foldClose" : "foldOpen")}<${Icon} name="chevron" size=${14} /></button>`;
  return html`<div class=${`uc-answered${open ? " open" : ""}`}><${Line} summary=${summary} spinner=${spinner} icon=${icon} title=${words} sub=${sub}>${buttons}${fold}</${Line}></div>`;
}

/** Settings → Version and update: the card's state, the pre-flight result, and the controls (two + Advanced). */
export function UpdateCardSettings({ info, deps }) {
  noteCurrentVersion(info && info.current);
  return html`<div class="uc-settings">
    <${CardStatus} info=${info} deps=${deps} />
    <${MachineLine} info=${info} deps=${deps} />
    <${UpdatesControls} />
  </div>`;
}
function CardStatus({ info }) {
  const c = info && info.card;
  if (!c) return null;
  const line = c.state === "not-now" && c.notNowUntil ? tc("notNowUntil", fmtTime(c.notNowUntil))
    : c.state === "scheduled" && c.scheduledAt ? tc("scheduled", c.version, fmtTime(c.scheduledAt))
    : c.state === "waiting-idle" ? [tc("waiting", c.version), Array.isArray(c.waitingFor) && c.waitingFor.length ? tc("waitingFor", namesShown(c.waitingFor)) : ""].filter(Boolean).join(" ")
    : null;
  return line ? html`<p class="uc-status" role="status">${line}</p>` : null;
}
/** "Updates on the AgEnD computer": ✓ / ◐ / ✗, then each check that did not pass, worded, and the ones not run yet. */
export function MachineLine({ info, deps }) {
  const pf = info && info.preflight;
  if (!pf) return html`<div class="uc-machine"><strong>${tc("machine")}</strong> <span class="muted">${tc("checking")}</span></div>`;
  const cls = pf.class === "self" ? "self" : pf.class === "admin-only" ? "admin-only" : "stop";
  const mark = cls === "self" ? "✓" : cls === "admin-only" ? "◐" : "✗";
  const fails = failedChecks(pf);
  const loginPath = pf.loginPath;
  const launcher = loginPath && typeof pf.install === "string" ? "'" + pf.install.replace(/'/g, "'\\''") + "'" : "~/.local/bin/agend";
  const pathFixCommand = `${launcher} doctor --fix-path`;
  const [beforeCommand, afterCommand] = tc(loginPath?.kind === "missing" ? "loginPathMissing" : "loginPathDifferent").split("{0}");
  const nvmSentence = loginPath?.nvmDefault && loginPath.installNode
    ? tc("loginPathNvm", loginPath.nvmDefault, loginPath.installNode) : "";
  return html`<div class=${`uc-machine uc-${cls}`}>
    <div><strong>${tc("machine")}</strong> <span class="uc-mark" aria-hidden="true">${mark}</span> <span>${tc(cls === "self" ? "self" : cls === "admin-only" ? "adminOnly" : "stop")}</span></div>
    ${fails.length ? html`<ul class="uc-checks">${fails.map((f) => html`<${CheckItem} key=${f.id} check=${f} version=${info.card ? info.card.version : ""} deps=${deps} checkedAt=${pf.checkedAt} />`)}</ul>`
      : cls !== "self" ? html`<p class="muted uc-checks">${tc("notAllChecked")}</p>` : null}
    ${loginPath?.kind === "unavailable" ? html`<p class="muted">${richText(tc("loginPathUnavailable"))}</p>`
      : loginPath ? html`<p class="muted">${beforeCommand}<code class="uc-cmd">${pathFixCommand}</code>${afterCommand}${nvmSentence}</p>` : null}
  </div>`;
}

/** The running version (the placeholder of the pin): read from GET /ui/update's answer, kept by app-update.js's store. */
let currentVersion = "";
export function noteCurrentVersion(v) { if (typeof v === "string") currentVersion = v; }
const updateCurrentVersion = () => currentVersion;

/** Half-hour choices, plus a saved value that isn't on the half hour (written by hand in fleet.yaml) so it is kept. */
const timeChoices = (current) => { const all = dayTimes(30); return current && !all.includes(current) ? [...all, current].sort() : all; };
/** M-4196: a window's end. HH:MM can't say 24:00, so the last choice is "End of day", saved as 23:59, which the updater
 *  reads as the end of the day (#4884). A 23:59 written in fleet.yaml shows as that choice, never twice. */
export const END_OF_DAY = "23:59";
const endChoices = (current) => [...timeChoices(current === END_OF_DAY ? "" : current), END_OF_DAY];
const endLabel = (x) => (x === END_OF_DAY ? tc("endOfDay") : x);

/**
 * The controls: when not to update (pause windows) and, under Advanced, the pin and the longest wait. PUT /api/settings/fleet/updates.
 * M-4032: the form is shown only after a real read of the settings. A failed read (an error status, a broken or interrupted
 * answer) says so with Try again — never an empty form whose Save would replace the real windows or remove the pin. A Save
 * sends only what differs from what was read (the server patches key by key), so editing one setting keeps the others.
 */
export function UpdatesControls() {
  const [cfg, setCfg] = useState(null);                 // null: reading; "failed": the read failed; else what was read
  const [attempt, setAttempt] = useState(0);
  const [pause, setPause] = useState([]);
  const [pin, setPin] = useState("");
  const [wait, setWait] = useState("24");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const r = await fetch("/api/settings/fleet", { cache: "no-store" });
        if (!r.ok) throw new Error(String(r.status));
        const body = await r.json();
        if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("not a settings answer");
        // #4668 review: before the fleet's config has loaded the server answers 200 {} — not a read. A loaded config always
        // carries `instances` (config.ts, an empty file's included); only then is a missing `updates` block "nothing set".
        if (!body.instances || typeof body.instances !== "object" || Array.isArray(body.instances)) throw new Error("the fleet config is not loaded");
        const u = body.updates && typeof body.updates === "object" ? body.updates : {};
        if (!alive) return;
        const read = { compatibility: u.compatibility === true, pause: Array.isArray(u.pause) ? u.pause.map((w) => ({ days: [...(w.days || [])], from: w.from || "09:00", to: w.to || "18:00" })) : [],
          pin: typeof u.pin === "string" ? u.pin : "", wait: Number.isInteger(u.maxIdleWait) ? u.maxIdleWait : 24 };
        setCfg(read); setPause(read.pause); setPin(read.pin); setWait(String(read.wait));
      } catch { if (alive) setCfg("failed"); }
    })();
    return () => { alive = false; };
  }, [attempt]);
  if (!cfg) return null;
  if (cfg === "failed") {
    return html`<div class="uc-controls"><p class="uc-read-failed" role="alert">${tc("readFailed")}</p>
      <div class="uc-row-actions"><button type="button" class="btn btn-sm" onClick=${() => { setCfg(null); setAttempt((n) => n + 1); }}>${tc("readRetry")}</button></div></div>`;
  }
  const dayNames = tc("days").split(",");
  // #4487 review P1: a held settings change. What only holds updates back applies at once ("Saved."); what lets an update go
  // ahead sooner waits for a confirmation (the pending card), and says so — never "Saved." before it is applied.
  const save = async (patch) => {
    setBusy(true);
    let r = null, waiting = false;
    try {
      // Settings' own module, loaded here only (the banner, on every page, never needs it).
      const { confirmedWrite } = await import("/ui/js/settings-confirm.js");
      r = await confirmedWrite("/api/settings/fleet/updates", { method: "PUT", body: patch, label: tc("settingsLabel"), resendable: true,
        onPending: () => { waiting = true; setBusy(false); toast(tc("pending")); } });
    } catch { r = null; }
    setBusy(false);
    if (r && r.ok) {
      // What is saved is the new baseline: a later Save compares with it.
      setCfg((was) => (was && was !== "failed" ? { ...was, ...("pause" in patch ? { pause: patch.pause } : {}), ...("pin" in patch ? { pin: patch.pin ?? "" } : {}),
        ...("compatibility" in patch ? { compatibility: patch.compatibility } : {}), ...("maxIdleWait" in patch ? { wait: patch.maxIdleWait } : {}) } : was));
      toast(tc(waiting ? "applied" : "saved")); return true;
    }
    const out = r && r.body;
    const why = out && Array.isArray(out.problems) && out.problems[0] ? `${out.problems[0].path}: ${out.problems[0].message}` : (out && out.error) || (r ? String(r.status) : "network");
    toast(tc("saveFailed", why), false);
    return false;
  };
  /** Only the settings that differ from what was read; nothing changed is said, and nothing is sent. */
  const saveChanged = (patch) => {
    if (!Object.keys(patch).length) { toast(tc("noChange")); return; }
    void save(patch);
  };
  const pauseChanged = () => JSON.stringify(pause) !== JSON.stringify(cfg.pause);
  const advancedPatch = () => {
    const patch = {};
    if (pin.trim() !== cfg.pin) patch.pin = pin.trim() ? pin.trim() : null;
    if (Number(wait) !== cfg.wait) patch.maxIdleWait = Number(wait);
    return patch;
  };
  const setRow = (i, next) => setPause((rows) => rows.map((r, j) => (j === i ? { ...r, ...next } : r)));
  const toggleDay = (i, d) => setRow(i, { days: pause[i].days.includes(d) ? pause[i].days.filter((x) => x !== d) : [...pause[i].days, d].sort() });
  return html`<div class="uc-controls">
    <label class="field">
      <span class="check"><input class="s-ui-toggle" type="checkbox" role="switch" disabled=${busy} checked=${cfg.compatibility}
        onChange=${(e) => { const next = e.currentTarget.checked; e.currentTarget.checked = cfg.compatibility; void save({ compatibility: next }); }} /><span>${tc("compatibility")}</span></span>
      <span class="muted uc-hint">${tc("compatibilityHint")}</span>
    </label>
    <fieldset class="uc-pause"><legend>${tc("pauseTitle")}</legend>
      <p class="muted uc-hint">${tc("pauseHint")}</p>
      ${pause.map((w, i) => html`<div class="uc-pause-row" key=${i}>
        <div class="uc-days" role="group" aria-label=${tc("pauseTitle")}>${dayNames.map((n, d) => html`<label class="check uc-day"><input type="checkbox" checked=${w.days.includes(d)} onChange=${() => toggleDay(i, d)} /><span>${n}</span></label>`)}</div>
        <label class="uc-time">${tc("from")} <select class="input" value=${w.from} onChange=${(e) => setRow(i, { from: e.currentTarget.value })}>${timeChoices(w.from).map((x) => html`<option value=${x}>${x}</option>`)}</select></label>
        <label class="uc-time">${tc("to")} <select class="input" value=${w.to} onChange=${(e) => setRow(i, { to: e.currentTarget.value })}>${endChoices(w.to).map((x) => html`<option value=${x}>${endLabel(x)}</option>`)}</select></label>
        <button type="button" class="btn btn-sm" onClick=${() => setPause((rows) => rows.filter((_, j) => j !== i))}>${tc("pauseRemove")}</button>
      </div>`)}
      <div class="uc-row-actions">
        <button type="button" class="btn btn-sm" onClick=${() => setPause((rows) => [...rows, { days: [1, 2, 3, 4, 5], from: "09:00", to: "18:00" }])}>${tc("pauseAdd")}</button>
        ${pauseChanged() ? html`<button type="button" class="btn btn-sm btn-primary" disabled=${busy} onClick=${() => saveChanged({ pause })}>${tc("save")}</button>` : null}
      </div>
    </fieldset>
    <details class="s-ui-disclosure uc-advanced"><summary>${tc("advanced")}</summary><div class="s-disclosure-body">
      <label class="field"><span>${tc("pin")}</span><input class="input" value=${pin} placeholder=${updateCurrentVersion() || ""} onInput=${(e) => setPin(e.currentTarget.value)} /><span class="muted uc-hint">${tc("pinHint")}</span></label>
      <label class="field"><span>${tc("maxWait")}</span><input class="input" type="number" min="1" max="168" step="1" value=${wait} onInput=${(e) => setWait(e.currentTarget.value)} /><span class="muted uc-hint">${tc("maxWaitHint")}</span></label>
      <div class="uc-row-actions"><button type="button" class="btn btn-sm btn-primary" disabled=${busy}
        onClick=${() => saveChanged(advancedPatch())}>${tc("save")}</button></div>
    </div></details>
  </div>`;
}

/** Needs you (§3.1: only a failure or "can't update here"): one item from the store, not counted in the server's badge. */
/** #4487 review P2: the one update item Needs you shows, counts and weighs for its empty state — "failed", "cant" (can't
 *  update here: the card says so, or the pre-flight is class stop; never while Not now), or null. */
export function updateAttention(info) {
  const c = info && info.admin ? info.card : null;
  if (!c) return null;
  if (c.state === "failed") return "failed";
  if ((c.state === "cant" || (info.preflight && info.preflight.class === "stop")) && c.state !== "not-now") return "cant";
  return null;
}
export function UpdateNeedsItem({ info, settingsHref, deps }) {
  const kind = updateAttention(info);
  if (!kind) return null;
  const c = info.card, fails = failedChecks(info.preflight);
  if (kind === "failed") return html`<section class="n-group uc-needs"><div class="n-item"><strong>${t("update.failed_" + ((c.failed && c.failed.cause) || "other"))}</strong>
    <p class="muted">${c.failed && c.failed.rolledBack ? t("update.unchanged", info.current) : t("update.afterInstall")}</p>
    <div class="n-actions"><a class="btn btn-sm" href=${settingsHref}>${t("app.settings")}</a>
      ${deps && c.failureId ? html`<button type="button" class="btn btn-sm" onClick=${() => answerCard({ action: "dismiss", failureId: c.failureId }, deps)}>${t("update.dismiss")}</button>` : null}</div></div></section>`;
  // Can't update here: the reason itself is the one line (the leader's copy pass), with the way to Settings.
  const first = fails[0];
  return html`<section class="n-group uc-needs"><div class="n-item"><strong>${first ? checkRich(first, c.version) : tc("cantTitle")}</strong>
    <a class="btn btn-sm" href=${settingsHref}>${t("app.settings")}</a></div></section>`;
}
