<p align="center">
  <h1 align="center">AgEnD</h1>
  <p align="center">
    <strong>用手機管理一整個 AI coding agent 團隊。</strong>
  </p>
  <p align="center">
    <a href="https://songsid.github.io/AgEnD"><img src="https://img.shields.io/badge/Website-songsid.github.io/AgEnD-blue" alt="Website"></a>
    <a href="https://www.npmjs.com/package/@songsid/agend"><img src="https://img.shields.io/npm/v/@songsid/agend" alt="npm"></a>
    <a href="https://www.npmjs.com/package/@songsid/agend"><img src="https://img.shields.io/npm/dm/@songsid/agend" alt="npm downloads"></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT"></a>
    <a href="https://nodejs.org"><img src="https://img.shields.io/badge/Node.js-%3E%3D%2022.14.0-green.svg" alt="Node.js >= 22.14.0"></a>
  </p>
</p>

AgEnD（**Agent Engineering Daemon**）把你的 Telegram、Discord 或瀏覽器變成 AI coding agent 的指揮中心。一個 bot，多種 CLI 後端，無限專案 — 每個都是獨立 session，crash 自動恢復，不用顧。

<p align="center">
  <code>你 → Telegram/Discord/網頁 → AgEnD → AI Agent 團隊 → 結果回到你手上</code>
</p>

