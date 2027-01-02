# 功能 (Features)

## Fleet 模式 — 一個機器人，多個專案

每個 Telegram 論壇主題 (Forum Topic) 都對應一個獨立的 Claude Code session。建立主題、選好專案目錄，Claude 就會開始工作；刪除主題，instance 就會停止。機器撐得住多少專案，就能開多少個。

## 排程任務 (Scheduled tasks)

Claude 可以透過 MCP 工具建立 cron 排程。排程存在 SQLite 裡，daemon 重啟後依然有效。

```
使用者：「每天早上 9 點，檢查有沒有需要審查的 PR」
Claude：→ create_schedule(cron: "0 9 * * *", message: "檢查需要審查的 PR")
```

可用的 MCP 工具：`create_schedule`、`list_schedules`、`update_schedule`、`delete_schedule`

協作 MCP 工具：`list_instances`、`send_to_instance`、`start_instance`、`create_instance`、`delete_instance`

排程可以指定某個 instance，也可以指向建立它的 instance 自己。排程觸發時，daemon 會把訊息推給 Claude，就像使用者親自傳來的一樣。

漏掉的那一次會補跑一次，不會跑兩次（#1995）：
- **重啟之後。** fleet 停止期間到期、且在 24 小時內的那一次，啟動時補跑一次。
- **fleet 執行中。** 已經到期卻 3 分鐘內都沒開始的那一次，也會用同樣的方式補跑一次，沿用同一個 run id，所以晚到但真實的觸發不會再跑一次。因為同一個排程的上一次還在執行而跳過的那一次，仍然維持跳過。fleet log 會記一行 `Missed cron tick — catching up`。
- **在 fleet log 裡。** 每次註冊都會記一行 `Cron schedule registered`，附排程 id、來源（`init`、`reload`、`create`、`update`、`repair`）與下一次執行時間。已啟用卻沒有對應排程工作的排程（例如用 `agend schedule add` 新增、但重新載入沒有生效的），會在一分鐘內被發現並記一行 `Cron schedule was not registered — registering`，漏掉的那一次照上面的方式補跑。每次觸發都會記一行 `Cron tick`，附排程 id 與 run id。觸發後沒有開始的會記 `Cron tick not run` 與原因（`disabled`、`still_running`、`already_ran` 等），執行失敗的會記 `Schedule run failed`。

網頁儀表板的 **Fleet → 排程** 會列出所有排程，並可在那裡管理（#1724）：
- 每一列以文字顯示排程的執行方式（「每週一到五 18:00」、「每 15 分鐘」、「一次 · 2026-10-13 14:00 (UTC+8)」），以及依 fleet 時區顯示的下次執行時間；原始 cron 改放在提示文字中。已停用的排程會有明顯標示。
- **編輯**按鈕會開啟已填好內容的排程表單，可切換**重複 / 一次**，儲存時與 `update_schedule` 工具使用相同的驗證。
- **新增排程**也能建立一次性排程。
- 透過公開連結時，管理員工作階段可以新增、編輯和刪除排程，和直接連到儀表板時一樣（M-3278）。唯讀工作階段只能檢視。

## 當機復原 (Crash recovery)

AgEnD 會讀取 CLI 的狀態列 (status line) JSON 取得 context 用量（用於儀表板和日誌）。所有 CLI 後端（Claude Code、Codex、OpenCode、Kiro CLI、Antigravity CLI、Grok Build、Meta Muse Code）都內建 auto-compact，自己處理 context 上限，因此 AgEnD 不會因為 context 用量或 session 存在多久而觸發重啟。

CLI 程序當掉時，daemon 的健康檢查會發現 tmux 視窗已經不在，接著：

1. **快照** — 把最近的使用者訊息、工具活動和狀態列資料收集到 `rotation-state.json`
2. **清理程序** — 用 process group 訊號結束整棵程序樹（CLI 加上 MCP server），並依 PID 檔結束任何殘留的 MCP server
3. **嘗試 resume** — 用 `--resume` 恢復完整的對話歷史
4. **resume 失敗** — 無法 resume 的啟動會再試一次。如果 CLI 自己說對話不存在，就開一個全新的 session，並把快照當作 context 注入（webhook 事件 `context_lost`）。沒有這個證明而連續三次啟動失敗時，instance 會停止並保留對話：AgEnD 會在 General 詢問（只有網頁的 Fleet 則在「等你處理」），可選「再試一次」或「開新對話」。這個事件會出現在紀錄分頁，webhook 也會收到 `resume_held`。
5. **退避** — 反覆當機時採指數退避；5 分鐘滑動視窗內當機 3 次以上就暫停重啟

同一工作階段的 CLI 兩次確認為記憶體不足的主要來源時，才會停止自動恢復。單純被核心選為終止對象並不足夠：未受限的全域 OOM 紀錄必須顯示，其匿名記憶體至少佔 RAM 的 50%，且至少為下一個最大程序 RSS 的兩倍。共用 cgroup 或證據不完整時不會累計。被其他程序波及時，會保留工作階段、重設自身 OOM 次數，等記憶體壓力解除後經共用啟動閘門恢復，也不消耗快速當機的重試預算。歸因不明時仍受一般當機重試上限約束；達到上限時會說明「記憶體不足，原因不明」，提供「繼續」與「新的工作階段」，不會寫入自身 OOM 停止紀錄。General 與「需要你」會顯示證據，提供「繼續」或「新的工作階段」；兩者都保留舊對話紀錄。停止紀錄會跨重啟保留，但升級時會解除舊有僅能證明受害者身分的紀錄並寫入日誌。非本人擁有、符號連結或無法安全讀取的紀錄仍會拒絕。目前歸因需要 Linux 上可確認工作階段的 Claude Code 與可讀的核心日誌；此變更不新增個別 Agent 的記憶體上限。

### Fleet 層級的斷路器（storm window）

當 tmux server 本身掛掉或被換掉（而不只是單一視窗），所有 instance 會同時失去視窗。fleet 會把這當成單一事件，也就是一個 **storm window**，而不是 N 次各自獨立的當機：

- **第一次 server 當機就開啟。** 每觀察到一次「存活 → 死亡」的轉變（或 server PID 改變）才算一次死亡，不會因為有幾個 instance 回報就算幾次。
- **退避：** 第一次當機後，instance 的重啟會暫緩 30 秒；第二次暫緩 2 分鐘；第三次起暫緩 10 分鐘。視窗關閉後，fleet 連續平穩 10 分鐘，退避等級才會歸零。
- **投遞也會被擋下：** 退避期間，任何訊息都不會貼進任何 instance；復原期間，傳給受影響 instance 的訊息會等到該 instance 復原後才送。
- **復原：** 退避結束後 instance 會重啟；所有受影響的 instance 都復原、或滿 10 分鐘時，視窗關閉。視窗開啟期間，個別 instance 的事故通知（當機重啟、MCP 掛掉、卡住等）會先壓下，最後合併成一則事件回報。
- **`window_loss`：** server 正常，但 60 秒內有 4 個以上的 instance 失去視窗時，也算一個事件（代表主機或 tmux 層級出了問題）。這種情況不會暫緩啟動，但復原會以 storm 的節奏進行，而且只回報一次。

### 防止 MCP server 成為孤兒程序

CLI 程序結束時，它底下的 MCP server 子程序也該一起結束。這裡有三層保護：

1. **輪詢 ppid**（主要機制）— MCP server 每 5 秒檢查一次 `process.ppid`，一旦被改掛到 PID 1（代表父程序已死）就立刻結束。各平台都適用，也不受 macOS 上 libuv/kqueue 的 bug 影響。
2. **監聽 stdin EOF**（次要機制）— 監聽 stdin 的 `end`/`close`/`error` 事件。在 Linux 上可靠；在 macOS 上，libuv 遇到斷掉的 pipe 會空轉吃 CPU，所以不太可靠。
3. **依 PID 檔結束**（daemon 端）— MCP server 會把自己的 PID 寫進 `channel.mcp.pid`。當機重啟時，daemon 先讀這個檔，對殘留的孤兒送 SIGTERM，再啟動新的 CLI。

## Instance 替換 (Instance replacement)

instance 的 context 被汙染或陷入迴圈時，可以用 `replace_instance` 一次把它換成全新的 instance：

1. 從 daemon 的 ring buffer 收集交接用的 context（最近的訊息、事件、工具活動）
2. 停止舊 instance，保留它的設定
3. 用相同設定建立新 instance，沿用原本的 Telegram topic
4. 透過一般的訊息投遞路徑，把交接 context 送給新 instance

## Instance 暖機 (Instance warmup)

instance 啟動時，daemon 會把剛組好的 fleet 指示，和上次告訴 agent 的版本（記錄在 instance 目錄的 `prev-instructions`）做比對。**只有指示改變時才會暖機**；指示沒變的重啟什麼都不送，每次重啟能省下 agent 10 到 30 秒。

- 第一次啟動（還沒有任何紀錄）：只記錄指示，不送任何東西。
- Claude Code 在 resume 時會自己重讀指示，所以永遠不用通知它。
- 其他後端會收到一行通知，請它重新載入自己的指示檔（`AGENTS.md`、kiro 的 agent 檔或 steering 檔、`.agents/AGENTS.md` 等）。如果沒有訊息在等，這則通知會延到下一則真正的訊息再一起送，免得 agent 平白回一段話；如果已經有投遞在排隊，daemon 會等到閒置，先貼上通知。

不需要任何設定。

## 版本更新後的「新功能」通知（#1633）

升級後，每個既有的 instance 會在收到下一則訊息前收到一則簡短通知——不會在 turn 進行中插入，也不會發給沒人傳訊息的 instance。通知列出與 agent 相關的變更與確切參數名稱，並提醒重新載入看起來比目前版本還舊的工具說明。每一項每個 instance 只會收到一次；紀錄在 daemon 重啟後仍保留。新 instance 一開始就是最新的工具，不會收到通知。沒有 agent 相關變更的版本不會發送任何通知。

**誰會收到哪些項目，以及提到的 skill（2.2.5，#2163）。** 給 General 或 coordinator 的項目（例如網頁設定工具）只會送給 General，以及工具組為 coordinator 或 full 的 instance；其他 instance 會直接記為已知，不會收到。通知若提到某個 skill，也會說明在任何地方都能讀取的方式：`agend-agent skill <name>` 會印出 AgEnD 內建的 skill，`agend-agent skill` 則列出全部。Skill 依角色以檔案發佈：General 會拿到全部，fleet worker 拿到標給 worker 的那些，ClassicBot 房間的 agent 只拿到 `web-appearance`、`persona-emoji` 與 `web-dashboard`，而且只寫進它自己在 `<AGEND_HOME>/workspaces/` 底下、由 AgEnD 管理的資料夾；位於其他位置的 Classic 資料夾什麼都不會寫入，資料夾裡連到別處的連結也一樣。

## Instance 狀態圖示 (Instance status indicators)

冷啟動或完整重啟時，網頁儀表板會在 Agent 全部啟動完成前開放。**Fleet 啟動中 N/M** 會顯示可啟動 instance 中已成功啟動的數量，不包含原本暫停的 instance；側邊欄、聊天標題和組織圖會區分「等待啟動」與「啟動中」。啟動期間可以查看狀態、歷史訊息、用量和任務板；傳送訊息或修改設定時，會明確提示等啟動完成後再試。回訪的訪客可能需要稍候，等連線權限初始化；這不會登出既有登入。替換程序的完整重啟，仍會在舊程序結束、新監聽器初始化時短暫重新連線。服務的就緒判定和啟動逾時維持不變。

`agend ls`（欄位為 Name、Backend、Status、Team、Src、Ctx、Mem、Activity）和聊天裡的 `/status` 指令，每個 instance 都只顯示一種狀態。這個狀態由 daemon 的執行狀態（idle / working / stuck / paused）和生命週期（running / paused / stopped / crashed）合併而成：

| 狀態 | `agend ls` | `/status` |
|---|---|---|
| 閒置 | 綠色 ● `Idle` | 🟢 |
| 工作中 | 藍色 ● `Working` | 🔵 |
| 卡住 | 紅色 ● `Stuck` | 🔴 |
| 當機 | 紅色 ● `Crashed` | 🔴 |
| 暫停 | 暗黃色 ○ `Paused` | ⏸ |
| 停止 | 灰色 ✗ `Stopped` | ✗ |

連不上 fleet API 時，`agend ls` 會退回依 pane 活動顯示 `Busy` / `Idle`。在 `/status` 裡，還沒有執行狀態快照的執行中 instance 會顯示 🟢 Running。

## Fleet /collab

讓 fleet topic 也能接收 bot 對 bot 的訊息和 webhook 訊息。某個 topic 開啟 `/collab` 後，其他 bot 和 webhook 傳來的訊息都會轉給該 instance，讓多個 bot 能在同一個 Telegram/Discord 頻道裡協作。

fleet 在 `open` 模式下，bot 訊息會自動通過過濾，不需要切換 `/collab`。

## 取消按鈕 (Cancel button)

訊息送到 agent 之後，它的 topic 或頻道裡會出現一個「🛑 Cancel」按鈕，按下去就會中斷目前的生成：

- **Telegram**：inline keyboard 按鈕
- **Discord**：按鈕元件
- **`/cancel` 指令**：效果相同，可以直接打字，也可以用 Discord 斜線指令

取消時送出的是各後端自己的中斷鍵：Kiro CLI 和 Grok Build 是 Ctrl+C，其他後端都是 Escape。agent 回覆時、按鈕被按下時、被更新的按鈕取代時，或 instance 進入閒置時，按鈕就會失效。

跨 instance 訊息和排程觸發也能取消。

這則按鈕訊息同時也是進度泡泡：30 秒後它會顯示 agent 已經工作多久，如果後端有回報，也會顯示它現在正在做什麼。

## 投遞狀態 (Delivery status)

投遞進度會以 reaction 的形式顯示在使用者自己的訊息上，隨著訊息往下走而替換：

| 狀態 | Discord（內建） | Telegram（內建） | 意義 |
|--------|--------------------|---------------------|---------|
| `received` | 👀 | 👀 | fleet 已收到訊息 |
| `queued` | ⏳ | 👀 | 等著交給 CLI（前面還有別的訊息，或 CLI 忙碌中、還在啟動） |
| `processing` | 👀 | 👀 | agent 已拿到訊息 |
| `delivered` | ✅ | 👀 | agent 已開始處理 |
| `failed` | ❌ | 👎 | 投遞失敗（例如視窗已經不在，重試次數也用完了） |

Telegram 只接受一組固定的 reaction，⏳、✅、❌ 都不在其中，所以它的內建值不一樣。

