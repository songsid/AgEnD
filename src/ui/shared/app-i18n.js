// #1408 §4: one dictionary for the app, namespaced (app.*, chat.*, fleet.*, …). A panel registers its own namespace
// when it loads; t("chat.send") resolves it in the chosen language and falls back to English, then to the key.
// The language is the person's choice — kept on the host since #1665 and cached in this browser as agend_lang, the key
// every panel has used — else the device's.

const tables = { en: {}, "zh-TW": {} };
const listeners = new Set();

/** The device's own language: what applies when none is chosen. */
export function deviceLanguage() { return typeof navigator !== "undefined" && /^zh/i.test(navigator.language || "") ? "zh-TW" : "en"; }
function cacheLang(v) { try { if (v) localStorage.setItem("agend_lang", v); else localStorage.removeItem("agend_lang"); } catch { /* this page only */ } }
/**
 * #1665: the signed-in page carries the host's values (<html data-prefs>) — the same rule as theme.js: the host's
 * language is this page's (the browser's copy is refreshed, best effort); none chosen on the host and this device in
 * step with it: the device's language; not in step yet, or no data-prefs: this browser's copy, else the device's.
 */
function initialLang() {
  let d = null;
  try { d = JSON.parse(document.documentElement.getAttribute("data-prefs") || "null"); } catch { d = null; }
  if (d && typeof d === "object" && d.values && typeof d.values === "object") {
    const host = d.values.lang;
    if (host === "en" || host === "zh-TW") { cacheLang(host); return host; }
    let inStep = false;
    try { inStep = localStorage.getItem("agend_prefs_synced") === "1"; } catch { inStep = false; }
    if (inStep) { cacheLang(null); return deviceLanguage(); }
  }
  try { const v = localStorage.getItem("agend_lang"); if (v === "en" || v === "zh-TW") return v; } catch { /* none */ }
  return deviceLanguage();
}
let current = initialLang();
// M-2733: the page says its language from the start, not only after a change: the host writes <html lang> only from its
// own prefs, so a language from this browser or the device left "en" — and :lang(zh-Hant) rules (no upper-cased
// headings in Chinese) and screen readers took the Chinese page for English.
if (typeof document !== "undefined" && document.documentElement) document.documentElement.lang = current === "zh-TW" ? "zh-Hant" : "en";

/** Add a namespace: `register("chat", { en: {...}, "zh-TW": {...} })`. */
export function register(ns, byLang) {
  for (const lang of Object.keys(tables)) {
    for (const [k, v] of Object.entries((byLang && byLang[lang]) || {})) tables[lang][`${ns}.${k}`] = v;
  }
}

export function lang() { return current; }

/**
 * Choose a language; every subscriber re-renders (a new navigation lease, §4). `{ store: false }`: this page only —
 * the host's "none chosen" arriving from another device (app-prefs.js), which leaves no copy in this browser.
 */
export function setLang(next, opts = {}) {
  if (next !== "en" && next !== "zh-TW") return;
  current = next;
  if (opts.store !== false) cacheLang(next);
  if (typeof document !== "undefined" && document.documentElement) document.documentElement.lang = next === "zh-TW" ? "zh-Hant" : "en";
  for (const fn of listeners) fn(next);
}
export function onLang(fn) { listeners.add(fn); return () => listeners.delete(fn); }

/** #2347: a string in a given language (settings search matches the labels of both), English when it has none. */
export function tIn(language, key) {
  const table = tables[language] || tables.en;
  return table[key] ?? tables.en[key] ?? key;
}

/** "{0} is working…" with its values filled in. Text only: callers render it as text, never as markup. */
export function t(key, ...values) {
  let s = tables[current][key] ?? tables.en[key] ?? key;
  values.forEach((v, i) => { s = s.split(`{${i}}`).join(String(v)); });
  return s;
}

