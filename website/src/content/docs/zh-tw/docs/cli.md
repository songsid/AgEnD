---
title: CLI 參考
description: 所有 agend 指令，依你想做的事分組。
---

<!-- Generated from docs/cli.zh-TW.md by scripts/build-site-docs.mjs. Edit that file, then run the script. -->

`agend` 在跑 fleet 的那台機器上操作 fleet。這裡的東西全部是本機指令；日常工作在聊天軟體裡做。

這頁是精簡版。更多指令和各種邊界情況，請看[完整 CLI 參考](https://github.com/songsid/AgEnD/blob/v2.5.0/docs/reference/cli.zh-TW.md)。

## 服務

<!-- 請保留下面的錨點：已發佈的 CHANGELOG 有一個條目連到 cli.zh-TW.md#服務管理-service-management。 -->
<a name="服務管理-service-management"></a>啟動、停止、重啟已安裝的系統服務：

```bash
agend start
agend stop
agend restart
```

更新到最新版並重啟：

```bash
agend update
```

要指定別的目標，用 `--beta`、`--alpha`、`--stable`、`--version 2.1.2`，或用 `--force` 重裝你已經有的版本。從 fleet agent 的 session 內執行時需要加 `--yes`，否則會被拒絕。

更新預設會立即開始，可能中斷進行中的工作。在網頁上仍可選擇「閒置時更新」。若想改用試運行更新，請設定 `AGEND_UPDATE_TX=1`：更新會先在不執行任何 Agent 的情況下啟動新版，確認運作正常才保留。如果不正常，AgEnD 會把前一版和它的資料放回去。更新後 7 天內，「設定 → 更新」會提供「退回」，回到更新前的版本。手動啟動的 Fleet、macOS 服務安裝，以及已開啟「依請求核准聯絡」的 Fleet，會維持預設的更新方式。

更新中斷時，查看發生了什麼事、接下來該怎麼做：

```bash
agend update --resolve
```

預覽本機檔案中的哪些相容性更新規則適用，不會安裝任何項目：

```bash
agend update --forced-check <table.json>
```

重讀 `fleet.yaml`，不重啟 fleet 程序：

```bash
agend reload
```

在頻道模式下會像啟動時一樣為新增的 Agent 建立缺少的頻道。新增的 Agent 會啟動，移除的會停止，改過設定的會就地套用。

## Fleet

啟動全部 instance（有安裝服務時會交給服務）。不加名稱的 `agend fleet start` 效果相同：

```bash
agend start
```

只啟動或停止一個 instance：

```bash
agend fleet start <name>
agend fleet stop <name>
```

停止全部 instance：

```bash
agend stop
```

沒有背景服務時，`agend stop` 和 `agend fleet stop` 會等待最多 5 分鐘直到 AgEnD 關完並釋放鎖定，如果仍在執行則回報錯誤。

重啟 AgEnD — 有 systemd 或 launchd 在管時就透過它們重啟，所以也會載入新版的 AgEnD 本身：

```bash
agend restart
```

立即重啟指定的 instance（不等 idle — 可能中斷正在忙碌的工作）；fleet 照常運作：

```bash
agend restart <name>
```

`agend fleet restart` 已不建議使用。它仍然可用，會改執行 `agend restart`。

看目前在跑什麼（`agend status` 是同一個指令）：

```bash
agend ls
```

加 `--json` 輸出機器可讀格式。`--resources` 會再列出磁碟、記憶體和 swap；它取代了 `agend fleet status`，後者現在只是它的別名。

看 fleet 做過什麼 — 花費、session 輪替、卡住：

```bash
agend fleet history
```

可用 `--instance <name>`、`--type <type>`、`--since <date>`、`--limit <n>`、`--json` 縮小範圍。

改看協作與 tool call：

```bash
agend fleet activity --since 2h --limit 200
```

`--format mermaid` 會把同一份活動印成 sequence diagram。

清掉已經沒有設定指向的 instance 目錄：

```bash
agend fleet cleanup
```

想先看清單再刪，先跑 `--dry-run`。

## Instance

列出 instance，含狀態、後端、team、context 用量、最後活動時間：

```bash
agend ls
```

`--json` 給結構化輸出，`--names-only` 一行一個名字。

接進某個 instance 的 tmux window（以 ACP 執行的 Agent 沒有） — 接受真實名稱、`agend ls` 顯示的顯示標籤（含中文／emoji 標籤），或模糊前綴；不給參數就出選單：

```bash
agend attach <name>
```

看 fleet log：

```bash
agend logs
```

`-n 100` 看更多行（預設 50）、`-f` 持續追蹤、`--instance <name>` 篩選。

把 session 匯出成單一檔案的 HTML 聊天記錄：

```bash
agend export-chat --from <date> --to <date> -o <path>
```

## 診斷

出問題先從這裡開始：

```bash
agend health
```

它會直接講找到的問題，不是只給一個狀態。

更深入的檢查：

```bash
agend doctor
agend doctor mcp
```

`doctor mcp` 會檢查 IPC、設定檔路徑、重複的 server、以及每個執行檔是否在 PATH 上。

檢查某個後端的環境 — 執行檔、登入狀態、tmux、`TERM`：

```bash
agend backend doctor claude-code
```

啟動任何東西之前先驗證設定：

```bash
agend validate
```

## Web 儀表板

開啟即時儀表板並印出裝置登入碼：

```bash
agend web
agend web --code     # 只印碼，不開瀏覽器
```

`agend view` 開唯讀版 View 面板。

把本機個人 App 用 stdio MCP 連上你的 fleet（只能聊天和讀取）：

```bash
agend connect
```

一次撤銷所有儀表板連結和瀏覽器 session：

```bash
agend web-token rotate
```

正在跑的 fleet 會直接生效，不用重啟。

### 還沒有 fleet 時的設定頁

```bash
agend setup
```

它在 health port 上開一個表單，並印出兩樣東西：

```
Setup page: http://127.0.0.1:19280/s/8f3c…/
Setup code: K7QM-3XRD
```

連結只是頁面的位置，不是使用權限 — 憑證是你輸入的那組 code。答錯五次頁面就關閉，重放的 session cookie 也算其中一次。頁面在你完成後、15 分鐘後、或閒置 10 分鐘後會自己關掉。

要用手機設定：

```bash
agend setup --tunnel
```

它每次都會要你確認，沒有終端機可問時直接拒絕 — 沒有任何旗標可以事先回答這題。**你輸入的 bot token 會經過 Cloudflare 的邊緣節點**，不能接受的話請在機器本機上設定。機器上沒有 `cloudflared` 時，頁面會留在 loopback 並直說。

`--tunnel` 不能跟 `--port` 併用，而且永遠不會綁 health port。你完成之後，頁面會先撤銷自己的憑證、釋放 port、關掉 tunnel，最後才啟動 AgEnD。

已經有 fleet 之後 `agend setup` 會拒絕執行，並指向儀表板裡的設定精靈。`agend setup --reset` 是唯一的回頭路，而且只能在本機執行。

## 排程

看目前有哪些排程：

```bash
agend schedule list
```

新增一個 — cron 運算式、目標 instance、訊息三個都是必填：

```bash
agend schedule add --cron "0 9 * * *" --target myproject --message "daily standup"
```

`--label <text>` 給人看的名稱；`--timezone <tz>` 吃 IANA 時區（預設 `Asia/Taipei`）。

用 id 修改、啟用、停用、刪除：

```bash
agend schedule update <id> --cron "0 10 * * *"
agend schedule enable <id>
agend schedule disable <id>
agend schedule delete <id>
```

看某個排程的執行記錄：

```bash
agend schedule history <id>
```

`agend schedule trigger` 已移除。請用 CLI 啟用或停用排程，或用任務看板。

## 設定確認

敏感設定變更（來自網頁儀表板或 Settings）會成為待確認的提案。已登入的 fleet 管理員在任何裝置上按自己的 **Apply** 就能直接確認 — 除非該管理員開了**在其他裝置確認變更時，要我驗證器的代碼**，那就要先輸入自己的驗證器代碼。如果沒有合適的管理員 session 能確認 — 例如變更跨平台 — 則退回主機 CLI 確認：

```bash
agend settings confirm <id>        # 檢視 diff，然後確認
agend settings confirm <id> --yes  # 非互動式確認（你已看過 diff）
agend settings reject <id>
```

必須以跟 fleet 相同的使用者在主機上執行。Agent session 內不能使用這個指令。

## Topic 與存取控制

把 instance 綁到聊天 topic：

```bash
agend topic bind <name> <topic-id>
agend topic unbind <name>
agend topic list
```

控制誰可以跟某個 instance 說話：

```bash
agend access list <name>
agend access lock <name>
agend access unlock <name>
agend access remove <name> <user-id>
```

`lock` 是只認白名單。`unlock` 會改用舊的 `pairing` 模式名稱，但仍只認白名單。現在不再發放存取碼：請到「設定 → 聊天與連線 → 該 bot → **允許使用者**」新增。把使用者加進這份名單，也會讓對方能在這個連線上使用 Fleet 管理指令。

## 設定與搬移

```bash
agend quickstart
```

想要每一個選項都自己決定，用完整互動精靈 `agend init`。

裝成系統服務（macOS 用 launchd、Linux 用 systemd）：

```bash
agend install
```

`--no-activate` 只寫服務檔不啟動。啟用是預設行為，所以 `--activate` 已移除。`agend uninstall` 移除服務。

在 WSL 裡，`agend shortcuts` 會建立或更新 Windows 桌面捷徑（儀表板與重新啟動）。

換一台機器：

```bash
agend export config.tar.gz
agend import config.tar.gz
```

`--full` 會連所有 instance 資料一起帶走，不只設定。

備份每個 Agent 目前的對話，連同 Fleet 設定、登入資訊和機密：

```bash
agend export --restore [path]
```

請先停止 Fleet 和各個 CLI。備份沒有加密，請妥善保管。備份不含舊的對話、快取、日誌和工作資料夾，工作資料夾請另行備份。要還原時，在同一台電腦沿用原路徑，趁 AgEnD 和各個 CLI 都還沒有資料時，執行 `agend import <file>`。匯入不會覆寫現有檔案。

kiro instance 從經典引擎搬到 TUI 後，凍結的經典副本會被封存。要還原它（先停止 instance）：

```bash
agend kiro restore-classic --instance <名稱> --archive '<封存通知中的路徑>'
```

它不會覆寫既有資料，也不會把 instance 搬回經典引擎。請見 [CLI 參考](https://github.com/songsid/AgEnD/blob/v2.5.0/docs/reference/cli.zh-TW.md#還原凍結的-kiro-classic-備份)。

## Agent 的機密

你在儀表板交給 Agent 的機密會加密存放在它的工作區之外。Agent 在自己的工作階段裡使用：

```bash
agend secret list
agend secret exec --env API_KEY=github.token -- <command>
agend secret get github.token
```

`exec` 會把已儲存的欄位當成環境變數交給一個指令。儲存機密時要選等級：「機密」（Agent 可以用 `get` 讀取）或「極機密」（Agent 只能用 `exec` 使用、不能讀取）。這些指令只能在 AgEnD 電腦上的 Agent 工作階段裡執行。

## Shell 補全

幫 `agend attach` 和 `agend fleet start|stop|restart` 補 instance 名稱：

```bash
agend completion install
agend completion status     # 檢查 <TAB> 在新 shell 裡能不能用
```

bash 會寫入 `~/.local/share/bash-completion/completions/agend`，不動任何 rc 檔。zsh 則是印出該加的那行給你，因為啟用它就得改 `~/.zshrc` — 加 `--modify-rc` 可以讓它幫你寫進去。

`install.sh` 最後會自動跑這個（用 `AGEND_NO_COMPLETION=1` 跳過），`agend update` 會更新已安裝的補全檔，但不會安裝新的。

zsh 需要先初始化補全系統。如果 `~/.zshrc` 裡還沒有 `autoload -Uz compinit && compinit`，它必須放在 `agend` 那行的**上面**。

名字來自 `agend ls --names-only`，所以補全給的正好是 `attach` 接受的那些 — 包含只存在於 `classicBot.yaml` 的 ClassicBot instance。

## 聊天指令

這些在聊天軟體裡執行。在 **Discord** 上，它們可以在任何 fleet topic 頻道使用。在 **Telegram** 上，操作整個 fleet 的指令（`/status`、`/sysinfo`、`/usage`、`/restart`、`/update`、`/doctor`、`/login`、`/web`、`/visibility`）只能在 General topic 使用；在 worker topic 下會被拒絕。完整指令清單（含各平台權限細節）請看 [commands.md](https://github.com/songsid/AgEnD/blob/v2.5.0/docs/commands.md)。

| 指令 | 作用 | 權限 |
|---|---|---|
| `/status` | Fleet 表格：backend、model、context、推理強度、執行狀態 | 🔒 管理員 |
| `/sysinfo` | 版本、負載、IPC 狀態、各 backend CLI 版本 | 所有人 |
| `/usage` | AI 訂閱用量（每個訂閱各一列） | 所有人 |
| `/ctx` | Agent context 用量 | 所有人 |
| `/steer <text>` | 插入當前 turn（claude-code、codex、grok、muse、kiro TUI） | 所有人 |
| `/btw <text>` | 不中斷當前任務的側邊提問（claude-code 限定） | 所有人 |
| `/compact` | 壓縮 agent context | 🔒 管理員 |
| `/clear` | 完全重置對話（要求確認） | 🔒 管理員 |
| `/model` | 切換後端模型 | 🔒 管理員 |
| `/effort` | 調整 AI 推理強度 | 🔒 管理員 |
| `/backend` | 將 instance 移至另一個 CLI 後端 | 🔒 管理員 |
| `/subtopic` | 在 Agent 的 Discord 文字頻道開子主題（要先開啟「Web 同步」） | 🔒 管理員 |
| `/pause` | 暫停 instance | 🔒 管理員 |
| `/wake` | 喚醒暫停中的 instance | 🔒 管理員 |
| `/restart` | 就地重啟所有 instance | 🔒 管理員 |
| `/update` | 更新 AgEnD 到最新版 | 🔒 管理員 |
| `/doctor` | Fleet 健康診斷 | 🔒 管理員 |
| `/login [backend]` | 遠端登入 CLI（缺少時先安裝） | 🔒 管理員 |
| `/web` | 登入網頁儀表板；`/web revoke` 讓所有人登出。`/dashboard` 仍可用，但已淘汰：請改用 `/web` | 🔒 管理員 |
| `/collab` | 在 fleet topic 切換 bot/webhook 訊息接收 | 🔒 管理員 |
| `/visibility` | 跨 instance 訊息在 topic 裡的顯示方式（full/summary/hidden） | 🔒 管理員 |
| `/tips` | 抽一條隨機使用提示 | 所有人 |

其他事情 — 建立 instance、刪除、派任務 — 直接用自然語言跟 General instance 講。

## 環境變數

| 變數 | 設定什麼 |
|---|---|
| `AGEND_BOT_TOKEN` | Telegram 或 Discord bot token。要讀別的變數名稱，在 `fleet.yaml` 用 `bot_token_env`。 |
| `GROQ_API_KEY` | 語音轉文字用的 Groq key。選用。 |
| `AGEND_TMUX_SESSION` | tmux session 名稱。預設 `agend`。 |
| `AGEND_HOME` | 資料目錄。預設 `~/.agend`。 |
| `AGEND_UPDATE_TX` | 設為 `1` 會開啟試運行更新和「退回」。沒設定時，更新會立即開始。 |
