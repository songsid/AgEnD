// #2347 §6: the settings registry — one entry per setting, for Settings' search and the Ctrl K "Settings" group: where it
// is (its section, and the element to bring into view), what it is called in both languages (a settings string key,
// `labelKey`, or `label`), its config key, and the words people search with (synonyms, in both languages). A test
// mounts every section and checks each field drawn has an entry, and each entry's element is drawn in its section.
import { lang, tIn } from "/assets/app-i18n.js";
import { sectionPath } from "/assets/app-route.js";
import { navigate } from "/assets/app-nav.js";
import "./settings-strings.js";
import "./settings-shared-strings.js";   // search shows these labels from outside Settings (dailyTips, hangEnabled, crossInstanceVisibility)
import "./settings-revoke-strings.js";   // settings.vaRevokeOthers, the revoke button's label (a file of its own: PR #3553 review)
import "./settings-public-session-strings.js";   // #3708: publicSessionAbsolute / publicSessionIdle (a file of its own)
import "./settings-access-strings.js";   // …and this one (webLoginQr), added by Access & security (#3061)
import "/assets/chat-strings.js";
import { GUESTS_SETTINGS } from "./settings-guests-entries.js";
import { MUSE_DOOR_SETTINGS } from "./settings-muse-door-entries.js";
import { hostMonitoringVisible } from "./settings-capabilities.js";
import { CLI_CAPS } from "./cli-caps.js";