register("app", {
  en: {
    brand: "AgEnD", fleet: "Fleet", fleetOverview: "Fleet", view: "View", settings: "Settings", instances: "Instances", newInstance: "New instance", newAgent: "New agent",
    collapse: "Hide the sidebar", expand: "Show the sidebar", openMenu: "Open the sidebar", closeMenu: "Close the sidebar",
    resizeSidebar: "Sidebar width", resizeSidebarHint: "Drag to resize · double-click to reset",
    sidebarDensity: "Sidebar agent list", sidebarDetailed: "Detailed", sidebarCompact: "Compact",
    compactName: "Compact row name", compactNickname: "Display name", compactInstance: "Instance name",
    names: "Names", namesNickname: "Nickname first", namesInstance: "Real name first",
    theme: "Theme", themeSystem: "System", themeLight: "Light", themeDark: "Dark", language: "Language",
    themeOther: "Other…", themeOtherActive: "Colours: {0}…", themeChoose: "Choose…", colours: "Colours", apply: "Apply",
    paletteDefault: "Default", paletteSky: "Clear Sky", paletteMeadow: "Meadow", paletteViolet: "Night Violet", paletteMint: "Mint",
    previews: "Allow HTML previews", tour: "Tour", tourTitle: "Show the web chat tour again",
    needsYou: "needs you", approxNote: "Read from the terminal, so approximate", chat: "Chat", details: "Settings", log: "Log", instanceViews: "Views of {0}",
    textSize: "Text size: {0}", textSize_s: "S", textSize_m: "M", textSize_l: "L", textSize_fit: "Fit", usage: "Usage", usageHide: "Hide usage",
    ownerCssKeep: "Keep this custom CSS?", ownerCssKeepLeft: "Reverts in {0} s", ownerCssKeepYes: "Keep", ownerCssKeepNo: "Revert",
    statusQueued: "queued", statusStarting: "starting", fleetStarting: "Fleet starting {0}/{1}…", statusRunning: "running", statusStopped: "stopped", statusPaused: "paused", statusCrashed: "crashed", statusWorking: "working", statusStuck: "looks stuck", statusIdle: "idle",
    connReconnecting: "Can't reach AgEnD — it may be restarting. Reconnecting…", connReconnectingIn: "Can't reach AgEnD — it may be restarting. Trying again in {0} s.",
    hydrating: "Loading what is open now…", hydrateFailed: "Could not load what is open now (prompts, ticks).",
    skip: "Skip to the conversation", loadFailed: "This could not be loaded.", retry: "Try again", reloadPage: "Reload the page", loading: "Loading…",
    noInstances: "No instances yet", noInstancesHint: "Create one to start chatting.",
    guestChip: "Guest", guestAs: "Guest · {0}", guestAsOn: "Guest · {0} ({1})", guestHint: "You see only the agents you can already use in chat.",
    session: "Session", signIn: "Sign in", signedIn: "Signed in", signedOut: "Not signed in", thisDevice: "This device", devicePrefs: "Theme and language",
    lastActive: "active {0}", justNow: "just now", minAgo: "{0} min ago", hrAgo: "{0} h ago", signOut: "Sign out",
    signOutAll: "Sign out everywhere", devices: "Signed-in devices", expires: "Ends by {0} at the latest, or after {1} unused",
    failed: "That did not work — try again.", close: "Close", more: "More actions", menu: "Menu",
    pendingTitle: "Changes waiting for confirmation", pending_pending: "Waiting for confirmation", pending_applying: "Confirmed — applying…",
    pendingWeb: "Confirmed by your account as a signed-in admin.",
    pending_applied: "Confirmed and applied", pending_rejected: "Not applied", pending_expired: "Expired",
    pending_stale: "Not applied — settings changed meanwhile", pending_failed: "Confirmed, but applying it failed",
    pendingLeft: "{0} left", withdraw: "Withdraw",
    // #2868: where to confirm it, said plainly; the host's command folded away unless it is the only way.
    pendingPosting: "Sending the confirm card to General…", pendingChatWhere: "To apply it, press Confirm on the card in General on {0}.",
    pendingHostOnly: "No General can take the confirm card. Confirm it on the AgEnD computer: {0}", pendingAdvanced: "Advanced: confirm on the AgEnD computer",
    pendingSelf: "You are signed in as an admin, so you can apply it here.", pendingApplyNow: "Apply now",
    pendingApplyRefused: "This browser can't apply it here now. Another way to confirm it: the card in General (if this fleet has chat), or your authenticator code if you asked for one.",
    opWriting: "Applying settings… {0}/{1}", opWaiting: "Settings: waiting for confirmation in chat", opApplying: "Applying settings…",
    opDone: "Settings applied", opRestart: "Settings saved — AgEnD needs a restart to use them", opPartial: "Some settings were not applied",
    opFailed: "Settings were not applied", openSettings: "Open Settings",
    restartWaiting: "{0} saved change(s) take effect after AgEnD restarts", restartNow: "Restart now", restartLater: "Later",
    restartConfirm: "Restart AgEnD now?\n\nEvery agent stops and starts again, work in progress is interrupted, and the panel is unreachable for up to a minute. A notice is posted to your chat channel.",
    // S-92: a fleet with no chat connection — its restart is recorded in the dashboard's Notices instead.
    restartConfirmWebOnly: "Restart AgEnD now?\n\nEvery agent stops and starts again, work in progress is interrupted, and the panel is unreachable for up to a minute. It is recorded in this dashboard's Notices.",
    restartOnHost: "Restart AgEnD to use them.",
    restartOnHostChat: "Send /restart in General to use them.",
    restartRefused: "Restart refused: {0}",
    pendingSent: "Sent for confirmation — a fleet admin confirms it in chat.",
    pendingSelfSent: "Confirmed by your account — applying.",
    needsNav: "Needs you", needsTab: "Needs you", needsCount: "{0} waiting", noticesNav: "Notices", noticesCount: "{0} unread", taskUnreadCount: "{0} task cards with new replies", taskUnreadOne: "1 task card has new replies",
    // #2293: global search — chats, cross-instance messages and tasks (not the sidebar's filter of agents).
    search: "Search", searchTitle: "Search chats, messages between agents and tasks ({0})",
    confirmTitle: "Please confirm", confirmOk: "Continue", cancel: "Cancel",
    sidePanelLeave: "Leave {0} without saving? Your changes there will be lost.", sidePanelDiscard: "Discard changes",
    // The server's own wording (src/locale.ts needs.reason.*), so the web says what Discord says.
    needs_reason_read_only_unavailable: "This agent didn't start because AgEnD couldn't lock it to read-only. Check the Claude Code version and settings.",
    needs_hub_address_settings: "Open Settings", needs_hub_address_keep_off: "Keep it off", needs_hub_address_got_it: "Got it", needs_reason_hub_address: "Hub address", needs_reason_hub_external_spike: "Hub external address", needs_hub_address_verify: "The external address {0} can be opened from outside without email verification. Turn it on so a new browser needs a code first.", needs_hub_address_public: "The Hub was opened from a public network address at {0}, where email verification doesn't apply. If you didn't expect this, check your router's port forwarding and your proxy.", needs_reason_hub_share_blocked: "Shared on the Hub, but can't take questions", needs_hub_share_blocked_acp: "It runs over ACP, so Hub questions can't reach it and end without an answer. Change its execution mode to Terminal (tmux), or stop sharing it.", needs_hub_share_blocked_windows: "It runs in the Windows Runtime, so Hub questions can't reach it and end without an answer. Stop sharing it.", needs_reason_unsent_text: "Unsent text is blocking this agent's messages", needs_unsent_text_step: "Its input box holds unsent text. AgEnD won't type over it, so messages have waited over 10 minutes. On the AgEnD computer, open the agent with agend attach, then send or clear the text. A restart would lose it.", needs_reason_hub_unanswered: "Hasn't answered the last {0} questions from Hub rooms, since {1}", needs_hub_unanswered_step: "Send it a message to see if it responds. This goes away the next time it answers or reacts in a Hub room.", needs_reason_deliveries_held: "Messages are not reaching this agent", needs_deliveries_held_step: "It looks idle, but AgEnD can't confirm it is ready, so its messages have waited over 10 minutes. If this doesn't clear, restart the agent.", needs_reason_kiro_choice: "Kiro needs your decision", needs_reason_hang: "Not responding", needs_reason_exited: "Exited", needs_reason_assist: "Waiting at its terminal", needs_reason_question: "Asking you a question", needs_reason_permission: "Permission needed", needs_reason_dangerous_command: "Dangerous command held: review it", needs_reason_login: "Waiting to connect its AI account", needs_reason_dialog: "Waiting at a dialog", needs_reason_grok_free_usage: "Grok's free usage is used up. Press Shift+x in its View tab to close the upgrade offer.", needs_reason_codex_policy_recourse: "Codex's safety check blocked this turn", needs_policy_recourse_next: "Recommended: hand it to the dispatcher (the agent that assigned this work). Or pick one of Codex's rewordings to continue.", needs_policy_recourse_agent: "Agent: {0}", needs_policy_recourse_handoff: "Hand to the dispatcher", needs_policy_recourse_handoff_busy: "Handing to the dispatcher…", needs_policy_recourse_pending: "Handing this work to the dispatcher…", needs_policy_recourse_handed: "Handed to the dispatcher", needs_policy_recourse_handoff_failed: "AgEnD could not reach the dispatcher; the CLI stays as it was. Check the task and try again.", needs_policy_recourse_explain: "The rewrite buttons below show suggestions from Codex. Choose one to start a new chat with that wording. The scope of the work may narrow.", needs_policy_recourse_feedback: "'Give feedback' only reports that the block was wrong. It doesn't continue the work.", needs_policy_recourse_suggestions: "Codex's suggestions", needs_reason_terminal_input: "May be waiting for input", needs_reason_auth_paused: "Paused: AI account not connected", needs_reason_host_health: "Host health", needs_reason_claude_session_refused: "Claude couldn’t send your message on this AI account. Start a fresh session or switch back to the account that started this one, then resend your message. If you switched accounts in Claude’s terminal, restart the agent before resending.", needs_reason_model_unavailable: "Choose an available Codex model", needs_reason_stale_auth: "Codex needs a restart", needs_stale_auth_detail: "Codex cannot refresh this agent’s current sign-in. Restart the agent; sign in again only if Codex asks.", needs_reason_backend_signin: "AI account needs connecting", needs_reason_config_invalid: "Configuration file needs attention", needs_reason_hub_proposal: "Hub action proposed: review locally", needs_reason_hub_execution_hold: "Hub work held: review locally", needs_reason_hub_share_lapsed: "Hub share needs to be shared again: its backend or folder changed", needs_reason_hub_policy_setup: "Asks how it should answer on the Hub", needs_reason_hub_unavailable: "Hub not running", needs_reason_hub_access: "Access requests", openHubAccess: "Open in Hub", needs_reason_hub_member_unavailable: "Hub connection not ready", needs_reason_config_fallback: "Running on stored configuration", config_history_edit: "{0}, line {1}, column {2}: {3}. AgEnD is still running on the previous settings. The next restart would use the stored valid copy from {4}. Correct the YAML error; the file has not been changed by AgEnD.", config_history_no_history: "{0}, line {1}, column {2}: {3}. AgEnD keeps running on the previous settings. Fix the YAML error before the next restart: there is no saved valid copy to fall back on. The file is as you left it.", config_history_fallback: "{0}, line {1}, column {2}: {3}. AgEnD started using the stored valid copy from {4}. Correct the YAML error and reload the settings. The file on disk has not been changed by AgEnD.", needs_reason_general_windows_offline: "General’s Windows PC is offline", needs_reason_general_location_hold: "Run General on", needs_reason_native_pane_hold: "Windows agent needs attention", needs_reason_claude_safeguard: "Safeguards stopped this agent's reply", needs_reason_claude_safeguard_undo: "Flagged turn removed", needs_reason_model_switch: "Claude model switched", needs_reason_crashed: "Crashed", needs_reason_backend_missing: "AI CLI not installed", needs_reason_mcp_missing: "MCP servers missing after an AI account switch", needs_mcp_missing_detail: "{0} ({1} → {2})", needs_mcp_missing_sep: ", ", needs_reason_connector_signin: "Waiting for an MCP sign-in", needs_connector_signin_detail: "{0}: {1}", needs_connector_signin_step: "connect it in claude.ai's connector settings or the Claude app, signed in to the same account", needs_reason_usage_limit: "Usage limit reached · reset time unknown", needs_reason_delivery_uncertain: "Could not confirm delivery", needs_reason_delivery_failed: "Delivery failed", needs_reason_missed_offline: "Missed while AgEnD was offline", needs_reason_task_review: "Waiting for your confirmation", needs_reason_task_blocked: "Blocked: asks you", needs_reason_task_stalled: "Its assignee went quiet",
  },
  "zh-TW": {
    brand: "AgEnD", fleet: "Fleet", fleetOverview: "Fleet 概覽", view: "檢視", settings: "設定", instances: "Agent", newInstance: "新增 Agent", newAgent: "新增 Agent",
    collapse: "隱藏側邊欄", expand: "顯示側邊欄", openMenu: "打開側邊欄", closeMenu: "關閉側邊欄",
    resizeSidebar: "側邊欄寬度", resizeSidebarHint: "拖曳調整寬度 · 按兩下恢復預設",
    sidebarDensity: "側邊欄 Agent 清單", sidebarDetailed: "詳細", sidebarCompact: "精簡",
    compactName: "精簡列名稱", compactNickname: "暱稱", compactInstance: "實際名稱",
    names: "名稱", namesNickname: "暱稱優先", namesInstance: "實際名稱優先",
    theme: "主題", themeSystem: "跟隨系統", themeLight: "淺色", themeDark: "深色", language: "語言",
    themeOther: "其他…", themeOtherActive: "配色：{0}…", themeChoose: "選擇…", colours: "配色", apply: "套用",
    paletteDefault: "預設", paletteSky: "晴空", paletteMeadow: "青草", paletteViolet: "夜紫", paletteMint: "薄荷",
    previews: "允許預覽 HTML", tour: "導覽", tourTitle: "再看一次網頁聊天導覽",
    needsYou: "等你回應", approxNote: "從終端畫面判讀，僅供參考", chat: "聊天", details: "設定", log: "紀錄", instanceViews: "{0} 的檢視",
    textSize: "字級：{0}", textSize_s: "小", textSize_m: "中", textSize_l: "大", textSize_fit: "填滿", usage: "用量", usageHide: "隱藏用量",
    ownerCssKeep: "保留這份自訂 CSS？", ownerCssKeepLeft: "{0} 秒後還原", ownerCssKeepYes: "保留", ownerCssKeepNo: "還原",
    statusQueued: "等待啟動", statusStarting: "啟動中", fleetStarting: "Fleet 啟動中 {0}/{1}…", statusRunning: "執行中", statusStopped: "已停止", statusPaused: "已暫停", statusCrashed: "已當掉", statusWorking: "工作中", statusStuck: "似乎卡住", statusIdle: "閒置",
    connReconnecting: "連不上 AgEnD——可能正在重新啟動。正在重新連線…", connReconnectingIn: "連不上 AgEnD——可能正在重新啟動。{0} 秒後再試。",
    hydrating: "正在載入目前的狀態…", hydrateFailed: "無法載入目前的狀態（提示、送達標記）。",
    skip: "跳到對話", loadFailed: "無法載入。", retry: "再試一次", reloadPage: "重新載入頁面", loading: "載入中…",
    noInstances: "還沒有 Agent", noInstancesHint: "建立一個就能開始聊天。",
    guestChip: "訪客", guestAs: "訪客 · {0}", guestAsOn: "訪客 · {0}（{1}）", guestHint: "你只會看到在聊天中本來就能用的 Agent。",
    session: "登入狀態", signIn: "登入", signedIn: "已登入", signedOut: "尚未登入", thisDevice: "這台裝置", devicePrefs: "主題與語言",
    lastActive: "{0}活動", justNow: "剛剛", minAgo: "{0} 分鐘前", hrAgo: "{0} 小時前", signOut: "登出",
    signOutAll: "全部登出", devices: "已登入的裝置", expires: "最晚 {0} 結束；閒置 {1} 也會結束",
    failed: "沒有成功，請再試一次。", close: "關閉", more: "更多動作", menu: "選單",
    pendingTitle: "等待確認的變更", pending_pending: "等待確認", pending_applying: "已確認——套用中…",
    pendingWeb: "由你的帳號以已登入的管理員身分確認。",
    pending_applied: "已確認並套用", pending_rejected: "未套用", pending_expired: "已逾時",
    pending_stale: "未套用——設定在這期間已變動", pending_failed: "已確認，但套用失敗",
    pendingLeft: "剩 {0}", withdraw: "撤回",
    pendingPosting: "正在把確認卡送到 General…", pendingChatWhere: "要套用，請到 {0} 的 General，在確認卡上按「確認」。",
    pendingHostOnly: "沒有可以接收確認卡的 General。請在 AgEnD 電腦上確認：{0}", pendingAdvanced: "進階：在 AgEnD 電腦上確認",
    pendingSelf: "你已用管理員身分登入，可以直接在這裡套用。", pendingApplyNow: "立即套用",
    pendingApplyRefused: "這個瀏覽器現在無法直接套用。其他確認方式：General 的確認卡（有接聊天平台時），或你要求時用你的驗證碼。",
    opWriting: "正在套用設定… {0}/{1}", opWaiting: "設定：等待在聊天中確認", opApplying: "正在套用設定…",
    opDone: "設定已套用", opRestart: "設定已儲存——需要重新啟動 AgEnD 才會生效", opPartial: "部分設定沒有套用",
    opFailed: "設定沒有套用", openSettings: "開啟設定",
    restartWaiting: "{0} 項已儲存的變更要在 AgEnD 重新啟動後才會生效", restartNow: "立即重新啟動", restartLater: "稍後",
    restartConfirm: "現在重新啟動 AgEnD？\n\n所有 Agent 都會停止再啟動，進行中的工作會被中斷，面板會有最多約一分鐘無法連線。聊天頻道會收到一則通知。",
    restartConfirmWebOnly: "現在重新啟動 AgEnD？\n\n所有 Agent 都會停止再啟動，進行中的工作會被中斷，面板會有最多約一分鐘無法連線。這次重新啟動會記錄在這個儀表板的通知中。",
    restartOnHost: "請重新啟動 AgEnD 讓它們生效。",
    restartOnHostChat: "請在 General 傳 /restart 讓它們生效。",
    restartRefused: "重新啟動被拒絕：{0}",
    pendingSent: "已送出確認——由 Fleet 管理員在聊天中確認。",
    pendingSelfSent: "已由你的帳號確認——套用中。",
    needsNav: "等你處理", needsTab: "待處理", needsCount: "{0} 件待處理", noticesNav: "通知", noticesCount: "{0} 則未讀", taskUnreadCount: "{0} 張任務卡有新回覆", taskUnreadOne: "1 張任務卡有新回覆",
    search: "搜尋", searchTitle: "搜尋聊天、Agent 之間的訊息與任務（{0}）",
    confirmTitle: "請確認", confirmOk: "繼續", cancel: "取消",
    sidePanelLeave: "不儲存就離開「{0}」？你在那裡的修改會遺失。", sidePanelDiscard: "捨棄修改",
    needs_reason_read_only_unavailable: "這個 Agent 沒有啟動，因為 AgEnD 無法把它鎖成唯讀。請檢查 Claude Code 的版本和設定。",
    needs_hub_address_settings: "開啟設定", needs_hub_address_keep_off: "保持關閉", needs_hub_address_got_it: "知道了", needs_reason_hub_address: "Hub 位址", needs_reason_hub_external_spike: "Hub 外部位址", needs_hub_address_verify: "外部位址 {0} 目前從外部開啟時不需要電子郵件驗證。開啟後，新的瀏覽器必須先輸入驗證碼。", needs_hub_address_public: "有人從公開網路位址開啟了 Hub 的 {0}，這個位址不會要求電子郵件驗證。如果不是你預期的，請檢查路由器的連接埠轉發和反向代理設定。", needs_reason_hub_share_blocked: "已分享到 Hub，但收不到問題", needs_hub_share_blocked_acp: "它以 ACP 執行，收不到 Hub 的問題，所以問題都會直接結束，沒有回答。請把執行模式改成「終端機（tmux）」，或停止分享。", needs_hub_share_blocked_windows: "它在 Windows Runtime 執行，收不到 Hub 的問題，所以問題都會直接結束，沒有回答。請停止分享。", needs_reason_unsent_text: "輸入框裡沒送出的文字擋住了這個 Agent 的訊息", needs_unsent_text_step: "它的輸入框裡有還沒送出的文字，AgEnD 不會蓋掉它，所以訊息已經等了超過 10 分鐘。請在 AgEnD 電腦執行 agend attach 打開這個 Agent，再送出或清掉這段文字。重新啟動會讓這段文字消失。", needs_reason_hub_unanswered: "從 {1} 起，Hub 房間的最近 {0} 個問題都沒有回答", needs_hub_unanswered_step: "傳一則訊息給它，看看有沒有回應。它下次在 Hub 房間回答或用表情回應後，這則就會消失。", needs_reason_deliveries_held: "訊息送不到這個 Agent", needs_deliveries_held_step: "它看起來閒置，但 AgEnD 無法確認它可以接收，訊息已經等了超過 10 分鐘。如果一直沒有恢復，請重新啟動這個 Agent。", needs_reason_kiro_choice: "Kiro 需要你決定", needs_reason_hang: "沒有回應", needs_reason_exited: "已結束", needs_reason_assist: "在終端機上等待", needs_reason_question: "正在問你問題", needs_reason_permission: "需要權限", needs_reason_dangerous_command: "危險指令已暫停：請檢查", needs_reason_login: "等待連接 AI 帳號", needs_reason_dialog: "停在對話框", needs_reason_grok_free_usage: "Grok 的免費用量已用完。到這個 Agent 的「檢視」分頁按 Shift+x 關閉升級畫面。", needs_reason_codex_policy_recourse: "Codex 的安全檢查擋下了這一輪", needs_policy_recourse_next: "建議交給派工的人（指派這件工作的 Agent）處理；也可以選一個 Codex 建議的改寫繼續。", needs_policy_recourse_agent: "Agent：{0}", needs_policy_recourse_handoff: "交給派工的人處理", needs_policy_recourse_handoff_busy: "正在交給派工的人…", needs_policy_recourse_pending: "正在交給派工的人處理…", needs_policy_recourse_handed: "已交給派工的人處理", needs_policy_recourse_handoff_failed: "無法通知派工的人，CLI 維持原樣。請檢查工作卡後再試一次。", needs_policy_recourse_explain: "下方的改寫按鈕顯示 Codex 的建議。選一個，Codex 會用那句改寫開新對話繼續，但工作範圍可能變小。", needs_policy_recourse_feedback: "「Give feedback」只回報這次擋錯了，不會繼續工作。", needs_policy_recourse_suggestions: "Codex 的建議（原文）", needs_reason_terminal_input: "可能在等輸入", needs_reason_auth_paused: "已暫停：AI 帳號未連接", needs_reason_host_health: "主機狀態", needs_reason_claude_session_refused: "Claude 無法使用目前的 AI 帳號傳送這則訊息。請開始新的對話，或切回原本開始這段對話的帳號，再重新傳送訊息。如果是在 Claude 終端機內切換帳號，請先重新啟動 Agent 再傳送。", needs_reason_model_unavailable: "請選擇可用的 Codex 模型", needs_reason_stale_auth: "Codex 需要重新啟動", needs_stale_auth_detail: "Codex 無法更新這個 Agent 執行中使用的登入。請重新啟動 Agent；只有 Codex 要求時才需要重新登入。", needs_reason_backend_signin: "需要連接 AI 帳號", needs_reason_config_invalid: "設定檔需要處理", needs_reason_hub_proposal: "Hub 提議操作：請在本機檢視", needs_reason_hub_execution_hold: "Hub 工作已暫停：請在本機檢視", needs_reason_hub_share_lapsed: "Hub 分享需要重新分享：它的後端或資料夾換了", needs_reason_hub_policy_setup: "想請你決定它在 Hub 上回答到什麼程度", needs_reason_hub_unavailable: "Hub 未在執行", needs_reason_hub_access: "開通申請", openHubAccess: "在 Hub 開啟", needs_reason_hub_member_unavailable: "Hub 連線未就緒", needs_reason_config_fallback: "正在使用儲存的設定副本", config_history_edit: "{0} 第 {1} 行、第 {2} 欄：{3}。AgEnD 仍使用先前的設定執行。下次重新啟動會改用 {4} 儲存的有效副本。請修正 YAML 錯誤；AgEnD 未更動此檔案。", config_history_no_history: "{0} 第 {1} 行、第 {2} 欄：{3}。AgEnD 繼續使用先前的設定執行。請在下次重新啟動前修正 YAML 錯誤：目前沒有可退回的有效副本。檔案維持你留下的樣子。", config_history_fallback: "{0} 第 {1} 行、第 {2} 欄：{3}。AgEnD 已使用 {4} 儲存的有效副本啟動。請修正 YAML 錯誤並重新載入設定。AgEnD 未更動磁碟上的檔案。", needs_reason_general_windows_offline: "General 所在的 Windows 電腦已離線", needs_reason_general_location_hold: "General 執行位置", needs_reason_native_pane_hold: "Windows Agent 需要處理", needs_reason_claude_safeguard: "安全機制擋下這個 Agent 的回覆", needs_reason_claude_safeguard_undo: "已移除被擋下的那一輪", needs_reason_model_switch: "Claude 模型已切換", needs_reason_crashed: "已崩潰", needs_reason_backend_missing: "AI CLI 沒有安裝", needs_reason_mcp_missing: "切換 AI 帳號後缺少 MCP 伺服器", needs_mcp_missing_detail: "{0}（{1} → {2}）", needs_mcp_missing_sep: "、", needs_reason_connector_signin: "等待 MCP 登入", needs_connector_signin_detail: "{0}：{1}", needs_connector_signin_step: "請用同一個帳號，在 claude.ai 的連接器設定或 Claude App 中連接它", needs_reason_usage_limit: "用量已達上限 · 恢復時間未知", needs_reason_delivery_uncertain: "無法確認是否送達", needs_reason_delivery_failed: "傳送失敗", needs_reason_missed_offline: "AgEnD 離線時錯過", needs_reason_task_review: "等你確認", needs_reason_task_blocked: "卡住，在問你", needs_reason_task_stalled: "接手者很久沒有動靜",
  },
});
