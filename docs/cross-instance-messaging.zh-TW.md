# Cross-Instance Messaging & Peer-to-Peer Collaboration

Instance 之間、以及外部 CLI session 與 fleet 的 instance 之間的通訊機制。每個 instance 都是對等 peer，可以依名稱傳訊給其他 instance。其他能做什麼要看它的工具組（tool profile）：`minimal` 工具組不能用 `list_instances` 列出其他 instance，也只有較大的工具組才能喚醒、建立或啟動 instance，見下文。（[English](cross-instance-messaging.md)）

## MCP Tools

### `list_instances`

列出 fleet 所有的 instance（含狀態和工作目錄），以及連上來的外部 session（`external_sessions`）。輸出有三層，超過預算就自動降一層：完整版 → 精簡版（沒有描述、工作目錄和 topic ID，詳情用 `describe_instance` 看）→ 計數版。篩選用 `{tags, backend, status, name, credential_profile}`。

```
→ list_instances()
← { instances: [
    { name: "blog", status: "running", working_directory: "~/Documents/Hack/blog", backend: "claude-code", ... }
  ],
  external_sessions: [ { name: "external-myproject-1234", type: "session", host: "blog" } ] }
```

### `send_to_instance` — fire-and-queue

訊息交給 fleet 就立即回覆，不等送達。回傳是**受理收據**，不是送達證明：

```
→ send_to_instance({ instance_name: "blog", message: "幫我 review 這個 diff" })
← { sent: true, queued: true, delivery_id: "…", operation_id: "…" }
```

- `operation_id` 由 MCP server 為每次呼叫產生，不能自己指定。只有你有帶 `correlation_id` 時才會回傳它。有需要知道的事時會多一個 `warning`。
- 加上 `detail: true`，收據還會有 `target`、`target_state`、`delivery_state`、`durable`、`duplicate`、correlation ID（沒帶時是替你產生的那個），以及適用時才有的 `waking`、`forwards` 和 `delivery_mode`。
- `sent: true, queued: true` 只代表 fleet 收下了。送達與否查 `delivery_status`（用 `delivery_id` 或 `operation_id`）。
- `queued ≠ delivered`：投遞是背景進行的（見下文 durable outbox）。狀態 `uncertain` 表示 fleet 無法確認到底送達沒。**不要盲目重送**，先查 `delivery_status`。
- 目標已停止會回錯誤並提示用 `start_instance()`（如果你有這個工具，worker 工具組沒有）。目標當掉時，錯誤會說要先重啟它。

### `delivery_status`

查一則跨 instance 訊息的投遞狀態：`queued`、`delivering`、`submission_started`、`reconciliation_pending`、`retry_wait`、`delivered`、`failed`、`uncertain` 或 `cancelled`。`uncertain` 時以這裡的答案為準，不要重送。

- 訊息還在等（`queued` 或 `retry_wait`）時，`waiting_reason` 會說明目標為什麼沒接收（例如「CLI 看起來卡住了。」，#1641）。沒有這個欄位就表示只是排在後面。
- 加上 `detail: true` 還會有 `delivery_mode`（`steer`／`idle_queue`）、`submission_mode`，以及 `consumed_at`／`consumed_via`：CLI 的 transcript 顯示它真的取用了這則訊息的時間與方式（`turn`／`mid_turn`，#1201）。「已收進輸入」不等於「已讀」。

Grok 的一般閒置投遞（`idle_submit`）也會在背景核對這次啟動指定的工作階段：只有在同一個工作階段裡、投遞前檢查點之後、以該則訊息開頭標記起頭的結構化使用者輸入，才會把 `uncertain` 升為 `delivered`。模型答覆、未送出的草稿、另一個工作階段或原樣貼上都不是證據。核對最多持續 30 分鐘，instance 停止、暫停或重新產生時就結束。它不會重送：沒有證據就維持 `uncertain`。

### `start_instance` / `create_instance` / `restart_instance` / `wake_instance`

喚醒、建立、重啟 instance。只有較大的工具組才有這些動作：

- `worker` 完全沒有（只有 `reply`、`send_to_instance`、`report_result` 等協作工具）。
- `general`、`coordinator` 與 `full` 全都有，也有其他編排工具。

沒有這個工具的工具組會被直接拒絕，並說明它是 coordinator 的工具。所以「每個 peer 都能喚醒或建立別人」是錯的，先確認自己的工具組。

## 訊息流程（fire-and-queue）

```
發送方 CLI                        Fleet                        接收方 CLI
     │                              │                                │
     │  send_to_instance            │                                │
     │  (MCP tool call)             │                                │
     │ ───────────────────────────►│  受理 → 寫入 durable outbox     │
     │                              │                                │
     │  { sent: true, queued: true, │  背景按 target lane 投遞        │
     │    delivery_id, … }          │  (FIFO；重啟後對帳續投)         │
     │◄───────────────────────────│                                │
     │                              │  daemon pane 注入訊息           │
     │                              │ ──────────────────────────────►│
```

**回覆義務。** 帶有 `requires_reply` 和 `correlation_id` 的訊息，不論 `request_kind` 是什麼，都會讓收件者有回覆義務。收件者在同一個 `correlation_id` 上回傳的任何訊息都會結案，通常是 `report_result`。不帶這個 `correlation_id` 的訊息可能只是進度或另一項工作，不會關閉舊請求。每個未結案的請求，收件者會在閒置後、經過 60 秒緩衝收到一次提醒。回覆義務在上次詢問的 24 小時後到期。到期不取消工作、不重送原訊息，只會記在紀錄裡。需要更長期限時可設定 `defaults.reply_obligation_ttl_hours`（見[設定說明](configuration.zh-TW.md)）。