const L = (en, zh) => ({ en, "zh-TW": zh });
// The CLIs' names as search words for the AI accounts (AGEND-288), from the registry-generated cli-caps.js — not a list written out here:
// each id ("claude-code") and its first word ("claude").
const CLI_WORDS = Object.keys(CLI_CAPS).flatMap((id) => [id, id.split("-")[0]]);
/** [id, section, target, labelKey | label, config key, words en, words zh] */
const ROWS = [
  ["request.context", "access", "#request-context", null, null, ["contact", "approval", "request", "permissions"], ["聯絡", "核准", "請求", "權限"], L("Request-based contact approvals", "依請求核准聯絡")],
  ["host.monitoring", "notifications", "#host-monitoring", null, "monitoring.enabled", ["host", "health", "monitoring", "disk", "memory", "cpu", "agent footprint"], ["主機", "監測", "磁碟", "記憶體", "資源用量"], L("Host monitoring", "主機監測")],
  ["host.clock", "notifications", "#host-clock", null, null, ["clock", "time", "time sync", "ntp", "hwclock", "skew"], ["時鐘", "時間", "校時"], L("The AgEnD computer's clock", "AgEnD 電腦的時鐘")],   // M-4267
  ["general.location", "agent-defaults", "#general-location", null, null, ["general", "windows", "paired PC", "host", "location"], ["General", "Windows", "電腦", "主機", "執行位置"], L("Run General on", "General 執行位置")],
  // alpha.6 feedback (#2): "hub" found nothing — Settings → Hub's cards. Connect to a Hub is drawn once membership is on.
  ["hub.membership", "hub", "#hubMemberEnabled", null, "hub_member.enabled", ["hub", "team hub", "membership", "connect", "join", "pair", "share agents"], ["Hub", "團隊 Hub", "成員", "連線", "加入", "配對", "分享"], L("Allow this fleet to connect to a Hub", "允許這個 Fleet 連線至 Hub")],
  ["hub.room-history", "hub", "#hubRoomHistory", null, "hub_member.room_history", ["hub", "room history", "earlier messages", "group room", "history"], ["Hub", "房間歷史", "較早訊息", "群組房間", "歷史"], L("Let agents read Hub room history", "允許 Agent 讀取 Hub 房間歷史")],
  ["hub.company-address", "hub", "#hubCompanyAddress", null, null, ["hub", "organization account", "organization link", "company account", "company link", "sign in", "connect", "join"], ["Hub", "組織帳號", "組織連結", "公司帳號", "公司連結", "登入", "連接", "加入"], L("Hub address", "Hub 位址")],
  ["hub.connect", "hub", "#hub-connect", null, null, ["hub", "connect to a hub", "pairing code", "hub address", "fingerprint", "pair", "unpair", "disconnect", "join"], ["Hub", "連線至 Hub", "配對碼", "Hub 位址", "指紋", "配對", "解除配對", "中斷連線", "加入"], L("Connect to a Hub", "連線至 Hub")],
  ["quota.notices", "notifications", "#quota-notices", null, "defaults.quota_notice", ["usage", "quota", "notifications", "remaining", "weekly"], ["用量", "額度", "提醒", "通知", "剩餘"], L("Quota notices", "用量提醒")],
  // You · Preferences
  ["profile.name", "preferences", "#profile-name", "settings.profileTitle", null, ["name", "display name", "who agents see", "profile"], ["名字", "名稱", "顯示名稱", "個人資料"]],
  ["prefs.theme", "look", "#pref-theme", "app.theme", null, ["theme", "dark", "light", "dark mode", "colour scheme", "colours", "Clear Sky", "Meadow", "Night Violet", "Mint"], ["主題", "深色", "淺色", "外觀", "配色", "晴空", "青草", "夜紫", "薄荷"]],
  ["prefs.lang", "preferences", "#pref-lang", "app.language", null, ["language", "dashboard language", "english", "chinese", "locale"], ["語言", "介面語言", "中文", "英文"]],
  ["prefs.density", "preferences", "#pref-density", "app.sidebarDensity", null, ["sidebar", "compact", "detailed", "density", "agent list"], ["側邊欄", "精簡", "詳細", "密度", "Agent 清單"]],
  ["prefs.compactName", "preferences", "#pref-compact-name", "app.compactName", null, ["compact", "display name", "instance name"], ["精簡", "暱稱", "實際名稱"]],
  ["prefs.names", "preferences", "#pref-names", "app.names", null, ["names", "nickname", "real name", "instance name", "display"], ["名稱", "暱稱", "實名"]],
  ["prefs.chatCopy", "preferences", "#pref-chat-copy", "chatCopy.keep", null, ["offline", "cache", "chat copy", "faster", "privacy"], ["快取", "離線", "聊天紀錄", "隱私"]],
  ["prefs.previews", "preferences", "#pref-previews", "chat.previews", null, ["html preview", "preview", "iframe"], ["預覽", "HTML 預覽"]],
  ["prefs.tour", "preferences", "#tourBtn", "chat.tour", null, ["tour", "help", "walkthrough", "guide"], ["導覽", "說明", "教學"]],
  ["prefs.shortcuts", "preferences", "#keyboardShortcutsBtn", null, null, ["keyboard shortcuts", "hotkeys", "keys", "help", "ctrl", "command"], ["快捷鍵", "快速鍵", "鍵盤", "說明"], L("Keyboard shortcuts", "快捷鍵")],
  ["device.motion", "look", "#fx-follow-reduced-motion", "settings.themesFollowMotion", null, ["reduced motion", "animation", "effects", "accessibility"], ["減少動態", "動畫", "特效", "無障礙"]],
  ["device.css-off", "look", "#css-off-here", "settings.cssDeviceOff", null, ["custom css", "css off", "this device", "safe"], ["自訂 CSS", "關閉 CSS", "這個裝置"]],
  // You · Look
  ["device.settings-width", "look", "#settings-content-width", null, null, ["settings width", "content width", "layout", "wide", "compact", "this device"], ["設定寬度", "內容寬度", "版型", "寬版", "窄版", "此裝置"], L("Settings content width", "設定頁內容寬度")],
  ["device.phone-keyboard", "look", "#phone-keyboard", null, null, ["phone keyboard", "keyboard", "mobile", "iphone", "input box", "this device"], ["手機鍵盤", "鍵盤", "手機", "輸入框", "此裝置"], L("Phone keyboard", "手機鍵盤")],
  ["look.avatarCli", "look", "#look-cli-avatar", "settings.lookAvatarCli", "nav.avatarCli", ["cli", "badge", "avatar"], ["頭像", "圖示"]],
  ["look.compactCli", "look", "#look-cli-compact", "settings.lookCompactCli", "nav.compactCli", ["cli", "compact", "sidebar"], ["精簡", "圖示"]],
  ["look.themes", "look", "#fx-show-themes", "settings.themesShow", "fx.show", ["agent themes", "themes", "effects", "widgets"], ["主題", "Agent 的主題", "特效", "小工具"]],
  ["look.colours", "look", ".s-colors", "settings.colorTitle", "color.show", ["identity colour", "color", "colour", "turn off colours"], ["識別色", "顏色", "關閉顏色"]],
  ["look.cards", "look", ".s-card-size", "settings.cardSizeTitle", "card.size", ["identity card", "card size", "portrait", "banner"], ["身分卡", "卡片大小"]],
  ["look.widget", "look", ".s-widget", "settings.widgetTitle", "widget.sidebar", ["sidebar widget", "widget", "json"], ["側邊欄小工具", "小工具"]],
  ["look.css", "look", ".s-owner-css", "settings.cssTitle", null, ["custom css", "stylesheet", "style", "css"], ["自訂 CSS", "樣式表", "樣式"]],
  ["look.mods", "look", ".s-mods", "settings.modsTitle", null, ["mod", "mods", "import", "add-on", "agendmod"], ["mod", "匯入", "擴充"]],
  ["look.restore", "look", ".s-restore", "settings.restoreTitle", null, ["restore defaults", "reset", "default"], ["還原預設值", "重設", "預設"]],
  // Fleet · Agents
  ["agents.new", "agents", "#newAgentBtn", "settings.newAgent", null, ["new agent", "create", "add agent", "instance"], ["新增 Agent", "建立", "新 Agent"]],
  ["agents.provider-keys", "accounts", ".s-provider-keys, .s-api-unavailable", "settings.providerKeys", "web.provider_secrets", ["api key", "provider", "openai", "anthropic", "token", "secret"], ["API 金鑰", "金鑰", "供應商", "token"]],
  // AGEND-288: the AI accounts have their own section, and are found by the words people use for them ("account", "帳號", a CLI's
  // name) — before this, only the provider API keys were registered, and "帳號" found Hub's company account instead. The
  // target is the Accounts group (always drawn, whatever the host's CLIs report); the rows below it come and go with the data.
  ["accounts.ai-accounts", "accounts", ".s-accounts", null, null, ["account", "accounts", "ai account", "ai accounts", "connect", "connect account", "sign in", "login", "cli login", "credential", "credential profile", "claude code", ...CLI_WORDS], ["AI 帳號", "帳號", "連接帳號", "連線", "登入", "CLI 登入", "憑證", "Claude", "Codex"], L("AI accounts", "AI 帳號")],
  ["accounts.add", "accounts", ".s-accounts", null, null, ["add account", "new account", "another account", "named account", "credential profile", "second account"], ["新增帳號", "新帳號", "另一個帳號", "命名帳號", "多個帳號"], L("Add an account", "新增帳號")],
  ["accounts.default", "accounts", ".s-accounts", null, "defaults.backend_options", ["default account", "fleet default", "which account", "move agents", "switch account", "default connection"], ["預設帳號", "預設連線", "切換帳號", "移動 Agent", "哪個帳號"], L("Default account", "預設帳號")],
  ["accounts.keepalive", "accounts", ".s-accounts", null, null, ["keep alive", "keep connection alive", "keepalive", "stay signed in", "session expires", "refresh login"], ["保持連線", "保活", "保持登入", "登入過期"], L("Keep connection alive", "保持連線")],
  // M-5947: after the AI accounts, which "account" has to find first (AGEND-288); equal scores keep this order.
  ["hub.account-recognition", "hub", "#hubAccountRecognition", null, null, ["hub", "recognize", "my account", "connected account", "who asked"], ["Hub", "辨認", "我的帳號", "連接的帳號", "提問者"], L("Let agents recognize the account that connected this Fleet", "讓 Agent 辨認連接這個 Fleet 的帳號")],
  // Equal keyword scores keep registry order. Show the server setup before the two Agent defaults that mention MCP.
  ["connectors.servers", "connectors", ".agend-connectors-intro", "settings.sec_connectors", null, ["MCP", "MCP server", "MCP servers", "connector", "connectors", "Add a connector"], ["MCP 伺服器", "連接器", "新增連接器"]],
  // M-2255: the two switches (fleet.yaml runtimes.*).
  ["runtimes.windows-cli", "runtimes", "#runtimeWindowsCli", null, "runtimes.windows_cli", ["windows cli", "agend computer", "use this pc's windows clis", "this pc", "local windows", "AGEND_WINDOWS_CLI", "codex", "claude code"], ["Windows CLI", "AgEnD 電腦", "使用這台電腦", "本機"], L("Use the AgEnD computer's Windows CLIs", "使用 AgEnD 電腦 Windows 上的 CLI")],
  ["runtimes.remote-runtime", "runtimes", "#runtimeRemoteRuntime", null, "runtimes.remote_runtime", ["pair", "remote", "other computer", "AGEND_REMOTE_RUNTIME", "tailscale", "ssh"], ["配對", "遠端", "其他電腦"], L("Allow other Windows PCs to pair", "允許其他 Windows 電腦配對")],
  ["runtimes.max-agents", "runtimes", "#runtimeMaxAgents", null, "runtimes.max_agents_per_machine", ["concurrent", "at once", "limit", "parallel", "how many agents"], ["同時", "上限", "並行", "數量"], L("Agents at once on each Windows PC", "每台 Windows 電腦同時執行的 Agent 數")],
  ["runtimes.machines", "runtimes", ".runtime-settings", "settings.sec_runtimes", null, ["runtime", "computer", "machine", "pair", "connect", "windows", "linux", "CLI"], ["執行環境", "電腦", "機器", "配對", "連接", "Windows", "CLI"]],
  ["defaults.tips", "agent-defaults", "#g-tips", "settings.dailyTips", "defaults.tips", ["daily tips", "notices"], ["每日提示"]],
  ["web.notify-login", "access", "#webNotifyLogin", "settings.webNotifyLogin", "web.notify_login", ["sign in", "login", "notices"], ["登入通知"]],
  ["web.login-qr", "access", "#webLoginQr", "settings.webLoginQr", "web.login_qr", ["qr", "qr code", "sign in", "another device", "scan", "device"], ["QR", "QR Code", "登入", "其他裝置", "掃描"]],
  // Fleet · Agent defaults
  ["defaults.locale", "agent-defaults", "#g-locale", "settings.language", "defaults.locale", ["language", "bot language", "reply language", "locale"], ["語言", "回覆語言", "bot 語言"]],
  ["defaults.backend", "agent-defaults", "#g-be", "settings.defaultBackend", "defaults.backend", ["backend", "cli", "claude", "codex", "kiro"], ["後端", "CLI"]],
  ["defaults.model", "agent-defaults", "#g-model", "settings.defaultModel", "defaults.model", ["model", "opus", "sonnet", "gpt"], ["模型"]],
  ["defaults.auto-pause", "agent-defaults", "#g-auto", "settings.autoPause", "defaults.auto_pause_after", ["auto pause", "idle", "sleep", "minutes"], ["自動暫停", "閒置", "休眠"]],
  ["defaults.tool-progress", "agent-defaults", "#g-tp", "settings.toolProgress", "defaults.tool_progress", ["tool progress", "verbose", "steps"], ["工具進度", "詳細"]],
  ["defaults.visibility", "agent-defaults", "#g-vis", "settings.crossInstanceVisibility", "defaults.cross_instance_visibility", ["visibility", "bot to bot", "cross instance", "messages"], ["可見性", "bot 之間", "跨 instance"]],
  ["defaults.reply-triggers", "agent-defaults", "#g-reply-triggers", "settings.replyTriggers", "defaults.reply_triggers", ["classic native reply", "reply trigger"], ["原生回覆觸發"]],
  ["chat.classic-reply-triggers", "chat", "#g-creply-triggers", "settings.replyTriggers", "classic_defaults.reply_triggers", ["classic native reply"], ["ClassicBot 原生回覆觸發"]],
  ["defaults.reply-guard", "agent-defaults", "#g-reply", "settings.replyCompletionGuard", "defaults.reply_completion_guard", ["delivered reply", "reply guard", "require reply"], ["送達回覆", "回覆保護"]],
  ["defaults.tool-set", "agent-defaults", "#g-ts", "settings.toolSet", "defaults.tool_set", ["tool set", "tools", "mcp"], ["工具組", "工具"]],
  ["defaults.dashboard", "agent-defaults", "#g-dash", "settings.dashboardAccess", "defaults.dashboard", ["dashboard access", "dashboard features", "permissions", "appearance tools", "task board", "web settings"], ["網頁儀表板權限", "儀表板", "權限", "外觀", "任務看板", "網頁設定"]],
  ["defaults.log-level", "agent-defaults", "#g-ll", "settings.logLevel", "defaults.log_level", ["log level", "debug", "logging"], ["記錄層級", "除錯", "日誌"]],
  ["defaults.agent-mode", "agent-defaults", "#g-am", "settings.agentMode", "defaults.agent_mode", ["agent mode", "mcp", "cli"], ["Agent 模式"]],
  ["defaults.hang-on", "agent-defaults", "#g-hang-on", "settings.hangEnabled", "defaults.hang_detector.enabled", ["hang detector", "stuck", "frozen"], ["卡住偵測", "卡住", "當機"]],
  ["defaults.hang-timeout", "agent-defaults", "#g-hang", "settings.hangTimeout", "defaults.hang_detector.timeout_minutes", ["hang timeout", "stuck", "minutes"], ["卡住逾時", "逾時"]],
  ["defaults.liveness-on", "agent-defaults", "#g-live-on", "settings.livenessEnabled", "defaults.task_board.liveness.enabled", ["assignee stopped", "dispatcher", "crashed", "quiet", "task board", "liveness"], ["接手者停下來", "派工者", "當掉", "沒有動靜", "任務看板"]],
  ["defaults.liveness-quiet", "agent-defaults", "#g-live-quiet", "settings.livenessQuiet", "defaults.task_board.liveness.quiet_minutes", ["quiet", "idle", "claimed card", "minutes"], ["沒有動靜", "閒置", "接了卡"]],
  ["defaults.liveness-prompt", "agent-defaults", "#g-live-prompt", "settings.livenessPrompt", "defaults.task_board.liveness.prompt_minutes", ["prompt", "permission", "waiting", "minutes"], ["提示", "權限", "等待"]],
  ["defaults.liveness-crash", "agent-defaults", "#g-live-crash", "settings.livenessCrash", "defaults.task_board.liveness.crash_grace_minutes", ["crashed", "crash grace", "minutes"], ["當掉", "恢復"]],
  ["defaults.wake-comment", "agent-defaults", "#g-wake-comment", "settings.wakesComment", "defaults.task_board.comment_wakes", ["comment", "mention", "@", "wake", "task board", "card"], ["留言", "提及", "叫醒", "任務板", "卡片"]],
  ["defaults.wake-progress", "agent-defaults", "#g-wake-progress", "settings.wakesProgress", "defaults.task_board.progress_wakes", ["progress", "finished", "watchers", "dispatcher", "wake", "task board", "card"], ["進度", "完成", "關注者", "派工者", "叫醒", "任務板", "卡片"]],
  ["defaults.task-news", "agent-defaults", "#g-news-main", "settings.newsMainTitle", "defaults.task_board.person_news", ["notice", "notify", "notification", "tell me", "finished", "finish", "done", "main task", "general", "task board", "card"], ["通知", "完成", "自動完成", "主任務", "待確認", "任務板", "卡片"]],
  ["defaults.task-archive", "agent-defaults", "#g-archive-days", "settings.archiveTitle", "defaults.task_board.archive_after_days", ["archive", "archived", "finished", "done", "days", "task board", "card"], ["封存", "完成", "天", "任務板", "卡片"]],
  ["defaults.task-confirm", "agent-defaults", "#g-confirm-main", "settings.confirmMainTitle", "defaults.task_board.person_confirms_main", ["confirm", "review", "to confirm", "main task", "waiting for you", "finish", "done", "task board", "card"], ["確認", "審查", "待確認", "主任務", "等你處理", "待你處理", "完成", "任務板", "卡片"]],
  ["defaults.wake-leader", "agent-defaults", "#g-wake-leader", "settings.wakesLeader", "defaults.task_board.leader", ["leader", "task board leader", "lead", "progress", "task board"], ["看板負責人", "leader", "負責人", "進度", "任務板"]],
  ["defaults.concurrency", "agent-defaults", "#g-conc", "settings.concurrency", "startup.concurrency", ["startup", "concurrency", "parallel", "spawn"], ["啟動", "並行"]],
  ["defaults.project-roots", "agent-defaults", "#g-roots", "settings.projectRootsTitle", "project_roots", ["project roots", "folders", "directory", "where agents work", "working directory"], ["專案資料夾", "資料夾", "目錄", "工作目錄"]],
  ["defaults.stagger", "agent-defaults", "#g-stag", "settings.staggerDelay", "startup.stagger_delay_ms", ["startup", "stagger", "delay"], ["啟動", "間隔", "延遲"]],
  // Fleet · Chat & connections
  ["chat.new-connection", "chat", "#newBotBtn", "settings.newBot", "channels", ["new connection", "bot", "telegram", "discord", "bot token", "token"], ["新增連線", "bot", "Telegram", "Discord", "bot token", "token"]],
  ["chat.web-echo", "chat", "#webEchoToChannel", "settings.webEcho", "web.echo_to_channel", ["web echo", "mirror", "copy to chat", "echo"], ["網頁轉發", "轉發", "同步到聊天"]],
  ["chat.classic-rooms", "chat", "#classicbot", "settings.classicChannels", null, ["classicbot", "rooms", "channels"], ["ClassicBot", "房間", "頻道"]],
  ["chat.classic-backend", "chat", "#g-cbe", "settings.classicBackend", "classic_defaults.backend", ["classicbot backend", "backend"], ["ClassicBot 後端", "後端"]],
  ["chat.classic-tool-progress", "chat", "#g-ctp", "settings.toolProgress", "classic_defaults.tool_progress", ["classicbot tool progress", "tool progress"], ["ClassicBot 工具進度", "工具進度"]],
  ["chat.classic-reply-guard", "chat", "#g-creply", "settings.replyCompletionGuard", "classic_defaults.reply_completion_guard", ["classicbot delivered reply", "reply guard"], ["ClassicBot 送達回覆"]],
  ["chat.classic-admins", "chat", "#g-admins", "settings.classicAdmins", "classic.admin_users", ["classicbot admins", "who can use classicbot", "admin"], ["ClassicBot 管理員", "誰可以使用 ClassicBot", "管理員"]],
  ["chat.classic-guilds", "chat", "#g-guilds", "settings.allowedGuilds", "classic.allowed_guilds", ["discord server", "guild", "allowed servers"], ["Discord 伺服器", "伺服器"]],
  // Fleet · Web dashboard
  ["dash.log-tab", "web-dashboard", "#webLogTab", "settings.webLogTab", "web.log_tab", ["log tab", "steps", "log"], ["Log 分頁", "紀錄", "步驟"]],
  ["dash.log-thinking", "web-dashboard", "#webLogThinking", "settings.webLogThinking", "web.log_thinking", ["thinking", "activity", "chat timeline", "reasoning"], ["思考", "活動", "聊天時間軸"]],
  ["dash.preview", "web-dashboard", "#webDashboardPreview", "settings.webDashboardPreview", "web.dashboard_preview", ["preview", "sidebar"], ["預覽", "側欄"]],
  ["dash.usage-public", "web-dashboard", "#webUsagePublic", "settings.webUsagePublic", "web.usage_report_on_public_link", ["usage", "public link", "cost", "tokens"], ["用量", "公開連結", "費用"]],
  ["dash.preview-cdn", "web-dashboard", "#webPreviewCdn", "settings.webPreviewCdn", "web.preview_cdn", ["cdn", "libraries", "html preview", "chart", "jsdelivr", "cdnjs"], ["CDN", "函式庫", "HTML 預覽", "圖表"]],
  ["dash.office-levels", "web-dashboard", "#webOfficeLevels", "settings.webOfficeLevels", "web.office_levels", ["office", "level", "badge", "profile card"], ["辦公室", "等級", "徽章", "名片"]],
  ["dash.office-level-titles", "web-dashboard", ".s-level-titles", "settings.levelTitlesTitle", null, ["office", "level titles", "rank", "title", "badge"], ["辦公室", "等級頭銜", "頭銜", "稱號", "階級"]],
  // M-3281: the archived chat files' size limit (settings-archive-files.js; its card is drawn before its field loads).
  ["dash.archive-files", "web-dashboard", "#webArchiveFiles", null, null, ["archive", "archived files", "chat files", "pictures", "disk", "storage", "size limit", "files_max_gb"], ["封存", "封存檔案", "聊天檔案", "圖片", "磁碟", "空間", "大小上限"], L("Archived chat files", "封存的聊天檔案")],
  ["dash.upload-limits", "web-dashboard", "#webUploadLimits", null, null, ["upload", "uploads", "file size", "attachment", "too large", "MB", "upload_max_file_mb", "upload_max_total_mb"], ["上傳", "檔案大小", "附件", "太大", "上限"], L("Chat uploads", "聊天上傳")],
  ["dash.app-icon", "web-dashboard", ".s-app-icon", "settings.appIconTitle", null, ["app icon", "favicon", "home screen", "icon"], ["App 圖示", "圖示", "主畫面"]],
  ["dash.card-limits", "web-dashboard", ".s-card-limits", "settings.cardLimitsTitle", "web.appearance", ["upload limits", "portrait", "banner", "card limits"], ["上傳限制", "身分卡上傳限制"]],
  // Fleet · Access & security
  ["access.session-absolute", "access", "#webSessionAbsolute", "settings.sessionAbsolute", "web.session.local.absolute_hours", ["session", "sign in", "hours", "expire", "logout"], ["session", "登入", "時數", "到期"]],
  ["access.session-idle", "access", "#webSessionIdle", "settings.sessionIdle", "web.session.local.idle_hours", ["session", "idle", "unused", "hours"], ["session", "閒置", "時數"]],
  ["access.public-session-absolute", "access", "#webPublicSessionAbsolute", "settings.publicSessionAbsolute", "web.session.public_link.absolute_hours", ["session", "public link", "tunnel", "hours", "expire"], ["session", "公開連結", "登入時效", "時數"]],
  ["access.public-session-idle", "access", "#webPublicSessionIdle", "settings.publicSessionIdle", "web.session.public_link.idle_minutes", ["session", "public link", "idle", "unused", "minutes", "phone"], ["session", "公開連結", "閒置", "分鐘", "手機"]],
  ["access.terminal", "access", "#webTerminalEnabled", "settings.webTerminalEnabled", "web_terminal.enabled", ["browser terminal", "terminal", "login", "shell"], ["瀏覽器終端機", "終端機", "登入"]],
  ["access.terminal-ttl", "access", "#webTerminalTtl", "settings.webTerminalTtl", "web_terminal.ttl_minutes", ["terminal minutes", "terminal", "ttl"], ["終端機", "分鐘"]],
  ["access.public-link", "access", "#publicWebLink", "settings.publicLink", "web.public_link.allow_public", ["public link", "share", "tunnel", "cloudflare", "trycloudflare"], ["公開連結", "分享", "tunnel"]],
  ["access.hostname", "access", "#publicWebHostname", "settings.namedHostname", "web.public_link.hostname", ["fixed address", "domain", "hostname", "named tunnel", "https"], ["固定網址", "網域", "主機名稱", "具名 tunnel"]],
  // M-3814: shown with a fixed hostname (or while it is set).
  ["access.preview-address", "access", "#publicWebPreviewHostname, #publicPreviewNeedsFixed", null, "web.public_link.preview_hostname", ["preview address", "preview", "html preview", "fixed address", "429"], ["預覽網址", "預覽", "固定網址"], L("Preview address", "預覽網址")],
  ["access.origin-port", "access", "#publicWebOriginPort", "settings.namedOriginPort", "web.public_link.origin_port", ["port", "origin port", "fixed address"], ["連接埠", "port", "固定網址"]],
  ["access.public-ttl", "access", "#publicWebTtl", "settings.publicTtl", "web.public_link.ttl_minutes", ["public link minutes", "how long", "ttl", "no expiry", "expire"], ["公開連結", "分鐘", "多久", "不過期", "到期"]],
  // Shown with a fixed hostname (a named tunnel), or while it is set.
  ["access.public-auto-open", "access", "#publicAutoOpen", "settings.publicAutoOpen", "web.public_link.auto_open", ["reopen after restart", "auto open", "public link", "named link"], ["重新開啟", "自動開啟", "公開連結", "固定網域"]],
  ["access.protocol", "access", "#publicWebProtocol", "settings.publicProtocol", "web.public_link.protocol", ["protocol", "http2", "quic", "https"], ["通訊協定", "協定"]],
  ["access.cloudflare-token", "access", "#publicTunnelToken", "settings.namedToken", "web.public_link.tunnel_token_env", ["cloudflare token", "tunnel token", "token", "fixed address", "secret"], ["Cloudflare token", "tunnel token", "token", "固定網址", "金鑰"]],
  ["access.authority", "access", "#vaEnabled", "settings.vaEnabled", "web.verified_authority.enabled", ["web authority", "verified", "authorize"], ["網頁授權", "驗證", "授權"]],
  ["access.authority-loopback", "access", "#vaLoopbackOnly", "settings.vaLoopbackOnly", "web.verified_authority.loopback_only", ["only the agend computer", "only this computer can authorize", "loopback", "authorize"], ["只有 AgEnD 電腦", "只有這台電腦可以授權", "授權"]],
  // #2453: shown with a fixed hostname (a named tunnel), or while it is on; its label names the hostname, so its own words here.
  ["access.authority-named-link", "access", "#vaNamedLink", null, "web.verified_authority.named_link", ["named link", "my named link", "authorize", "fixed hostname"], ["固定網域", "授權", "named link"], L("Also over my named link", "也允許透過我的固定網域")],
  ["access.authority-quick-link", "access", "#vaQuickLink", null, "web.verified_authority.quick_link", ["temporary public link", "quick link", "quick tunnel", "authorize", "trycloudflare"], ["臨時公開連結", "授權", "quick tunnel"], L("Also over the temporary public link", "也允許透過臨時公開連結")],
  ["access.authority-hours", "access", "#vaHours", null, "web.verified_authority.max_session_hours", ["authorization hours", "how long", "authority"], ["授權時數", "多久"], L("How long a web authorization lasts", "網頁授權持續多久")],
  ["access.authority-revoke", "access", "#vaRevoke", "settings.vaRevokeOthers", null, ["revoke", "sign out", "authority"], ["撤銷", "登出", "授權"]],
  // Fleet · Updates
  // M-2738 (D4) / M-5725: the running version and Update — its own top-level section.
  ["updates.update", "updates", ".s-update", null, null, ["update", "upgrade", "version", "new version", "check for updates", "release"], ["更新", "版本", "新版", "檢查更新", "升級"], L("Version and update", "版本與更新")],
  // Fleet · Advanced
  ["advanced.fleet-yaml", "advanced", ".s-dev", null, null, ["fleet.yaml", "yaml", "json", "raw", "edit config"], ["fleet.yaml", "YAML", "設定檔"], L("fleet.yaml (YAML / JSON)", "fleet.yaml（YAML / JSON）")],
  ["advanced.read-only", "advanced", ".s-web-ro", "settings.webReadOnlyTitle", null, ["allowed hosts", "view access", "preview port", "read only", "web settings"], ["allowed hosts", "唯讀", "網頁設定"]],
];