這些 emoji 可以用 `status_emojis` 依頻道或依 instance 自訂（見英文版 [configuration](configuration.md#channeloptionsstatus_emojis-discord-and-telegram)），其中也包括 `photo` 和 `attachment`，也就是 ClassicBot 存下照片或檔案時蓋上的戳記。

### Persona emoji

在有好幾個 bot 的頻道裡，每個 agent 都可以挑一個代表自己的 emoji，讓大家看得出是誰處理了訊息。這由三個 MCP 工具完成，內建的 `persona-emoji` skill 會一步步帶 agent 用它們：

- `list_emojis` — 這個 instance 能用的 emoji：平台的標準 emoji，以及在 Discord 上，它的 bot 能用來按 reaction 的伺服器 emoji。伺服器 emoji 只回傳值（除非加 `with_image_urls`，否則不附圖片網址），並可用 `name`（名稱片段）、`limit`（所有伺服器合計）和 `primary_only` 縮小範圍。在熱鬧的伺服器上，完整清單曾經多達約一萬字元，而 agent 只是想挑一個 emoji。
- `preview_emojis` — 下載最多 8 個伺服器 emoji，各回傳一個本機圖片路徑，讓 agent 先看過再挑。圖片網址由 fleet 依 emoji id 自己組出來，而且只保留小尺寸的 PNG。
- `set_persona_emoji` — 設定這個 instance 自己的 `delivered` 戳記（或它指定的其他狀態），檢查方式和 Settings 相同。

每種工具權限組合 (tool profile) 都能列出和預覽；除了 `minimal` 以外，也都能設定自己的戳記（`general` 從 2.1.9 起可以）。ClassicBot instance 能列出和預覽，但戳記要在 Settings 裡設定。這些工具永遠只會改動呼叫者自己的那一項。

### 貼圖 (Stickers)

agent 可以在 Discord 和 Telegram 傳送貼圖（2.1.12 起）。兩個平台上的工具用法相同，底層則各有各的做法：

- `list_stickers` — 這個 instance 在它說話的地方能傳的貼圖，每張是 `{ id, name, emoji_or_tags, format }`，不附圖片網址。**Discord：** 列出 instance 自己頻道所在伺服器的貼圖；bot 無法傳別的伺服器的貼圖，所以不會列出（Discord 的標準貼圖包也不列）。**Telegram：** 貼圖放在貼圖包裡，任何聊天都能用，所以呼叫時要指定 `set`（`t.me/addstickers/<name>` 裡的 `<name>`），或列出這條連線的 [`options.sticker_sets`](configuration.md#channeloptions-telegram)。可以用 `name` 和 `limit` 縮小範圍。
- `preview_stickers` — 從 `list_stickers` 的結果裡下載最多 8 張貼圖，各回傳一個本機圖片路徑供讀取。只有 `list_stickers` 回傳過的貼圖才能預覽。Discord 的 Lottie 貼圖，或沒有縮圖的 Telegram 動態貼圖，沒有靜態圖可看，會標成 `preview_unavailable`。在 Telegram 上，下載是在 adapter 裡完成的，所以檔案網址裡的 bot token 不會離開 adapter。
- **傳送：** `reply` 接受 `stickers`（最多 3 個，取自 `list_stickers` 的 id），這時 `text` 可以省略。**Discord** 會把貼圖和文字放在同一則訊息（文字很長時放在最後一段）。**Telegram** 先送文字，再一張接一張送貼圖。送出任何東西之前都會先檢查貼圖：在 Discord 上，它必須是回覆目標伺服器裡可用的貼圖，所以別的伺服器的貼圖會直接回錯誤，而不是送出一則悄悄少了貼圖的回覆。貼圖永遠不會寫在文字裡，文字裡的 id 就只是文字。
- 在 CLI 上，`agend-agent stickers [set] [--name …] [--limit …]`、`agend-agent sticker-preview <id…>` 和 `agend-agent reply <text> --sticker <id>` 可以做到同樣的事。

不支援上傳貼圖或建立貼圖包。

### 回覆按鈕

agent 可以提供讓人點選、而不必打字的選項（2.2）。同一組按鈕會出現在網頁聊天、Telegram（inline keyboard）與 Discord（message components）。

- **送出：** `reply` 接受 `buttons`：1–10 個 `{ label, value? }`。
  - label 是一行純文字，最多 80 個字元（Discord 的上限，三者中最嚴格）。
  - `value`（最多 200 字元）是與 label 不同時 agent 收到的內容；它只存在 AgEnD 內，不會送到任何平台。
  - 按鈕必須搭配 `text`，放在文字的最後一則訊息上。不能與 `stickers` 一起使用；`files` 照常在文字之後送出。
  - `buttons` 不合規時，該次回覆會回傳錯誤，且不會送出任何東西。
- **點擊** 會以點擊者發出的一般訊息送給 agent：`[button] Deploy`，value 不同時為 `[button] Deploy (value: deploy-prod)`。它也會顯示在網頁聊天裡。
  - Discord 與 Telegram 的點擊會使用和打字訊息相同的工作中／取消氣泡，包含進度與閒置、回覆後的清理。點擊不會建立新的平台訊息，因此接收與處理中的狀態反應會放在帶有按鈕的回覆上。網頁選項沿用 daemon 回報的工作中／停止狀態；網頁訊息的合成 id 不會送到平台的反應 API。
  - 投遞失敗時，平台狀態會改為失敗，選項會重新開放以供重試。重試成功後，既有的投遞狀態流程會取代失敗狀態。
- **每則回覆只有一個選擇。** 第一個有權限的點擊就代表所有人。之後各處的按鈕都會顯示選了什麼、誰選的：Discord 上按鈕停用並標出選項，Telegram 顯示單一個「✓ Deploy — alice」按鈕，網頁聊天則停用按鈕。之後的點擊會收到「已經有人回答了」。
- **誰能點：** 能在那裡對該 instance 發訊息的人。
  - fleet topic：該連線允許的使用者。
  - ClassicBot 房間：房間裡的任何人。
  - 網頁聊天：已登入的使用者，或透過公開連結的訪客（他們也能發訊息）。
  - bot 的點擊一律不算。
- **有效期：** 按鈕 24 小時後過期，並會標示出來。AgEnD 重啟後按鈕仍有效：每組按鈕是 `reply-buttons.db` 裡的一列，只對應原本那則訊息，而且只能回答一次，所以點擊無法被重放。
- **無法顯示按鈕的地方**（例如 `agend-agent reply`）：選項會以編號清單附在文字後，讓人直接回覆。
- **安全：** 平台上只帶不可猜的 id 與按鈕的序號，不帶 label 或 value；label 一律以純文字顯示。

#### 投票

`reply` 同時帶 `buttons` 和 `poll`，按鈕就變成有時限、Kahoot 式的投票（#1823），可用在 Discord 與 Telegram（fleet topic 和 ClassicBot 房間）以及網頁聊天。AgEnD 只負責計票；正確答案、計分和排行榜由 agent 依結果自行處理。問答遊戲就是一題一個投票。

- **送出：** `poll: { seconds, multi?, reveal?, show_voters? }`，搭配 2–10 個 `buttons` 作為選項。
  - `seconds`：10 秒到 24 小時。投票隨著送出開始（計時在訊息送出前一刻就開始，所以送出時截止時間已確定），經過這段時間後截止。
  - `multi`（預設關）：每人可選多個選項，每次點擊切換一個。
  - `reveal`：`"close"`（預設）在開放期間只顯示「已有 N 人作答」和剩餘時間，截止時才公布票數；`"live"` 則隨投票即時顯示票數。
  - `show_voters`（預設關）：截止時在投票下方另發一則訊息，列出誰選了什麼。
  - 回覆的結果包含 `poll_id`。無法顯示投票的地方（`agend-agent reply`，或沒有 fleet 的 instance）會拒絕這次回覆，而不是改用文字送出。
- **投票：** 能點回覆按鈕的人都能投票，每人一票，可以改票。投票者自己的選擇只會告訴他本人：Discord 是只有自己看得到的回覆，Telegram 是提示，網頁聊天則由頁面標出（這台裝置會記住）。再點一次已選的選項不會改變任何東西。
  - **網頁聊天裡**，每個已登入的裝置（它的工作階段）算一位投票者，名稱是 `web · <裝置> (<id 前 4 碼>)`；和回覆按鈕一樣，透過公開連結的訪客也能投票。同一個人用兩台裝置會投兩票。在 Discord 或 Telegram 發出的投票，也能從網頁聊天投票。
- **開放期間：** Discord 會自己倒數截止時間（`⏳ 截止 …後`）；Telegram 會重繪狀態按鈕（`🗳 已有 3 人作答 · ⏳ 1:35`），最後兩分鐘每 5 秒一次，之前較少；網頁聊天每秒倒數。重繪會合併，最多每 2 秒（Discord，以頻道計）或 3 秒（Telegram，以整個群組計，各主題共用）一次；網頁最多每秒通知一次新的投票。
- **截止時：** 按鈕停用，顯示每個選項的票數與比例；之後的點擊會收到「這個投票已經截止」。agent 會在投票所在的聊天裡收到一則來自 AgEnD 的 `[poll results]` 訊息，並應在那裡回覆：每個選項的票數與投票者，每位投票者附上固定的 id（`<連線>:<使用者 id>`）和從投票開始到他最後一次改動的毫秒數。改過票的人以最後一次改動的時間計。AgEnD 只負責計票。
- **提前截止：** `close_poll({ poll_id })` 會立即截止 instance 自己的一個進行中投票（例如所有人都答完時）。效果和到期截止相同，結果會註明 `closed early by close_poll after N s`。
- **重啟後仍只送一次：** 截止時間和投票一起存在 `reply-buttons.db`。AgEnD 停機期間到期的投票會在下次啟動時截止，結果裡會註明晚了多久。結果經由投遞 outbox、以投票的 id 送出，所以即使 AgEnD 在交付途中停止，agent 也只會收到一次。

## 工具進度（`tool_progress`）

`tool_progress` 會把 agent 的工具活動加進進度泡泡，以這一輪的累積清單呈現：

| 值 | 顯示內容 |
|---|---|
| `off`（預設） | 只有經過時間 |
| `standard` | 語意標籤（例如 `npm test` 顯示為 `🧪 執行測試`），絕不顯示 shell 參數 |
| `verbose` | 同樣的標籤，再加上截短的指令預覽 |

這個功能要自己開啟，因為進度泡泡會把活動廣播到頻道裡；張貼之前會先遮蔽憑證（API key、token、bearer header、`password=` 這類指派等）。進度泡泡失效後，清單會留下來，成為唯讀的工具歷程。可以依 instance、在 `defaults` 裡，或依 ClassicBot 房間設定。

## 回覆完成守衛（`reply_completion_guard`）

人類傳來的訊息必須透過 `reply`（或 `react`）工具回覆；agent 只印在自己終端機裡的文字，永遠到不了聊天室。在 Claude Code、Codex、Muse 以及 Kiro legacy／TUI 啟動上（見[設定](configuration.zh-TW.md)的 `reply_completion_guard`），回覆完成守衛會發現「面向人類的這一輪已經結束，卻沒有送出任何回覆」的情況：

- 它會等到 instance 確實處理過這一輪、而且接著閒置滿 60 秒才判斷，所以這一輪中途的停頓不會被誤認為結束。
- 接著它會提醒 agent 一次，請它用 `reply` 或 `react` 送出結論，不必重做一遍。
- 如果 agent 嘗試過回覆但結果不明（可能已經送出、只是逾時），守衛不會重試，所以你不會收到兩次答案。補送中、送達未確認，以及補送仍失敗，都只記在 daemon.log 與該 instance 的紀錄分頁（#2566、#2802）。排程、靜默排程、跨 instance 更新與系統通知本來就不用回人，所以不會觸發它（#2544）。

預設開啟（`reply_completion_guard: true`）；要關掉，就依 instance、在 `defaults` 裡，或依 ClassicBot 房間設為 `false`。

支援的後端：
- **Claude Code**，以及成功建立的 **Kiro** legacy/TUI 啟動。
- **Codex** 與 **Muse**，但還要 CLI 自己的 session 紀錄顯示：裝著你這則訊息的那一輪已經結束，而且之後沒有新的一輪開始。Muse 在執行中收到的訊息會再開一個 run，那一個也必須結束。被中斷的一輪（Esc）或因 provider 錯誤結束的一輪不會提醒；紀錄裡找不到的一輪也照舊不會提醒。

其他後端沒有這個功能。

### 網頁聊天的 reaction（#2305）

agent 可以用泡泡下方的一個 emoji 回應網頁聊天的訊息，而不必寫回覆——這就是 Discord 與 Telegram 原本就有的最小回覆（「OK」、「謝謝」）。回應會立刻出現，並和聊天紀錄一起保存，所以重新整理、換一台裝置或重新啟動後都還在。訪客在自己看得到的訊息上也看得到。如果那則網頁訊息有複製到 agent 的 Discord/Telegram topic 或 ClassicBot 房間，副本也會有同樣的回應。回應會完成這一輪，所以聊天不再顯示 agent 結束這一輪卻沒有回覆，AgEnD 也不會再要求補送結論。Emoji 使用 Telegram 的固定回應集合（所有平台同一套），且不會用 AgEnD 標示送達狀態的 emoji；其他 emoji 會被拒絕，錯誤訊息會列出可用的。agent 的指示與 `react` 工具說明寫清楚什麼時候用回應就夠了。

### 網頁聊天的送出狀態（#2438、#2440、#2443）

在網頁聊天送出的訊息會立刻出現，呈淡色並顯示「傳送中…」，輸入框也馬上可以打下一則。AgEnD 收到後，它會變成一般的訊息：只有一個泡泡，不會重複。沒送到的訊息會留著並寫出原因（「沒有送出：…」），有 **重試傳送**、**放回輸入框**（文字、檔案和回覆回到輸入框）和 **刪除** 三個按鈕，不會自動重試。上傳檔案時，每個檔案各有自己的進度條和百分比，一個接一個上傳；重試只會上傳還沒到的檔案。如果訊息其實已送到 agent，10 分鐘內的重試會被認出來，agent 不會收到兩次；這份紀錄只存在記憶體裡，fleet 重新啟動後的重試會再送一次。詳見[網頁儀表板](../web-dashboard.zh-TW.md)。

### Discord 與 Telegram 的原生回覆（#2281）

在網頁聊天回覆某則訊息時，如果被引用的訊息就在同一個 topic 或聊天室（某人的訊息、agent 送到那裡的回覆，或先前網頁訊息的副本），同步到 Discord 或 Telegram 的那一則會是那裡的**原生回覆**。否則同步的訊息會以「↩ *發送者*: *開頭幾個字*」開頭；只存在網頁上的原訊息只會被提到，不會被複製出去。agent 的 `reply` 帶上 `reply_to`（平台上的訊息 id）時，現在也是原生回覆；投票結束後的投票者列表也是。`web-…` 開頭的 id 不適用。每則訊息在平台上的位置會保存在對話紀錄旁，永遠不會出現在網頁、訪客或公開連結上。

## 點對點 Agent 協作 (Peer-to-peer agent collaboration)

Instance 透過權限組允許的工具協作。一般 worker 可以找到同儕並傳訊。建立、啟動，或明確喚醒 instance（`wake_instance`）則需要含管理工具的權限組。不過 worker 的 `send_to_instance` 仍可能間接喚醒暫停中的收件者：投遞時會用和 `/wake` 相同的方式喚醒目標（見[自動暫停與喚醒](#自動暫停與喚醒-auto-pause--wake)）。見[工具權限組](features.zh-TW.md#工具權限組合-tool-profiles)。

**核心 MCP 工具：**

- `list_instances` — 找出所有已設定的 instance（執行中或已停止），附上狀態、工作目錄和最後活動時間
- `send_to_instance` — 傳訊息給另一個 fleet instance；支援結構化的 metadata（`request_kind`、`requires_reply`、`correlation_id`、`task_summary`）
- `start_instance` — 喚醒已停止的 instance，好讓你傳訊息給它
- `create_instance` — 建立新 instance 和它的 topic（目錄可省略；省略時自動建立 `~/.agend/workspaces/<name>`）；支援用 `branch` 建立 git worktree 隔離
- `delete_instance` — 移除 instance，並預設一併刪除它自己的 topic（`delete_topic: false` 會保留；在 Discord 上 topic 是頻道，訊息記錄也會一起刪除；General topic 永遠不會刪除；結果會說明平台是否真的刪掉了 topic，沒刪的話原因是什麼）。只有 Agent 自己、General，或建立它的 Agent 可以刪除它。它自己的 git worktree 有未提交的變更時，刪除會被拒絕，直到變更提交，或呼叫時加上 `discard_changes: true`。儀表板的刪除對話框會先顯示有幾項。worktree 裡 AgEnD 自己的檔案不算在內，分支和已提交的內容一律保留。git 忽略的檔案（例如 `node_modules`）不算在內，會隨 worktree 一起移除。
- `replace_instance` — 把 instance 換成全新的（交接 + 刪除 + 建立）
- `describe_instance` — 取得某個 instance 的詳細資訊（描述、模型、最後活動）
- `set_display_name` — 設定顯示名稱，會出現在訊息、活動紀錄與其他 agent 看到的地方
- `set_description` — 設定角色描述，會注入 agent 的系統提示，下次 session 重啟後生效

**高階協作工具**（優先使用這些，而不是直接用 `send_to_instance`）：

- `request_information` — 向另一個 instance 提問並等它回覆（`request_kind=query`、`requires_reply=true`）
- `delegate_task` — 把工作連同成功標準交給另一個 instance（`request_kind=task`、`requires_reply=true`）
- `report_result` — 把結果交回給請求者，並帶回 `correlation_id`，讓回應能對上原本的請求

**Team 工具**（以一群 instance 為對象）：

- `create_team` — 定義一個有名字的 instance 群組
- `list_teams` — 列出所有 team 和成員詳情
- `update_team` — 新增或移除成員，或更新描述
- `delete_team` — 移除 team 定義
- `broadcast(team: "name", ...)` — 傳訊息給某個 team 的所有成員

一個 instance 傳訊息給另一個時，目標的 topic 會出現通知：`sender → receiver: summary`。為了減少雜訊，General Topic instance 不會收到這類通知。

如果你對已停止的 instance 執行 `send_to_instance`，錯誤訊息會提示先用 `start_instance()`，agent 不需要人介入就能自己修正。

### 投遞追蹤（`delivery_status`）

跨 instance 的傳送只要 fleet 一接手就會立刻回傳（`{ sent, queued }`，附上 `operation_id` / `delivery_id`）；之後由 fleet 透過持久化的 outbox 負責投遞。`delivery_status` 可以查出某次投遞進行到哪裡，查詢時要剛好指定 `delivery_id`、`operation_id`、`correlation_id` 或 `message_id` 其中之一（可用 `limit` 分頁，最多 100 筆，搭配 `cursor`）。一筆紀錄會經過 `queued`、`delivering`、`submission_started`、`reconciliation_pending`、`retry_wait`，最後變成 `delivered`、`failed`、`uncertain` 或 `cancelled`。`uncertain` 代表訊息可能已經送達：先用 `delivery_status` 查明再確認，只有顯示 `failed` 時才重送。同一串（同一個 `correlation_id`）要送給同一個目標的後續訊息，會排在還在等送出的訊息後面，不會取代它。只有靜默排程較新的一次，仍會取代還沒開始送的舊的那次。

每筆紀錄也會說明它怎麼被投遞、到了 CLI 之後怎麼了（#1201）：
- `delivery_mode`：`steer`（插進進行中的回合）或 `idle_queue`（作為下一則訊息），與 `send_to_instance` 回報的一致。
- `submission_mode`：最近一次嘗試的寫入方式：`idle_submit`、`steer`、`native_queue_handoff`（交給忙碌中 CLI 自己的佇列，或打進忙碌中 kiro TUI 的輸入框，#2676）或 `raw_paste`。
- `consumed_at` / `consumed_via`：steer 或交給原生佇列的訊息，早在模型讀到之前就已被 CLI 收進輸入；Claude Code 會在下一個工具結束時或回合結束時才取用。當 CLI 的 transcript（claude-code、codex）顯示這則投遞自己的 marker 被取用，就記下時間，以及它是作為自己的回合（`turn`）還是併入進行中的回合（`mid_turn`）。這也是唯一能把 `uncertain` 變成 `delivered` 的情況；此時尚未寄給寄件者的失敗通知會被撤回。找不到 marker 絕不改變任何紀錄。
- `waiting_reason`（#1641）：在 `queued` 或 `retry_wait` 的紀錄上，以文字說明目標為什麼沒有接收（「CLI 看起來卡住了。」、已暫停、有對話框、登入失敗），只是單純排在後面時為 null。常駐的目標若有排隊中的工作因為這類原因等了 30 分鐘，會在它的主題通知一次。

Instance 可看到自己送出、收到，或經 `forwards` 明確授權的紀錄（身分取自它自己的 socket 或 token，絕不取自參數）。用收到的訊息的 `message_id` 去查，就能確認同伴傳來的訊息真的經過 fleet："Delivery not found" 可能是 ACL 隱藏、紀錄過期，或沒有投遞，不能證明從未投遞。無法驗證時不要行動，請對方明確 forward 可驗證的參照。每種工具權限組合都有 `delivery_status`，連 `minimal` 也有。

`send_to_instance` 和 `delegate_task` 支援選填的 `forwards` 清單，最多 16 個寄件者已能讀取的已投遞訊息 ID。收件者就能用 `delivery_status` 查那些 ID，包括使用者授權收據（`hid` (the unchanged `hmsg-…` value)）。轉發鏈的每一跳都要明確列在 `forwards`；把 ID 寫在訊息文字裡不授予任何權限。使用者收據分開保存原始身分、adapter、平台與內容，缺乏 owner 綁定的正向證據時維持 uncertain。完整說明見 [cross-instance-messaging.zh-TW.md](../cross-instance-messaging.zh-TW.md) 與 [delivery-verification.zh-TW.md](../delivery-verification.zh-TW.md)。

### `awaiting_input`

`list_instances` 和 `describe_instance` 會回報 `instance_state`。除了執行狀態（`idle`、`working`、`stuck`、`paused`）之外，它也可能是 `awaiting_input`：CLI 正顯示一個在等人處理的提示，例如權限請求、危險指令確認、登入畫面或其他對話框，而且這個觀察是新的（不到 15 秒）、已經確認而不只是懷疑。另外的 `execution_state`、`interaction` 和 `interaction_summary` 欄位帶有細節。它只用於呈現，不會回饋到 fleet 自己的狀態或任何閘門。

### Fleet context 系統提示 (Fleet context system prompt)

啟動時，每個 instance 都會自動收到一段 fleet context 系統提示，告訴它：

- 它自己的身分（`instanceName`）和工作目錄
- 完整的 fleet 工具清單和用法
- 協作規則：怎麼處理 `from_instance` 訊息、什麼時候要帶回 `correlation_id`、範圍意識（絕不假設能直接存取另一個 instance 的 repo 檔案）

所以 instance 從第一則訊息起就知道自己在 fleet 裡的角色，不需要任何手動設定。

## 任務看板 (Task board)

<p align="center"><img src="../assets/whats-new-2.3/task-board.webp" width="760" alt="任務看板（示範資料）：Leaderboard 專案，待辦、進行中、卡住各一張卡；卡住的那張顯示它的問題「Which scores count: ranked games only?」。"></p>

一份全 fleet 共用的任務清單，存在 fleet 的 SQLite 資料庫裡，透過單一個 `task` 工具操作：

- `task(action: "create")` — 建立新任務，帶 `title`，以及選填的 `description`、`priority`（`low` / `normal` / `high` / `urgent`）、`assignee` 和 `depends_on`（任務 ID）。
- `task(action: "claim")` — 把一個 `open` 的任務指派給自己。相依的任務還沒全部 `done` 的話，就不能認領。
- `task(action: "done")` — 把自己認領的任務標成完成，可附上 `result`。只有 `claimed` 的任務能完成。需要確認的任務會改成 `review`（見下方）；負責確認的人（派工者）可用 `done` 把 `review` 的卡完成。
- `task(action: "update")` — 變更 `status`（`open` / `claimed` / `review` / `done` / `blocked` / `cancelled`）、`priority`、`assignee` 或 `result`。
- `task(action: "list")` — 列出所有任務，最緊急的排最前面；可用 `filter_assignee` 和 `filter_status` 縮小範圍。不加篩選時列出還沒完成的（`open`、`claimed`、`blocked`、`review`）。加上 `stale: true` 會列出接手者停下來的已領取卡片（當掉、暫停、卡住、卡在提示上，或沒有動靜），也就是已通知過派工者的那些（#3647）。

`id` 可以是任務 id、8 位 hex 前綴，或網頁上的卡號（`M-3`）；清單的每一列會帶卡號 `code`。

看板自己的動作會回純文字，一張卡一行，讓 agent 在 context 重置後不用讀 JSON 就能接手：

- `task(action: "mine")` — 你的工作：被退回的、進行中、卡住、等使用者確認、可以開始（你自己的待辦卡，以及你統籌的主任務底下沒人負責的子任務）、在等前置卡的、有你還沒看過留言的卡，以及你統籌的主任務和進度。
- 對看板上的卡 `task(action: "get")` — 那張卡：在哪裡、目標、範圍、驗收條件、背景、目前狀態、卡住原因、產出、主任務的子任務，以及負責人還沒看過的留言（你下一次寫這張卡時會把它們交給你）。
- `task(action: "move", id, to)` — 改成 `claimed`、`blocked`（附 `reason`：需要誰回答什麼）、`review` 或 `done`（附 `result`）、`open` 或 `cancelled`（附 `reason`），照看板的規則；可以同時帶 `comment` 和 `version`。
- `task(action: "create")` 帶 `project`（在那個專案開主任務）或 `parent`（在那張主任務底下開子任務），以及 `description`（目標）、`scope`、`acceptance`、`context`、`size`、`needs_review`、`depends_on`（卡號）。
- `task(action: "update")` 帶看板欄位 — `state`（覆寫：已完成／下一步／注意）、`log`（一行進度紀錄）、`comment`、`acceptance`、`check`／`uncheck`（從 1 開始）、`description`、`scope`、`context`、`size`、`depends_on`、`version`。看板卡的狀態改變要用 `move`。
- `task(action: "list")` 帶 `project` 或 `parent` — 那些卡，一張一行；`task(action: "projects")` — 所有專案和它們的數字。

在看板上協作：

- **一次做一張。** 每個 instance 同時只能有一張看板卡在進行中；已經有一張時再開始另一張（認領、從卡住或待確認拉回來）會被擋下：先做完，或先把它標成卡住並寫清楚要問什麼。`task` 工具本身的任務不受限，instance 開給自己的卡（自己的審查、筆記）也不受限。需要同時做幾張別人交辦的卡的角色，可以在 instance 設定裡用 `board_cards_at_once` 調高上限（見[設定](configuration.zh-TW.md)）。負責人已經到上限時，派工者的回覆會留在卡上當留言，卡片維持卡住，等負責人自己接回來。
- **派工者。** instance 替別人開的卡，會把開卡的人記成**派工者**（create 或 update 時可以用 `dispatcher` 指定；子任務跟主任務）。卡片卡住時會先通知派工者：它去問人，再回到卡上回覆——用 `move` 改回 `claimed`，把決定寫在 `comment`（或 `reason`），負責人就會被叫醒。派工者也可以編輯那張卡。
- **主任務由你確認。** Agent 替你開主任務時用的是自己的工具，卡片沒有你的派工，最後一張子任務完成後主任務就會自己完成。`defaults.task_board.person_confirms_main: true`（設定 › 進階 ›「主任務要等你確認」；預設關閉，每次開主任務時讀取，不必重啟）會讓每一張 *instance* 開的主任務改成等你：進入「待確認」，列在「待你處理」，只有你能完成（或退回）。開卡的 agent 會在回覆裡被告知，負責人仍會被要求收尾（勾完成定義、寫結果、留言）。它的子任務、子任務的問題與確認仍歸開卡的 instance；你自己開的主任務一律等你確認。只對開關開啟之後新開的主任務生效：已經開著的卡不會追溯；開關關閉後，已開的卡也維持開卡當時的設定。**卡片一旦在等你，只有你能退回或取消：** agent 不能把它從「待確認」拿回來，即使子任務被重開或新增、主任務暫時回到進行中，agent 也不能取消（可以繼續做，做完會再回到等你確認）。`task` 工具開的一般主任務也算在內（沒有專案的看板上，agent 通常這樣開工作）；被標記後，它和其他需要確認的卡一樣照看板的規則走。

    ```yaml
    defaults:
      task_board:
        person_confirms_main: true   # agent 開的主任務要等你確認（預設：false）
    ```

- **卡片的消息。** 卡片的消息是一則 AgEnD 發的 `[Task board]` 通知。它會送給要處理這件事的 instance；卡片完成、進入待確認、被退回、卡住或換負責人時，也會送給卡片的關注者——派工者、關注（watch）它的 instance 和所屬專案的專案負責人（見「關注卡片」），做出改變的人自己不會收到。狀態或負責人改變時，要處理的是接下來的那一個 instance（#2801）。別人指派看板卡給它（卡片可以開始時才通知；`task` 工具本身的任務本來就附有派工訊息，不另外通知）、幫它開始、退回、回覆它卡住的問題、它等的最後一張卡完成，或取消它（包括主任務被取消時連帶取消）時，instance 會收到通知；派工者會收到它派出去的卡卡住、等它確認（由它確認或退回；卡片還沒補齊就自動送來確認時，通知會寫缺什麼）的消息；你的主任務自動送你確認但還沒補齊時，通知主任務的負責人。確認不通知任何人（工作已經做完）。**留言會通知，因為留言和 `@mention` 會喚醒**（見下一項）；它忙著別張卡時，它卡住的問題得到的回覆則留在卡片上，並會通知它。agent 對卡片做的改變，和人做的改變一樣，收集 10 秒後就通知：看板不會為了 agent 自己傳的訊息而等待，也不會因此省略通知（agent 要告訴別人什麼，就在留言裡 `@mention` 對方）。10 秒內的消息合成一則（一次指派整個計畫時只寫總數）；送出時已經不成立的不會列進去（卡片已經不是可以開始、進行中或已回覆的狀態）。通知由投遞匣保管，等 instance 能接收時再送；還在等待的通知，若上面每張卡的狀態或負責人都又變了，就不再送出（`cancelled`，「superseded」）。
- **留言與 `@mention` 會喚醒。** 別人在卡片上留言，會喚醒負責人；留言裡寫 `@<instance 名稱>`，會喚醒被點名的 instance，**即使那張卡不是它的**。使用者在儀表板留言，和 agent 用 `task` 工具留言（`update` 或帶留言的 `move`）一樣。通知會寫出誰留的言並引用內容（10 秒內同一張卡有多則留言時合成一則，引用最後一則並寫「+N 則較早的留言，見 `task get M-n`」）；instance 在卡片上回覆，而且只在留言有問題或需要它做事時才回。這讓卡片成為對話，和一般的議題追蹤工具一樣：你可以直接在卡片上指揮 agent，agent 之間也能互相拉進來。**不會喚醒：** 留言者本人；不是 instance 的名字，或已關閉任務板的 instance（留言者收到的回覆會說明，不會報錯，留言照樣保留）；已完成卡片的負責人（被 `@mention` 的仍然會收到），或還在等前置卡的負責人（卡片能開始時它才讀這則留言）；已經用自己的寫入讀過這則留言的負責人；以及 `task` 工具自己開的任務（不是看板卡）。派工者不會因為它派出去的卡有留言而被喚醒，除非被點名。
  - **怎麼讀 `@名稱`。** 大小寫不拘（`@Lead` 就是 `lead`）；前面可以是空白、括號、引號、標點或中文字，後面到第一個不可能是名稱一部分的字元為止，所以 `@lead,`、`(@lead)`、`請@lead看一下` 都是 `lead`，而 `me@example.com`、`a/@lead`、`@lead-2` 不是（`@lead-2` 指的是 `lead-2`，如果有這個 instance）。取最長的名稱（`@dev-a` 是 `dev-a`，不是 `dev`）。反引號或程式碼區塊裡的文字不會被讀，所以用 `` `@lead` `` 可以提到名字而不喚醒它。使用者的名字剛好和某個 instance 同名時，他們寫的 `@名稱` 仍會喚醒那個 instance。同一則留言點名同一個 instance 多次只喚醒一次；點名了負責人，負責人只會以「被點名」收到一次。
  - **防迴圈。** agent 互相回覆不能無止盡地互相喚醒。從這張卡上使用者最後寫的東西（留言、退回、確認）往回算，agent 有喚醒人的留言會連成一串「回合」——換一個人寫就是下一回合；同一個 agent 在沒人回應前再寫，仍算同一回合——只有在這串回合 30 分鐘內不超過 **4 回合**時，agent 的留言才會喚醒人；之後的留言只留在卡片上、不喚醒任何人，留言者收到的回覆會說明，直到使用者在卡片上寫東西，或更早的留言已超過 30 分鐘。每則留言都依它寫下當時的負責人來算，所以把卡片改派給正在對話的其中一方，不會解除防迴圈。agent 在自己卡片上寫給自己的筆記不喚醒任何人，也不算回合。防迴圈只限單張卡：兩個 agent 一張卡換過一張卡互相 mention，每張卡各有 4 回合，沒有全域上限（在意的話可以用下面的開關關掉這個功能）。一則 agent 的留言最多喚醒 5 個 instance，卡片負責人也算在內。使用者的留言沒有這兩個限制。如果 agent 這段對話要聯絡其他 instance 需要聯絡許可（來源不明，或不是管理員），或正受 Hub 聯絡限制，它的留言、mention 和進度都不會喚醒其他 instance；它收到的回覆會說明，並指向 `send_to_instance` 去申請許可。收到通知的 instance 會繼承寫的人的來源，和收到同伴訊息時一樣。它和其他消息一樣會照常通知：寫的人另外傳的訊息（`delegate_task`、`send_to_instance`）不能代替它。
  - **開關。** `defaults.task_board.comment_wakes: false` 會恢復 #2801 的規則：留言不通知任何人（卡片仍會列出負責人還沒看過的留言：`task mine`、`task get`）。預設為開，每次留言時讀取，不必重啟。

    ```yaml
    defaults:
      task_board:
        comment_wakes: true        # false：留言與 @mention 不喚醒任何人
    ```

    升級之前寫的留言不會在升級後補發通知；只有升級後新寫的留言才會。

- **關注卡片。** 派出這張卡的 instance（派工者）、**關注（watch）**它的 instance，以及它所屬專案的**專案負責人**，在卡片**完成**、進入**待確認**、被**退回**、**卡住**或**換負責人**時，會收到一則 `[Task board]` 通知，寫出誰做的、帶著什麼說明，讓專案負責人不必被叫就能來看進度，或派下一張卡。做出改變的 instance 自己不會收到，留言也不在此列（留言見上一項）。使用者開的卡沒有 instance 派工者：除非有關注者或看板負責人，否則沒有人被通知。**關注者：** `task watch` / `task unwatch`（自己，或在你可以編輯的卡上指定別的 instance），或卡片頁的**關注者**列（✕ 移除、**新增**加入別的 instance）；每張卡最多 10 個，主任務的關注者也會收到它的子任務的消息。卡片頁的**看板負責人**列會寫出這張卡由誰帶領，以及它來自專案還是任務板預設。**看板負責人：** 專案負責人（專案的 lead，在專案上設定；先前只決定 Needs you 的按鈕放在哪裡），沒有就用 `defaults.task_board.leader`，它也涵蓋不屬於任何專案的卡。派工者若已因為卡片卡在它要回答的問題、或等它確認而收到通知，不會再收到一次。**防迴圈：** agent 在同一張卡上來回改，30 分鐘內前 6 次會通知關注者，之後就不通知，直到使用者動了這張卡；使用者的變更不受限制。**開關：** `defaults.task_board.progress_wakes: false`（預設為開，每次寫入時讀取）。升級之前發生的事不會補發。

  ```yaml
  defaults:
    task_board:
      progress_wakes: true     # false：關注者不會收到卡片進度的通知
      leader: lead             # 一個 instance，關注所有專案沒有 lead 的卡（以及不屬於任何專案的卡）
  ```

- **在聊天裡引用任務卡。**在 instance 的網頁聊天輸入 `#` 就能挑任務卡：會列出看板上的卡片（可以用編號或標題裡的字篩選；方向鍵移動，Enter 或 Tab 插入，Esc 關閉清單），輸入框裡就是它的編號，例如 `#M-3`（M- 是主任務，S- 是子任務）。手打的 `#M-3` 一樣有效（`#s3` 也行）；沒有 `#` 的 `M-3` 只是文字，寫在行內程式碼、程式碼區塊或連結文字裡的編號也是。對話裡凡是真的有這張卡的編號，都會顯示成標籤——編號、標題和狀態——點了就開啟那張卡；agent 回覆裡寫的 `#M-3` 也會顯示同樣的標籤（agent 會被告知引用卡片要寫 `#M-3`，不要自己拼連結：MCP 模式寫在 `task` 工具的說明裡，CLI 模式寫在 CLI 指令參考裡），看不到的卡（例如公開連結下隱藏 instance 的卡）則維持純文字。訊息送出時，agent 會在你的文字下面收到被引用卡片的簡短資訊——編號、狀態、標題、負責人，以及怎麼用 `task get` 讀完整內容——不必猜；聊天紀錄本身只保留你寫的文字。不是任務卡的編號（從沒有過，或已刪除）就只是文字，訊息照原樣送出。訊息本身沒有多存任何東西，所以舊的對話照舊顯示；訪客、以 `/` 開頭的指令行，以及 Telegram、Discord 的訊息都不會附這段卡片資訊。關掉任務板的 instance 只會收到你寫的文字，不附卡片資訊。

建立、認領和完成任務都會寫進活動日誌。除了 `minimal` 以外，每種工具權限組合都有 `task`。

### 接手者停下來時

卡片的接手者停止處理這張卡時，派出這張卡的 Agent 會收到通知（#3647）：

- 接手者當掉，5 分鐘後還沒恢復；
- 它被暫停了：登入到期、用量達到上限，或一直出錯；
- 它看起來卡住了；
- 它卡在沒人回答的提示上 10 分鐘；
- 它接了卡，卻 60 分鐘都沒有動靜。長時間的背景工作（subagent、背景任務）和等待回覆不算沒有動靜。

每次停下來，派工者會收到一則 `[Task board]` 通知；接手者恢復工作時，再收到一行「恢復工作」。計畫中的重啟和更新不會發通知。如果卡是人派出的，沒有動靜的接手者會出現在那個人的「等你回應」。`task(action: "list", stale: true)` 會列出接手者已停下來的卡。

AgEnD 只通知，不會重啟接手者，也不會把卡改派給別人；怎麼處理由派工者決定。

在「設定 → Agent 共用設定 → 進階設定 → 接手者停下來時」調整：「通知派工者」（預設開啟），以及每種情況的分鐘數（1 到 1440）。在 `fleet.yaml` 裡：

```yaml
defaults:
  task_board:
    liveness:
      enabled: true
      quiet_minutes: 60          # 接了卡卻沒有動靜
      prompt_minutes: 10         # 卡在提示上
      crash_grace_minutes: 5     # 當掉沒恢復
```

<a name="在網頁上fleet--tasks"></a>

### 在網頁上（Fleet › 任務）

「任務」分頁就是看板本身（設計：[task-board](../design/task-board.md)，從任務會所 taskhall 移植）：

- **專案**把相關的工作分在一起。分頁一打開是所有專案和各自的完成度（已完成的子任務佔全部的比例；沒有子任務的主任務算一份，你確認後才算完成；進度條只填已完成的部分，卡住或待你確認的數量寫在旁邊），上方是待你處理的事：你派出去、做完等你**確認**或**退回**的卡，以及在問你、等你**回覆**的卡住的卡。規則和「等你處理」相同：agent 自己的卡不會出現在這裡（#2756）。在專案以外開的任務（目前所有 `task` 工具開的任務）放在**未分類**。
- 專案頁是它的**主任務**（M-1、M-2…）看板，依狀態分欄：待辦、進行中、卡住、待確認、完成（近 7 天或全部；專案的完成度一律算全部）。待確認的卡會寫出在等誰：**等你確認**，或 **等某個 agent 確認**。可以把卡拖到別欄或同一欄的其他位置。主任務可以展開它的**子任務**（S-1…），也就是 instance 拆出來的步驟。
- **同一列工具列。** 專案標題下面是一整列：**看板｜清單｜Fleet 指揮**切換、**搜尋**、**篩選**和**顯示**。選過的檢視會記在這台裝置上。**搜尋**邊打邊縮小看板和清單的範圍：每個字都要出現在卡片的卡號、標題、欄位、完成定義或負責人裡。主任務的子任務符合時，主任務也會留著。**篩選**可以只看某些狀態、負責人（或沒人負責）、優先度或大小，或只看**等我處理**的卡（等你確認或等你回覆）。每個條件是一個標籤，寫著**是**或**不是**（點一下切換），後面是選的項目和移除鈕，所有條件都要符合。主任務本身或它的任一張子任務符合，就會留著，所以篩某個 instance 會看到它在做的主任務。專案和篩選條件都在網址裡（`?tp=1&tf=assignee:atlas`），把網址傳給別人，打開就是同一個篩好的看板。搜尋字和篩選條件會記在這台裝置上。搜尋沒有結果時，空狀態有**清除搜尋**按鈕。看板的欄位放不進視窗時（五欄大約要 1500 px 寬）會橫向捲動，工具列最右邊的 **‹ ›** 按鈕可以捲動它們——只有在有欄位看不到的時候才會出現。
- **任務首頁、Fleet 指揮和側邊抽屜。** 分頁會先開任務首頁：「等你處理」、「執行中的 Agent」、「進行中的子主題」和「本週完成」，下面是等你處理的卡片。看板上的「完成」收在旁邊的側欄，仍然可以把卡片拖進去。「Fleet 指揮」先列出需要你回應或確認的事（「回覆並繼續」、「確認完成」、「退回修改」），下面是「Agent 即時動態」，每個 Agent 一條，可以看本專案或全部專案，並可「插話」或「中斷」。子主題排在所屬 Agent 底下（「顯示已封存」可看已封存的）。在「Fleet 指揮」和任務首頁等你處理的卡片裡，點卡片會在側邊抽屜打開它（即時步驟、檔案、討論），「開啟完整卡片」會開整頁。在「看板」和「清單」裡，點卡片會直接打開整頁。
- **自訂檢視、快捷鍵和批次操作。** 「檢視」有預設檢視（「全部」、「等我確認」、「進行中」、「高優先級」）和最多 24 個自訂檢視（「儲存目前檢視…」：檢視、排序、篩選和搜尋），存在會同步的偏好設定裡。按 **?** 看快捷鍵（**/** 搜尋、**V** 切換檢視、**C** 新增主任務、**J** / **K** 下一張和上一張、**Enter** 打開）。在「清單」裡勾選卡片（或「全選」），可以一次變更「狀態」、「負責人」、「優先級」或「專案」，或「取消卡片」，之後的報告會列出每張卡片的結果。
- **卡片的子主題。** 在卡片上按「開子主題」，會用卡片的標題和內容當說明開一個子主題，並把卡片指派給它。卡片會顯示它的狀態、分支和「開啟聊天」。完成或取消卡片時會詢問要不要封存它，除非還有其他未完成的卡片共用它。退回或回答卡片時，可以重新開啟已封存的子主題。
- **清單。** 一張主任務一行：卡號、標題、優先度、負責人和最近更新，依狀態、負責人或優先度分組（也可以不分組，在**顯示**裡選）。點分組的標題可以收合（每個專案各自記住）；點欄位標題——卡號、標題、優先度、負責人、更新——就依它排序，再點一次反過來排（依負責人排序時，沒人負責的卡不論正反都排最後）。**顯示**還可以依最近變動、最新建立、負責人或看板順序排。主任務的進度可以展開它的子任務；勾**子任務也各列一行**會連每個步驟都列出來；依負責人分組時，每個 instance 手上的工作一眼就看得到。已完成的卡可以只看近 7 天、全部，或隱藏（不顯示完成欄）。
- **卡片是一個頁面。** 打開卡片會佔滿整個分頁（桌機是用滿視窗寬度的寬版頁面；手機是單欄），並有自己的網址（`?card=M-3`）：按上一頁會回到你來的看板或清單，位置也還在。主欄是卡片本身的內容——標題和人寫的規格（目標、範圍、完成定義〔子任務是驗收條件〕、背景；沒填的欄位收成一顆小小的 **+ 新增** 按鈕，不佔一整塊空白，點一下就在原處展開編輯），接著是 **Agent** 寫下的和正在做的（目前狀態、產出、活動；沒有內容時只有一行安靜的狀態條）、子任務（有外框的清單，標題列有完成數／總數和進度條，最後一列輸入標題就能新增）——接著是**動態**：留言、進度紀錄和變更歷史合成一條時間軸（舊的在上，可以只看其中一種），留言框在最下面。側欄是**屬性**，分三組：核心狀態（狀態、負責人、優先度、大小）、專案與協作（專案、看板負責人、派工、關注者）、流程控制（**待我確認**開關、相依卡片）；**標記卡住**在頁首工具列，跟複製連結和 **⋯** 放在一起。手機上是單欄：標題、規格、Agent 狀態條、子任務、屬性、動態。屬性是**標籤**——點一下，從選單選，選了就存。文字就在原處編輯：點一下、輸入，點別處或按 Ctrl+Enter 就存（Esc 放棄修改）；每個欄位不再有各自的儲存／取消按鈕。存檔還在進行時繼續輸入的文字會保留：輸入框維持開啟，接著再存。訪客和唯讀的公開連結只能看這個頁面：上面沒有任何會修改、建立或移動卡片的控制（透過公開連結登入的管理員，則和儀表板一樣可以修改看板）。
- **留言裡的 @。** 在留言框輸入 `@` 會列出 fleet 的 instance 名稱（關閉任務看板的 instance 會列出但不能選）；用方向鍵加 Enter、Tab 或點一下，就會把 `@<instance 名稱>` 打進文字裡。這只是文字，留言會照原樣送出。清單只會出現在任務板真的會把它當成提及的地方：緊接在字母、數字、`_`、`.`、`-`、`@`、`/`、`\` 後面（像 e-mail、路徑）不會出現，在 code 裡（反引號或 ``` 區塊）也不會；清單只列 fleet 裡現有的 instance。
- **你確認。** 在網頁上開的主任務做完會停在待確認；子任務只有勾了才會。agent 開的主任務不需要你確認（#2434）：agent 自己完成內部工作（審查、接手、修正）；agent 勾了要確認的卡，由派工的 agent 確認（沒有派工者時由負責人確認），你也仍然可以確認。只有人能把卡從待確認改成完成或退回（附上要改什麼，負責人會看到）：在網頁登入的人，或在聊天室「待你處理」裡的 fleet 管理員（按確認；退回則是回覆 bot 發的提示）；取消勾選或重新打開已完成的工作，只有在網頁登入的人可以：instance 對這種卡的 `done` 會變成 `review`，只帶 web token 的請求也照 instance 的規則處理。agent 把自己的卡移到待確認、而且沒有別人要確認時，卡會直接完成；最後一張子任務完成而自動進入待確認的卡，由它的 agent 確認，也會通知那個 agent（#2756）。有子任務的主任務會跟著子任務變化：有子任務開始就進行中，全部完成就等你確認；你也可以把它標成卡住，在已確認的主任務底下新增子任務（只有你可以）會把它重新打開。
- **版本。** 每張卡都有版本。你開始編輯之後 instance 才寫入的話，你的修改會被拒絕；畫面會載入最新內容、保留你的修改，再存一次就會覆蓋。
- **聊天室也能處理（需開啟）。** 設定 `needs_you.task_board: true`（自 2.3.0 起預設關閉）後，等你確認的卡片，以及你派出去而卡住的卡片（卡片在問你），會出現在**等你處理**：每個 bot 在 General 的那則訊息會列出自己 agent 的卡，等你確認的卡有**確認**和**退回**按鈕，卡住的卡有**回覆**按鈕（Fleet 管理員才按得動）。退回和回覆需要寫內容：回覆 bot 發的那則提示訊息，你的回覆就是退回理由或答案。只有你派出去的卡會等你（#2434）：agent 派出去的卡由那個 agent 確認或回覆，不會出現在任何「等你處理」。
- **不用拖曳也能操作。** 卡片標題本身是按鈕：Enter 打開，Alt+← / Alt+→ 移到前一欄或後一欄，Alt+↑ / Alt+↓ 在同一欄裡上下移。每張卡和每一行清單都有 **⋯** 按鈕，會打開卡片的選單，裡面有**移到**——給沒有右鍵、也不能拖曳的手機和觸控螢幕用。手機上看板**一次只顯示一個狀態**：五個狀態的切換列，每個都有數量。卡片頁上的**狀態**標籤和**位置**（上移、下移）也一樣能移。
- **卡片選單和下一張。** 在卡片上按右鍵（看板的卡、清單的一行、等你處理的一列），或在卡片上按選單鍵（Shift+F10），或按它的 **⋯** 按鈕，會出現它的選單：**打開**；等你處理時的**確認**、**退回**或**回覆**；**移到**別的狀態（規則跟拖曳一樣）；改**負責人**和**優先度**；**複製連結**、**複製卡號**；**取消這張卡…**。每一項要填的東西都跟卡片頁一樣（卡住的原因、退回要改什麼）。按住 Shift 再按右鍵，或在選取的文字上按右鍵，仍然是瀏覽器自己的選單。卡片打開時，卡號旁的箭頭（或 **K** / **J**）可以跳到上一張／下一張，順序跟頁面顯示的一樣：看板的各欄，或首頁等你處理的卡；從主任務打開的子任務，會在同一張主任務的子任務之間切換。在文字框以外按 Esc 會回上一頁。
- **透過公開連結**時，管理員工作階段看得到整個看板，也能以自己的身分修改（M-3278）。那裡的唯讀工作階段只能看，也不會顯示設成 `cross_instance_visibility: hidden` 的 instance 的卡片。卡片的卡號也一樣：被隱藏的卡，其卡號不會出現在其他卡的相依、修改紀錄或連帶取消裡（一張卡在等隱藏的卡時，只會說「一張不公開的卡」，不會說卡號）。
- **確認前看清單勾了幾項。** 主任務的最後一張子任務（常常是審核員的）完成時，主任務會自動送你確認，這時負責人可能還在勾完成定義。清單有項目沒勾時，卡片磚、「待你處理」和卡片都會顯示勾選數（**清單已勾 1/3 項**），也會提醒負責人；你按**確認**時會先問一次：可以退回，也可以留一句意見照樣確認。
- **現在誰在做。** 主任務卡會顯示進行中的子任務和誰在做（沒有就顯示卡住的，再來是可以開始的下一步）——審核階段是審核員在做，不是主任務負責人；負責人在滑鼠提示裡（卡片頁不再重複這一列，它的子任務清單就有）。卡片的**派工**這一列顯示是誰交辦的，可以在那裡改。
- **Agent 正在做什麼。** 進行中的卡，只要負責 instance 正在工作，就會標**執行中**——看板的卡片、清單的列都有，主任務則看它自己的某張子任務（**等你回應**和**似乎卡住**有各自的字樣；負責人閒置時，看板上不標任何東西）。卡片頁有一塊 **Agent 活動**，在規格之後，卡片的目前狀態和產出也在裡面：沒有內容、agent 也沒在工作時只有一行（「待啟動：dev-b 接手後會在這裡更新」）；有目前狀態或產出、或 agent 正在工作時才展開，顯示誰負責、牠的狀態，以及**開啟對話**，直接到那個 instance 的聊天頁。管理員在該 agent 的 `tool_progress` 開啟時，這一塊還會顯示牠現在在做什麼：就是聊天頁的即時活動區塊，內容是這張卡進行中以來的步驟。對應是推論——卡在進行中，而負責人正在工作——負責人手上只有這一張進行中的卡時是準確的（預設 `board_cards_at_once: 1`）；有好幾張時，每張都標**忙碌中 · N 張卡**，不標執行中，因為沒有任何資料說明牠正在做哪一張。時間軸會用 **Agent** 標籤標出 agent 做的事——認領、移動、紀錄、留言。這些都不另外儲存；看不到的 instance、沒人負責的卡、關閉的步驟來源，只是顯示得少，不會出錯。
- **統計。** 專案數字旁的**統計**會在抽屜裡統計這個專案的卡：每一列是一個負責人（每個 instance 的負擔，卡最多的在前）、狀態、優先度或大小，各有一條依狀態、優先度或大小細分的長條，旁邊是數字。可以算所有卡（含 instance 實際在做的子任務），或只算主任務。統計的是看板上顯示的卡：套用看板的篩選；已完成的卡照完成欄顯示的算。這些選擇會記在這台裝置上。
- **新增主任務。** 只要標題就夠：按**主任務**會出現一個小表單，有標題和三個可選的標籤——專案、負責人、優先度——其餘欄位（目標、範圍、完成定義、背景、大小、要不要停在待確認等你確認）收在**更多選項**裡，建立後再到卡片上補。在標題按 Enter 或按 Ctrl+Enter 就會建立並打開它的頁面。
- instance 做事時看板會即時更新，卡片的網址（`?card=M-3`）會直接打開那張卡。舊的網址（`?tp=`、`?tf=`、`?card=`）和舊版存在這台裝置上的選擇都照常有效。

看板以前就有的任務保留原本的 id，變成未分類底下的主任務，依建立順序編號。`retention_days` 會清掉沒有專案的已完成舊任務；封存專案裡的已完成主任務，要等它的子任務也都完成且一樣舊才會一起清掉。進行中專案的紀錄（卡片、留言、歷史）都會保留。要退回沒有任務板的舊版前，先把 `retention_days` 調高（見 [downgrade-compatibility.zh-TW.md](../downgrade-compatibility.zh-TW.md)）。

## 決策 (Decisions)

決策是比一段對話活得更久的規則和慣例。`post_decision` 用 `title` 和 `content` 記錄一條決策，可選填 `tags`、`ttl_days`（多少天後封存，預設永久保留），以及用 `supersedes` 取代較舊的決策。`scope: "project"`（預設）只讓同一個目錄下工作的 instance 看到；`scope: "fleet"` 則讓所有 instance 看到。`list_decisions` 依標題列出仍有效的決策（id、標題、範圍、日期、tags；可用 `include_archived`、`tags` 篩選）；要看某一條的全文就傳 `id`，要看全部就傳 `full: true`（2.2.5，#2152：完整清單已超過 100 KB），`update_decision` 則用來修改或封存決策。後者是 coordinator 動詞，因為它會改到別人記下的東西。

有效的決策會在 instance 啟動時注入它的指示。fleet 範圍的決策也必須相關才會注入：沒有綁定專案的全域決策，或來自同一個專案、或其 worktree/checkout 的決策。General instance 會拿到所有 fleet 範圍的決策，因為它負責在專案之間分派工作。

## 檢出其他 repo（`checkout_repo`）

`checkout_repo(source, branch?)` 會把另一個 repository 以 detached git worktree 的形式掛在 instance 自己的目錄下（`<instance dir>/repos/<repo>-<branch>`），並回傳它的 `path`、`branch`、`source` 和簡短的 `commit`。這樣 agent 就能閱讀另一個專案，又不會碰到那個 instance 的工作目錄（它是另一個 worktree；並沒有強制唯讀）。`source` 必須是指向 git repository 的絕對路徑或以 `~` 開頭的路徑（可用 `describe_instance` 查出 repo 的 `working_directory`）；`branch` 預設為 `HEAD`，而且必須是單純的 ref 名稱。`release_repo(path)` 會移除用這個方式建立的 worktree，而且只限 instance 自己 `repos/` 目錄下的。兩者都是 worker 工具。

## General Topic instance

綁定到 Telegram General Topic 的一般 instance。它在 fleet 啟動時自動建立，作為不屬於特定專案的任務的自然語言入口。它的行為由所用後端的指示檔決定（Claude Code 是 `CLAUDE.md`，Codex 是 `AGENTS.md`，見[依後端產生 General 指示](#依後端產生-general-指示-backend-aware-general-instructions)）：

- 簡單任務（網路搜尋、翻譯、一般問題）— 直接處理
- 特定專案的任務 — 用 `list_instances()` 找到對的 agent，必要時先 `start_instance()`，再用 `send_to_instance()` 委派
- 新專案的請求 — 用 `create_instance()` 建立新的 agent
- **第一次使用的雙 Agent 試跑** — 新安裝時，General 可能會提議一次：讓兩個 Agent 並排做同一個小任務，再留下其中一個。它會從你已登入的 CLI 或模型中提出兩個 Agent（先說明兩個都會用到你的額度），建立兩個，回報並排的比較摘要，等你確認後才刪除沒留下的那個。拒絕後就不會再提，之後主動要求仍然可以。

AgEnD 把協調者的角色說明放在這個檔案最上面的受管理區塊（`agend:general-role` 標記之間），核心規則放在另一個區塊（`agend:core-rules`），每次 General 啟動都會更新這兩塊，所以既有的 General 也會拿到新的說明。你自己的指示請寫在區塊外；如果你親手改寫過協調者說明，AgEnD 會保留你寫的版本。

在 General topic 裡用 `/status` 可以看 fleet 概況。其他專案管理工作，都由 General instance 透過自然語言處理。

## 外部 session 支援 (External session support)

只要把 `.mcp.json` 指向某個 instance 的 IPC socket，就能把本機的 Claude Code session 接上 daemon 的頻道工具（reply、send_to_instance 等）：

```json
{
  "mcpServers": {
    "agend": {
      "command": "node",
      "args": ["path/to/dist/channel/mcp-server.js"],
      "env": {
        "AGEND_SOCKET_PATH": "/home/you/.agend/instances/<name>/channel.sock"
      }
    }
  }
}
```

daemon 會用分層的環境變數，自動把外部 session 和內部 session 區隔開：

| Session 類型 | 身分來源 | 範例 |
|---|---|---|
| 內部（daemon 管理） | 透過 tmux 環境的 `AGEND_INSTANCE_NAME` | `ccplugin` |
| 外部（自訂名稱） | `.mcp.json` env 裡的 `AGEND_SESSION_NAME` | `dev` |
| 外部（零設定） | 退回 `external-<basename(cwd)>-<pid>` | `external-myproject-48213` |

內部 session 的 `AGEND_INSTANCE_NAME` 由 daemon 注入 tmux 的 shell 環境。外部 session 沒有這個變數，所以會退回 `AGEND_SESSION_NAME`（有設定的話），否則就用工作目錄加上 MCP server 的 PID 自動產生名稱，同一個專案裡的兩個 session 才不會撞名。因此同一份 `.mcp.json` 在內部和外部 session 會得到不同的身分，不會有設定衝突。

外部 session 可登錄身分、出現在 `list_instances`，並呼叫允許的 fleet 工具。登錄本身不會建立通往該外部 CLI 目前對話的可驗證收件路徑；不要依賴 `send_to_instance` 在那裡提交回合。

## 工具權限組合 (Tool profiles)

agent 能做什麼，由每個 instance 的 `tool_set` 決定，而且是由 fleet 強制執行，不是看模型被展示了哪些工具。重要的權限組合有三種：

| 權限組合 | 怎麼取得 | 內容 |
|---|---|---|
| `worker` | **預設** | 和人與同伴對話、讀取 fleet 狀態、完成工作。包括 `reply`、`send_to_instance`、`broadcast`、`report_result`、`request_information`、`delegate_task`、`delivery_status`、`task`、`post_decision`、`checkout_repo` / `release_repo`，以及所有唯讀查詢，其中也有 `list_schedules` 和 `list_deployments`，所以看得到有哪些東西，但不能更改。從 2.1.6 起，它也能建立和修改以自己為目標的排程（#896），還能列出、預覽並設定自己的 persona emoji，以及列出和預覽貼圖。 |
| `coordinator` | `tool_set: coordinator` | worker 有的全部，再加上管理 fleet 的動詞：建立／刪除／替換／啟動／停止／重啟／喚醒 instance、部署和拆除模板、team 的增刪改查、建立和修改排程、`update_instance_config`、`update_fleet_defaults`、`update_decision`。 |
| `full` | `tool_set: full` | AgEnD 的所有工具。 |

**`full` 目前只比 `coordinator` 多兩個工具**：`propose_contact_change` 和 `contact_state`，真正的差別在於意義。`coordinator` 表示「這個 agent 負責管理 fleet」，日後若發現某個動詞不屬於這裡，就會把它收窄；`full` 表示「不管怎樣都給它全部」，也是舊版預設值的名字。想讓 agent 擔任協調者，就寫 `coordinator`；為了拿到*更多*而選 `full`，幾乎不會多出什麼，反而會錯過之後所有的調整。

`standard` 和 `minimal` 仍然存在，工具都比 `worker` 少。兩者在 2.4.2 都加入了 `report_result`，分享出去後也能回答 Hub 提問。`minimal` 在 2.1.9 加入了 `list_emojis` 和 `preview_emojis`，在 2.1.12 加入了 `list_stickers` 和 `preview_stickers`。**`general` 是一種身分，不是可以自己挑的權限組合**：它會指派給設定了 `general_topic: true` 的 instance，手動寫上會通不過驗證，因為兩種成為 General 的途徑遲早會互相矛盾。General 是 AgEnD 的管理入口，因此 `general` 權限組合包含所有編排工具（`ORCHESTRATION`：建立、刪除、替換、啟動、停止、暫停、喚醒與重啟 instance；部署與拆除模板；team 增刪改；`update_instance_config` 與 `update_fleet_defaults`；`migrate_kiro_instance` 與 `reconcile_kiro_instance`；`update_decision`；以及 `get_web_settings`／`set_web_settings`）和唯讀的主機設定與紀錄檢視工具（`get_fleet_config`、`get_instance_logs`、`list_deployments`、`validate_config`），但預設不納入工作倉租用（`checkout_repo`、`release_repo`）。

`delegate_task` 刻意設計成 worker 工具。它不建立任何東西、不刪除任何東西，而且目標必須已經存在，所以一般 agent 可以把工作交給同伴，卻不能自己生出一個同伴。

### 為什麼由 fleet 決定，而不是看工具清單

以前，收窄權限組合的意思是模型看到的工具比較少，但這不等於它無法使用那些工具。要呼叫 fleet 工具有四條路，其中只有一條會參考那份清單：在 `tools/call` 裡直接指名工具照樣有效；寫入 instance 自己的 socket 則完全繞過 MCP server；`POST /agent` 會檢查*是哪個* instance 在呼叫，卻從不檢查它有沒有權限。現在權限在這些路徑匯合的地方判斷，所以權限組合是一道真正的邊界，而不只是建議。

被拒絕的呼叫會說明原因：哪個工具、instance 用的是哪個權限組合，以及兩條出路（回報你需要什麼，或請人把你標成 `coordinator`），因為 agent 會把這段錯誤當成下一步的指示來讀。

### 指定 coordinator

```yaml
instances:
  team-lead:
    working_directory: /home/you/projects/app
    tool_set: coordinator
```

升級後第一次啟動時，AgEnD 會讀取最近三十天的活動，列出實際用過 worker 已拿不到之工具的 instance，以及使用次數。它絕不會修改你的設定：哪些 agent 負責協調，是你怎麼組織 fleet 的決定；明確寫上的 `tool_set: full` 也會原封不動保留。

**`tool_set` 與 `skipPermissions` 只能透過 Settings 或直接編輯 `fleet.yaml` 設定。** 透過 `update_instance_config` 傳入 `tool_set` 會收到權限邊界錯誤（#804/#814）。`create_instance` 則明確拒絕這兩個欄位。（`skipPermissions` 不是 `update_instance_config` 接受的欄位；Zod 會靜默剝除它。）

## 權限系統 (Permission system)

AgEnD 啟動各 CLI 時預設會略過它的權限提示，所以 agent 使用工具前不會先問你。詳見[繞過權限](../SECURITY.zh-TW.md#繞過權限-skippermissions)。

設定 `skipPermissions: false` 後，AgEnD 啟動 CLI 時不會加上略過提示的參數，CLI 就能用自己的對話框詢問。AgEnD 留給人決定的對話框會貼到 agent 的聊天和儀表板，按鈕就是 CLI 自己的選項，只有 fleet 管理員能回答。

OpenCode 1 的權限提示沒有按鈕，請到 Agent 的 **View** 回答。

ClassicBot 房間的對話框只會出現在儀表板。

## 語音轉文字 (Voice transcription)

Telegram 語音訊息會透過 Groq Whisper API 轉成文字再送給 Claude。需要在 `.env` 設定 `GROQ_API_KEY`。

## 動態 instance 管理 (Dynamic instance management)

instance 由 General instance 透過 `create_instance` 建立。這是 coordinator 工具，所以一般 worker 不能建立 instance（見[工具權限組合](#工具權限組合-tool-profiles)）。告訴 General instance 你想做哪個專案，它就會建立 Telegram topic、綁定專案目錄，並自動啟動 Claude。建立時也可以加 `--branch`，產生一個 git worktree 來隔離功能分支。刪除 topic 會自動解除綁定並停止 instance；要連 topic 一起完全移除，請用 `delete_instance`。

## 花費防護 (Cost guard)

無人看管時，避免收到嚇人的帳單。在 `fleet.yaml` 設定每日花費上限：

```yaml
defaults:
  cost_guard:
    daily_limit_usd: 50
    warn_at_percentage: 80
    timezone: "Asia/Taipei"
```

instance 接近上限時，會在它的 Telegram topic 發出警告；達到上限時，instance 會被停止並發出通知。它不會自己恢復；要繼續就再啟動它。

## Fleet 狀態 (Fleet status)

在 General topic 用 `/status` 看即時概況。它是一張表格，每個 instance 一列：

```
| Instance | Backend | Profile | Model | Ctx | Effort | State |
```

State 欄把暫停、停止或當機和執行狀態合併顯示（見 [Instance 狀態圖示](#instance-狀態圖示-instance-status-indicators)）；Model 是目前實際使用的模型，和 `/ctx` 回報的相同。Profile 是 Agent 登入用的帳號：它的[憑證 profile](#憑證-profile-與第二份訂閱-credential-profiles-and-a-second-subscription)；用後端共用登入的顯示 `default`，後端沒有 profile 的顯示 `-`。ClassicBot 房間也會列出。在網頁聊天裡，每一欄的選單都能像試算表一樣排序（從 A 到 Z、從 Z 到 A）和依值篩選；選擇會保留在那個瀏覽器。`/status` 是給 fleet 管理員用的。（IPC 欄已在 2.1.9 移除。）

Agent 用 `list_instances` 和 `describe_instance` 也看得到，每一列都帶 `credential_profile`；`list_instances({ credential_profile: "work" })` 列出用同一個帳號的 Agent，`"default"` 則列出用共用登入的。

## 診斷與各 agent 的聊天指令 (Diagnostics and per-agent chat commands)

除了 `/status`，下面這些指令也能在聊天裡使用（Discord 上是斜線指令；Telegram 上，全 fleet 層級的指令在 General topic 回應）。每個指令誰能用，請見英文版 [commands](../commands.md)。

- **`/usage`**（所有人）— AgEnD 電腦上已登入之 CLI 的 AI 訂閱用量：Claude、Codex、Muse、Grok、Kiro 和 Antigravity。設定了[憑證 profile](#憑證-profile-與第二份訂閱-credential-profiles-and-a-second-subscription) 的後端，每份訂閱各佔一列。agent 可以用 `get_usage` 讀取同樣的資料。

  **完整或精簡（2.3）。** 用量面板的標題有 **完整／精簡** 切換。精簡檢視依供應商分組，每個帳號幾行：帳號名稱、方案和重置時間，再加上較短和較長的時間窗（有的話）各一條長條和百分比（不到兩天的，例如 5 小時；兩天以上的，例如一週或一個月）。Antigravity 帳號則是每個額度池一行。選擇會同步到你所有的裝置（`usage.compact`）。每個 Claude 登入（預設帳號和每個 credential profile）各有一列：額度用完時顯示 100% 和重置時間，被限流時顯示「Rate limited」。Antigravity 會顯示方案名稱、付費方案的 Gemini 額度，以及 Gemini 4 Argon 的一列。

  **讀取失敗時保留上次的數字（#2236，2.3）。** 讀取失敗時（token 過期、rate limit、網路問題等），該列仍會顯示，並保留上次成功讀取的數字（最多保留一週）。數字會變灰，並附上說明：**已過期 · 快取於 14:05**、**暫時無法更新** 或 **讀取失敗**；如果是 token 過期或其他錯誤，第二行會告訴你怎麼做（例如「執行 `agy` 一次」）。已過了重置時間的視窗，會顯示**已於 … 重置** 而不是舊的百分比。從未成功讀取過的 provider，仍然顯示錯誤；讀取成功後就會清除標示。重新啟動後，上次的數字從 `AGEND_HOME` 的 `usage-last-good.json` 讀取。`get_usage` 標為 stale 的列會帶有 `stale`、`cachedAt`、`staleCause`；已過重置時間的指標帶有 `resetPassed`。
- **`/doctor`**（fleet 管理員）— 健康診斷，分成六個區塊：Prerequisites、Service、Fleet、Channel gateways、MCP IPC 和 Resources，每項檢查的結果是 `ok`、`warn` 或 `error`。
- **`/sysinfo`**（所有人）— fleet 的運行時間和記憶體、instance 數量、系統記憶體，以及每個後端 CLI 的版本。
- **`/model`**（頻道管理員）— 從選單切換 instance 的模型（Telegram 上也可以用 `/model <name>`）。2.2.5 起，選單列的是 instance 所用帳號的模型清單（Claude Code 的[憑證 profile](#憑證-profile-與第二份訂閱-credential-profiles-and-a-second-subscription) 各有自己的一份），而 instance 正在用的模型一定在選項裡：CLI 清單裡沒有的會排在最前面，標示「目前使用中 — 不在這個 CLI 的清單裡」。詳見[後端可用性與模型清單](#後端可用性與模型清單-backend-availability-and-model-lists-225)。
- **`/backend`**（頻道管理員，和 `/model` 相同）— 把 instance 換到另一個 CLI backend：先選 backend，再選模型（`/model` 的清單，或預設），再選推理強度（`/effort` 的等級；backend 沒有推理強度就跳過），最後確認。instance 只在最後**重新啟動一次**，並開**全新的 session**：對話不會跨 backend 延續。如果新的 CLI 無法啟動，而你把 Agent 換回來，只要 AgEnD 能確定是哪一段對話，Agent 就會接續原本的對話。`/backend <backend> [模型] [推理強度]` 會直接跳到確認。2.2.5 起，每個 backend 都會列出，並附上 AgEnD 電腦對它的判斷（[後端可用性](#後端可用性與模型清單-backend-availability-and-model-lists-225)）：未安裝、未登入或版本太舊的會停用並寫出原因，直接打出來也會被拒絕並說明原因；尚未檢查的仍可選；目前使用中的 backend 永遠不會停用。Discord 的選單無法停用單一選項，所以原因寫在選項文字裡，選了就會告訴你為什麼。ClassicBot 房間也能用，限該房間的管理員。
- **`/effort`**（頻道管理員）— 設定推理強度（`low` / `medium` / `high` / `xhigh` / `max`，會限制在後端接受的範圍內）。Claude Code、Grok、Antigravity 和 Muse 可以在執行中直接更改；Kiro CLI 和 Codex 要重啟 instance 才會生效；OpenCode 沒有推理強度設定。agent 可以用 `get_effort` 讀取。

## 每日摘要 (Daily summary)

預設關閉，設定 `defaults.daily_summary.enabled: true` 才會發（#2804 起，General 平常只顯示小提示和更新通知）。開啟後，每天會在可設定的時間（預設 21:00）把報告發到 General topic：

```
📊 Daily Report — 2026-03-26

proj-a: $8.20, 2 restarts
proj-b: $2.10
proj-c: $0.00 ⚠️ 1 hang

Total: $10.30
```

## 卡住偵測 (Hang detection)

instance 正在工作、但畫面連續 10 分鐘（`hang_detector.timeout_minutes`）沒有變化時，daemon 會發出附 inline 按鈕的通知：

- **Force restart** — 停止並重啟 instance
- **Keep waiting** — 關閉這則警示

偵測依據的是 pane 的狀態：一個回合在整段逾時內畫面都沒有新輸出，才算卡住；只要有新輸出就重新計時。

## 感知頻率限制的排程 (Rate limit-aware scheduling)

目標 instance 的 5 小時用量超過 85% 時，排程觸發會延後，不照常執行，並在 instance 的 topic 通知。如果讀數所屬的額度視窗已經重置，就不再算數：claude-code 只在畫面更新時才改寫 statusline，所以閒置的 instance 可能在重置後很久還顯示 100%。

延後的那次會在額度重置後**補跑一次**：
- **什麼時候跑。** statusline 有重置時間時，在重置時間（加一分鐘）補跑；沒有的話，每 15 分鐘檢查一次，第一次低於門檻時就跑。
- **agent 看到什麼。** 補跑沿用原本那次的 run id，訊息開頭是 `[retry] originally due 21:00 (Asia/Taipei), deferred by the 5h rate limit at 100%`。silent 排程則原封不動貼上它的指令。
- **絕不跑兩次。** 補跑絕不會在下一次正常排程的時間點或之後執行，也不會超過 5 小時 15 分。下一次排程、catch-up 或手動觸發先到的話，補跑就取消。
- **跨重啟。** 等待中的補跑在 fleet 重啟後仍會保留。
- **`last_status`。** 會顯示 `deferred → delivered (retry)`，或 `deferred → skipped (superseded | deferred again | expired)`。
- **補跑不成時。** 被下一次取代、重置後又被延後，或一直等不到重置，排程所在的聊天會說明，並 @ 該 world 的管理員（頻道的 `access.allowed_users`）。

## 模型備援切換 (Model failover)

主要模型碰到頻率限制時，daemon 會在下一次 session 重啟時自動改用備用模型。在 `fleet.yaml` 設定備援順序：

```yaml
instances:
  my-project:
    model_failover: ["opus", "sonnet"]
```

發生切換時，daemon 會在 Telegram 通知你；頻率限制恢復後，會再切回主要模型。

## 平順重啟 (Graceful restart)

聊天裡的 `/restart`（不加 `full`）會在執行中的 fleet 進程內重啟各 instance：它會等所有 instance 都進入閒置（對話紀錄 10 秒沒有活動），再逐一重啟。另有 5 分鐘的逾時，避免被卡住的 instance 拖住。CLI 的整個 fleet 重啟是 `agend restart`，會透過服務管理器執行（#2356）；`agend fleet restart` 已淘汰，只會改執行 `agend restart`。

## Topic 圖示與閒置封存 (Topic icon + idle archive)

執行中的 instance 在 Telegram 上會有圖示標示；instance 停止或當機時，圖示會跟著改變。閒置的 instance 會自動封存，對封存的 topic 傳訊息就會自動重新開啟。

## Daemon 端重啟快照 (Daemon-side restart snapshot)

重新啟動當機的 CLI 之前，daemon 會儲存一份 `rotation-state.json`，內容包括最近的使用者訊息、工具活動、context 用量和狀態列資料。如果無法接續原本的對話，新的工作階段會在第一則訊息收到這份快照，不必靠 Claude 自己寫交接報告也能接續下去。

## 服務訊息過濾 (Service message filter)

Telegram 的系統事件（topic 改名、置頂、成員加入等）會在送到 Claude 之前被濾掉，節省 context 視窗的 token。

## 健康檢查端點 (Health endpoint)

供外部監控工具使用的 HTTP 端點，位於 fleet 的 web server 上：

```
GET /health  → { status, uptime, instances: { configured, running, crashed, paused, stopped },
                 adapters: { total, connected, states, details }, startupComplete,
                 memory, hostMemory, problems: [ ... ] }
GET /status  → { instances: [{ name, status, context_pct, cost }] }
```

`/health` 不需要 token。它的 `status` 有三種：

- `ok` — 所有檢查都通過：至少一個頻道 adapter 已連線、沒有 instance 當機、啟動已完成（在 Linux 上還要沒有主機記憶體壓力）；
- `degraded` — 連得到，但有地方需要看一下（adapter 正在重試、有 instance 當機、啟動尚未完成、記憶體有壓力）；`problems` 會說明是什麼；
- `down` — 有設定 adapter，卻一個都沒連上，所以收不到也回不了任何訊息。

只要不是 `ok`，就回應 **HTTP 503**，一般的 HTTP 監控就能察覺。（以前不論實際狀態如何，都回 200 `ok` 加上已設定的 instance 數量。）

`/status` 需要 web token（`X-Agend-Token` header 或儀表板的 session cookie）。`cost` 是 instance 狀態列裡的 `cost.total_cost_usd`（Claude Code 會寫這個值；其他後端回報 0）。

在 `fleet.yaml` 設定：

```yaml
health_port: 19280  # 頂層設定，預設 19280，綁定 127.0.0.1
```

## Webhook 通知 (Webhook notifications)

把 fleet 事件推送到外部端點（Slack、自訂儀表板等）：

```yaml
defaults:
  webhooks:
    - url: https://hooks.slack.com/...
      events: ["hang", "cost_warning", "cost_limit"]
    - url: https://custom.endpoint/ccd
      events: ["*"]
```

名稱必須完全相同。可用的事件有 `hang`、`mcp_died`、`pty_error`、`pty_recovered`、`context_lost`、`resume_held`、`cost_warning`、`cost_limit`、`model_failover`、`model_recovered`、`schedule_deferred`。`"*"` 會送出全部事件。

## Discord adapter

把你的 fleet 接上 Discord，取代 Telegram 或與它並用。

### 支援的功能

- **Topic 模式**：每個 instance 對應「AgEnD Agents」分類（可用 `options.category_name` 改名）底下的一個文字頻道，另有一個 General 頻道。
- **ClassicBot**：在任何文字頻道打 `/start`，它就變成 agent 頻道；`/stop` 則移除。`/start` 之後預設開啟 collab 模式，只有 @ 這個 bot 才會觸發 agent。
- **同一個伺服器放多個 bot**：每個 bot 是 `channels[]` 裡獨立的一項；bot 只回應提到自己的訊息，絕不替別的 bot 回答。
- **斜線指令**：共 31 個名稱（30 個命令加上 `/web` 別名），包括 `/chat`、`/steer`、`/btw`、`/cancel`、`/ctx`、`/compact`、`/model`、`/backend`、`/effort`、`/web`、`/usage`、`/login`；需要管理員權限的會標上 🔒（這個標記和實際執行權限檢查的是同一張表產生的）。
- **按鈕與選單**：CLI 自己的權限對話框（限 fleet 管理員；見[權限系統](#權限系統-permission-system)）、後端選單、取消，以及 hang / model / effort 選擇器。
- **Reaction**：對 bot 訊息按的 reaction（包括其他 bot 按的）會轉給 agent；投遞狀態戳記可依 instance 或頻道設定；persona emoji 可以用伺服器 emoji。
- **附件**：圖片、檔案和音訊都會下載；轉傳的訊息會保留圖片；回覆一張圖片時會把那張圖一起帶上。在房間裡貼的圖片連結，只會從公開位址下載，不會從你自己網路內的位址下載，而且有時間和大小上限。直接上傳到 Discord 的圖片不受影響。
- **長訊息**會以 2000 字元切分，不會切斷 code fence；斜線指令的長回覆改用 embed。
- **穩定性**：gateway watchdog 會把停滯的連線重新接上，共用的送訊佇列遇到頻率限制會自動退避。

### 設定步驟

Discord 支援已內建在核心套件中，不需要額外安裝。

1. **建立 Discord bot**，前往 [Discord Developer Portal](https://discord.com/developers/applications)：
   - 建立新的 Application → Bot
   - 在 **Privileged Gateway Intents** 啟用 **Message Content Intent**
   - 產生邀請網址，scope 選 `bot`，權限選 `Send Messages`、`Read Message History`、`Manage Channels`
   - 把 bot 邀請到你的伺服器

2. **執行 quickstart**（或 9 步驟的 `agend init`；兩者都會問你要用 Telegram 還是 Discord）：
   ```bash
   agend quickstart    # 出現提示時選擇 "Discord"
   ```

3. **或手動設定** `fleet.yaml`：
   ```yaml
   channel:
     type: discord
     mode: topic           # 選填，預設就是 topic
     bot_token_env: AGEND_DISCORD_TOKEN
     group_id: "123456789012345678"   # Discord snowflake ID 要加引號，避免精度遺失
     access:
       mode: locked
       allowed_users:
         - "your_discord_user_id"     # user ID 也要加引號
   ```

4. **設定 bot token**，寫進 `~/.agend/.env`：
   ```
   AGEND_DISCORD_TOKEN=your_bot_token_here
   ```

### 疑難排解

- **訊息內容是空的：** 到 Discord Developer Portal → Bot → Privileged Gateway Intents 啟用 **Message Content Intent**。
- **ID 精度遺失：** YAML 裡的 Discord ID（guild ID、user ID）一律加引號。它們是 64 位元的 snowflake，超出 JavaScript 整數的精度。
- **MCP 導致啟動很慢：** 如果後端 CLI 因為連接 MCP server 而啟動逾時，可以在 `fleet.yaml` 調高逾時：
  ```yaml
  defaults:
    startup_timeout_ms: 60000   # 預設：25000（25 秒）
  ```
- **`registerBotCommands` ETIMEDOUT：** 這不是致命錯誤，bot polling 照樣會啟動。網路不穩時會出現。
- **找不到 `working_directory`：** 從 v1.19 起目錄會自動建立。如果還是看到這個錯誤，請更新到最新版。

## 外部 adapter 外掛系統 (External adapter plugin system)

社群 adapter 可以用 npm 安裝，並自動載入：

```bash
npm install agend-plugin-slack
```

遇到非內建的 `channel.type` 時，daemon 不會掃描 adapter，而是依序嘗試 import `@songsid/agend-plugin-<type>`、`@suzuke/agend-plugin-<type>`、`agend-plugin-<type>`、`agend-adapter-<type>`，最後才是裸名稱 `<type>`（`src/channel/factory.ts`）。頻道相關的型別由套件進入點匯出，供 adapter 作者使用。

## Kiro CLI 後端 (Kiro CLI backend)

支援 AWS Kiro CLI 作為後端（`backend: kiro-cli`）。支援 session 恢復、MCP 設定，以及這些模型：`auto`、`claude-sonnet-4.5`、`claude-haiku-4.5`。在 `fleet.yaml` 的設定方式和其他後端相同。

### 啟動韌性（kiro）

Kiro 的 `--resume` 要先和它的後端來回一趟才會畫出任何東西，所以 `runtime.*.kiro.dev` 變慢或連不上時，以前看起來就像 CLI 死掉了。從 v2.1.4 起，daemon 會：

- 給 kiro 的 **resume** 啟動 60 秒的預算（全新啟動維持預設的 25 秒；較大的 `startup_timeout_ms` 不會被調低）；
- 清除 session 前先**再 resume 一次**，後端慢不再賠上整段對話（最多 2 次 resume 加 1 次全新啟動）；
- 把 kiro 的 `dispatch failure (timeout) … kiro.dev` 輸出認定為**全 fleet 的後端故障**：每次故障只在 General topic 發一則通知，而不是每個 instance 各一則；故障期間 resume 失敗會保留 session、讓這次啟動失敗，而不是改成全新啟動；
- **自動重試啟動失敗的 instance**：在 1、5、15 分鐘後重試（後端仍故障時之後每 15 分鐘一次，最多 6 次），會經過 spawn gate，而且 tmux storm 期間絕不重試。只會發一則彙整的「N instances failed to start」通知，真的放棄時再發一則「gave up」通知。執行 `agend start` / `/restart` 會取代待執行的重試。

resume 預算、resume 重試和故障短路只針對 kiro（屬於後端能力）。延遲的自動啟動重試則適用於**所有**後端和所有無人值守的啟動路徑（fleet 啟動含 General、完整重啟、設定 reconcile）：啟動失敗後就永遠停在 `stopped`，本來就不是 kiro 才有的問題。明確執行的 `agend start` / API 啟動仍會同步回報錯誤。被自動暫停的 kiro instance 喚醒時，也使用同樣的 60 秒 resume 預算。

### kiro 窗格裡有其他程式（#2682）

kiro 把終端機交給其他程式時，AgEnD 會暫停投遞，不會往裡面打任何字。涵蓋以下情況：
- `/editor`（legacy 另有 `/reply`）；
- 用 `$PAGER` 開的 `/transcript`；
- `!` 指令；
- 取得焦點的 `/kvim` 面板。

實例會顯示「Kiro's terminal is in use by another program (an editor, a pager or a ! command) — finish or close it in the instance pane」。kiro 自己的輸入列回來後，暫停的訊息才會送進去。

**怎麼辨認。** 先看 kiro 自己畫的列：
- 取得焦點的 `Neovim` 面板標題；
- 正在執行的 `!` 指令；
- kiro 的暫存檔 `kiro-editor-…/prompt.md`、`kiro-raw-…/conversation.md`，legacy 則是 `q_prompt_<uuid>.md`。

接著才看該程式自己的最下面幾列：vi 的游標位置列與模式、less 的 `:` 和 `(END)`、`--More--`，以及 nano。`/fullscreen` 仍保留 kiro 的輸入框，不會暫停。

**預設暫停（fail closed）。** 閒置時要投遞，畫面上必須看得到 kiro 的輸入列：TUI 的空白輸入框（或草稿），或 legacy 的 `4% !>` / `4% >` 提示列。其他畫面一律當作忙碌，訊息會等到輸入列回來才送。

### 在聊天裡回答問題與 MCP 輸入（kiro V3，#2675）

agent 提問，或 MCP server 要求輸入時，kiro V3 會用一張卡片取代輸入框。AgEnD 會把卡片貼到該 instance 的頻道與網頁聊天，你可以直接在那裡回答：
- **問題**：每個選項各有一個按鈕，另有子選項與 **略過**。想用自己的話回答，就回覆那則貼文，或使用網頁聊天的回答框。在 Discord 與 Telegram，超過 20 個選項時會分頁顯示。kiro 的問題超過大約 55 個選項時，要在終端機裡回答。
- **MCP 輸入要求**：可在聊天裡拒絕或取消。欄位與登入連結仍留在終端機。

AgEnD 每輸入一步都先確認：卡片若已改變或按鍵沒有生效，就停下並告知。卡片開著時訊息會等待，關閉後才遞送。這類卡片只有 kiro V3 會出現；legacy 與 tui（V2）不會。

其他 CLI 的問題也會用同樣的方式送到聊天。在 Discord 與 Telegram，可能花用量點數、或會在另一個帳號繼續對話的選項要點兩次：第一次說明會發生什麼，第二次才確認。

### 啟動後的對話確認與標題（`/session-id`、`/title`，#2681）

kiro TUI 或 V3 啟動後，AgEnD 會輸入兩個指令：
- **`/session-id`** 確認 kiro 恢復的是這次啟動要求的對話。只有 kiro 對這次指令的回應才算數：畫面上原本就有的 `Session ID:`，或對話中引用的，都不算。一致會記成已證明；不一致會顯示出來，AgEnD 不會從檔案猜測另一個對話。
- **`/title`** 把 instance 名稱設為 kiro 的標題；kiro 開啟終端機標題（`/settings display`）時才會套用。

每個指令只會輸入到空的輸入框，不會打進草稿。輸入框確實只顯示這個指令時才按 Enter；指令若留在輸入框裡，就不再輸入其他東西。legacy UI 不變，仍使用 tmux 視窗名稱。

### 工作區信任（kiro-cli V3）

kiro-cli 的 V3 引擎在 TUI 啟動前會問 **Trust this workspace?**：在尚未信任的資料夾裡，以及每次在你的家目錄啟動時都會問。instance 以 `--trust-all-tools` 執行時，AgEnD 會用 Enter 回答預設的 **Trust, continue**。如果游標已被移到 **Don't trust, exit**，AgEnD 不會按任何鍵。沒有 `--trust-all-tools` 時，這個提示會留在 instance 的終端機畫面，等你在那裡回答。

### 固定 UI 與引擎（`kiro_ui`、`kiro_engine_status`）

`kiro_ui` 決定 kiro instance 的啟動方式：`legacy` 以 kiro 的 legacy UI 搭配 v1 agent 引擎執行（`--legacy-ui --agent-engine=v1`），`tui` 則以它的終端機 UI 搭配 v2 引擎執行（`--tui --agent-engine=v2`）。新的 kiro instance 會由建立它的流程寫入 `tui`（#2598）。沒有設定 `kiro_ui` 的既有項目維持 `legacy`，直到用 `migrate_kiro_instance` 搬移；AgEnD 不會自行猜測。每次啟動都會明確帶上這兩個旗標，所以 kiro-cli 的預設值或儲存的設定都無法把 instance 換到另一個引擎上，否則它的對話不會跟過去。如果安裝的 kiro-cli 已經跑不了 instance 固定使用的組合，AgEnD 會拒絕啟動並說明原因，而不是讓 kiro 自己挑（#1109）。`kiro_ui: v3` 在 kiro 的 v3 介面能無人值守執行之前，都會被驗證擋下（#849）。

`kiro_engine_status`（除了 `minimal` 以外每種權限組合都有的唯讀工具）會針對每個 kiro instance 和 ClassicBot 房間，顯示它的 `kiro_ui`、下次啟動會用的引擎旗標（或 kiro-cli 會拒絕的原因）、歷次啟動紀錄（每次變動時的 kiro-cli 和 AgEnD 版本）、它的 V3 session，以及它的憑證 profile。它讀的是 AgEnD 在上次啟動時記錄的內容，自己從不執行 kiro-cli。它也會顯示 `engine_floor`（見下）。

**從經典引擎搬到 TUI（`migrate_kiro_instance`，#2598）。** kiro-cli 3.0 拿掉了經典引擎。手動設 `kiro_ui: tui` 會讓 instance 在空的 TUI 對話上啟動。`migrate_kiro_instance`（general、coordinator 與 full 權限組合才有）一次搬一個 fleet instance，並帶著它的對話：
- 它會在 General 貼出「搬過去／取消」提示，fleet admin 在那裡確認之前什麼都不會變。
- 確認後，AgEnD 會設定 `kiro_ui: tui`，把 instance 的經典對話預備為它的 TUI 對話，並重啟執行中的 instance。第一次 TUI 啟動會接續那個對話一次（kiro 因此把整段歷史複製到它的 session 檔），並登記為 instance 自己的對話。
- 結果會貼在 General 和該 instance 的 topic。
- 搬移時會檢查 instance 是否閒置、kiro 版本與模型，只帶入一次對話，再以一般重啟驗證接回同一段對話與模型。期間訊息會等待；失敗就停止、讓 instance 進入錯誤暫停並說明。
- classic kiro 做過 `/compact` 後，會用新的對話 id 繼續。搬移會沿著 classic 重啟時走的同一條、經過證明的壓縮鏈（見下方），帶走最新的對話。若壓縮鏈無法證明（讀不到儲存區、有兩個延續的對話，或延續的對話屬於其他 instance），搬移會被拒絕，什麼都不改。
- 已帶入的對話重新啟動前，凍結的經典副本會先封存，之後才從 kiro 的經典儲存區移除；可用 `agend kiro restore-classic` 還原（[CLI](cli.zh-TW.md#還原凍結的-kiro-classic-備份)）。
- 沒有經典對話紀錄的 instance 會被拒絕，除非加上 `start_fresh: true`。
- 目前還不搬 ClassicBot 房間。

搬移是單向的。instance 在 TUI 上執行過之後，AgEnD 就不會再用經典引擎啟動它（`engine_floor: "tui"`），因為那會接回凍結的經典副本，失去之後做的一切。TUI 啟動也不再使用 kiro 的單純 `--resume`：它會從任一引擎挑出資料夾裡最新的對話。沒有自己的對話紀錄時（較舊的 kiro-cli），TUI 啟動會開新對話並說明。

如果 TUI instance 同時有原本帶入的對話和一個較新、有工作的對話，自動恢復會停住而不替你選；[處理中斷的 Kiro 對話帶入](../kiro-reconciliation.zh-TW.md) 說明 `reconcile_kiro_instance`。

**kiro 在 AgEnD 底下不會自行更新（#2598）。** AgEnD 啟動的每個 kiro 程序（instance，以及版本、help 與模型清單的檢查）都帶有 `KIRO_NO_AUTO_UPDATE=1`，所以不會自行更新到 kiro-cli 3.0、讓經典 instance 當場壞掉。若要讓 kiro-cli 本身也停止更新，請在 `~/.kiro/settings/cli.json` 把 `app.disableAutoupdates` 設為 `true`。

**經典引擎的重啟會接上 `/compact` 之後的對話（#2714、#2738）。** classic kiro 壓縮對話後會用新的 id 繼續。AgEnD 會跟著壓縮，改用 kiro 實際繼續寫入的那個對話，但前提是能證明它屬於這個 instance：同一個目錄與儲存區、建立時間晚於舊對話的最後寫入、帶有 kiro 的壓縮摘要、transcript 延續舊對話，而且沒有被其他 instance 認領。若有兩個對話都延續舊對話，或讀不到儲存區，AgEnD 會保留原本記錄的 id，並在紀錄分頁說明原因。這項檢查在背景 worker 上把每份 transcript 只讀一次，每個工作目錄限時 30 秒、最多 2 GiB；超過任一限制時，instance 會照紀錄接續原本的對話，紀錄分頁也會說明。TUI 的 V2 引擎壓縮後 id 不變。記錄中對話的認領不見、不完整、被其他 instance 持有或已被放棄時，啟動警告會指出被擱置的是哪個對話，以及原因。

**接續的對話用的模型已被停用（#2648）。** 對沒有自己模型的 instance（instance 沒設、fleet 預設也沒設），AgEnD 會檢查它要接續的對話所存的模型。若 kiro 已不再提供，instance 會改用 kiro 的預設模型接續同一個對話，並在它的 topic 說一次。若事先無法判斷，第一次出現「Model unavailable」時會用預設模型重新啟動 instance 一次。設定成使用該無法使用模型的 instance 不會被換掉：只會提醒一次改選其他模型。

## agend quickstart

建議的入門精靈會偵測已安裝的 backend，並產生精簡的 `fleet.yaml`。Telegram 從 `/start` 訊息找出群組與使用者；Discord 從伺服器訊息或私訊偵測帳號，請你明確確認，失敗時改為必填且驗證 snowflake 的手動輸入。網頁精靈也必須填有效的管理員 ID。

## 設定頁與設定精靈：工作目錄可留空、繁體中文（#2726）

在 `agend setup` 頁面（Windows 安裝程式開啟的那一頁）與儀表板的 **設定 → 設定精靈** 裡，新 agent 的工作目錄可以留空，「只用網頁」和接 bot 的設定都一樣。這時 agent 會有自己的資料夾 `~/.agend/workspaces/<名稱>`。頁面會在欄位下方顯示這個路徑，主機確認後建立資料夾，fleet.yaml 也會寫入完整路徑。若自己填寫，必須是絕對路徑；既有的 agent 保留它自己的目錄。

**聊天連線上的第一個 agent 就是 General（M-2069）。** fleet 還沒有聊天連線、也沒有 General 時，用 Telegram 或 Discord 設定、且沒有填工作目錄的新 agent 會寫入 `general_topic: true`，預設名稱是 `general`（名稱可自訂）。它使用自己的資料夾，在聊天本身的 General 回覆：Telegram 群組內建的 General 主題，或 Discord 連線的 general 頻道。不會另開論壇主題，fleet 啟動時也不會再加第二個 General。填了工作目錄的 agent 是該專案裡的一般 agent（名稱為 `agent-1`），fleet 也和以前一樣在 General 自己的資料夾裡加入 General，所以 General 的說明檔不會出現在專案裡。只用網頁的設定仍以 `agent-1` 開始，因為它沒有聊天的 General。擁有者可以在設定裡把一個 agent 勾選為 **General**（#3008）：它會拿到 General 的說明檔與保護，設定不允許第二個；之後加上聊天連線時，它會綁到那個聊天本身的 General。fleet 已有連線或 General 之後，新的 agent 不能命名為 `general`。fleet 啟動時，若聊天 fleet 沒有 General，而名為 `general`、沒有 `general_topic` 的 agent 位於 AgEnD 自己的資料夾，它會成為 General，並移到聊天的 General 主題（Discord 需要連線設有 general 頻道）。位於你自己專案裡的則維持原樣，fleet 會以另一個可用的名稱（`general-2`）加入 General，讓 fleet 一定有負責分派的 agent。

設定頁和輸入代碼的頁面有英文和繁體中文：預設跟隨瀏覽器的語言，頁面上方的按鈕可以切換，選擇也會沿用到同一個網址的儀表板。使用繁體中文時，主機的錯誤與拒絕訊息（名稱已被使用、連線已存在、token 環境變數是保留名稱）、方案的警告、Discord 頻道清單的錯誤以及後端登入卡片也都有翻譯。

## Windows 安裝：選擇 WSL 磁碟（#2712）

有兩個以上可用空間至少 5 GB 的本機磁碟時，Windows 安裝程式會詢問 AgEnD 的 Linux（WSL）要裝在哪個磁碟。直接按 Enter 採用建議的磁碟；只有一個符合條件的磁碟時自動選擇。`AGEND_WSL_DRIVE` 可以不經詢問直接指定磁碟。選定的位置會保留到重試與重新開機後；記錄中的 Linux 已被移除時，會清掉舊的安裝目標。

## Web Dashboard

開啟輸入框下方的「專注」，就能隱藏工具步驟和 Agent 之間的往來。這個瀏覽器的所有對話和分頁都會沿用這項選擇。按「顯示全部」就能再看到隱藏的內容。

已驗證的管理員可在本機非 Windows Agent 的對話中選「📎 → 傳送機密」。無法附加檔案時，請按鑰匙按鈕。填好名稱，再將內容貼入遮罩欄位。Agent 在對話中收到名稱和路徑。AgEnD 電腦的使用者和共用該資料夾的其他 Agent 都能讀取檔案。

「high（預設）」表示這個 Agent 沒有指定推理強度，CLI 回報目前使用 high。你指定的強度會優先顯示。支援推理強度的 Agent 在你未指定、CLI 也未回報時會顯示「auto」。

在 AgEnD 電腦上，開啟儀表板的「設定 → AgEnD 連接器」。新增或匯入 MCP 伺服器，測試連線、檢查工具並選擇能使用它的 Agent。重新啟動這些 Agent 後生效。工具清單有變動時，請再檢查一次。

在本機儀表板的「設定 → 存取與安全 → 個人助理」建立權杖，顯示時就複製下來。助理可以透過本機網址或固定網址連線，雲端版 Muse 需要固定網址。中斷連接時，請在這裡撤銷權杖。

Fleet 會在 `127.0.0.1`（`health_port`，預設 19280）提供網頁儀表板。其中的 `/ui` 就是**網頁聊天**：選一個 instance，就能在瀏覽器裡跟它對話。這和那個 instance 在 Telegram 或 Discord 上的是同一段對話：從網頁送出的訊息會以 `🌐 web · <你的名字>: …` 出現在 topic，Agent 的回覆兩邊都看得到。用 `/web` 的驗證碼登入時，對 Agent 來說你就是你的 Discord 或 Telegram 帳號（用它的使用者 id，`@web`：一般的請求 agent 會當作是你本人提出的；發布、破壞性操作、花費或密鑰則要你帳號點頭，授權那個瀏覽器即可——之後就是 `@web:v`；見 [web-dashboard.zh-TW.md](../web-dashboard.zh-TW.md#agent-看到的是誰1827)）。可以傳檔案和圖片（📎、貼上或拖進來）、按 Stop，也看得到每則訊息送到哪一步；沒有設定任何聊天平台的 fleet，也能只靠儀表板操作。`/view` 是以檢視為主的總覽，`/settings` 是 fleet 設定。

用一次性登入碼登入：傳 `/web`（fleet 管理員），或在主機上執行 `agend web`。開啟[訪客登入](#訪客網頁登入-guest-web-sign-in-225)後（2.2.5，預設關閉），其他人傳 `/web` 會以訪客身分登入，只看得到他們在聊天中本來就能用的 agent。要從手機或其他電腦使用，請看[從別的裝置連線](../web-dashboard.zh-TW.md#從別的裝置連線)。完整說明在 [web-dashboard.zh-TW.md](../web-dashboard.zh-TW.md)。

**ClassicBot 房間也會同步網頁聊天（2.2.5，#2054）。** 從網頁傳給 ClassicBot agent 的訊息會貼到它的房間（`🌐 web · <名字>: …`），群組頻道也一樣；除非房間在 `classicBot.yaml` 設了 `web_echo`（或在房間的設定裡切換**網頁同步**），否則依照 `web.echo_to_channel`。升級後，只要 fleet 的 `web.echo_to_channel` 沒有關閉，從沒設定過的房間就會開始同步；要讓那個房間保持安靜，就設 `web_echo: false`。

### 公開連結的 Cloudflare named tunnel（#2307）

**設定 → 存取與安全**可以設定或清除不可讀回的 Cloudflare named tunnel 連接器 token，並指定精確網域與本機連接埠。儀表板的公開連結再開時會維持同一個主機名稱，所以手機「加入主畫面」的捷徑網址不會變。未指定主機名稱時仍用隨機的 quick tunnel。Token 只能設定或清除（讀不回來）；憑證不放進命令列、API 回應或 log。設定 token 時會檢查解碼後的 Cloudflare 憑證結構，移除前後空白與引號，並以不洩漏憑證的提示說明格式錯誤（#2344）。原本的開啟、到期、關閉、登入與撤銷 session 規則不變；這不是永遠開著的公開服務。登入終端機與預覽 tunnel 維持各自的行為。設定教學：[named-tunnel.zh-TW.md](../named-tunnel.zh-TW.md)。

## 遠端登入 CLI（`/login`）

`/login [backend]`（fleet 管理員；Telegram 的 General topic 或 Discord）不必 SSH 就能讓後端 CLI 登入；如果 CLI 還沒安裝，會先幫你裝好。不帶參數時，會顯示所有已安裝或可安裝之後端的選單。每次登入都在專屬的暫時 tmux 視窗裡進行（不會動到 instance 的 pane），10 分鐘後逾時，也可以用 `/login cancel` 中止。

- **裝置碼** — `codex` 和 `grok`：網址和代碼會貼在聊天室。
- **瀏覽器終端機** — `claude-code` 和 `kiro-cli`：AgEnD 會開一個一次性的網頁終端機，執行登入指令，你在那裡完成登入（必要時把代碼貼回去）。這個連結預設只在 AgEnD 電腦上有效（可透過 SSH 轉發、tailscale 或你自己的 proxy 連過去）。
- **只安裝** — `opencode`、`opencode2` 和 `muse` 在這裡沒有登入流程（`opencode2` 會另外安裝到 `~/.opencode/agend-v2`，不更動 `PATH` 或 OpenCode 1.x）。`antigravity` 不支援遠端登入，因為 `agy` 沒有獨立的登入指令。

**先安裝（#2980）。** 安裝程式在沒有終端機可提問的環境下執行（stdin 來自 `/dev/null`，有 `setsid` 時也會用），以較低的 CPU 與磁碟優先權執行，並以你帳號的登入 shell 作為 `$SHELL`，讓 PATH 設定寫進你終端機會讀的 rc 檔。它要問的問題（sudo 密碼、「要取代嗎？」）會立刻失敗，並回報最後幾行。發起安裝的聊天會收到一則訊息，每隔幾秒更新為安裝程式的最後 15 行（去除 ANSI、遮蔽機密），結束時顯示最終狀態：完成、失敗或 10 分鐘後停止。取消、逾時和 fleet 停止都會結束整個安裝。安裝成功後立刻就在 fleet 的 PATH 上，不必重啟。

**公開連結。** 如果手機連不到 AgEnD 電腦，`claude-code` 或 `kiro-cli` 的登入可以透過 Cloudflare Quick Tunnel 提供一個暫時的公開 https 連結：確認訊息上有 **I understand (temporary public link)**、**I understand (local network)** 和 **Cancel** 三個按鈕，按下第一個就代表同意，每次登入問一次。`PATH` 上有 `cloudflared` 就用它；沒有的話，AgEnD 會把 Cloudflare 的版本下載到 `~/.agend/bin/`，只下載一次，版本固定，並以隨附的 SHA256 驗證。連結和存取權杖會分成兩則私訊傳給你，絕不貼在頻道裡；登入不論以何種方式結束，tunnel 都會關閉。TLS 在 Cloudflare 端解開，所以 Cloudflare 看得到那個終端機。設定 `web_terminal.tunnel.allow_public: false` 可以在 AgEnD 電腦上關閉這個選項。詳見 [configuration](configuration.zh-TW.md#人不在機器旁完成-login公開連結)。

**從網頁 dashboard 登入（2.3，#2233）。** 登入 dashboard 的 fleet 管理員（直接連線或透過公開連結都可以，M-3278，訪客不行）不需要任何聊天連線也能做同樣的事：**設定 → AI 帳號與金鑰** 列出每個 backend 的登入，以及代理使用的每個憑證設定檔，附 **登入** 按鈕；網頁的 `/backend` 選單在未登入的 backend 旁提供 **登入 <backend>**；**需要你** 在因登入而暫停的代理上提供 **登入**。對話框跑的是同一個流程：裝置碼直接顯示在對話框；瀏覽器終端機登入會顯示 **開啟登入終端機** 和一次性存取碼，只給這個瀏覽器工作階段（不經過私訊，所以只用網頁的 fleet 不需要 bot）。檢查、次數限制和 10 分鐘的時限都相同，公開連結仍是每次登入自行選擇；進行中時每個管理員頁面都會顯示，附 **開啟**（啟動它的瀏覽器看得到連結和代碼，其他人只看得到是誰、在哪裡，並可取消）。啟動它的瀏覽器工作階段結束時，登入會被取消。這裡不會安裝尚未安裝的 CLI：對話框會給出安裝指令。預設的 Kiro、Claude Code 與 Codex 帳號則改用具名的瀏覽器登入控制項（#2599；[詳細說明](configuration.zh-TW.md#首次設定時從瀏覽器登入後端)），**設定 → AI 帳號與金鑰** 裡的 Claude Code 具名帳號也是（#3212）。首次設定時略過的後端，即使還沒有 agent 使用，也會列在 **Needs you**。

**只用網頁的 fleet 也能完整運作（#2910）。**沒有 Discord 或 Telegram 連線的 fleet（例如用 `agend quickstart` → 只用網頁，或設定頁的「只用網頁」建立的）也擁有 AgEnD 其他的功能：排程、任務板和 fleet 決策都會運作；agent 之間可以用 `send_to_instance`、`delegate_task`、`report_result`、`broadcast` 互傳訊息，接收的 agent 會看到 `[from:<名稱>]`，和聊天 fleet 一樣。在儀表板按 **新增 agent** 會建立一個沒有聊天 topic 的 agent：名稱就是你輸入的（已被使用時依序加上 `-2`、`-3`…），透過儀表板的聊天和它對話。只有聊天平台才有的 `edit_message` 和 `download_attachment` 會回覆「純網頁的 fleet 無法使用」，而不是叫 agent 重試；`reply` 則回到網頁聊天。

**只用網頁的 fleet：AgEnD 電腦的管理員（#2910）。**只用網頁的 fleet 沒有 Discord 或 Telegram 帳號可以證明你是誰，所以坐在 AgEnD 電腦前的人就是管理員。用 `agend web --code` 登入、並在 AgEnD 電腦上（`localhost`）使用的瀏覽器，會立即以「**AgEnD 電腦的管理員**」身分通過驗證，效期就是這個 session 的效期（最多 `web.verified_authority.max_session_hours`）。它對 agent 說的話是 `@web:v`，回執的 `authority.actor` 是 platform `host`、user `operator`。它自己按 **套用** 就能確認自己的設定變更（例如 **新增 agent**），不用再執行 `agend settings confirm`。從別台機器或透過公開連結都不會通過驗證；透過聊天（`/dashboard`）送出的登入碼不算那台電腦的；撤銷授權後，要再用 `agend web --code` 登入一次。有聊天連線的 fleet 規則不變：在那裡，`agend web --code` 的 session 不是帳號。

**只用網頁的 fleet：通知（#2910）。**儀表板的**通知**（`/ui/notices`，在側欄）會保留原本 General 會說的事：fleet 錯誤、agent 當掉、額度或登入的通知、網頁登入、無法執行的排程、每日摘要、**等你確認的主任務**（任務通知：附上要打開的卡片），以及新版本（每個版本一次，附上要在 AgEnD 電腦上執行的 `agend update`）。最新的 500 則會保留，重新啟動後也還在。新的通知會即時出現，側欄會顯示未讀數量，打開頁面就會標成已讀。有按鈕的提示（agent 停止、等你輸入或卡住）則在 **等你處理**。有聊天連線的 fleet 沒有通知頁：General 照舊會說這些事（任務的消息也一樣：等你確認的主任務；自己完成的主任務在任務頁顯示為已完成，不會標成未讀）。「等你處理」已經列出的（`needs_you.task_board`，任何 fleet 都一樣），等你確認的主任務不會重複說。General 裡的卡片標題不會提及任何人：標題裡的 `@everyone`、`@here` 或身分組都只當文字。忙碌的 fleet 嫌吵時，`defaults.task_board.person_news: false`（設定 › 進階 ›「主任務等我確認時通知我」；預設開啟，不必重啟）會讓兩種 fleet 都不再發送這些任務消息；卡片本身和任務頁的未讀標記不受影響。

**agent 的對話框，在網頁上回答（#2910）。**只用網頁的 fleet 上，AgEnD 留給人回答的 Claude Code 或 Codex 對話框會送到儀表板：agent 的聊天和 **等你處理** 會顯示對話框本身的文字，以及它自己的選項按鈕；你的選擇會在確認過游標位置後輸入到 agent 的終端機。涵蓋的對話框包括：Bash、Edit、Write 或 MCP 工具的權限（設定 `skipPermissions: false` 時）、AgEnD 認不得的信任或 Bypass Permissions 畫面、「Background work is running」、不是 AgEnD 要求的「Switch model?」、Codex 等人處理的選單，以及任何 AgEnD 暫停等人的編號選單。不提供 Esc，因為在某些對話框上它會讓 CLI 直接結束。如果你點下去之前對話框已經變了，就不會輸入任何按鍵，卡片也會說明。終端機裡的密碼或 sudo 提示會變成一則通知，請你到 agent 的 View 回答。登入畫面不做成卡片：請從儀表板登入。有聊天連線的 fleet 照舊使用暫停通知和 General 的控制按鈕。

登入成功後，這個後端執行中的 instance 會重啟，以套用新的憑證。打字 `/install-cli` 只會印一行指向 `/login`，不會執行登入；它不會出現在任何指令選單裡。

## 憑證 profile 與第二份訂閱 (Credential profiles and a second subscription)

CLI 只會把登入資訊存在一個地方，所以預設情況下，同一個後端的所有 instance 共用一個帳號。`credential_profile` 可以替 instance 指定一份有名字、獨立的登入，支援 **`kiro-cli`**、**`codex`**、**`claude-code`** 和 **`antigravity`**：

```yaml
instances:
  work-agent:
    backend: kiro-cli
    backend_options:
      kiro-cli:
        credential_profile: work
```

profile 存放在 fleet 底下的 `~/.agend/credential-profiles/<backend>/<profile>`，所以好幾個 agent 可以指向同一份訂閱。沒有指定 profile 的 instance 不受影響。只有登入資訊會分開：kiro 龐大的執行期快取會連回共用的那一份，Codex 則只有 `auth.json` 不同。切換 profile 就是改設定再重啟（`update_instance_config` 會兩件事一起做）；切換到從未登入過的 profile 會被拒絕，並附上登入它的指令。fleet 管理員可以在聊天用 `/login <backend> <profile>`，或從網頁設定的 **AI 帳號** 選 **連接帳號**，連接 Claude Code、Codex（授權碼，`CODEX_HOME` 指向該 profile）或 Kiro（`XDG_DATA_HOME` 指向該 profile）帳號（#3212）。在 kiro 上切換會開始新的對話，因為 kiro 把對話和登入資訊存在同一個地方（AgEnD 會把最近的 context 交接過去）。在 Codex 上，對話會保留。在 Claude Code 上，AgEnD 會把對話複製到新 profile 並在那裡接續（#1753），舊 profile 保留自己的那一份。

**ClassicBot 房間（#1220）。** `classicBot.yaml` 裡的頻道也接受同樣的 `backend_options.<backend>.credential_profile`，而且優先於從 fleet defaults 繼承來的 profile（值為空或 `null` 代表用共用的登入）。頻道的 agent 會以這個 profile 啟動，`/usage` 會把它算在那份訂閱的那一列（例如 `Codex (personal)`），`kiro_engine_status` 也會回報它。profile 名稱無法使用時，這個頻道的 agent 會直接不啟動，而不是改用別的登入執行。更改 profile 會重啟該頻道的 agent。也可以在網頁上選：房間的設定 →「Runtime 與模型」→「帳號」（#3690）。在那裡儲存只會改 `classicBot.yaml` 裡這個房間的那幾行，你的註解都會保留。General 等 Agent 也可以用 `update_instance_config` 做同樣的事（#3715）：對房間只接受 `backend_options.<backend>.credential_profile`，用同樣的方式寫入、重啟房間，並回報房間實際重啟後用的帳號（`launched_profile`）。

`/usage`、`get_usage` 和儀表板都是每份訂閱各一列，絕不加總。完整說明見英文版 [configuration](configuration.md#credential-profiles-multiple-subscriptions-of-one-backend)。

## 推理強度 (Reasoning effort)

很多 CLI 可以讓模型想得更深或更快，也就是推理強度（`low`、`medium`、`high`，部分模型還有 `xhigh` 或 `max`）。

- **等級跟著模型。** 每個模型只列它接受的等級，從 CLI 自己的模型清單讀取：Claude 讀帳號的模型清單，Grok 讀它的模型快取。沒有強度設定的模型就不帶強度。讀不到清單時（例如 `opus` 這類別名，或還沒有快取），提供一般的等級。
- **聊天標題上。** CLI 有強度設定的 Agent 一律顯示強度標籤，沒設定時顯示 **auto**（CLI 自己的預設）。點它或傳 `/effort` 就能改。執行中的 Agent 會立刻用新的等級；少數 CLI（例如 Codex）會重啟 Agent 才生效。
- **手機上。** `/model` 在每個模型旁列出強度和 **›**。點 **›** 打開該模型的等級；選了之後，如果那不是目前用的模型，會先換模型。
- **設定頁。** Agent 的「設定 → Runtime 與模型」在模型下方有「推理強度」，選項是上方所選模型的等級。「模型預設」代表沒有設定，也不會寫入任何值。模型欄有尚未儲存的變更時，強度欄要等儲存後才能選。Windows Agent 和沒有強度設定的模型不顯示這個欄位。
- 設定過等級後，強度標籤和設定頁都不提供選回 **auto**／「模型預設」。

## 後端可用性與模型清單 (Backend availability and model lists, 2.2.5)

AgEnD 會保存一份「AgEnD 電腦能跑什麼」的快照（#2072），每個 backend 的狀態是**可用**、**未安裝**、**未登入**、**版本太舊**（只有 kiro-cli 有最低版本 2.21.0），或**未知**（還沒檢查，或無法判斷）。讀取時不會啟動任何可能自我更新或連網的 CLI：版本從磁碟讀取（muse 的 `.muse-version`、npm 安裝的套件自己的 `package.json`、claude 的 `…/versions/<v>`、codex 的 `…/releases/<v>-<target>/`），讀不到時只在 Linux 上以無網路的方式（`unshare -rn`）執行 `<cli> --version`，期限 5 秒；讀不到版本就是未知，絕不會判為「太舊」。登入狀態從憑證檔與 API key 環境變數判斷，絕不向帳號查詢；macOS 上的 Claude 把登入存在鑰匙圈裡，因此在那裡是未知。有憑證 profile 的 instance，看的是那個 profile 的登入。快照在啟動時、每 10 分鐘、以及每次 `/login` 之後更新，請求只讀取它。探測失敗會保留上一次的明確結果，而且只有明確的結果才會停用：未知的仍可選，套用時會再檢查一次。

會用到它的地方：
- 聊天裡的 **`/backend`**（見[上方](#診斷與各-agent-的聊天指令-diagnostics-and-per-agent-chat-commands)）：不能用的 backend 會停用並寫出原因，直接打出來也會被拒絕。
- **網頁的新增 agent 對話框，以及設定頁的每個 backend 欄位**（agent、fleet 預設、ClassicBot 預設與聊天室）：「未安裝」、「未登入（請到「AI 帳號與金鑰」連接）」與「需要 X 以上版本」會停用並寫出原因；「尚未檢查」仍可選；目前的值永遠可選，已經移除的 backend 會排在最前面並標示已移除。
- ClassicBot 的 `/start` backend 清單與設定精靈也讀同一份快照。`create_instance` 工具本身不檢查它。

模型清單：
- **`/model`** 與網頁聊天的模型選項，列的是 instance 所用帳號能跑的模型。Claude Code 的憑證 profile 各有自己的清單，用那個 profile 的登入讀取；Codex 與 Kiro 的 profile 則每個 backend 共用一份。instance 正在用的模型一定在選項裡；CLI 清單裡沒有的會排在最前面，標示「目前使用中 — 不在這個 CLI 的清單裡」。
- **設定頁的每個模型欄位**（agent 的模型與備援模型、fleet 預設、ClassicBot 房間、新增 agent 對話框）都是下拉選單，列出那個 backend 對那個帳號的快取清單，打開時絕不探測。目前的模型一定列出；**其他…** 會打開一個文字框，裡面預先填好目前的名稱，可以改成 CLI 接受的其他名稱，清空則改為沿用。新增 agent 對話框選 **Fleet 預設**時，列的是 fleet 預設 backend 的模型。

## 內建工作流程模板 (Built-in workflow template)

fleet 的協作工作流程會透過 MCP instructions 自動注入。由 `fleet.yaml` 的 `workflow` 欄位控制：

- `"builtin"`（預設）— 標準協作工作流程
- `"file:./path.md"` — 從檔案載入自訂工作流程
- `false` — 不注入工作流程

## 工作流程分層：coordinator 與 executor (Workflow layering: coordinator vs executor)

General instance 會收到完整的 coordinator 手冊（挑選協作者、評估任務大小、委派原則、目標與決策管理）。其他 instance 則收到精簡的 executor 工作流程（溝通規則、進度追蹤、保護 context）。這樣 General instance 能扮演聰明的調度者，worker instance 則專心做事。

## 感知當機的快照復原 (Crash-aware snapshot restore)

context 快照現在在偵測到當機時也會寫入，不再只限於 context 輪替。快照檔會保存在磁碟上，搭配記憶體中的「已使用」旗標，所以即使 daemon 重啟也能復原。agent 在意外當機後也能帶著 context 回來，而不只是計畫中的輪替才行。

## 錯誤監控的 hash 去重 (Error monitor hash dedup)

PTY 錯誤監控會在復原時記下 pane 內容的 hash。如果同一個畫面上又出現同樣的錯誤，就會被壓下，避免陷入反覆偵測舊錯誤的迴圈。這消除了終端機上殘留輸出造成的錯誤通知誤報。

## 平行啟動 (Parallel startup)

fleet 的 instance 現在改成平行啟動，而不是一個接一個。其中也處理了許多 instance 同時啟動時，可能發生的 tmux 重複 session 競爭狀況。

## Fleet 就緒通知 (Fleet ready notification)

`fleet start` 或 `fleet restart` 之後，General topic 會收到「Fleet ready. N/M instances running.」訊息。如果有 instance 啟動失敗，會在通知裡列出來。

## create_instance 的 systemPrompt 參數 (create_instance systemPrompt parameter)

agent 建立 instance 時，可以透過 `systemPrompt` 參數傳入自訂的系統提示，支援行內文字。這段提示會透過 MCP instructions，和 fleet context 一起注入。

## create_instance 的 project_roots 限制 (project_roots enforcement on create_instance)

`fleet.yaml` 設定了 `project_roots` 時，`create_instance` 會檢查要求的工作目錄是否位於其中一個根目錄底下。超出範圍的目錄會被拒絕並回傳錯誤。

## reply_to_text 注入 (reply_to_text injection)

使用者在 Telegram、Discord 或 web chat（#2272）裡回覆先前的訊息時，被引用的文字會以 `(reply_to: "…")` 包含在送給 agent 的格式化訊息中，讓 agent 知道使用者指的是哪件事。

## delete_instance 自動清理 team (delete_instance team cleanup)

用 `delete_instance` 刪除 instance 時，它會自動從所屬的每個 team 中移除，不必手動整理 team 成員。

除非傳入 `delete_topic: false`，它自己的聊天 topic 也會透過該 instance 自己的 bot 一併刪除；dashboard 的「刪除」也一樣。只有 Telegram 或 Discord 確認刪除時，`topic_deleted` 才是 true；否則 `topic_reason` 會說明 topic 為什麼留下（例如 Telegram bot 沒有「管理主題」的管理員權限，或 topic 早已不存在）。無論如何，instance 本身都會刪除。

## HTML 對話匯出 (HTML Chat Export)

`agend export-chat` 會把 fleet 活動匯出成一個獨立的 HTML 檔。支援用 `--from` 和 `--to` 篩選日期，用 `-o` 指定輸出路徑。匯出的檔案以好讀的聊天格式，收錄所有訊息、工具呼叫和跨 instance 的通訊。

## Agent 之間的訊息顯示 (Bot-to-bot message visibility)

一個 instance 傳訊息給另一個時（`send_to_instance`、`delegate_task`、`report_result` 等），AgEnD 也會把它貼到各 instance 的主題，讓人可以跟著看：發送方主題貼完整訊息；接收方主題在 task 或 query 時貼完整訊息，其他種類貼簡短摘要，report 或 update 則不貼。Fleet 一忙，這些貼文會淹沒與人的對話。`cross_instance_visibility` 決定要貼多少（#1302）：

| 模式 | 各 instance 主題 |
|------|-----------------|
| `full`（預設） | 如上所述，與以往版本相同 |
| `summary` | 同樣的貼文，每則一行：`發送方 → 接收方: ` 加上發送方的任務摘要，或訊息開頭 |
| `hidden` | 不貼 |

每個主題依自己的 instance 而定：`instances.<name>.cross_instance_visibility`，否則 `defaults.cross_instance_visibility`，否則 `full`。Fleet 管理員可用 `/visibility full|summary|hidden`（Telegram General topic 或 Discord）設定 fleet 預設值，並存入 `fleet.yaml`；只打 `/visibility` 會顯示目前設定，以及有自己設定的 instance。Settings 有 fleet 預設值（Agent 共用設定）與每個 agent 的覆寫（agent → 進階）。變更立即生效，不需重啟。

同樣的內容也會出現在各 instance 的 web chat（#1672），規則與模式相同；沒有聊天平台的 fleet、或沒有主題的 instance 也一樣。它們顯示為淡色、唯讀的狀態列：純文字，絕不當成 agent 的回覆（沒有預覽卡片），過長時會先收合。它們計入聊天紀錄的上限，重啟後仍在。

只有這些貼文會改變。訊息照常送達，[Mirror Topic](#mirror-topic) 仍會收到每一則訊息，General topic 在任何模式下都不會出現這些貼文。

## Mirror Topic

在 `fleet.yaml` 設定 `mirror_topic_id`，指定一個 Telegram topic 用來觀察跨 instance 的通訊。所有 `send_to_instance` 訊息都會即時鏡像到這個 topic。這是 daemon 層級的 hook，完全不改變 agent 的行為，agent 也不知道自己正被觀察。

## Codex session 恢復 (Codex session resume)

每個 Codex instance 恢復的都是**自己的**對話。啟動時，AgEnD 以唯讀方式讀取 Codex 共用的 session 資料庫（`$CODEX_HOME/state_5.sqlite`，預設值：`~/.codex`），挑出記錄的工作目錄和 instance 完全相同的最新互動 session，再執行 `codex resume <id>`。AgEnD 不用 `codex resume --last`：從 Codex 0.157 起，它會挑整個 git repository 裡最新的 session，於是同一個 repo 不同 worktree 上的 instance 會互相搶走對方的 session（#984）。

| 情況 | 啟動方式 |
|---|---|
| 這個目錄有 session | `codex resume <id>` |
| 資料庫裡沒有這個目錄的 session，但 `sessions` 裡還有這個目錄、由 CLI 開始、有對話內容的 rollout（Codex 的清單遺失了它） | 對最新那個執行 `codex resume <id>`，並發通知；很大時另外說明 Codex 可能會先壓縮（#2963） |
| 那次接回沒有成功（Codex 拒絕了這個 id） | 下一次啟動開一次新對話並發通知；之後不會再自動挑這段對話 |
| 這個目錄沒有 session（例如共用 repo 裡新建的 instance） | 新對話 |
| 讀不到 session 資料庫，且同一個 git repo 裡有其他 Codex instance | 新對話，並在該 instance 的 topic 發通知 |
| 還沒有 session 資料庫（AgEnD 電腦從未執行過 Codex），且這個目錄沒有 Codex 歷史 | 開新對話，不發通知（#2743） |
| 讀不到 session 資料庫，且 repo 裡沒有其他 Codex instance | `codex resume --last`，並發通知 |

**接回指定的對話（#2963）。** `restart_instance { name, resume_session_id }`（編排工具：General、coordinator）會讓 Codex instance 在這次重啟時接回那段對話，只限這一次。這個 id 必須是該 instance 的 sessions 裡、工作目錄完全相同、由 CLI 開始的 rollout；不符合就不會重啟，並回覆原因。之後的重啟照常。

AgEnD 從不寫入 Codex 的狀態，也不搬動任何 session 檔；session 和 lock 都留在共用的 Codex home（`$CODEX_HOME`，預設值：`~/.codex`），所以在終端機執行 `codex resume` 仍然看得到每個 instance 的對話。如果 Codex 顯示「This conversation is open in another app」或「Working directory · resume」選擇器，AgEnD 會暫停投遞並通知管理員，而不是替你按鍵。它也會把「You've hit your usage limit」認定為會觸發暫停的錯誤。

**`~/.codex` 在哪裡。** 上面提到的共用 Codex home，在 fleet 的環境有設定 `$CODEX_HOME` 時就是它，否則就是 `~/.codex`。每個 instance 本身則以 `~/.agend/cx/<hash>/` 底下的私有 `CODEX_HOME` 執行：裡面有它自己的 `config.toml`（你的設定，去掉其他 instance 的 AgEnD MCP 項目，再加上它自己的），登入資訊、session 和快取則連回共用的 home。

## Codex 自訂 provider (Codex custom provider)

Codex instance 可以改用你在 Codex 設定裡定義的模型 provider，而不是預設的那個：

```yaml
instances:
  glm-agent:
    backend: codex
    model: <a model the provider serves>
    backend_options:
      codex:
        provider: glm
```

instance 啟動時會帶上 `-c model_provider="glm"`。provider 本身（`[model_providers.glm]`、它的 base URL 和金鑰變數）定義在共用的 Codex `config.toml` 裡，每個 instance 的私有設定會複製過去。名稱只能包含英文字母、數字、`_` 和 `-`。`create_instance` 也接受同樣的 `backend_options.codex.provider`；`list_models` 帶 `instance_name` 時，會透過那個 instance 自己的設定讀取模型清單，因為自訂 provider 提供的模型可能和帳號的不同。

## Codex 安裝檢查 (Codex install check)

官方的 Codex 套件會在 `bin/codex` 旁附上輔助程式：standalone 安裝在 `releases/<版本>/`，npm 的平台套件在 `vendor/<target>/`。其中的 `bin/codex-code-mode-host` 負責執行 Codex 的 code mode 工具呼叫。只複製 codex 執行檔、少了這個檔案時，codex 仍能啟動，也照樣收得到訊息。但如果帳號只能透過 code mode 使用工具，每一次工具呼叫都會失敗，AgEnD 的 reply 也一樣。畫面上只看得到 Codex 的 `⚠ N warnings · f2 to view`，所以 instance 看起來就是沒有回應（#2357）。

AgEnD 會檢查它要啟動的 codex。它只讀檔案配置，絕不執行 codex：沿著執行檔的實際路徑（npm 的 `bin/codex.js` 包裝程式會跟進它的平台套件）找到套件根目錄，也就是有 `codex-package.json` 的那一層，確認那裡的 `bin/codex-code-mode-host` 存在而且可以執行：
- **`agend doctor`** 會列出 **Codex 套件** 一列，內容是「完整（<根目錄>）」，或是一則錯誤並附上修正方式。
- **每次啟動** codex instance 時，如果缺少這個輔助程式或它無法執行，就會在該 instance 的頻道通知一次。啟動照常進行。
- **工具呼叫失敗時：**Codex 會在 session 的 rollout 記下確切的失敗訊息（`failed to spawn code-mode host <根目錄>/bin/codex-code-mode-host: No such file or directory (os error 2)`）。每次啟動同樣只通知一次，模型重試幾次都一樣。只是引用這段文字的內容（例如模型的回覆）不會被比對到。

修正方式是用完整的官方套件重新安裝 Codex。沒有 `codex-package.json` 的版本（較舊或非官方）不是 AgEnD 認得的配置，不會回報任何問題。

## Codex 429 重試與額度（Codex rate-limit retries and quota）

Codex 碰到 429（請求太頻繁）、用完這一輪重試後放棄時，AgEnD 不會讓 instance 停在那裡。它會在 30 秒後請 Codex 接著做，再過 60 秒、120 秒各一次，最多自動接續三次。用完後，AgEnD 會暫停這個未改變的失敗回合，並在 instance 的 topic 通知。額度用完（例如 `insufficient_quota` 或「exceeded your current quota」）時，instance 會直接暫停，不會重試。

## 頻率限制備援切換冷卻 (Rate limit failover cooldown)

5 分鐘的冷卻期可以避免模型備援切換被反覆觸發。發生切換後，冷卻期間內再出現的頻率限制錯誤都會被壓下，避免終端機緩衝區裡殘留的錯誤文字引發連鎖切換。

## CLI 使用體驗改善 (CLI UX improvements)

- `agend restart <name>` — 只重啟特定 instance，而不是整個 fleet
- `agend attach` — 模糊比對，有多個符合時顯示互動式的編號選單
- `agend logs` — 獨立的日誌檢視器，會去除 ANSI 控制碼，支援 `-n/--lines` 和 `-f/--follow` 選項

## .env 優先覆蓋 (.env priority override)

`~/.agend/.env` 裡的值現在會正確覆蓋從 shell 繼承來的環境變數。這確保了 token 的隔離：`.env` 裡設定的 bot token，會優先於 shell 環境中可能存在的 `AGEND_BOT_TOKEN`。

## 依後端產生 General 指示 (Backend-aware General instructions)

自動建立 General topic instance 時，AgEnD 會依設定的後端寫入對應的指示檔：

- Claude Code → `CLAUDE.md`
- Codex、OpenCode、Grok Build、Meta Muse Code → `AGENTS.md`
- Kiro CLI → `.kiro/steering/project.md`
- Antigravity CLI → `.agents/AGENTS.md`

檔案已經存在時，AgEnD 只更新自己的角色說明區塊，不會動到其他內容。如果檔案裡已有自己寫的協調者說明，AgEnD 就不會加入這個區塊。

## 內建文字的語言 (Builtin text standardization)

AgEnD 寫給人看的訊息依 `defaults.locale`（`en` 或 `zh-TW`）決定語言。沒有設定時，UTC+8 的主機使用繁體中文，其他主機使用英文。只有一個例外：進度泡泡（`處理中…`、失效後留下的 `🧾 工具歷程`，以及 `tool_progress` 的標籤）仍然寫死為中文。

## AGEND_HOME：可設定的資料目錄 (AGEND_HOME — configurable data directory)

設定 `AGEND_HOME` 環境變數可以更改資料目錄（預設：`~/.agend`），適合同時執行好幾套互相隔離的 AgEnD。每個 AGEND_HOME 都有自己的 tmux socket，彼此不會衝突。

## Fleet 模板 (Fleet templates)

在 `fleet.yaml` 的 `templates` 區塊定義可重複使用的 fleet 設定。部署一個模板，就能一次建立多個 instance 和一個 team：

- `deploy_template` — 建立 instance，也可以一併建立 team；有給 `branch` 時每個 instance 會有自己的 git worktree。沒給的話，同一目錄的第二個角色會被當成重複而拒絕，整個部署會回滾，所以多個角色需要 `branch`
- `teardown_deployment` — 停止並刪除某次部署的所有 instance 和 team
- `list_deployments` — 列出目前的部署和其中 instance 的狀態

## 統一以附加方式注入系統提示 (Unified additive system prompt)

fleet 指示以附加的方式注入，不會覆蓋 CLI 內建的系統提示。每個後端都用它原生的機制：

- Claude Code：`--append-system-prompt-file`（檔案是 instance 目錄裡的 `fleet-instructions.md`）
- Kiro CLI：instance 自己的 agent `.kiro/agents/agend-<instance>-<fleet>.json` 的 `prompt`（見[同一個工作目錄裡的 kiro instance](#同一個工作目錄裡的-kiro-instance)）。kiro-cli 2.21 以前，以及恢復的對話（切換成 instance 自己 agent 的步驟已暫停，#1800），改用 steering 檔 `.kiro/steering/agend-<instance>.md`。恢復時 AgEnD 兩個檔都會寫；本來就以 instance 自己 agent 存檔的對話，讀的是 agent 的 `prompt`。
- Codex、Grok Build、Meta Muse Code：工作目錄裡 `AGENTS.md` 中一段有標記的區塊
- Antigravity CLI：工作目錄裡 `.agents/AGENTS.md` 中一段有標記的區塊
- OpenCode：instance 目錄裡的 `fleet-instructions.md`，加進工作目錄中 `opencode.json` 的 `instructions` 清單

## 自動關閉互動提示 (Auto-dismiss interactive prompts)

後端定義好的啟動與執行期對話框會自動關閉，不需要人介入：

- 信任資料夾的確認
- 恢復 session 的選擇器
- 碰到頻率限制時切換模型的提示（Codex）
- 略過權限的確認

每個後端都在 `getStartupDialogs()` 和 `getRuntimeDialogs()` 裡定義自己的對話框樣式和按鍵序列。

## CLI 模式（`agent_mode`）

給不太支援 MCP 的後端用的替代方案。在 fleet.yaml 設定 `agent_mode: cli`，就會改用以 HTTP 為基礎的 agent CLI 端點，而不是 MCP server。agent CLI 透過命令列的 HTTP 呼叫，提供同樣的 fleet 工具。

## 錯誤狀態警告 (Error state warning)

`send_to_instance`、`delegate_task` 或 `request_information` 的目標 instance 正處於錯誤狀態（例如頻率限制）或當機迴圈時，傳送者會在工具回應裡收到警告：

```json
{ "sent": true, "warning": "instance-name is currently in error state..." }
```

訊息仍然會送出；警告只是提醒，讓傳送者自己決定要重試還是往上回報。

## systemPrompt 檔案路徑 (systemPrompt file paths)

fleet.yaml 的 `systemPrompt` 欄位（儀表板上 Agent「設定 › 基本資料」裡的「Agent 指示」，以前叫「System prompt」，是同一個欄位）支援 `file:` 前綴，從檔案載入內容：

```yaml
instances:
  my-project:
    systemPrompt: "file:prompts/role.md"
```

相對路徑以 **instance 的 `working_directory`** 為基準（#1314）；`~/` 與絕對路徑照原樣使用。這個目錄只是相對路徑的*起點*，不是邊界：`../` 與符號連結可以離開它，就像絕對路徑可以指向 fleet 使用者讀得到的任何檔案一樣。`~name/`（其他使用者的家目錄）不支援，會發出警告並拒絕，絕不會當成名為 `~name` 的目錄來讀。這項變更以前是以 fleet 程序的目前目錄為基準（安裝的服務下是 `~/.agend`，手動執行 `agend fleet start` 時是 shell 所在目錄）。為了相容：相對路徑在 working_directory 下找不到檔案、但舊的 fleet 目錄下有時，仍會改用舊檔案，log 會列出兩個路徑，並在該 instance 的主題通知一次。這個退回機制仍然存在，之後的版本會移除；請將檔案移到 instance 的工作目錄以消除警告。

可以用逗號串接多個部分（`"file:a.md, file:b.md"`，中間也可以夾行內文字），各部分之間以空行連接。**只有至少一個部分是 `file:` 參照時**才會以逗號切分，所以像 `"You are Kuro, a careful reviewer"` 這樣的行內提示會維持一段。讀不到、超過 256 KiB，或不是一般檔案（例如 FIFO 或裝置，開啟時不會阻塞）的檔案不會貢獻任何內容；log 會列出它的路徑與錯誤（絕不列出內容），設定驗證也會對找不到檔案的參照發出警告。`workflow: "file:…"` 設定也用同樣的方式讀檔。

## 導出 Agent 設定與載入範本

在儀表板上，Agent 的「設定 › 基本資料 › Agent 指示」卡片有「導出」與「載入範本」。導出會把這個 Agent **已儲存**的可攜設定寫成 `<角色>.agend-agent.yaml`：

```yaml
agend_export: 1
kind: agent
role: reviewer
agent:
  description: Reviews UI changes
  tags: [review, ui]
  systemPrompt: |        # Agent 指示（即 `systemPrompt` 欄位），只導出寫出來的文字
    # Role …
  model: claude-sonnet-5-5
  tool_set: coordinator
behavior:
  tool_progress: standard
library: { skills: [], mcp: [] }   # 預留
```

- **白名單。** 只寫入、只讀取上面這些欄位。帳號與憑證設定檔、密鑰、頻道與討論串 ID、`working_directory`、`machine_id`、`dashboard`／`skipPermissions`、`pre_task_command`、Status emojis、用量提醒與顯示名稱一律不導出；檔案裡若有這些，載入時略過並說明原因。
- **密鑰掃描。** 描述、標籤或 Agent 指示看起來含有密鑰（API key、token、私鑰、網址內的密碼…）時，會擋下複製與下載，移除後才能導出。
- **不導出 `file:` 引用**（它指向導出者電腦上的檔案）；載入時檔案裡的 `file:` 值會略過而不是填入。超過 24,000 字元（編輯器上限）的文字不會放進導出檔，對話框會說明。
- **載入只填表單。** 仍要按「儲存」並走原本的確認流程。尚未發佈的草稿格式（`agent.instructions`）會被列為不認得的欄位。
- **範本。** `deploy_template` 與 `create_instance` 照舊傳遞 `systemPrompt`。沒有 `instructions` 參數或範本鍵：給了也會被忽略。

## 分批錯開啟動 (Staggered startup)

設定平行啟動 instance 時的併發上限：

```yaml
defaults:
  startup:
    concurrency: 3        # 同時啟動的 instance 上限
    stagger_delay_ms: 2000 # 外層啟動入場的間隔（毫秒）
```

共用同一工作目錄的 instance 會依序啟動，以避免設定檔競爭。啟動間隔適用於外層生命週期入場與獨立 spawn；壓力正常時，巢狀 CLI spawn 沿用外層名額，因此實體啟動可能同時發生。記憶體壓力與 storm 限制仍然適用。

## 同一個工作目錄裡的 kiro instance

每個 kiro instance 都有自己的 kiro agent（工作目錄裡的 `.kiro/agents/agend-<instance>-<fleet>.json`），並用 id 恢復自己的對話，所以共用工作目錄的 kiro instance 不會恢復到彼此的對話。這個 agent 只包含本 instance 的 AgEnD MCP server 和它的指示：**新的**對話以這個 agent 執行，AgEnD 不會替它寫共用項目。它的 agent 沒有列任何 resources（`resources: []`），但 kiro 仍會替每個 agent 載入目錄裡所有的 `.kiro/steering/*.md`（kiro-cli 2.21.0、2.28.0 與 2.30.0 的每個引擎都驗證過），所以新對話也會讀到那裡的 steering 檔案：你自己的，以及其他 instance 在恢復對話時使用的 AgEnD steering 檔案（#1800，見下方）。agent 也會納入工作目錄的 `.kiro/settings/mcp.json`，同目錄有其他 instance 恢復對話時，那個檔案裡有它的 AgEnD 項目，新對話也看得到那個 server。切換暫停期間（#1800，見下方），**恢復的**對話維持存檔時的 agent 並使用共用項目。所以在有恢復中 kiro instance 的目錄裡，server 隔離無法保證。細節見[設計文件](../design/kiro-per-instance-agent.md)。需要 kiro-cli 2.21 以上；較舊的版本照舊執行，並在 instance 啟動時說明。

- **你自己的 MCP server 都還在。** agent 會納入全域的 `~/.kiro/settings/mcp.json` 和工作目錄的 `.kiro/settings/mcp.json`；只有在恢復的對話需要時（見下一點），AgEnD 才會把自己的項目寫進去。
- **恢復的對話維持原本的 agent（#1800）。** kiro 恢復對話時，會回到它當初存檔時的 agent。AgEnD 以前會在 pane 裡輸入 `/agent swap <agent>`，把它切換成 instance 自己的 agent；這個切換已**暫停**，因為有 instance 切換後失去了 AgEnD 的工具、無法 `reply`。現在恢復的對話，會和 #906 之前一樣，從共用的 `.kiro/settings/mcp.json` 項目和 steering 檔取得本 instance 的 AgEnD server 與指示；已記錄過切換的 instance 也一樣。
- **隔離的範圍。** 切換暫停期間，隔離只適用於以 instance 自己的 agent 開始的對話，而且只到它被恢復為止。恢復的對話使用共用項目，所以同目錄的 kiro session 又看得到它們。
- **兩個 instance、同一段舊對話。** 升級時，同目錄的兩個既有 instance 都會指向這個目錄最新的對話。先啟動的保留它，另一個開新的對話。
- **舊的指示檔。** 這個版本以前寫的 `.kiro/steering/agend-<instance>.md` 沒有 fleet 標記。AgEnD 無法判斷是哪個 fleet 寫的，所以保留它並提醒一次。等所有使用這個目錄的 fleet 都升級後請手動刪除；在那之前，kiro 仍會讓該目錄的每個 agent 都載入它。
- **兩個 fleet 共用一個目錄。** 兩個 fleet 同時更新共用的 `.kiro/settings/mcp.json` 時，可能把對方剛移除的項目寫回來；該 instance 下次啟動會再移除。
- **Grok** 還沒有每個 instance 自己的 agent：共用工作目錄的 Grok instance 會共用它的專案層級 MCP 設定。請用不同的 worktree 執行它們（[#1411](https://github.com/songsid/AgEnD/issues/1411)）。

## Antigravity CLI 後端 (Antigravity CLI backend)

AgEnD 支援 Google 的 Antigravity CLI（`agy`）作為後端。它和其他後端一樣預設使用 MCP；設定 `agent_mode: cli` 就能改用 `agend-agent` 指令進行 fleet 通訊。

```yaml
instances:
  my-agent:
    backend: antigravity
    # agent_mode 預設為 "mcp"；設為 "cli" 可改用 agend-agent 指令
```

**換帳號會保留對話。**每個 Antigravity Agent 都把對話存在自己的資料夾（`agy-home/conversations/`），換帳號時只變更登入，和 Codex 一樣。既有的 Agent 在更新到 2.5 後第一次啟動時，會把目前的對話帶過去。用量仍算在當時使用的帳號上。從帳號資料夾讀取 Antigravity 對話的工具（例如用量回報工具），請改讀每個 Agent 的 `agy-home/conversations/` 資料夾。

### Workspace 處理

agy 1.1.0 以後接受位於隱藏路徑（例如 `~/.agend/workspaces/`）底下的工作目錄，所以 instance 和其他後端一樣，就在設定的工作目錄裡執行（以前轉向 `~/agend-workspaces/<instanceName>/` 的做法已經移除）。fleet 指示會以一段有標記的區塊，寫進該目錄裡的 `.agents/AGENTS.md`。

### 信任提示

agy 的「Do you trust this folder?」提示會在啟動時自動關閉。

## Meta Muse Code 後端 (Meta Muse Code backend)

從 2.1.6 起支援 Meta Muse Code（`muse`）作為後端。

```yaml
instances:
  my-muse:
    backend: muse
```

用 `/login muse` 安裝，或在 shell 執行：`mkdir -p "$HOME/.local/bin" && curl -fsSL https://api.meta.ai/muse-launcher.sh -o "$HOME/.local/bin/muse" && chmod +x "$HOME/.local/bin/muse" && MUSE_LAUNCHER_INSTALL=1 "$HOME/.local/bin/muse"`。launcher 會把執行檔放在自己旁邊，所以要先存成 `~/.local/bin/muse`；如果直接 pipe 給 `bash`，它會下載到目前的目錄。安裝後用 `muse login` 登入，`/login` 目前還不支援 muse 的登入。Muse 採取「併入」而不是排隊：turn 進行中傳來的訊息會被納入這一輪，所以 `/steer` 可以使用（已在 muse 1.3.0 驗證）。`/clear` 會開始新的對話。訂閱用量會從 muse 的回應串流轉送到 `/usage`。

Muse 的批准提示（「Would you like to run the following command?」，以及網路存取、檔案存取、工具動作和寫入記憶的提示）都會等人處理（#1715）：顯示期間暫停投遞、出現在「等你處理」，不論 `skipPermissions` 怎麼設，AgEnD 都不會代答。背景任務執行中下 `/quit` 時，「Local work is still active」確認選單會被認出來並明確處理（#1716）：顯示期間暫停投遞，stop 以 Escape 取消選單而不代選任何選項，被結束的背景工作也會回報到 instance 的 topic，不會靜默消失。`/model` 從 muse 本機的 provider catalog 讀取模型清單，因此新模型重啟後即可顯示，不需要更新程式（#1796）。

## Grok Build 後端 (Grok Build backend)

AgEnD 支援 xAI 的 Grok Build CLI（`grok`）作為後端。需要 Grok CLI 1.0.13 以上：較舊的版本會被伺服器拒絕（HTTP 426），這時 AgEnD 會提示管理員執行 `grok update`。

```yaml
instances:
  my-grok:
    backend: grok
```

### 認證

Grok 使用 x.ai 的 OAuth device flow。第一次啟動時：
1. TUI 顯示裝置碼（例如 `5M6B-584D`）
2. 使用者在瀏覽器開啟網址並輸入代碼
3. 憑證保存在 `~/.grok/`，重啟後依然有效

在 headless 環境（SSH、Docker）中，必須在另一台機器上手動開啟網址。

### 已知功能

- **感知 Git** — 啟動時顯示分支和 worktree
- **TUI 模式** — 全螢幕的終端機介面（不是單純的提示字元）
- **Context 顯示** — 以 `已用 / 總量` token 呈現（例如 `12K / 500K`）；AgEnD 的 `/ctx` 和 `agend ls` 會把它換算成百分比
- **取消鍵** — Ctrl+C（中斷生成；已對實際的 CLI 驗證）
- **Session 恢復** — `--resume <session-id>`（自動管理：AgEnD 依工作目錄保存 session id）。刻意**不**使用 `--continue`，因為沒有前一個 session 時它會直接結束
- **工具核准** — 除非 `skipPermissions` 設為 false，否則以 `--always-approve` 啟動；另有 runtime 對話框規則作為備援，自動核准提示
- **Session 隔離** — grok 依工作目錄存放 session（`~/.grok/sessions/<編碼後的 cwd>/`），工作目錄不同的 instance 不會讀到彼此的 session

### 斜線指令

| 指令 | 說明 |
|---------|-------------|
| `/web` (`/dashboard`) | 開啟網頁儀表板 |
| `/home` | 回到主畫面 |
| `/resume` | 恢復先前的 session |
| `/rename` | 重新命名目前的 session |
| `/session-info` | 顯示 session 詳情 |
| `/feedback` | 傳送意見回饋 |

### 已知限制

- 登入必須走 device flow，headless 環境需要手動用瀏覽器開啟
- 升級提示不會擋住操作，但會佔用 TUI 的空間
- Context 顯示的是 token 數（例如「12K tokens」）而不是百分比，`agend ls` 的解析器會處理
- `ctrl+q` 會結束程式；AgEnD 取消時用 Ctrl+C，絕不會為了取消而送出 Ctrl+Q

## OpenCode 後端 (OpenCode backend)

OpenCode 1.x（`backend: opencode`）的設定方式和其他後端相同。

```yaml
instances:
  my-opencode:
    backend: opencode
    model: provider/model   # 格式同 `opencode models` 列出的
```

- **設定與指示。** OpenCode 1.x 會讀取工作目錄裡的 `opencode.json`。AgEnD 會合併進這個檔案，而不是整個取代：它會以自己的鍵（`<server>-<instance>`，好讓多個 instance 共用同一個目錄）加入這個 instance 的 MCP server，並把 instance 目錄裡的 `fleet-instructions.md` 加進 `instructions` 清單。你自己的項目都會保留。
- **權限。** 在 `skipPermissions`（預設）下，如果 OpenCode 的 `--help` 有列出 `--auto`，就會帶這個旗標啟動；你設定裡明確的 `deny` 規則仍然有效。較舊的 OpenCode 不帶任何啟動旗標，它的「Permission required」提示會在執行期以「Allow once」回應。
- **Session 恢復。** 只會恢復 AgEnD 替這個 instance 記錄的 session（`--session <id>`）。絕不使用 OpenCode 的 `--continue`：它是全域的，可能會接到別的目錄的 session。
- **操作。** 取消用 Escape（Ctrl+C 會讓 OpenCode 結束）；`/compact` 和 `/clear` 會直接轉給它。不支援推理強度。`list_models` 會讀取 `opencode models`。
- **登入。** `/login opencode` 會在 CLI 尚未安裝時幫你裝好，但沒有登入流程：請在主機上用 OpenCode 自己登入（AgEnD 會用 `opencode auth list` 檢查結果）。

### OpenCode 2

OpenCode 2（`backend: opencode2`）是獨立於 OpenCode 1.x 的 Fleet 主機後端，原本使用 `opencode` 的 Agent 會保留 1.x 後端。

- **安裝與更新。** 可在 **設定 → AI 帳號與金鑰** 或透過 `/login opencode2` 安裝與更新 AgEnD 已檢查的版本（另外安裝於 `~/.opencode/agend-v2`，不更動 `PATH` 或 OpenCode 1.x，僅供主機使用，不提供 Windows Runtime 或儀表板登入），請在 OpenCode 2 內設定供應商。
- **設定、指示與技能。** AgEnD 透過 `OPENCODE_CONFIG_CONTENT` 獨立啟動且不改寫 `opencode.json`，略過 `~/.claude/skills` 與 `.claude/skills`（由 `.agents/skills` 載入 AgEnD 技能），在初始與接續的工作階段指示中更新實際使用的模型，並從終端畫面確認送出的人類訊息。
- **權限。** 預設（`skipPermissions` 省略或為 `true`）會直接執行 Shell 指令與專案外檔案存取，同時由 AgEnD 的 Shell 分析器在執行前拒絕偵測到的危險指令。設為 `skipPermissions: false` 時兩者都會要求核准，AgEnD 仍會以 Escape 拒絕危險提示。
- **操作與推理強度。** 取消使用 Escape，支援 `/compact` 與 `/clear`，`list_models` 會讀取 OpenCode 2 的模型清單（`provider/model`）。在 Google AI Plan 上使用 Gemini 4 Neon 或 Hydrogen 時，可在 **推理強度** 或透過 `/effort` 選擇 `low`、`medium`、`high` 或 `xhigh`（重啟後生效，即使請求已採用 AgEnD 設定的推理強度，OpenCode 2 底部可能仍顯示它自己儲存的偏好）。

## 自動暫停與喚醒 (Auto-Pause & Wake)

閒置的 instance 可以自動暫停以節省資源，有訊息進來時再自動喚醒。

### 運作方式

- **自動暫停**：instance 連續 `auto_pause_after` 分鐘沒有活動就會暫停（保留 tmux 視窗，CLI 會結束）
- **自動喚醒**：使用者傳訊息給暫停中的 instance 時，它會自動醒來（大約 30 秒恢復）
- **工作中保護**：正在產生回應的 instance 絕不會被暫停
- **等你回答的提示**：畫面上有提示在等人回答時，instance 不會被自動暫停，等提示消失才會。閒置暫停和 `warm_cap` 都一樣。你自己按的暫停或停止仍會照做，那個提示就會消失。

### 設定

```yaml
defaults:
  auto_pause_after: 120  # 新 Fleet 初次設定會寫入 120。既有 Fleet 若未設定則維持 0（停用）。

instances:
  my-agent:
    auto_pause_after: 30  # 個別 instance 覆寫：閒置 30 分鐘後暫停
```

也可以在 Settings 網頁設定：**Agent 共用設定 → 閒置後自動暫停**。

### 手動控制

| 指令 | 平台 | 說明 |
|---------|----------|-------------|
| `/pause` | DC 斜線指令 / TG 指令 | 手動暫停 instance（僅限管理員） |
| `/wake` | DC 斜線指令 / TG 指令 | 手動喚醒暫停中的 instance（僅限管理員） |

### 狀態顯示

- `agend ls` → Status 欄顯示「Paused」，搭配暗黃色的 ○
- `/status` → 暫停的 instance 旁顯示 ⏸ 圖示
- Settings 頁面 → 暫停的 instance 顯示「Wake」按鈕（而不是「Start」）
- MCP `list_instances` → `status: "paused"`

### 行為說明

- 暫停的 instance 不消耗 CPU 或 RAM（CLI 已結束）
- 傳給暫停中 instance 的訊息會觸發自動喚醒，使用者不必手動喚醒
- 跨 instance 訊息（`send_to_instance`）也會觸發自動喚醒
- 排程觸發時，會先喚醒 instance 再投遞
- 喚醒大約需要 30 秒（CLI 要恢復 session 的 context）

### 建議值

| 情境 | 建議值 |
|----------|----------------|
| 個人開發（instance 不多） | `0`（停用）— 保持常駐 |
| 團隊 fleet（10 個以上 instance） | `30`（30 分鐘）— 節省資源 |
| 大型 fleet（在意成本） | `10` — 積極暫停 |
| 必須常駐 | `0` 或不設定 |

## Warm Cap（LRU 淘汰）

整個 fleet 同時**常駐**（tmux 視窗加上 CLI 程序都在執行）的 instance 數量上限，和 `auto_pause_after` 那種針對單一 instance 的閒置計時互不相干。

- 用 `defaults.warm_cap` 設定（數字，預設 `0` 代表不限制）。
- 執行中的 instance 數量超過上限時，**最久沒有活動的閒置 instance** 會被自動暫停（LRU 淘汰），騰出空間。
- `general` instance（以及任何正在工作的 instance）絕不會被淘汰，只有閒置且不是 general 的 instance 才會列入候選。正在等人回答的 instance 也不列入。如果其他 instance 都在忙或也在等人回答，fleet 會暫時超過 `warm_cap`，直到其中一個做完工作。
- 它和 `auto_pause_after` 互補：後者是在*某個 instance 自己*閒置夠久之後才暫停它；`warm_cap` 則是在全 fleet 的常駐數量一超出預算時，立刻暫停*閒置最久*的那個，即使還沒有任何 instance 達到自己的閒置門檻。
- 因淘汰而暫停的 instance，喚醒方式和其他暫停的 instance 一樣，見[自動暫停與喚醒](#自動暫停與喚醒-auto-pause--wake)。

```yaml
defaults:
  warm_cap: 15   # 同時最多 15 個 instance 常駐；超出的閒置 instance 會被淘汰
```

## 喚醒有排隊工作的暫停 instance（`delivery_worker`）

從 2.1.9 起，重啟一個暫停中的 instance 會把它喚醒，而且被喚醒的 instance 會一直保持清醒，直到排隊的工作做完：來自其他 instance 的工作也算活動。同一個 instance 的啟動、停止、喚醒和重啟，一次只會執行一個。

傳給暫停中 instance 的跨 instance 訊息（`send_to_instance`、`delegate_task` 等）會把它喚醒，包括跨越 fleet 重啟仍保持暫停的 instance。這是預設行為（`wake_only`，#1129 起）。設為 `off` 時，傳給跨越 fleet 重啟仍暫停之 instance 的訊息，會一直排隊到有人手動喚醒它（fleet 啟動之後才暫停的 instance，訊息投遞時仍然會被喚醒）。

| 值 | 作用 |
|-------|--------------|
| `wake_only`（預設） | 有排隊工作在等時，喚醒協調器會喚醒暫停中的目標，走的是和 `/wake` 相同的單一喚醒路徑。失敗會退避重試，連續三次失敗會通知雙方的 topic，而且絕不喚醒因登入失敗而暫停的 instance。 |
| `on`（canary） | 和 `wake_only` 相同，另外由一個 worker 負責該目標的投遞通道：等 CLI 可以接受輸入後，一次交付一則訊息。 |
| `off` | 不為排隊工作喚醒：跨越 fleet 重啟仍暫停的 instance，訊息會一直排隊到有人手動 `/wake`（#1129 之前的行為）。 |

設為 `wake_only` 或 `on` 時，`defaults.warm_overflow`（預設 2）是為了喚醒有排隊工作的目標，`warm_cap` 最多可以超出的數量。`warm_cap` 加上超出額度都滿了、又沒有閒置 instance 可以暫停時，對暫停中 instance 的 `/wake` 或訊息會被拒絕，而不是超出上限。

```yaml
defaults:
  delivery_worker: off   # 不為排隊工作喚醒
instances:
  my-agent:
    delivery_worker: on   # 個別 instance 覆寫
```

## IPC 與 adapter 自動重連 (IPC + adapter auto-reconnect)

網路中斷導致 IPC 連線或 Telegram/Discord adapter 斷線時，AgEnD 會自動恢復：

- **IPC 斷線**：以指數退避重試（3 秒、6 秒、12 秒），之後每 60 秒重試一次，永不放棄。每一輪都會檢查 tmux pane 是否還活著，如果已經死了就重啟 instance。
- **Adapter 致命錯誤**：以退避重試（5 秒、10 秒、20 秒），之後每 60 秒重試一次，永不放棄。涵蓋 Telegram polling 初始化失敗。Discord gateway 重建連線時，間隔會一直加倍，最多 5 分鐘。

刻意關閉時（`agend stop` / fleet 重啟），這兩種機制都會停止。為了避免洗版，每重試 10 次只記錄一則 WARN。

## 平行停止 instance (Parallel instance stop)

關閉 fleet 時（`agend fleet stop`、`agend stop`），instance 會分批平行停止，每批的大小隨 fleet 規模調整：少於 10 個 instance 時一次 5 個，10 到 30 個時一次 10 個，超過 30 個時一次 15 個。記憶體壓力升高或達到嚴重時，一次最多 5 個。systemd unit 以 `TimeoutStopSec=300` 限制整個停止流程，允許數批 busy Kiro 停機；任意 fleet 大小或緩慢／卡住的 I/O 仍可能超過期限。Detached restart 也使用相同的五分鐘期限。既有 unit 如何處理，見 [Restart 遷移與自訂期限政策](cli.zh-TW.md#服務管理-service-management)。

從 2.1.9 起，systemd unit 使用 `KillMode=mixed`：systemd 只對 fleet 送訊號，再由 fleet 依序結束每個 CLI。在此之前，所有 CLI 會在同一瞬間收到 SIGTERM，WSL 上的 kiro-cli 每次都會 abort，寫出約 1 GB 的 core dump（#908）。`agend restart` 會替舊的 unit 補上這一行，見 [CLI 參考](cli.zh-TW.md#設定與安裝-setup--installation)。

## Beta 與 Alpha 更新頻道 (Beta and alpha update channels)

三個 npm dist-tag，各對應一條線：`@latest`（穩定版）、`@beta`（下一個修訂版）和 `@alpha`（下一個次版本的預覽，例如目前是 2.1.x 時的 2.2.0-alpha.N）。用下列指令安裝預覽版：

```bash
agend update            # 留在已安裝的頻道：alpha 從 @alpha、beta 從 @beta、穩定版從 @latest 更新
agend update --alpha    # 從 @alpha npm dist-tag 安裝
agend update --beta     # 從 @beta npm dist-tag 安裝
agend update --stable   # 從 @latest 安裝，即使目前裝的是 beta 或 alpha
```

聊天裡的 `/update` 和 `agend update` 相同：安裝會留在它原本的頻道。會退回較舊版本的更新（例如 alpha 要求 @beta）會被拒絕；要這麼做，請加上 `--stable`、`--version` 或 `--force` 表明意圖。「有新版本」的通知也依循同一個頻道：beta 安裝只會被告知較新的 beta（穩定版推出後，beta 使用者仍留在 beta 線）；alpha 安裝只會被告知較新的 alpha 或更新次版本的穩定版，絕不會被告知 beta。

要求更新的聊天會收到一則訊息，一路跟著更新與重啟。套件裝好時會寫「正在重啟 fleet」（沒有 ✅）。Agent 起來時顯示「啟動中… N/M」。只有新 fleet 已 READY 才會改成「✅ 更新完成 — vX · N/M 個 Agent 已就緒」（#2476）。在 Telegram 上這則訊息至多每 6 秒編輯一次（一個群組每分鐘大約只允許 bot 發 20 則訊息，所有 topic 也與 fleet 啟動時的其他訊息共用這個額度）。最後一步若在啟動期間無法送達（遇到限流時段、連線尚未就緒，或網路中斷），啟動會繼續進行，最後一步則在 30 分鐘內持續重試：就地編輯，舊訊息無法編輯時改發一則新訊息（#2175、#2213）。任何啟動或重啟的「Fleet ready」訊息也一樣，小型 fleet 的也包括在內。在 AgEnD 這端逾時的送出可能其實已經送達，所以在它有結果之前不會再送任何東西：你不會收到兩次。

發版就是推送一個 `v*` tag。發布 workflow 嚴格對應：`vX.Y.Z` → `@latest`、`vX.Y.Z-beta.N` → `@beta`、`vX.Y.Z-alpha.N` → `@alpha`。其他任何 tag（`-rc.N`、打錯字）都會在建置任何東西之前讓 job 失敗；比目前 `@latest` 舊的穩定版也會被拒絕。某個次版本轉為穩定版時（2.2.0），也要把 `@alpha` 指向它（`npm dist-tag add @songsid/agend@2.2.0 alpha`）：之後 alpha 安裝的 `/update` 會直接裝上它，通知也會請你執行 `/update`。

## PSS 記憶體報告 (PSS memory reporting)

`agend ls` 以 `/proc/<pid>/smaps_rollup` 的 PSS（Proportional Set Size）而不是 RSS 回報記憶體。這樣能避免在整棵程序樹之間重複計算共用函式庫的分頁，更準確地反映實際的記憶體用量。在非 Linux 系統上會退回使用 RSS。

## 主機記憶體壓力 (Host memory pressure)

一個全 fleet 共用的取樣器每 30 秒讀取一次主機記憶體，每次准許啟動之前（啟動、喚醒、重啟和復原）也會讀取。在 **Linux** 上，它會節流新的 CLI，但絕不碰已在執行的：

- PSI `full avg10 ≥ 20%` 是 **critical**；`some avg60 ≥ 10%` 或 `full avg10 ≥ 5%` 是 **elevated**。完整門檻統一列在[政策表](../memory-pressure.md)。
- 可用 RAM 低於 `max(300 MiB, RAM 的 2%)`，或低於 `max(前者的 2 倍, RAM 的 5%)` 且 swap 剩餘至多 5% → **critical**：不啟動任何新的 CLI；請求會等待，並在 5、10、20、40 秒後重試，之後每 60 秒一次；
- RAM 低於第二個門檻，或（讀不到 PSI 時）RAM 低於其兩倍且 swap 剩餘至多 5% → **elevated**：一次只啟動一個，間隔至少 5 秒（讀不到樣本時也比照處理，絕不當作 RAM 為零）；
- critical 解除後，啟動速度會在 30 秒內慢慢回升。

`/health` 一定會帶 `hostMemory` 區塊（等級、RAM 和 swap、趨勢；Linux 另帶 PSI 與觸發訊號），有記憶體壓力時會標成 degraded。在 **macOS** 上，等級取自核心自己的警示（`kern.memorystatus_vm_pressure_level`：2 放慢、4 暫停），絕不看可用記憶體或 swap 數字。

主機記憶體壓力不再發聊天廣播，恢復時也不發。儀表板的 Fleet 頁面顯示
`host_memory`；log 與 `/health` 保留測量值與觸發訊號。在 Linux 上，壓力持續期間，這三處也會
列出 fleet 裡用最多記憶體的行程及其所屬（某個 instance、fleet 本身或 tmux）（#2015），方便找出並
停掉失控的指令。使用者的操作因 critical
暫停時，原因會放在該次操作的回覆，或網頁的 HTTP 202 回應；記憶體恢復後
會繼續。RAM 充足時，冷頁佔滿 swap 仍不單獨觸發 Linux 壓力。

詳見英文版 [memory-pressure.md](../memory-pressure.md)。

## 減少 fleet 卡頓（2.3，#1956）

fleet 在單一事件迴圈上運作，迴圈上任何慢的事都會拖住其他所有事：訊息送達、工具呼叫和儀表板。2.3 拿掉了最大的幾項重複開銷，不需要任何設定。

- **儀表板的狀態：** codex 的模型快取每個檔案版本只讀一次，不再每次更新為每個 codex agent 各讀一次；每個 agent 的 statusline.json 每次建構只讀一次；狀態在每 10 秒的心跳只建構一次給所有開著的分頁，不再每個分頁各建一次。
- **tmux 與 stty 指令**（訊息送達、`/view`、視窗與 session 的變更）改由一個小的輔助行程啟動，fleet 不再為每個指令 fork 自己那個很大的行程：在 550 MB 時，每個指令佔用迴圈的時間從約 26 ms 降到約 0.4 ms。指令絕不會執行兩次：輔助行程卡住或不見時，它還沒開始的指令改為直接執行，已經開始的則像逾時的指令一向那樣失敗。

## 「等你處理」收件匣（#1386 / #1398）

每個世界的 General topic 都有一則持續更新的**「等你處理」**訊息，彙整該世界的 instance 所有等待操作者處理的事項——投遞確認、掛起警告、權限請求，以及（設定 `needs_you.task_board: true` 時）等你確認或卡住的看板卡片（#2246 第 3 步）。每個 General 顯示自己世界的 instance（owner-scoped）；如果這個 bot 有 Fleet 管理員，也會顯示和整個 Fleet 有關的事：AgEnD 電腦的狀態、設定檔、Hub 連線、AI 帳號登入、沒有指派給任何人的卡片，以及透過 Windows Runtime 執行的 agent。`/ui` 的網頁動態消息則是全 Fleet 可見。訊息中的每個項目都能一鍵前往對應的地方操作：instance 的獨立 topic 或訊息本身的現有按鈕。沒有訊息可以直接回覆的項目，清單上有自己的按鈕，限該 bot 的 Fleet 管理員使用：投遞項目有**確認**，暫停的 Hub 提問有**再試一次**和**不處理這題**，已分享的 Agent 第一次收到 Hub 提問時有**選擇回答範圍**，子主題有尚未提交的變更時有**保留或捨棄**。「確認」和「再試一次」按下就生效，其他按鈕會先發一則寫明詳細內容的訊息，按那則訊息的按鈕才算決定。子主題的那則訊息會寫出資料夾和檔案，所以只用私訊傳給你。路徑太長或檔案太多而列不完時，那則訊息只提供「保留」，要提交或捨棄請到儀表板處理。聯絡申請那一行會連到它在 General 的卡片。任何介面上解決的項目都會在所有介面上消失。在 `/ui` 中，**等你處理**（`/ui/needs`）是一個附側欄標記與可選桌面通知的面板（#1408 第 4 步）。設計文件：[docs/design/1386-needs-you-inbox.md](../design/1386-needs-you-inbox.md)。

## 全域搜尋（#2293）

在 dashboard 側欄按 **搜尋**，或按 **Ctrl+K** / **⌘K**，就能找回某件事當初交給哪個 agent。它在同一個 Spotlight 風格的對話框裡，搜尋每個 agent 的聊天、agent 之間的訊息與 Task Board。結果依 agent 分組，開啟後會跳到聊天中的那則訊息。Fleet 為此保留自己的索引，在 fleet 主迴圈之外建立，並遮蔽密鑰。只有 fleet 管理員能用，在 AgEnD 電腦或透過公開連結都可以（`web.search.public_link: false` 可只在公開連結上關閉）；訪客一律不行。詳見 [網頁 dashboard](../web-dashboard.zh-TW.md#搜尋ctrlk)；設定見 [configuration](configuration.zh-TW.md) 的 `web.search`。

## 連到訊息要你去的地方 (Links to where a message sends you, 2.2.5)

在 Discord 與 Telegram 上，要你去另一個 topic 的訊息會附上連結（#1990）：要你改到 General 的回覆，結尾會有連到 General 的「→ General」；instance 指向 General 的通知也有同樣的連結；General 提到某個 instance 的通知，會把名稱連到那個 instance 的 topic；跨 instance 的狀態行會連到另一端。Telegram 的連結放在文字本身上，Discord 則是頻道提及。ClassicBot 房間、別的 bot 的 instance，以及來自 agent 或 pane 的文字，都不會有連結。等你處理的私訊只會對群組成員附上連到群組的連結（用 fleet 自己的 bot 確認，快取 10 分鐘）；公開 Telegram 群組的連結使用它的 @username。

## 網頁應用程式外殼（#1408）

`/ui` 以單頁式 Preact + htm 應用程式重建（無需建置步驟；Preact 和 htm 以源碼形式隨附於 `src/ui/shared/vendor/`）。第一步提供 **Chat** 面板（`/ui/chat/<instance>`）和 **Fleet** 面板（`/ui/fleet`）。第二步提供 **View** 面板（`/view` 及 `/view/<instance>`），第三步提供 **Settings** 面板（`/settings` 及 `/settings/<section>`）。排版和版面設計以 ChatGPT 網頁介面為參考（僅參考設計語言——不使用 OpenAI 的程式碼或素材）。聊天執行緒保持為由 Preact 元件掛載的鍵值 DOM 渲染器。第四步加入 **等你處理** 面板（`/ui/needs`）。設計文件：[docs/design/1408-app-shell.md](../design/1408-app-shell.md)。

之後陸續加入：
- **Fleet → 組織圖**（`/ui/fleet/org`，#1389；2.2.5 起是畫布，#1918）：General 在最上面，接著是依 `fleet.yaml` 順序排列的 team，最後是不屬於任何 team 的 instance；每張卡片顯示頭像、身分色、狀態與 backend，點一下會打開它的聊天。拖曳平移；用滾輪、雙指縮放、+／−／Fit 按鈕或 `+ - 0` 鍵縮放；總覽小地圖可以直接跳過去；點 team 會把它收合成依狀態統計的成員數；搜尋會淡化不符合的項目。**清單**模式用文字說同樣的內容。這裡不能編輯任何東西。**即時流量**會在 instance 之間為每則訊息畫一條線（`delegate_task`、`send_to_instance`、`report_result`、`request_information`、`broadcast`）：排隊中是虛線，傳送中是移動的虛線，送達或被讀取後 12 秒淡出；`delegate_task` 會以**進行中**的工作線保留，直到它的 `report_result`（相同 correlation id）回來、一條線回傳為止，4 小時沒有回報則以**尚未回報**淡出；廣播給超過 8 個對象（或縮小檢視時的任何廣播）會變成每個 team 一條線並標示 ×N。只帶兩端的名稱，絕不帶訊息內容，也不包含 `cross_instance_visibility: hidden` 的 instance。公開連結也看得到，每 5 秒更新一次。自 #2182（2.3）起，每條線由 libavoid（`libavoid-js` 0.4.5，LGPL-2.1-or-later）從卡片連到卡片，繞過卡片、從 team 外框的缺口進出；它在一個只有它能執行 WebAssembly、而且連不到任何地方的 worker 裡執行；共用一段路的線會分開畫。側欄的 **Fleet 概覽**第一次會打開它（之後打開那台裝置上次用的 Fleet 分頁）。**辦公室**（在畫布和清單旁）把同一個 fleet 畫成像素辦公室：每個 instance 是一個小人，姿勢就是它的狀態，即時流量在他們之間傳遞。它有內建的辦公桌、工作室、溫馨、冒險者公會與學校風格，以及畫師的外觀包；存在主機上的辦公室（**編輯辦公室**）與**所有辦公室**；平移、縮放、Fit／填滿與全螢幕；用來安排座位、家具、夜間位置與保留座位的**編輯配置**；就寢；以及唯讀的**分享…**連結。所有細節，包括外觀包格式與上限，請見[辦公室指南](office.zh-TW.md)。
- **辦公室裡的 agent**（#2578）：替某個 agent 打開 **辦公室** dashboard 功能後（`office_access: true`，沒設定就是關閉），它可以讀取自己所在的辦公室（`office_view`），並短暫指揮自己的角色（`office_set`：走動、說一句話、擺姿勢）。見[辦公室裡的 agent](office.zh-TW.md#辦公室裡的-agent)。
- **Agent 發布外觀包**（#2692）：替某個 agent 打開 **辦公室外觀包** 後（`office_pack_access: true`，獨立的開關，沒設定就是關閉），它可以檢查、上傳、取代、刪除與還原辦公室的外觀包；每次變更都會記錄、在 General 通知管理員，而且預設要等管理員核准。見[讓 agent 管理外觀包](office.zh-TW.md#讓-agent-管理外觀包)。
- **Fleet → 快取**（`/ui/fleet/cache`，#1468）：每個 instance 的提示快取過期分析與保溫建議。資料來自本機 transcript，以牌價計算，並顯示查證日期。2.2.5 起（#2010）會顯示 5 分鐘與 1 小時快取寫入的比例，並實際量測 5 分鐘快取能撐多久：計算每個 instance 過去 7 天內 5 到 60 分鐘的間隔，至少有 10 個時，若最多 10% 重寫了快取，就當作 1 小時來模擬；若至少一半重寫了，卡片會建議改用 `backend_options.claude-code.prompt_cache_ttl: "1h"` 而不是保溫（這個自選設定會在 instance 下次啟動時帶入 `CLAUDE_CODE_PROMPT_CACHE_TTL`；不設定時由 CLI 自己決定）。agent 可以用 `get_cache_report` 讀取同一份報告：General、coordinator 與 full 權限組合看得到所有 instance，其他 instance 只看得到自己那一列。
- **Fleet → 用量**（`/ui/fleet/usage`，2.2.5，#2122）：每個 agent 的 token、請求數、已送達訊息數與依牌價換算的 API 等值（不是實際花費），可依 agent、backend、模型、憑證 profile 或 team 分組，期間可選今天、7 天、本月、全部或自訂日期；附每日趨勢、能分辨「沒有用量」與「未收集」的日曆熱度圖，以及同一份資料的 CSV。可量測 Claude Code、Codex、Grok、Muse、OpenCode 與 Antigravity（Codex 與 Muse 的快取寫入顯示為「未回報」；Muse Spark 1.3 依牌價，其他 Muse 模型仍未定價）；Kiro 不記錄 token 數，依文字長度估算並標示「估算」；其他 CLI 會列出原因。自 fleet 啟動起收集並保留 400 天；agent 以 `get_usage_report` 讀取。◔ 用量對話框有連到這裡的連結。
  - **速度**（#3066）：每個模型本身生成時的每秒輸出 token 數（不含工具執行時間），以「速度」欄與「各模型速度」卡片呈現，並列出可計時的請求數。累積 30 個可計時的回應後，另顯示 p10–p90 範圍。`get_usage_report` 加上 `detail: true` 後以 `speed` 回傳。Claude Code 的回應從第一個 token（以思考區塊開頭時，由其思考時間推得）計到最後一個區塊。Codex 的回應則以回應時窗計時，依 codex 0.147 之後寫入的項目時間：從第一個模型項目開始到最後一個結束，扣除伺服器端網頁搜尋的時間。rollout 不標記第一個 token，所以這個時窗可能含有一部分等待第一個 token 的時間。方法參考 [tokdash](https://github.com/JingbiaoMei/tokdash)（MIT，Jingbiao Mei；見 `THIRD_PARTY_NOTICES.md`）。
- **新增 agent**（2.2.5，#2074）：側欄清單最後的按鈕會打開新增 agent 對話框。側欄收合時，☰ 旁邊的 **+** 有同樣的作用；手機上它在選單抽屜裡。只有能新增 agent 的 session 看得到它。
- **篩選側欄時**（2.2.5，#1936）：你正在看的 instance 會留在最上面的**目前**底下，不論是否符合篩選。
- **可以點開 instance 的名稱**（2.2.5，#1990）：聊天裡跨 instance 的狀態行中，對方的名稱會打開它的聊天；提示卡片裡的 instance 名稱會打開它的 View。agent 或人寫的訊息永遠不會有這種連結。
- **聊天的指令與快速動作**（#1269）：打 `/` 即可透過相同的處理程式與指令表，執行 instance 自己 topic 的指令。超過 4,000 字元的貼上會改成文字檔附加，內容變長時聊天會停在最新訊息。
- **紀錄分頁**（#1218）：每個 instance 有一個「紀錄」面板，逐步顯示每一則提示、agent 的回覆（不含思考過程）、每次工具呼叫的參數與結果、錯誤，以及 fleet 事件如當機或重啟。分頁開著時才從 agent 的 transcript 按需讀取，有人在看時即時更新；機密值會遮蔽，長文字截斷。預設關閉（`web.log_tab`）；fleet admin 在「設定 → 網頁儀表板」開啟後，公開連結也看得到。另外，claude-code 與 codex instance 的聊天會依各 agent 的 `tool_progress`，在每則回覆上方向登入的 admin 顯示它的步驟（#3648；思考預設關閉，`web.log_thinking`）。claude-code 與 codex 完整支援；其他 backend 只顯示 fleet 事件；kiro 會另外說明原因，待確認所在對話後才能顯示它自己的步驟。
- **輸入框下方的一列**（2.3，#2215）：輸入框下方靠左只有一列：先是這個瀏覽器的網頁授權，接著是按鍵提示（`✓ 已驗證 · Enter 送出 · Shift+Enter 換行`）。「已驗證」到何時在它的提示框裡（觸控螢幕上點一下即可看到）；未驗證時顯示 `未驗證 · 授權`。訪客的說明與公開連結的說明也在同一列。
- **聊天中的身分卡**（2.3，#2217）：卡片上不再放任何按鈕。聊天標題列上一個卡片按鈕會開一個選單，有 **顯示卡片** 與 **顯示小圖和介紹**（取消勾選就只留下橫幅）；兩個選擇都保存在這台裝置上。訪客與公開連結也有同一個按鈕。
- **在已驗證的瀏覽器上套用**（2.3，#2170）：通過網頁驗證的瀏覽器，帳號和變更在同一平台、又是變更影響到的每個連線的 fleet admin 時，按 **套用** 本身就能確認等待中的設定變更。不會送出聊天卡片，General 會收到通知，執行時所有檢查再做一次。訪客、公開連結、未驗證的瀏覽器，以及需要 host CLI 確認的變更都照舊。
- **聊天圖片檢視器：縮放與拖曳（#2333）：** 開啟圖片後，滾輪會以游標為中心縮放；圖片大於視窗後，滾輪改為捲動，縮放則用 Ctrl/⌘+滾輪或觸控板雙指縮放。點一下在那個位置切換「符合視窗」與 100%，拖曳可移動。**符合寬度**讓長圖可以捲動閱讀。工具列在 − 與 + 之間顯示縮放比例，按鍵為 `+`、`-`、`0`、`1`、`W`。手機上可以雙指縮放、單指拖曳，點兩下切到 100%。縮放很順暢（用 transform，不重新解碼圖片），臨時公開連結上也能用。
- **每個文字欄位的復原與重做（#2342）：** Ctrl/⌘+Z 復原、Ctrl+Shift+Z / Ctrl+Y / ⌘⇧Z 重做，且每個欄位各自一份紀錄。瀏覽器原生的復原是整頁共用一個堆疊：在一個框裡復原可能改到另一個框，而頁面填進框裡的文字也會把紀錄清掉。現在每個框都有自己的紀錄：打字以一個詞為單位復原，輸入法組字算一步，頁面填入的內容也能復原（Tab 補完的 `/指令`、放回、改為文字、最近搜尋、用 Esc 清掉的篩選、選定的 emoji、還原的 CSS），瀏覽器自己的編輯選單復原也走同一份紀錄。已送出的訊息不會被復原回輸入框。原本會修剪輸入內容的欄位（bot token、Discord ID、設定精靈、工作階段時數）現在會保留你打的空格，含空格的路徑也能輸入了。

詳見 [web-dashboard.zh-TW.md](../web-dashboard.zh-TW.md)。

## 訪客網頁登入 (Guest web sign-in, 2.2.5)

預設關閉（#1920）。開啟後，不是 fleet 管理員的人也能用自己的 Discord 或 Telegram 帳號登入儀表板，只看得到他們在聊天中本來就能用的 agent。在**設定 → 存取與安全 → 訪客**開啟，並決定誰可以登入；訪客的介面只顯示訪客能用的部分。

**開啟方式。** **設定 → 存取與安全 → 訪客**裡有**訪客登入**與**訪客可以聊天**兩個開關、**有存取權的人**與**新增人員**（見下方的明確授權），還沒有任何授權時另有**以目前的訪客為起點**，會把每位現有訪客目前的範圍變成授權，讓你檢查後儲存。會擴大訪客範圍的變更（開啟、開啟聊天、給某人原本沒有的人員或 agent）要等 fleet 管理員確認；縮小範圍的變更立即生效。公開連結上不提供這一區。也可以寫在 `fleet.yaml`：

```yaml
web:
  guests:
    enabled: true          # 預設 false
    chat: true             # 預設 true；false：訪客只能讀
    open_instances:        # open 連線的訪客只能接觸這些（預設沒有）
      <連線 id>: [helper]
    narrow:                # "<連線 id>:<使用者 id>"：只會縮小
      "<連線 id>:123456789": [helper]
    session: { absolute_hours: 12, idle_minutes: 120 }   # 1–720 小時，15–43200 分鐘
    grants:                # #2348：一旦存在就是全部範圍（open_instances 和 narrow 不再給任何東西）
      "<連線 id>:123456789": { name: Ada, instances: [helper], level: trusted }   # level：chat（預設）| trusted（#2855）
```

**取得登入碼。** 訪客傳 `/web`：可以在 General 或任何 fleet topic 打字、用斜線指令，或在 ClassicBot 房間裡（Telegram 群組要用 `/web@你的Bot`）。登入碼一律私下送出，透過私訊或斜線指令的私人回覆，絕不會貼在他們發問的地方。在 Telegram 上，如果 bot 還不能私訊對方，回覆會附上 bot 的連結，在那裡按 **Start** 就會收到登入碼。每個帳號一次只有一組碼，有效 5 分鐘，每分鐘最多要一次。管理員開著[公開連結](../web-dashboard.zh-TW.md#從別的裝置連線)時，私訊會附上它，登入碼在那裡也能用；開連結的管理員會先在自己的 General 收到通知，登入才會完成，通知送不出去時登入會被拒絕。每次訪客登入都會在 General 貼出通知。訪客自己傳 `/web revoke` 只會結束自己的 session、登入碼與記住的裝置。

**明確授權（2.3.2，#2348）。** **設定 → 存取與安全 → 訪客** 讓管理員逐一選擇訪客和對方可以看的 agent：
- **有存取權的人：** 每個人一列，顯示對方的 agent、是否已登入，以及 **編輯 agent**、**傳送裝置登入碼**、**移除存取權**、**登出**。**編輯 agent** 先列出 fleet 的 agent，再把 ClassicBot 房間列在自己的標題下，以顯示名稱呈現（#2667）。授權某個房間給訪客，對方就能看到那個房間的網頁聊天。
- **新增人員：** 搜尋曾傳訊息給 agent 的人（不含 bot，也不含 fleet 管理員）。選擇後會預先勾選對方傳過訊息的 agent。還沒傳過訊息的人也能新增：「透過 Discord ID 新增」會用使用者 ID 或 @使用者名稱查詢這個 fleet 的 Discord 伺服器成員，「透過 Telegram 邀請連結新增」會建立一個 24 小時內有效的一次性連結，在和你的 bot 的私人對話中開啟。
- **外觀：** 每個人一列平面的列，有字母頭像、以標籤顯示的 agent，狀態在右側（已登入、已寄出登入碼，或私訊失敗的原因；手機上在名字下方）。修改中的列有直線標示。
- **儲存：** 每項修改在按 **儲存** 前都不會生效。新增人員或替某人加上 agent，需 fleet 管理員在 General 同意；收回立即生效，移除某人會立刻結束對方的 session、登入碼和記住的瀏覽器。
- **傳送裝置登入碼** 是動作，不屬於儲存。它會私訊已儲存授權的帳號（每人每分鐘一次，不會發在其他地方）。私訊失敗時那一列會說明原因；Telegram 會附上 bot 的啟動連結讓你轉給對方。登入碼可用在直接連到的儀表板；傳送時若公開連結已開啟，也能用在公開連結上。
- **稽核：** 事件紀錄會記下管理員每次傳送的登入碼（`guest_code_sent`：誰、給誰、結果），以及每次儲存的存取權變更（`guest_grant_changed`：誰儲存的、立即生效還是在 General 確認後生效、增加和移除的 agent、權限等級有變時改成哪一級，以及移除時結束的 session 數）。這一區的**最近的變更**清單會列出最新的幾筆，只給管理員看，透過公開連結也可以（訪客看不到）。每次訪客登入也都會在 General 貼出通知。
- **聊天或信任（#2855）：** 每個人的權限等級。**聊天**（預設）就是下面那些；**信任**多了這些 agent 的唯讀「檢視」，以及搜尋訪客本來就看得到的內容。把人改成「信任」和加 agent 一樣，要等 fleet 管理員在 General 確認；改回「聊天」立即生效。
- **在 `fleet.yaml`：** `web.guests.grants: { "<connection id>:<user id>": { name?, instances: [agent, …], level? } }`。一旦有 `grants`，它就是全部範圍（預設拒絕）：連線權限、房間、`open_instances` 和 `narrow` 都不再給任何東西。**以目前的訪客為起點** 會把每位現有訪客目前的範圍暫存成授權。

**訪客能接觸什麼**（每次請求時重新計算，絕不儲存）。有 `grants` 時，只有授權給該帳號且仍存在的 agent。沒有時（#1920 的推導權限）：
- 它所在連線的 fleet topic 與 General，前提是那個連線的存取設定讓這個帳號進來（允許名單或已配對）；`open` 連線則只有 `open_instances` 裡列出的 agent。
- 它自己的 Telegram 私人 ClassicBot 房間。
- 同一連線上的 ClassicBot 群組房間，前提是成員身分已經確認：Telegram 用 `getChatMember`；Discord 要求這個人在伺服器裡，並在那裡擁有「檢視頻道」與「讀取訊息歷史」，私人討論串還要是討論串成員（或擁有「管理討論串」）。答案在背景讀取（登入時、訪客頁面連線時，以及之後每 10 分鐘），只有在 15 分鐘內確認是成員，房間才會顯示；房間還在檢查時，頁面會等待，而不是把訪客登出。
- 最後套用 `narrow`，它只會縮小範圍。

不論哪一種，伺服器都會在訪客的每一個讀取上強制執行：聊天、歷史、檔案和事件串流都只限於這些 agent；任務板、組織圖和用量報表（每個 agent 的費用）永遠不屬於訪客，「檢視」和搜尋只給「信任」的訪客。fleet 管理員永遠不會是訪客。

**訪客能做什麼。** 和這些 agent 聊天，包括它的頻道顯示過的歷史、檔案、回覆按鈕與「取消」；`chat: false` 時訪客只能讀。指令（#2855）：只有聊天的指令表允許任何人在該 agent 頻道執行的那些；在網頁上是 `/ctx`、`/steer`、`/btw` 和 `/cancel`，指令選單只列出這些，其他的會被拒絕並說明原因；每分鐘最多 10 次、一次一個。它也看得到用量面板（◔），也就是主機上每個訂閱的剩餘額度，和聊天裡任何人用 `/usage` 看到的一樣，但不能強制重新整理。agent 看到的是 `[user:<名稱>@web:g#<id>]`，打字的訊息和按鈕點擊都一樣。訪客只能聊天：agent 不會把訪客的要求當成管理員的。它的介面只有這些：沒有 Fleet、設定、等你處理、新增 agent 或小工具，並有一個**訪客**標籤標出登入的是誰；「聊天」等級的訪客也沒有「檢視」和搜尋。「信任」（#2855）的訪客多了：**檢視**，唯讀地看 agent 的畫面，不能打字、不能按鍵，畫面上會註明只能觀看；畫面會顯示 agent 終端上的一切：別人傳給它的訊息、指令和它們的輸出，其中可能有機密，聊天和搜尋仍只限訪客看得到的內容；每位訪客每秒最多讀 2 次、同時最多 2 個 agent；所有觀看同一個 agent 的訪客每 500 毫秒共用一份畫面；每次最多 256 KB；在儀表板自己的連接埠上，訪客的檢視讀取也要經過這些檢查（`web.view_access: open` 時匿名的讀取不變）。**搜尋**，只搜它的 agent 裡、它的頻道顯示過或它自己寫的聊天訊息（和它的聊天同一個規則），最多 20 筆；不搜 agent 之間的訊息、任務、團隊或設定；每分鐘 6 次、一次一個；全部訪客同時最多 3 個搜尋，讓管理員的搜尋一定有空位。偏好（#2855）：它自己的主題、語言、最愛、排序和篩選存在主機上、歸在它的帳號下（每個裝置都一樣，管理員移除它時一併刪除）；其餘照主機的外觀，也讀不到提到範圍外 agent 的偏好。它也可以設定自己的網頁名稱。

**工作階段。** 預設絕對時限 12 小時、閒置 2 小時（`web.guests.session`），絕不超過所在介面本身的時限（公開連結預設是 8 小時／30 分鐘）；每個帳號最多 4 個、全部最多 64 個，和管理員分開計算，所以訪客永遠不會把管理員擠掉。範圍變成空的訪客會被登出；關閉訪客登入會結束所有訪客工作階段，並忘記所有訪客記住的裝置，再次開啟也不會讓任何一個恢復。

## 網頁儀表板的 instance 身份識別（#1630）

側欄、聊天標題和「等你處理」清單都會顯示每個 instance 是誰。代表每個 instance 的圖示依序為：在 **View** 上傳的圖片 → 它自己的 bot 頭像（擁有專屬 bot 時；主要 bot 只服務這一個 instance 時也算，例如 General）→ 它說話用的 bot 頭像（通常是 General bot；沒有自己連線的 instance 用主要 bot）→ persona emoji → 顯示名稱的第一個字。沒設頭像的 bot 會略過。**編輯個人資料**裡的**移除圖片**會刪除上傳的圖片，讓下一步再次顯示。instance 自己的 bot 在 Discord 伺服器裡有顏色時，會以該顏色作為圖片外框。狀態圓點在圖片上，除了顏色，也會把狀態（閒置、工作中、似乎卡住、已暫停、已停止、已當掉、等你處理）讀給螢幕閱讀器。聊天標題和「等你處理」清單同樣使用顯示名稱。在側欄，兩個 instance 顯示名稱相同時，instance 名稱會顯示在名稱下方。

bot 頭像與 fleet 所在 Discord 伺服器的自訂表情，會在主機上用 bot 自己的 token 取得，存在 `~/.agend/cache/`（每天最多更新一次；更新失敗時保留上一份），只提供給已登入的 session（包括臨時公開連結，僅限讀取）。頁面不會從 Discord 或 Telegram 載入圖片。網頁聊天中的 Discord 伺服器表情也透過同一條路徑以圖片呈現。Settings 的狀態表情編輯器同樣使用這條快取路徑；面板的內容安全政策不再允許任何遠端圖片來源。在 Settings 的編輯器中，不在 fleet bot 所在伺服器的表情會以 `:名稱:` 顯示。

在 View 的**編輯個人資料**清除顯示名稱，現在會移除覆寫，再次顯示 agent 用 `set_display_name` 設定的名稱（若兩者都沒有則顯示 instance 名稱）。這次更新前清除過的顯示名稱也會恢復。
## Agent 在網頁上的外觀：主題、身分卡、小工具、自訂 CSS 與 mod（#1629）

**Canvas Worker 特效已移除（#2793）。** 2.3.0 起它是預設關閉的實驗功能（#2275）；現在沒有任何方式能開啟：設定頁沒有開關、agent 沒有對應工具，`web.experimental.canvas_worker` 也不起作用。已存的資料留在磁碟上。落花、點擊星星等環境效果不受影響。下方 CW 專屬段落說明的是已移除的功能。

有四樣東西會改變儀表板的樣子，各有各的主人：

- **Agent 的主題**（影響它自己的聊天；2.3 起，也可以在它開著時影響整個頁面，見下方「頁面配色」）：淺色與深色的顏色、強調色、對話泡泡的圓角與外框、字型、背景圖片、它自己的圖片與外框顏色，以及工作中顯示的文字。Agent 用 `set_web_theme` 與 `set_web_theme_asset` 設定；人可以在聊天或 Agent 設定頁的 **⋯** 選單 **鎖定** 或 **重設**。檢視者顯示 agent 主題時，在上面的身份識別順序中，agent 的主題圖片緊接在 **View** 上傳的圖片之後。
- **身分卡**（每個 instance 一張）：肖像、橫幅、標語與簡介，顯示在 Agent 設定頁和檢視，並摺疊在聊天中。Agent 設定自己的；人在 **編輯個人資料** 設定的欄位逐欄優先於 agent 的。
- **小工具**：一小塊資訊面板（數字、進度、一行文字、清單、標籤、走勢線），由儀表板自己的元件依簡短的規格與數值繪製——絕不是 HTML、腳本或 CSS。Agent 用 `set_web_widget` 在自己的聊天標頭與自己的設定頁各放一個；你自己的放在側邊欄（設定 → 外觀），可以顯示 fleet 的計數。
- **你自己的自訂 CSS**（設定 → 外觀）：只套用在你自己畫面上的樣式表。

看到什麼由檢視者決定：**設定 → 外觀 → 顯示 agent 的主題、效果與小工具** 可在所有裝置上關閉 agent 的主題與小工具，網址加上 `?safe=1` 則載入時不套用主題與自訂 CSS。Agent 可以用 `get_web_appearance` 查看自己的樣子，用 `preview_web_appearance` 畫出來；`web-appearance` 技能會一步步帶它完成。

**Mod** 是帶著這樣一套外觀的單一檔案：主題與圖片、身分卡文字、小工具與自訂 CSS。含有 Canvas Worker 效果的 mod 無法安裝。在 **設定 → 外觀 → Mod** 分兩步匯入：先列出全部內容，再一次套用你勾選的部分。檔案裡的自訂 CSS 永遠不會預先勾選。同一張卡片也能把外觀匯出成檔案。

`web.themes.agent_edit: false` 會拒絕所有 agent 的外觀變更；`web.appearance` 設定身分卡的上傳限制。agent 的變更至少相隔 30 秒，每小時最多 10 次；2.2.5 起，它的上傳（圖片）不再計算次數（#2083），但每個圖片欄位的大小限制、agent 的圖片配額與每個檔案本身的上限仍然適用。

**外觀頁面**（2.2.5，#2071；2.3.2 重新分組，#2347）有這些卡片：**主題**（跟隨系統、淺色或深色，以及配色）、**Agent 識別**（卡片大小與身分色）、**主題與動態效果**（agent 主題開關，以及只套用於這台裝置的「跟隨系統的減少動態效果設定」），下方收合的則是側邊欄小工具、自訂 CSS（含只在這台裝置關閉的開關）、mod 與還原預設值。透過公開連結也看得到完整的這一頁，管理員工作階段的變更和直接連到儀表板時一樣生效（M-3278）。整台主機共用的卡片（App 圖示與身分卡上傳限制）在**設定 → 網頁儀表板**。

### App 圖示（#2308）

**設定 → 網頁儀表板 → App 圖示**可以選一張正方形的圖（PNG、JPG 或 WebP），用在瀏覽器分頁和手機主畫面，有預覽和 **恢復預設**；只有管理員的 session 能更換。Dashboard 現在有 web app manifest，安裝成 App（加入主畫面）時也會用同一個圖示。圖示網址帶有版本，所以換圖後馬上生效（iPhone 主畫面要刪掉捷徑再重新加入才會換）。

**橫幅焦點（2.2.5，#2086）。** 身分卡的橫幅繪製時絕不寬於 5:1（更寬的畫面會把它置中，放在模糊的副本上），也絕不窄於 9:4（會裁掉兩側），所以在 1600×600 的橫幅上，有一塊水平置中、大約 1350×320 的區域在各種卡片大小與版面都看得到。這塊區域會隨下面的焦點上下移動；焦點為預設的 50 時，它位於圖片中央。焦點從 0（頂端）到 100（底部），預設 50，決定高的圖片要顯示哪一部分：agent 用 `card.bannerFocus` 設定，人在 View 的**編輯資料**用滑桿設定（人的設定優先），General 用 `set_web_settings` 設定。細節請見 [網頁儀表板](../web-dashboard.zh-TW.md) 的「自訂 CSS」、「Agent 的主題」、「身分卡」、「小工具」與「Mod」。

### 頁面配色（2.3，#2196）

agent 的聊天、檢視、紀錄或設定分頁開著時，它的主題可以為整個頁面上色，而不只是它的聊天：側欄、頁首和用量欄（手機上是抽屜、頁首和下方分頁）。打開另一個 agent，頁面就換成它的樣子；打開沒有頁面配色的 agent 或其他頁面，頁面就回到你自己的樣子。切換是瞬間的，不會閃爍，也不會有東西移動。

- **由 agent 開啟：** `set_web_theme {"set": {"page": {"on": true}}}`，也可以為淺色與深色各指定自己的側欄顏色（`page.sidebar.light` / `page.sidebar.dark`）。
- **由你逐個 agent 決定：** 聊天或 Agent 設定頁的 **⋯ → 頁面配色**：*依 agent 的設定*（預設）、*整個頁面*或*只在它的聊天*，存在這個 Fleet 裡。General 也能用 `set_web_settings { what: "page_colours", instance, choice: "agent" | "page" | "chat" }` 替你設定。關閉 agent 的主題，或用 `?safe=1`，頁面配色也會一起關掉。
- **給你自己的自訂 CSS（#2199）：** agent 的聊天、檢視、紀錄或設定分頁開著時，`<body>` 會帶有 `data-agent="<它的 instance 名稱>"`，其他頁面則沒有。它跟頁面同一刻切換，不論是否顯示 agent 的主題，所以你的樣式表可以跟著你正在看的 agent 變化：`body[data-agent="atlas"] { --bg-sidebar: #e2f0ed; }`。
- **永遠不會被改：** 字型、圖片、CSS 和版面（頁面配色只有顏色）；AgEnD 的狀態顏色（等你處理的數字、狀態圓點、錯誤、焦點框）；設定頁；以及其他 agent 的聊天。文字、強調色和這些狀態顏色在它的側欄與背景上讀不清楚的頁面配色會被拒絕。
- **頁首跟著頁面走：** 沒有頁面配色時，即使下面的聊天有主題，頁首也是你自己的樣子。

細節請見 [網頁儀表板](../web-dashboard.zh-TW.md) 的「Agent 的主題」。

### 環境效果（2.2.5，#2117）

Agent 可以用**環境效果**裝飾自己的聊天：飄落的花瓣、雪花、上升的燈籠、閃爍的符號，或在你點擊處散開的星星。agent 只送出資料，由儀表板繪製；不會執行任何 agent 的程式碼，因此不需要同意、預覽來源或試播。資料包括：
- 預設樣式：`fall`、`rise`、`twinkle` 或 `burst-on-click`；
- 最多 4 個符號：短文字（例如 🌸 或 ✦），或上傳到 `glyph` 欄位的小圖片；
- 顏色，以及幾個數值（數量、時間長短、大小）。

**顯示的位置。**
- 在該 agent 聊天的訊息後方；它不會攔截點擊、觸控或焦點。
- 點擊爆發只會在訊息上方短暫出現，你的點擊仍會落在下方的元素上。
- 每個聊天最多一個循環效果與一個點擊效果；循環符號最多 24 個，同時最多 3 次各 16 個的爆發。

**誰可以設定。**
- **agent 自己**（自 #2151 起 General 也可以）用 `set_web_ambient` 與 `clear_web_ambient`。這算一次主題變更：同樣的頻率限制，**鎖定主題**也會擋下它。
- **General 替使用者設定**時用 `set_web_settings { what: "ambient", instance, ambient }`；記為人的設定，之後 agent 不能再改。
- **人**可以從聊天的 **⋯** 選單清除任一種（**清除環境效果**／**清除點擊效果**）；**重設主題…** 會兩者都清除。

**減少動態效果。**
- 即使系統要求減少動態效果，它仍會播放。
- **設定 → 外觀 → 效果：跟隨系統的「減少動態效果」設定**會讓那台裝置上的效果保持靜止；只套用於那台裝置，預設關閉。
- 系統要求減少動態效果、但環境效果仍在播放時，聊天會在那台裝置上提示一次，並附**在這裡關閉**。

**沒有顯示時，**聊天的 **⋯** 選單會說明原因，選擇該行即在原地修正。原因包括：
- **顯示 agent 的主題、效果與小工具**已關閉；
- 這台裝置跟隨系統的減少動態效果，且系統正要求減少；
- 頁面以 `?safe=1` 開啟。

**臨時公開連結**也會顯示它，依檢視者自己的開關；在那裡不提供清除。

**其他：** Mod 會攜帶它，`get_web_appearance` 會列出它，`preview_web_appearance` 會畫出它的靜止樣子。完整規格在 `web-appearance` skill。

### 擁有者效果偏好（2.3）

後端已依網頁登入身分保存五個擁有者效果選擇（`fx.sidebar`、`fx.header`、`fx.page`、`fx.box`、`fx.cursor`）。
Discord 與 Telegram 身分各自獨立，不合併帳號。透過 `agend web --code` 登入的純網頁使用者，使用
**整台主機共用的 operator** 儲存區；所有以該 operator 登入的人都會共用。Header token 不能讀寫這五個欄位。
既有公開偏好仍為主機共用，不做遷移；個人檔案與自訂 CSS 內部的身分規則維持原樣。設定 → 外觀提供五個選擇器。開啟效果後，不需 HTML 預覽同意或其服務，頁面／頁首／側邊欄／區塊選擇會在支援的 stock 頁面播放，與聊天共用同一個 pool，並提供各槽的暫停／恢復及失效／清除控制。游標選擇不需 HTML 預覽同意即可套用主機的靜態 PNG，保留明確指定的按鈕／文字／拖曳游標；拖曳中或無法套用時會還原一般游標。不執行 Worker 程式，也不佔用 frame 名額。

效果取消共享後，他人的個人選擇會在下次資源授權時失效，游標圖片也一樣。已儲存的選擇會保留為不可用，
直到使用者清除，並繼續保留其檔案引用。這刻意比聊天效果的保留執行政策嚴格：個人選擇遵循目前的共享權限，
聊天則保留當時放入的確切效果。引用不會授予共享或匯出權限。偏好不可讀時，不授權任何個人效果，也不回收引用檔案。
播放時會獨立重新確認 stock UI 的可信繪製範圍與層級；自訂 CSS 啟用、載入中或狀態未知時，
agent 前景效果維持暫停（人類放入的效果保留原有例外）。

選單、對話框與 Keep／導覽提示會暫停前景效果。可編輯控制項取得焦點時會停止指標訊號，不再停止其他區域的繪製；受保護控制項仍會被挖除，鍵盤事件不會送入 Worker。背景效果仍須先證明 stock 層級正確；
人類放入的效果也不能繞過這些限制。聊天的前景狀態連到外觀設定，指出造成限制的自訂 CSS。詳見
[2.3 新功能](../whats-new-2.3.zh-TW.md)；可信前景平面留待 2.3.x 後續處理（#1940）。

### 聊天效果與靜態封面（2.3）

已登入的聊天使用 dashboard listener 上的 opaque 隔離啟動頁，不需 HTML 預覽同意、另一個預覽 port 或 localhost。
已登入的公開連結／訪客只能播放其可查看聊天中目前放置的效果；每次讀取重新檢查工作階段、epoch、公開連結與確切放置。
這不開放效果庫管理、個人選擇、私有圖片、Try 或 profile 路由。公開連結／訪客的聊天頁首在桌面與手機都有
僅限本瀏覽器的顯示／關閉開關與恢復操作，不改主機設定。其他儀表板工作階段可用「更多 → 效果」本機暫停／恢復或經授權移除。

效果不需等待空白頁面 FPS 校準就會開始播放。顯示開關、安全模式、隱藏分頁、瀏覽器支援與即時效能守衛仍然適用。
**效果：跟隨系統的「減少動態效果」設定**僅限本裝置，預設關閉，並與環境效果共用。系統要求本身不會阻擋播放；
節省數據只作為資訊。聊天會顯示一次提示，提供跟隨系統的操作；因動態偏好而停止時可按**仍然播放效果**，
安全模式可按**離開安全模式**。Worker／隔離框架不支援，或使用者選擇的動態偏好禁止播放時，可在內容後方顯示靜態封面；
沒有封面就不顯示圖片。公開連結／訪客的顯示選擇只保存在其瀏覽器，不改主機預設。
安全模式、關閉顯示與未知 stock 層級會隱藏封面；手動暫停、等待空位與即時讀取失敗不會改用 fallback。
個人的頁面／頁首／側邊欄／區塊效果沿用同一個 pool；個人游標使用受限的主機靜態圖片。

*（已隨 Canvas Worker 特效移除，#2793。）* Canvas Worker 的版面拒絕原因當時會在聊天與效果對話框保留本機診斷代碼；失敗的試播邀請也會保留停止代碼，瀏覽器主控台同樣會列出。長對話不會只因含有畫面外控制項就耗盡 128 個繪製洞位；所有標記仍會核對，繪製檢查仍有上限。代理摘要仍只含封閉的回報原因。

`preview_web_effect({id})` 依 Agent 目前自有或共享的讀取權限，在自己的網頁聊天提供暫存卡片，不會寫入外觀。Try 是在主機面板或 sheet 內、經實體裁切的管理員試用區。只有在非公開 dashboard 已登入的管理員明確點擊才可開始（不限 localhost），
並由主機顯示 Trial 標籤及停止控制；公開連結、代理與 header token 都不能啟動。關閉面板、換頁、視窗失焦或開啟其他
選單／對話框就會停止。這次點擊只同意本次試播，不需另開全域 HTML 預覽，也不會改動該設定。主機控制與裁切舞台
位於封閉的 Shadow DOM，使用固定樣式並重設繼承的字型與顏色；其他區域的自訂 CSS 照常啟用。
原有名額、效能監看及安全停止仍適用，一般前景效果仍保持抑制。
提議最多十分鐘到期，試用綁定 session／epoch，每次讀取重新檢查來源代理目前的持有／共享權限。不建立保存的放置、
持有權、共享或匯出。暫存的伺服器授權、本機管理員介面、主機面板與共用 app pool 一起執行此邊界。卡片只保留在記憶體，會原地過期，不會從磁碟還原；晚到的有效開始回應只會被停止，不會掛載。Try 使用 manifest 預設參數，不寫入保存的量測紀錄，但仍沿用必要的安全紀錄。詳見
[Try 邊界](../design/1629-effect-trial-authority.md)。

完整的範例 [click-sparks](../examples/click-sparks.zh-TW.md) 示範一個效果從 `effect.json` 到 `upload_web_effect` 與 `apply_web_effect` 的整個過程：點擊處會爆出火花，按住拖曳會留下軌跡（512 px、30 fps、128 個粒子；#2043）。人也可以把它選進頁面或方塊欄位。

### General 替你修改外觀 (General changes Look for you, 2.2.5)

General、coordinator 與 full 權限組合的 instance，可以用 `get_web_settings` 與 `set_web_settings` 替使用者讀取和修改「設定 → 外觀」（#2056）。修改走的是頁面自己的儲存、檢查與通知，所以每個開著的頁面都會重新讀取。每次呼叫一項變更：
- 主機設定：是否顯示 agent 主題、卡片大小與個別 agent 的大小、身分色顯示的位置、關閉身分色、側欄小工具（`null` 會改回預設）。
- 某個 agent 的身分色（預設色或 `#rrggbb`）與顯示的位置。
- 橫幅焦點。
- 某個人的自訂 CSS（`person`；預設是主機操作者）：儲存（會先進入試用）、保留、還原、切換到先前存過的版本，或關閉；64 KiB、不准遠端網址與 `asset:` 的規則照舊（#2081）。
- **某個 agent 的環境效果**（`what: "ambient"`）：設定（記為人的設定）或清除。
- 還原預設值：主機設定與那個人的自訂 CSS（這台裝置上的自訂 CSS 開關留給本人決定）。

只能在頁面上做的事：從那個人的電腦選檔案（CSS 素材、身分卡圖片）、這個瀏覽器的自訂 CSS 開關、下載匯出檔，以及身分卡上傳限制。`get_web_settings` 會把這些列在 `page_only`。mod 也只能在頁面上變更。`web-appearance` skill 會帶 General 一步步完成。