[English](README.md) · [功能文件](docs/features.zh-TW.md) · [CLI 參考](docs/cli.zh-TW.md) · [2.3 新功能](docs/whats-new-2.3.zh-TW.md) · [升級到 2.3](docs/upgrade-2.3.zh-TW.md) · [2.4 更新重點](https://songsid.github.io/AgEnD/zh-tw/docs/whats-new-2-4/) · [2.5 更新重點](https://songsid.github.io/AgEnD/zh-tw/docs/whats-new/)

---

<p align="center"><strong>你的 AI agent，就在你本來在用的聊天軟體裡。</strong></p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/songsid/AgEnD/main/docs/assets/readme/hero-dark.webp">
    <img src="https://raw.githubusercontent.com/songsid/AgEnD/main/docs/assets/readme/hero-light.webp" width="880" height="495" alt="AgEnD 的網頁儀表板（示範資料）：側欄有六個 agent 和各自的狀態；與 agent Pixel 的對話裡有一張 bundle 大小的表格、一段程式碼、已選的「Ship it」回覆按鈕、一份附件報告，以及列出五個 AI 服務的用量面板。旁邊是一支手機的示意圖，呈現同一段對話，並附上 Discord 與 Telegram 的標誌。">
  </picture><br><small>英文畫面</small>
</p>

<p align="center"><em>每個 agent 都有自己的對話：在 Telegram、在 Discord，或在內建的網頁儀表板。手機畫面為示意圖。</em></p>

## 為什麼用 AgEnD？

| 沒有 AgEnD | 有 AgEnD |
|---|---|
| 關掉終端機，agent 就斷線 | 系統服務常駐，重開機也不怕 |
| 一個終端機 = 一個專案 | 一個 bot，無限專案同時跑 |
| 長時間 session 累積過時 context | CLI 自動壓縮 context，當機後用 context 快照恢復 |
| 不知道 agent 半夜在幹嘛 | 每日花費報告 + 卡住偵測通知 |
| Agent 各做各的，無法協作 | 點對點協作，透過 MCP tools |
| 無人看管時帳單暴增 | 每個 instance 每日花費上限，達上限時停止 |

## 功能亮點

✨ **2.5 新功能：** 網頁聊天室的子主題與一鍵常用訊息、加密的 Agent 機密（「機密」與「極機密」）、「等你處理」的已讀狀態、更快且能接外部 Agent 的 Hub（實驗性），以及更精簡的 Agent 指示。詳見[2.5 更新重點](https://songsid.github.io/AgEnD/zh-tw/docs/whats-new/)。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/songsid/AgEnD/main/docs/assets/whats-new-2.5/hero-dark.webp">
    <img src="https://raw.githubusercontent.com/songsid/AgEnD/main/docs/assets/whats-new-2.5/hero.webp" width="760" height="475" alt="AgEnD 網頁儀表板（示範資料）：在和 Web dev 的聊天裡，兩件工作交給了子主題，側欄中它的下方列出這兩個子主題。">
  </picture><br><small>Web dev 把標題列修正和發布檢查分成兩個子主題，再回到原本的聊天回報。（英文畫面）</small>
</p>

🚀 **Fleet 管理** — 一個 bot、N 個專案。每個 Telegram forum topic 或 Discord 頻道，就是一個獨立的 agent session。

🔄 **多後端支援** — Claude Code、Codex、OpenCode 1.x、OpenCode 2、Kiro CLI、Antigravity CLI、Grok Build、Meta Muse Code，自由切換或混用，也可以在聊天裡用 `/backend` 把 agent 換到另一個 CLI。

💬 **網頁聊天與儀表板** — 傳 `/web`，用一次性登入碼登入：在這台電腦上，或透過臨時公開連結從手機登入。每個 agent 的網頁聊天和它的頻道是同一段對話，可以傳檔案、預覽圖片與 HTML、按 Stop 中止，也支援回覆按鈕和投票。旁邊還有每個終端機的即時 **View**、fleet 頁面和設定；fleet 也可以只靠瀏覽器運作。詳見[網頁 dashboard 指南](docs/web-dashboard.zh-TW.md)。

🙋 **等你處理** — 所有 bot 的提示、權限請求、登入和卡住的 agent，集中在一個即時更新的清單，在 General 和網頁上都看得到。在任何地方處理過，就會從每個清單消失。

🤝 **Agent 協作** — Agent 之間透過 MCP tools 互相發現、喚醒、傳訊。General Topic 用自然語言把任務路由到對的 agent。

📱 **手機操控** — 用 Telegram 或 Discord 的按鈕核准工具使用、重啟 session、管理整個 fleet。

🛡️ **自主又安全** — 花費上限、卡住偵測、model failover、當機自動恢復，fleet 不用顧也能穩穩跑。

⏰ **持久化排程** — cron 排程任務，SQLite 儲存，重啟不遺失。

🎤 **語音訊息** — 用 Groq Whisper 轉文字，用說的跟 agent 溝通。

📄 **HTML 對話匯出** — 把任何 agent session 匯出成獨立 HTML 檔，方便分享或存檔。

🪞 **Mirror Topic** — 跨 instance 可見性。從另一個 topic 即時觀看其他 agent 的工作。

🛑 **取消按鈕** — 按一下就能中斷 agent 正在產生的回應。每則訊息都會附上這個按鈕，Telegram 和 Discord 都能用。

📬 **送達狀態** — 你傳出的每則訊息都會掛上一個表情，標示它走到哪一步：在 Discord 上依序是 👀 已收到 → ⏳ 排隊中 → 👀 agent 已接手 → ✅ 已送達，送達失敗則是 ❌。Telegram 只接受它自己的那組反應表情，所以在 Telegram 上一律是 👀，失敗時是 👎。

🎨 **狀態表情可自訂** — 每個送達狀態的表情都能用 `status_emojis` 依頻道或依 instance 更換，Discord 伺服器的自訂表情也可以。詳見 [Configuration](docs/configuration.zh-TW.md#instancesname) 的 `status_emojis`。

🔌 **可擴充** — 轉接器外掛、webhook 通知、health endpoint、外部 session 透過 IPC 連入。

👥 **團隊與任務看板** — 用具名群組做定向廣播；共用的任務看板（Fleet › Tasks）讓多個 instance 一起追蹤多步驟的工作，支援依賴關係與留言。要在聊天中收到提醒，請設定 `needs_you.task_board: true`。

📋 **Fleet 範本** — 把常用的 fleet 設定存成範本，一個指令就能部署多個 instance；指定 `branch` 才會為各角色建立獨立的 git worktree。

😀 **貼圖與代表表情** — agent 可以在 Discord 和 Telegram 傳貼圖，每個 agent 也能挑一個代表自己的表情，同一個頻道裡有好幾個 bot 時一眼就分得出是誰。

📊 **訂閱用量** — `/usage`（儀表板和 `get_usage` 工具也看得到）顯示 Claude、Codex、Kiro、Grok、Muse、Antigravity 訂閱還剩多少額度，每個訂閱各佔一列。

🔑 **多組登入（credential profile）** — 用 `backend_options.<backend>.credential_profile`，讓 instance 或 ClassicBot 頻道改用同一個 backend 的第二個訂閱（目前支援 kiro-cli、Codex、Claude Code 和 Antigravity）。詳見[英文版設定參考](docs/configuration.md#credential-profiles-multiple-subscriptions-of-one-backend)。

🌐 **用手機完成登入** — `/login`（僅限 fleet 管理員）不必 SSH 就能讓 CLI 登入：Codex、Grok 這類裝置碼登入會把網址和代碼貼在聊天室；需要終端機的登入，則會在主機上開一個有時限、要權杖才能進入的瀏覽器終端機。kiro-cli 和 Claude Code 在你確認後，還能透過 Cloudflare Quick Tunnel 開一個暫時的公開連結；主機上沒有 `cloudflared` 時，AgEnD 會自動下載。要關掉這個功能，設定 `web_terminal.tunnel.allow_public: false`。詳見 [Configuration](docs/configuration.zh-TW.md#人不在機器旁完成-login公開連結)。

💤 **自動暫停與喚醒** — 設定 `auto_pause_after`（分鐘；新 fleet 預設 120，既有 fleet 沒有這個設定時維持關閉）後，閒置的 instance 會被暫停，有新訊息進來時自動喚醒。也可以用 `/pause`、`/wake` 手動操作。

🧠 **記憶體壓力保護** — Linux 和 macOS 的主機記憶體吃緊時，fleet 會放慢新 CLI 的啟動，危急時暫緩啟動。日誌、health 和儀表板仍顯示狀態，不再發送聊天廣播；人手動啟動、重啟或喚醒而被暫緩時，會收到原因。

## 使用情境

AgEnD 是住在 Discord、Telegram 和你的瀏覽器裡的 AI 個人助理，用的是你已經有的 AI 訂閱。

- **工作**：一個專案一個頻道。在手機上傳訊息，助理就在你的電腦上動手做事、做完回報。General 頻道負責派工，助理之間會互相委派。
- **生活**：私訊你的助理，請它查資料、看照片、定時提醒。
- **對外窗口**：在合作或客戶群放一個 ClassicBot，先用文件回答，不夠再轉問內部的助理。
- **玩家實例**：有使用者把助理們帶進好友群，一個頻道放好幾個 bot，甚至架了動態牆讓助理們發文互動。

真實案例、日常技巧和適用對象請見[使用情境](docs/use-cases.zh-TW.md)。

## 開始用

**用 AI 安裝。** 在要安裝 AgEnD 的電腦上，把這一行貼給 Claude Code（或其他程式 Agent）：

```text
請閱讀 https://songsid.github.io/AgEnD/agent-install.md ，照著幫我在這台電腦安裝並設定 AgEnD。
```

Agent 會照一份寫給它的[安裝步驟](https://songsid.github.io/AgEnD/agent-install.md)進行：先檢查已經裝了什麼，執行適合你系統的安裝程式，問你要怎麼使用 AgEnD（只用網頁、Telegram 或 Discord），並在只有你能做的地方停下來請你操作：Windows 的系統管理員核准、重新開機、建立 bot、登入帳號。bot token 由你自己輸入到 AgEnD 的設定頁，不會經過你和 Agent 的對話。

不用 AI：

一行安裝（macOS / Linux — 自動裝 Node.js（經 nvm）+ tmux + agend，完成後跑 quickstart）：

```bash
curl -fsSL https://songsid.github.io/AgEnD/install.sh | bash
```

一行安裝（Windows — 在 PowerShell 執行；裝好 WSL 2 + Ubuntu，在裡面裝 AI 後端和 AgEnD，再串接 bot。會詢問一次系統管理員權限；重新開機後再執行同一行即可接續。詳見 [Windows 安裝指南](https://songsid.github.io/AgEnD/zh-tw/install-windows/)）：

```powershell
powershell -ExecutionPolicy ByPass -c "irm https://songsid.github.io/AgEnD/install.ps1 | iex"
```

在 Windows 全新安裝 beta 版時，先在同一個 PowerShell 視窗執行 `$env:AGEND_VERSION = 'beta'`（也可以填 `latest` 或指定版本）。

或手動安裝：

```bash
npm install -g --allow-scripts=@songsid/agend @songsid/agend    # 1. 安裝
agend quickstart                # 2. 設定 — 預設只用網頁（bot 可選）：backend、第一個 agent，搞定
agend start                     # 3. 啟動 fleet 🎉（quickstart 已安裝成系統服務就不用）
```

打開網頁儀表板 `http://localhost:19280/`，用這台機器上 `agend web --code` 印出的登入碼登入——只用網頁的 fleet 這樣就夠了。如果接了 Telegram 或 Discord bot，傳訊息給它就能用手機工作，傳 `/web` 給它也能拿到登入碼。

或用 Docker：把 [在 Docker 中執行 AgEnD](docs/docker.zh-TW.md) 交給 agent（General，或你機器上的 Claude Code）。這是一份操作手冊，agent 會依它替你在容器裡架設 AgEnD 並持續維護。

> **用 Discord？** `agend quickstart` 也支援 Discord，已內建，不用另外安裝。詳見 [Discord 設定說明](docs/features.zh-TW.md#discord-adapter)。

## 運作原理

```mermaid
graph LR
  You["你<br/>(手機 / 電腦)"] <-->|訊息| Channel["Telegram / Discord<br/>/ Web UI"]
  Channel <-->|路由| Daemon["AgEnD Daemon"]

  subgraph Fleet
    Daemon --> General["General<br/>Dispatcher"]
    Daemon --> A["Instance A<br/>Claude Code<br/>專案 X"]
    Daemon --> B["Instance B<br/>Antigravity CLI<br/>專案 Y"]
    A <-.->|MCP Tools| B
    General -.->|路由任務| A
    General -.->|路由任務| B
  end
```

1. **你傳訊息**給 Telegram/Discord bot
2. 傳到 **General Topic** 的訊息會被解讀並路由到對的 agent。傳到特定 topic 的訊息則直接送到該 instance。
3. **Agent instance** 在獨立的 tmux session 跑，各有自己的專案和 CLI 後端
4. **Agent 之間協作** — 透過 MCP tools 委派任務、分享 context、回報結果
5. **結果回傳**到你的聊天室。權限請求以 inline 按鈕呈現。

## 支援的後端

| Backend | 安裝 | 認證 |
|---------|------|------|
| Claude Code | `curl -fsSL https://claude.ai/install.sh \| bash` | `claude`（OAuth）或 `ANTHROPIC_API_KEY` |
| OpenAI Codex | `curl -fsSL https://chatgpt.com/codex/install.sh \| sh` | `codex`（ChatGPT 登入）或 `OPENAI_API_KEY` |
| OpenCode（1.x） | `curl -fsSL https://opencode.ai/install \| bash` | `opencode`（設定 provider） |
| OpenCode 2 | 設定 → **AI 帳號與金鑰** 或 `/login opencode2`（將 `@opencode/cli` 安裝到 `~/.opencode/agend-v2`） | 在 OpenCode 2 內設定供應商 |
| Kiro CLI | `curl -fsSL https://cli.kiro.dev/install \| bash` | `kiro-cli login`（AWS Builder ID） |
| Antigravity CLI | `curl -fsSL https://antigravity.google/cli/install.sh \| bash` | `agy`（Google Sign-In） |
| Grok Build | `curl -fsSL https://x.ai/cli/install.sh \| bash` | `grok`（x.ai OAuth device flow）。CLI 需 1.0.13 以上，舊版會被伺服器拒絕，請執行 `grok update` |
| Meta Muse Code | `mkdir -p "$HOME/.local/bin" && curl -fsSL https://api.meta.ai/muse-launcher.sh -o "$HOME/.local/bin/muse" && chmod +x "$HOME/.local/bin/muse" && MUSE_LAUNCHER_INSTALL=1 "$HOME/.local/bin/muse"`（launcher 會把 binary 放在自己旁邊，所以要先存檔） | `muse login` |

**也可以在聊天室用 `/login <backend>` 安裝**（僅限 fleet 管理員），不必 SSH 進主機：CLI 還沒安裝時，`/login` 會在 fleet 視窗執行上表的指令，到安裝程式實際放置的位置找到 CLI，把那個目錄加進 fleet 的 PATH，並在支援時提供登入。OpenCode（1.x）、OpenCode 2 與 Muse 只能安裝（OpenCode 2 會另外安裝到 `~/.opencode/agend-v2`，不更動 PATH 或 OpenCode 1.x），Antigravity 可安裝，但沒有獨立的遠端登入流程。單獨輸入 `/login` 會列出可用的登入及缺少 CLI 的安裝操作。

**AgEnD 2.5 已檢查的 CLI 版本**

| CLI | 版本 |
| --- | --- |
| Claude Code | 2.1.358 |
| Codex | 0.180.0 |
| Kiro CLI | 3.14.0 |
| Antigravity (agy) | 1.6.4 |
| Grok CLI | 1.0.116 |
| Muse | 1.5.5-R11585.1 |
| OpenCode（1.x） | 1.19.6 |
| OpenCode 2 | 2.6.7 |

## 系統需求

- macOS，或有 glibc 與 systemd 的 Linux。不支援 musl Linux（例如 Alpine）與沒有 systemd 的 Linux 主機（[說明](docs/upgrade-2.2.zh-TW.md#1-升級前)）。
- Node.js ^22.14.0 || ^23.6.0 || >=24
- tmux：AgEnD 內建，不需要自行安裝（[說明](https://github.com/songsid/AgEnD/blob/v2.5.0/docs/bundled-tmux.zh-TW.md)）
- 以下任一 AI coding CLI（需安裝並完成認證）
- 選用：Telegram bot token（[@BotFather](https://t.me/BotFather)）或 Discord bot token，想在聊天 app 裡也能使用 AgEnD 時才需要
- Groq API key（選用，語音轉文字用）

> **⚠️** 所有 CLI 後端都以 `--dangerously-skip-permissions`（或等效參數）執行。詳見 [Security](docs/SECURITY.zh-TW.md)。

> **Codex：** 每個 instance 恢復的是記錄在自己工作目錄下的對話，同一個 git repo 的不同 worktree 上的 instance 不再互搶 session。詳見 [Codex session 恢復](docs/features.zh-TW.md#codex-session-恢復-codex-session-resume)。

> **WSL（Windows Subsystem for Linux）：** 完整支援。安裝腳本會自動偵測 WSL，避免用到 PATH 裡 Windows 的 `node.exe`。如果遇到 PATH 問題，在 `/etc/wsl.conf` 加上：
> ```ini
> [interop]
> appendWindowsPath=false
> ```
> 這個設定在這個 Linux 下次啟動時生效。只想重新啟動這一個，就在 PowerShell 執行 `wsl --terminate <發行版名稱>`（裡面的 AgEnD 也會停止，回到 Linux 後執行 `agend start`）。安裝指令：`curl -fsSL https://songsid.github.io/AgEnD/install.sh | bash`

> **不支援原生 Windows**：`agend` 與 `agend-agent` 指令是 POSIX `sh` 啟動腳本，而且 AgEnD 的 instance 都跑在 tmux 裡。在 Windows 上請於 WSL 內安裝與執行 AgEnD。

## 文件

- [使用情境](docs/use-cases.zh-TW.md) — AgEnD 實際被拿來做什麼，附真實案例
- [功能](docs/features.zh-TW.md) — 功能詳細說明
- [CLI 參考](docs/cli.zh-TW.md) — 所有指令與選項
- [Configuration](docs/configuration.zh-TW.md) — fleet.yaml 完整設定參考
- [辦公室指南](docs/office.zh-TW.md) — 像素辦公室畫面：辦公室、外觀包、配置、分享連結
- [在 Docker 中執行 AgEnD](docs/docker.zh-TW.md) — 讓 agent 架設並維護 Docker 版 AgEnD 的操作手冊
- [Security](docs/SECURITY.zh-TW.md) — 信任模型與安全強化
- [開發環境設定](docs/development.md) — 開發 AgEnD 本身

## ClassicBot

ClassicBot 讓你在任何 Discord 文字頻道用斜線指令啟動 AI agent，不需要 forum topic。在 Telegram 上，私訊打 `/start`、或在群組打 `/start@你的bot` 也一樣。

### 設定

```bash
# 1. 執行 quickstart（選 Discord，已內建，不用另外安裝）
agend quickstart

# 2. 啟動 fleet（quickstart 已安裝成系統服務就不用）
agend start
```

quickstart 會設定 `fleet.yaml`，並詢問是否設定 `classicBot.yaml`。之後要新增使用者或伺服器，再跑一次 `agend quickstart` 就好。

### 用法

| 指令 | 誰能用 | 說明 |
|---------|-----|-------------|
| `/start <backend>` | 見下方 | 在目前的頻道啟動 agent |
| `/chat <訊息>` | 任何人 | 傳訊息給 agent |
| `/steer`、`/btw`、`/cancel`、`/ctx` | 任何人 | 插入指示到目前的任務、問一個旁支問題、中斷、查看 context 用量 |
| `/pause`、`/wake`、`/compact`、`/clear`、`/model`、`/save` | 管理員 | 暫停或喚醒 agent、壓縮或清空 context、切換模型、儲存對話 |
| `/effort`、`/collab` | 管理員 | 僅限 Discord：推理強度、collab 模式 |
| `/stop`、`/load` | ClassicBot 管理員 | 停止目前頻道的 agent；載入已儲存的對話（`/load` 僅限 Discord） |

在 Discord 上，「管理員」指 fleet 管理員或 ClassicBot 管理員（`admin_users`）。在 Telegram 上，既有 agent 的 `/pause`、`/wake`、`/compact`、`/save` 接受所屬 fleet 管理員或 ClassicBot 管理員。`/usage`、`/status` 這類全 fleet 的指令，在 Discord 的 ClassicBot 頻道裡也能用。誰能 `/start`：Discord 上是 ClassicBot 管理員，或明確允許的伺服器裡的使用者；未列入的新聊天室可向 General 請求核准。Telegram 私訊可由 ClassicBot 管理員或明確列入 `allowed_users` 的使用者啟動；群組必須由 ClassicBot 管理員執行 `/start@你的bot`。

在 Discord 上，`/start` 會開啟 collab 模式：@ 這個 bot 就能跟它對話。實際用法請見[使用情境](docs/use-cases.zh-TW.md)。

### 伺服器白名單

用 `~/.agend/classicBot.yaml` 控制哪些 Discord 伺服器可以使用 ClassicBot：

```yaml
defaults:
  backend: claude-code
  allowed_guilds:              # 只有這些伺服器可以 /start
    - "123456789012345678"
    - "9876543210123456789"
```

- `allowed_guilds` **留空或不寫**，不會讓非管理員取得在新聊天室啟動的權限。
- **ClassicBot 管理員**略過名單；已登錄的聊天室繼續運作。主要 fleet 伺服器本身不會授予 ClassicBot 啟動權限。
- **明確允許的伺服器**可由非管理員啟動 ClassicBot 頻道。
- **非管理員在未列入的新聊天室執行 `/start`**，會向 General 請求核准。
- **重新載入** — 每 30 秒偵測變更；啟動設定改變會重啟執行中的 agent，支援的執行期設定則直接套用。

### 每個頻道指定 backend

替特定頻道改用別的 backend：

```yaml
defaults:
  backend: claude-code
channels:
  "1234567890":               # Discord 頻道 ID
    name: dev-help
    backend: kiro-cli          # 這個頻道改用 kiro-cli
```

Backend 的決定順序：頻道 → `defaults.backend` → `fleet.yaml` 的 defaults → `claude-code`

### 存取名單

```yaml
defaults:
  allowed_guilds: ["123456789012345678"]   # Discord 伺服器（留空 = 不授權）
  allowed_groups: ["-1001234567890"]       # Telegram 群組（留空 = 不授權）
  allowed_users: ["123456789"]             # 可以在私訊裡 /start 的 Telegram 使用者（留空 = 不授權）
  admin_users: ["123456789"]               # ClassicBot 管理員（留空 = 沒有人）
```

ID 請加上引號：Discord 的 ID 太長，寫成 YAML 數字會失真。沒有設定 `admin_users` 時，沒有人能 `/stop` ClassicBot 的 agent，也沒有人能在 Telegram 群組裡啟動 agent。

### 每個頻道用第二個訂閱

跟 fleet 的 instance 一樣，頻道也能改用同一個 backend 的另一組登入：

```yaml
channels:
  "1234567890":
    backend: kiro-cli
    backend_options:
      kiro-cli:
        credential_profile: work   # "" = 回到共用的登入
```

頻道的 `backend_options` 會覆蓋在 fleet.yaml defaults 的設定之上。目前 kiro-cli、Codex、Claude Code 和 Antigravity 支援 profile；profile 名稱不合法時，agent 會直接不啟動，而不是用錯的帳號跑；改了設定，執行中的 agent 會重啟。記得先讓這個 profile 登入，做法見[英文版設定參考](docs/configuration.md#credential-profiles-multiple-subscriptions-of-one-backend)。`classicBot.yaml` 的其他欄位請見 [Configuration](docs/configuration.zh-TW.md#classicbotyaml)。

## 已知限制

- 支援 macOS 11+（launchd）和 glibc 2.28+ Linux（systemd）；Windows 請在啟用 systemd 的 WSL 裡執行；不支援 Alpine／musl 或非 systemd Linux（[Windows 安裝指南](https://songsid.github.io/AgEnD/zh-tw/install-windows/)），不支援原生 Windows
- 全域 `enabledPlugins` 裡有官方 Telegram plugin 會造成 409 polling 衝突

## 授權

MIT

AgEnD 中出現的第三方商標、標誌和圖示（支援的 CLI 的標誌）皆屬於其各自的擁有者，僅用來辨識支援的執行環境，不代表與其有任何關聯或獲得其背書。各標誌的來源與授權見 [THIRD_PARTY_NOTICES.md](https://github.com/songsid/AgEnD/blob/v2.5.0/THIRD_PARTY_NOTICES.md#cli-provider-marks)。