export const SETTINGS_REGISTRY = Object.freeze([
  ...ROWS.map(([id, section, target, labelKey, key, en, zh, label]) => Object.freeze({ id, section, target, labelKey, label: label || null, key, words: { en, "zh-TW": zh } })),
  // dev-claude2's Guests section (#2348): its entries, brought to the same shape (the card itself is the target).
  ...GUESTS_SETTINGS.map((g) => Object.freeze({ id: g.id, section: g.section, target: g.target || (g.id === "guests.enabled" ? "#guestsEnabled" : g.id === "guests.chat" ? "#guestsChat" : "#guests"),
    labelKey: null, label: g.label, key: g.key || null, words: g.words })),
  // M-4320: the Personal assistant card (the card itself is the target).
  ...MUSE_DOOR_SETTINGS.map((g) => Object.freeze({ id: g.id, section: g.section, target: g.target || "#museDoor",
    labelKey: null, label: g.label, key: g.key || null, words: g.words })),
]);

/** An entry's name in a language. */
export function settingLabel(entry, language = lang()) {
  return entry.label ? entry.label[language] || entry.label.en : tIn(language, entry.labelKey);
}

const fold = (s) => String(s || "").toLowerCase().normalize("NFKC");
/**
 * Entries matching `query`: every word in it is found in the entry's name (either language), its config key, or its
 * words (either language). Ranked: a name that starts with it, then one that contains it, then a config key, then a word.
 */