同一個寄件者、同一個收件者、同一個 `correlation_id` 的訊息算同一串（例如一個 PR、一項工作）。同一串的訊息都會送到，照送出的順序：較新的一則會排在還沒送出的舊訊息後面，不會取代它。新訊息若要取代舊的，請在內容裡寫明。同一串更新請沿用同一個 `correlation_id`。只有排程的靜默提醒例外：同一個排程較新的一次，會取代還沒開始送的舊的那次。

## 原始訊息與授權驗證

使用 `forwards` 明確授權下一個收件者查原始的已投遞訊息（最多 16 個 ID）。每一跳都要再授權一次。使用者授權的標頭是 `[hid:hmsg-…]`：把那個原樣的 `hmsg-…` 值當作 `message_id` 傳給 `delivery_status`（`verification_id` 是同一個值的舊名稱）。平台的 `message_id` 留給回覆和反應。詳見[使用者授權驗證](delivery-verification.zh-TW.md)與 [English guide](delivery-verification.md)。

完整的驗證證據必須用 `delivery_status {message_id: ID, detail: true}` 取得（CLI：`agend-agent delivery-status --detail --message-id ID`）。精簡摘錄和 `content_includes` 比對都無法確立原始訊息的完整意圖，也不能取代完整的合併關卡證據。既有的 ACL、proof、actor 和目前授權檢查仍然必須做。不要把含有機密的原始訊息寫進紀錄。

## Durable outbox

跨 instance 訊息先寫進本機 outbox 再投遞，所以 daemon 重啟不會弄丟已受理的訊息：

- 同一目標保證 FIFO。重啟後，`delivering` 和 `retry_wait` 的列恢復為 `queued` 續投。已經開始送出的列會變成 `reconciliation_pending` 先對帳，**絕不盲目重播**。
- 每則訊息有 `operation_id`（MCP server 為這次呼叫產生）與 `delivery_id`（fleet 配發）。同一次呼叫在 AgEnD 內部送到 fleet 兩次時（例如重新連線後重試），fleet 會依 `operation_id` 認出是重複（加上 `detail: true` 才看得到 `duplicate: true`），不會投遞兩次。新的 `send_to_instance` 呼叫就是新訊息，再呼叫一次就會再送一次。不確定訊息有沒有送出時，請改查 `delivery_status`。
- `delivery_status` 是唯一的狀態權威。`uncertain` 是誠實的「不知道」，不是失敗。

## Topic 通知

每個 instance 的 `cross_instance_visibility`（`full`、`summary` 或 `hidden`，預設 `full`）決定它的 topic 顯示多少跨 instance 訊息。`full` 時（在 `src/cross-instance-notice.ts` 產生）：

- **Target topic**：`task`／`query` 貼全文，`report`／`update` **靜默**（不貼），其他只貼 100 字預覽（或 `task_summary`）。General 的 topic 永遠跳過（保持 General 乾淨），目標是外部 session 時也跳過。
- **Sender topic**：貼完整的送出訊息，讓使用者看到 agent 發了什麼。寄件者的可見度是 `hidden` 或寄件者是 General 時跳過。
- 通知標籤為 `sender → target`。訊息本體仍經由 daemon pane 投遞，通知只是可見性。

訊息本體的 meta（給 pane 內的 agent 看的 envelope）：`chat_id` 為空字串，`message_id` 形如 `xmsg-…`，`user`／`user_id` 為 `instance:<sender>`，`from_instance` 為發送方機器名（回覆目標以此為準）。寄件者有顯示名稱時會多一個 `from_display`。

## Session Identity（Env Var Layering）

MCP server 連線時自報 session 名，daemon 據此路由。`AGEND_SOCKET_PATH` 必填，沒設則 MCP server 直接結束。

身份優先順序：

```
AGEND_INSTANCE_NAME → AGEND_SESSION_NAME → external-<basename(cwd)>-<pid>
```

| 優先級 | Env Var | 誰設定 |
|---|---|---|
| 1 | `AGEND_INSTANCE_NAME` | Daemon 經 tmux 環境注入（內部 session） |
| 2 | `AGEND_SESSION_NAME` | `.mcp.json` 的 env（外部 session 自取，可選） |
| 3 | (fallback) | 工作目錄 + PID 自動產生（同目錄多 session 不會撞名） |

Fleet manager 維護 `sessionRegistry: Map<sessionName, instanceName>`。`mcp_ready` 帶來的 session 名不是 instance 名時，記為外部 session，會出現在 `list_instances` 的 `external_sessions`。MCP server 本身只提供工具（tool-only），inbound 投遞走 daemon pane，不是 MCP notification。

## Wake coordinator 與投遞 worker

投遞給暫停中 instance 的訊息不會直接喚醒它。`delivery_worker: wake_only`（預設）時，訊息先排隊，由 wake coordinator 在名額允許時喚醒目標，醒了再由共用的投遞流程送出。`delivery_worker: on` 時，per-target worker 保證同一目標一次只有一個投遞者在推進。`delivery_worker`（`off`、`wake_only` 或 `on`）設在 fleet 的 `defaults` 或個別 instance，不是單則訊息能指定的。

## 重啟

二進制是 `agend`（不是 `ccd`）。開發 daemon 功能改完 code：`npm run build`，再 `agend restart` 載入新程式碼（透過 systemd／launchd 重啟服務）。`agend fleet restart --reload` 已淘汰，會改執行 `agend restart`（#2356）。

聊天的 `/restart`（全 fleet、不加 `full`）會在執行中的 fleet process 裡重啟各 instance。它會等每個 instance 安靜 10 秒，整體最多等 **5 分鐘**，超時就強制重啟、不再無限等。開始與完成通知會發到 General topic。