export function searchSettings(query, schema = null) {
  const terms = fold(query).split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  const scored = [];
  for (const entry of SETTINGS_REGISTRY) {
    if (entry.id === "host.monitoring" && !hostMonitoringVisible(schema)) continue;
    if (entry.id === "request.context" && schema?.request_context_control !== true) continue;
    if (entry.id === "host.clock" && (schema?.host_clock !== true || typeof document !== "undefined" && document.body?.dataset.publicLink === "1" && !document.body.dataset.fixedLink)) continue;   // #6243: not over the temporary link
    const names = [settingLabel(entry, "en"), settingLabel(entry, "zh-TW")].map(fold);
    const keys = fold(entry.key || "");
    const words = [...(entry.words.en || []), ...(entry.words["zh-TW"] || [])].map(fold);
    let score = 0, all = true;
    for (const term of terms) {
      const s = names.some((n) => n.startsWith(term)) ? 4 : names.some((n) => n.includes(term)) ? 3 : keys.includes(term) ? 2 : words.some((w) => w.includes(term)) ? 1 : 0;
      if (!s) { all = false; break; }
      score += s;
    }
    if (all) scored.push({ entry, score });
  }
  return scored.sort((a, b) => b.score - a.score).map((s) => s.entry);
}

// The setting a search result opened, brought into view once its section is drawn (the panel asks for it).
let pending = null;
/** Go to a setting: its section, then (once drawn) the setting itself, focused and flashed. */
export function goToSetting(entry) {
  pending = entry ? entry.target : null;
  navigate(sectionPath(entry.section));
}
/** Go to a section and, once it is drawn, to one element in it (a field the bar says to fix). */
export function goToTarget(section, target) {
  pending = target || null;
  navigate(sectionPath(section));
}
/** The element a search result asked for, once (null: none). */
export function takePendingSetting() { const p = pending; pending = null; return p; }
