# 設定參考

## YAML 損壞時的恢復

AgEnD 會把 `fleet.yaml` 與 `classicBot.yaml` 最近五份成功載入且有效的原始內容，保存在 `AGEND_HOME/config-history.db`（私人權限 `0600`；可能含有與設定檔相同的機密）。重讀相同內容不會新增版本。YAML 解析錯誤（包括重複鍵）會為該檔案建立一筆 **Needs you**，Fleet 繼續使用先前設定。修正語法後會清除這筆即時編輯警告；`agend reload` 仍讀取磁碟檔案，不會悄悄套用備份。

只有啟動時遇到 YAML 解析錯誤，才會選用同一檔案與路徑最近儲存的有效原始內容。**Needs you** 會顯示檔名、解析錯誤位置與副本時間，另一份設定檔仍正常載入。原檔不會被修復或覆寫。請修正原檔並重新載入設定，結束使用副本。沒有可用副本，或無法讀取歷史資料庫時，啟動會明確失敗（Classic 也不會悄悄遺失房間）。可解析但不符結構規則的設定維持現行驗證政策，不會改用副本；無效內容不會加入歷史。`agend validate` 一律檢查磁碟上的原檔。沒有歷史頁、還原指令或新開關。降級至不支援恢復的版本前，請先修正任何損壞的 YAML。

## Fleet 設定檔

位置：`~/.agend/fleet.yaml`。由 `agend init` 建立或手動編輯。

**YAML 錨點與別名**（`&admins` … `*admins`）可以使用，但每個位置仍各有自己的值：在儀表板「設定」（或 agent 的設定工具）
所做的變更，只會改到它指名的那個位置。那個位置若是別名，會改成它自己的一份；若是錨點，其他位置保留原本的值。
變更沒碰到的錨點維持你寫的樣子。若儲存仍會改到其他位置，就會拒絕並指出會被改到的位置（#2208）。

```yaml
project_roots:
  - ~/Projects

channel:
  type: telegram
  mode: topic
  bot_token_env: AGEND_BOT_TOKEN
  group_id: -1001234567890
  access:
    mode: locked
    allowed_users: [123456789]

defaults:
  backend: claude-code
  tool_set: standard
  cost_guard:
    daily_limit_usd: 50
    warn_at_percentage: 80
    timezone: Asia/Taipei
  daily_summary:
    enabled: true      # 預設關閉；要每日花費摘要才設 true
    hour: 21

instances:
  my-project:
    working_directory: ~/Projects/my-app
    description: "後端 API 開發者"
    model: opus

teams:
  frontend:
    members: [my-project, another-instance]
    description: "前端開發團隊"

health_port: 19280
```

---

## 頂層欄位

| 欄位 | 型別 | 預設 | 說明 |
|------|------|------|------|
| `project_roots` | string[] | `[]` | `create_instance` 可以使用的目錄：每個 root 本身和它底下的目錄。沒有設定或留空時不限制 |
| `channel` | object | — | 單一通訊平台設定；多 bot 請改用 `channels[]` |
| `channels` | ChannelConfig[] | — | 多連線設定陣列。舊的單一 `channel` 會自動轉成一筆連線 |
| `defaults` | object | `{}` | 所有 instance 的預設設定 |
| `instances` | object | `{}` | Instance 定義（key = instance 名稱） |
| `teams` | object | `{}` | 具名 instance 群組，用於精準廣播 |
| `templates` | object | — | 可重複部署的 fleet 模板 |
| `profiles` | object | — | 可供模板引用的 backend/model 預設組合 |
| `health_port` | number | `19280` | HTTP 健康檢查/API 伺服器埠 |
| `fleet_label` | string | 主機名稱 | 這個 fleet 在 `/login` 裡的名稱：附加在 Discord slash 指令說明後面，並顯示在每個 backend 選單下方（`🖥 Fleet：…`）。同一個 guild 裡每個 AgEnD bot 都會註冊自己的 `/login`，而且只控制執行它的那個 fleet——這個標籤用來分辨它們。預設：本機主機名稱；AgEnD home 不是 `~/.agend` 時再加上該目錄名稱 |
| `web` | object | — | `usage_panel: false` 隱藏所有 AI 額度顯示（標題列的 **用量**、右側面板與對話框），並停用 `/api/ai-usage` 與用量報告（預設 `true`）；`usage_report_on_public_link` 讓管理員也能透過公開連結取得用量報告（#2122：最多 400 天、每個 agent 的 token、請求、已送達訊息與依牌價換算的 API 等值；M-3278 起預設 `true`；`false`：只在本機 dashboard 提供；訪客一律拿不到；也可在 **設定 → 網頁儀表板** 的 **透過公開連結提供用量報告** 變更，立即生效）；`office_levels: false` 關閉辦公室等級（#2661：每個 instance 依終身工作量得到的等級；預設 `true`；見 [office.zh-TW.md](office.zh-TW.md#等級)）；`log_tab: true` 開啟每個 instance 的 **紀錄** 分頁：從 agent 自己的對話紀錄即時讀出提示、回覆、工具呼叫與結果、錯誤和 fleet 事件，機密值會遮蔽，公開連結也看得到（預設 `false`：關閉時完全不做任何事；也可在 **設定 → 網頁儀表板** 開啟，開啟需 fleet admin 確認；支援 claude-code 與 codex——kiro 目前只顯示 fleet 事件並說明原因，直到 AgEnD 能證明 kiro instance 所在的對話）；聊天每則回覆上方的活動區塊（#3648）不需要它——依各 agent 自己的 `tool_progress`（見下），只給已登入的管理員，透過公開連結也可以；`log_thinking: true`（預設 `false`）把 agent 的思考加進該區塊（同樣只給管理員，唯讀工作階段與訪客一律不會），並請 Claude Code 在下次啟動時寫出思考摘要（`showThinkingSummaries`，可能改變每一輪的花費；關閉時 AgEnD 不會動 Claude 的設定）；對 `acp` Agent（`cli_adapter: acp`）而言，同一個開關會在該區塊顯示即時思考（文字不會寫入磁碟，也不會送到聊天頻道）；`search` 是儀表板的全域搜尋（#2293），範圍為聊天訊息、跨 instance 訊息與 Task Board 任務。它有自己的索引 `search.db`，放在 AgEnD home，由 worker thread 在 fleet 主迴圈之外建立與維護，存入前遮蔽密鑰；只有管理員工作階段能用，透過臨時公開連結也可以，訪客一律不行：`enabled`（預設 `true`；`false` 不建索引，搜尋立即被拒絕；索引是否建立在 fleet 啟動時決定）、`retention_days`（從 2.3.1 起，未設定與 `0` 都不限天數；正整數 1–3650 仍依天數清理；最多 300,000 筆，超過時先移除最舊的；2.3.0 預設仍是 90 天），`public_link`（預設 `true`；`false` 只在公開連結上關閉搜尋：那裡沒有入口，路由回 404，AgEnD 電腦照常可用）；`web.chat_archive.retention_days` 設定網頁聊天封存（M-3272）：超出 agent 聊天 500 則範圍的訊息會附加到 `workspaces/<instance>/web-chat-archive/`（每月一個檔案），讓頁面能往上捲回去看，保留文字、作者、時間與檔案（M-3281：保存在封存的 `files/` 資料夾，能用硬連結時就連到原檔），舊的按鈕與投票為唯讀（預設未設定或 `0`：全部保留；1–3650 的整數會移除在那麼多天以前就已結束的整個月份，連同其中的檔案；移除 agent 時一併刪除；只限管理員，透過公開連結也可以，訪客一律不行）；`web.chat_archive.files_max_gb` 限制所有 agent 封存訊息的檔案合計大小（GB，以 GiB 計；預設 `5`；可用小數，0–100000；`0` 不保留檔案，只留檔名）：超過時從最舊的檔案開始移除（降到上限的 90%，以便容納之後的檔案），對應的訊息會顯示該檔案已不再保留。網頁聊天仍在顯示的檔案不會被 7 天的收件匣清理刪除，因此訊息進入封存時檔案仍在；封存資料夾內有內容為 `*` 的 `.gitignore`，agent 在工作區執行 `git add -A` 也不會把它加進去。管理員可在 **設定 → 網頁儀表板 → 封存的聊天檔案** 調整上限（透過公開連結也可以）：調高立即生效；調低到低於目前保留的量時，會先詢問並說明大約會移除多少最舊的檔案，確認後才移除。`retention_days` 在那裡以唯讀列出（請在 fleet.yaml 修改後執行 `agend reload`）；`office_share` 是辦公室分享連結（#2636）：給 fleet 以外的人的即時辦公室畫面唯讀連結，不需登入，走它自己的臨時通道，第一個連結建立時啟動、最後一個結束時關閉——`enabled`（預設 `true`；`false` 不提供**分享…**，並在 30 秒內結束所有開啟中的連結）與 `max_hours`（整數小時 1–24，預設 `24`：連結最長的時間；預設 1 小時，最短 15 分鐘）；`page_share` 是頁面分享連結（#2911）：從網頁對話的預覽面板分享單一個 agent 製作的 HTML 頁面，唯讀、限定時間，走辦公室分享連結自己的臨時通道（不會用到 `/web` 連結或它的固定網域）——分享的是頁面的快照，頁面本身的腳本會在觀看者的瀏覽器中執行，在沙箱中且無法連網；但在 `web.preview_cdn` 開啟時建立的連結例外，可載入與預覽相同的 cdnjs / jsDelivr 函式庫（建立連結時決定；之後改變設定不會影響已開啟的連結）；建立與結束分享時會在該 instance 的頻道告知——`enabled`（預設 `true`；`false` 不提供**分享頁面**，並在 30 秒內結束所有開啟中的頁面連結）與 `max_hours`（整數小時 1–24，預設 `24`；預設 1 小時，最短 15 分鐘）；`allowed_hosts: [name, …]` 加入反向代理或轉送使用的 Host 名稱。內建允許 `localhost`、`127.0.0.1`、`[::1]` 與設定的 `hostname`；其餘 Host 回 403，`/login` 瀏覽器終端也使用此清單；`session.local.absolute_hours`／`session.local.idle_hours` 設定直接連到 dashboard（本機、區網、tailnet）時登入可維持多久——登入後幾小時、未使用幾小時（預設 `48`／`48`；`1 ≤ idle_hours ≤ absolute_hours ≤ 720`，可用小數；公開連結的 session 與連結一樣久、最多 8 小時且不超過此期限，預設閒置 30 分鐘——`web.session.public_link.absolute_hours`／`web.session.public_link.idle_minutes`（#3708：1–168 小時、5–1440 分鐘，閒置不超過總時長；預設 `8`／`30`）可以調整，但只在有固定網域（`web.public_link.hostname`）時生效：臨時通道上只能縮短（設得更長會出現警告），而且仍不會超過該帳號自己的期限（管理員看 `web.session.local`，訪客看 `web.guests.session`）；變更不需重啟即生效，改短也會結束已超過新期限的 session；也可在 **設定 → 存取與安全** 修改，延長時需 fleet admin 確認）；`web.view_access: session` 讓 `/view` 也必須登入（預設 `open`；儲存個人資料一律需登入）；`web.notify_login: false` 關閉本機登入通知（預設 `true`；公開登入仍須確認通知送達）；`web.preview: false` 關閉 HTML 預覽（預設 `true`，各裝置仍須自行同意執行）；`web.preview_port` 是 loopback 預覽埠（預設 `health_port + 1`，即 19281）；`web.preview_origin` 是代理到預覽 listener 的獨立來源，須與 dashboard 使用不同主機名稱；`web.chat_copy: false` 不讓瀏覽器保留管理員最近聊天的加密內容，先前保留的內容也無法再讀取（預設 `true`，`agend reload` 後套用）；`web.upload_max_file_mb`／`web.upload_max_total_mb` 設定網頁聊天的上傳上限：單一檔案、以及一則訊息所有檔案合計（整數 MB，1–500；預設 `50`／`100`；單一檔案不會大於整則訊息的上限；透過公開連結時單一檔案最多 95 MB，這是臨時通道的限制；`agend reload` 後下一次上傳就套用）；`themes.agent_edit: false` 拒絕所有 agent 修改自己的網頁主題（預設 `true`：agent 可改自己的，有頻率限制；已存的內容保留，人仍可重設與鎖定）；`appearance` 設定身分卡圖片的上傳限制與每個 agent 的圖片配額：`portrait`／`banner` 各有 `max_width`、`max_height`（px）、`max_kib`，`instance_quota` 有 `files`、`mib`（預設肖像 1024×1536／1536 KiB、橫幅 1600×600／768 KiB、配額 8 個檔案／4 MiB；硬性上下限為肖像 64–2048×64–3072 px、32–4096 KiB，橫幅 64–3200×64–1200 px、32–2048 KiB，配額 2–16 個檔案、1–16 MiB；超出範圍的值會被夾到上下限並發出警告，不會讓 fleet 無法啟動；變更只影響之後的上傳，已存的圖片不會被刪除）；`guests` 是給非管理員的訪客網頁登入（#1920；開啟後，不是 fleet 管理員的人在他本來就能聊天的地方傳 `/web`，就會私下收到一組訪客登入碼，可用於直接連線的 dashboard，以及管理員開啟中的公開連結（訪客透過公開連結登入時，會在開啟連結的管理員的 General 公告）；他只會看到在聊天中本來就能用的 agent，他傳 `/web revoke` 只會登出他自己的訪客 session）：`enabled`（預設 `false`；關閉時所有訪客 session 都會結束）、`chat`（預設 `true`）、`open_instances: { <連線 id>: [instance, …] }`（`open` 連線的訪客只能看到這裡列出的 instance，預設沒有）、`narrow: { "<連線 id>:<使用者 id>": [instance, …] }`（管理員的縮小範圍，只會減少不會增加）、`grants: { "<連線 id>:<使用者 id>": { name?, instances: [instance, …] } }`（#2348：管理員的明確授權，在 **設定 → 存取與安全 → 訪客** 設定；一旦有這個鍵，它就是全部範圍、預設拒絕，推導權限、`open_instances` 和 `narrow` 都不再給任何東西；新增人員或 agent 需 fleet 管理員同意，收回立即生效），以及 `session.absolute_hours`／`session.idle_minutes`（預設 `12`／`120`；1–720 小時、15–43200 分鐘；不會長於該入口本身的期限）；`verified_authority` 決定已登入的網頁 session 送出的訊息，何時在送達收據中帶有該帳號的授權（#1939；agent 會像對待 Discord 或 Telegram 訊息一樣檢查 `web-verified` 收據，並把它的訊息看成 `@web:v`）：符合資格的 session（fleet 管理員本人的帳號、直接連線的 dashboard，或在開啟後的公開連結——見下方的 `named_link` 與 `quick_link`；訪客一律不算）授權一次即可：用 AgEnD 私下傳給該帳號的 `/web` 登入碼登入（私訊、Discord 只有自己看得到的回覆、Telegram 的 `/start web` 私訊：登入當下就完成驗證，私訊會收到「已登入」通知與 **不是我**；#1939 §0.4），或由該帳號在 Discord 或 Telegram 上按卡片確認。之後它送出的訊息就是 `web-verified`，直到過期或被撤銷；過期後要再驗證，就按卡片或用 `/web` 重新登入。`enabled`（預設 `true`：伺服器總開關；預設開啟是因為帳號確認前什麼都不帶授權；關閉時所有網頁授權立即視為無，再打開也不會讓之前給的授權恢復）、`loopback_only`（預設 `false`：區網、tailnet 上的瀏覽器也算；`true`：只有 AgEnD 電腦上的瀏覽器；打開後，之前從區網給的授權視為無，再關掉也不會恢復）、`max_session_hours`（預設 `48`；1–48：一次授權維持多久；之後的訊息照樣送出，只是不帶授權）、`named_link`（自 #1939 §0.4 起預設 `true`，之前為 `false`：透過管理員自己 named tunnel 網域的瀏覽器也能授權；設為 `false` 立即關閉，再開啟需在 General 或主機上確認）與 `quick_link`（自 #2819 起預設 `true`：同樣適用於 `/web` 開出的臨時公開連結；設為 `false` 立即關閉，再開啟同樣需要確認）。`/web revoke` 也會撤銷到目前為止給出的所有網頁授權，而 AgEnD 停止期間把開關關掉又打開（等於沒有變化）時，要撤銷就得用它 |
| `needs_you` | object | — | **「等你處理」**（#1386）：一份列出所有在等人處理的事的清單——fleet 的提示（沒有回應／已結束／在終端機上等待）、instance 停在權限、危險指令、登入或其他對話框、因需要登入而暫停或已崩潰的 instance，以及 fleet 無法確認或無法送達的傳遞（最近 24 小時）。`needs_you.live_message`（預設 `true`）：每個 bot 在**自己的** General 維持一則即時訊息，只在有事等你處理時才存在（#2804：最後一件處理完就刪除，平常不會出現），列出它負責的 instance；如果這個 bot 有 Fleet 管理員（`access.allowed_users`），也會列出和整個 Fleet 有關的事（AgEnD 電腦的狀態、設定檔、Hub 連線、AI 帳號登入、沒有指派給任何人的卡片、透過 Windows Runtime 執行的 agent）——處理掉就編輯更新，有新的事就重新發一則（最多每分鐘一次）；每一行都連到該提示自己的按鈕或 instance 的討論串，沒有訊息可以直接回覆的項目則有按鈕，限該 bot 的管理員使用：無法確認或送達的傳遞有**確認**，另外還有網頁提供的 Hub 和子主題決定。`needs_you.task_board`（自 2.3.0 起預設 `false`）：也列出任務看板上等你處理的卡片——等你確認的卡片，以及你派出去而卡住的卡片（#2425）；agent 派出或 agent 自己的卡片不會列出。`needs_you.dm`（預設 `false`）：有新的事時也私訊該 bot 的管理員（終端機等待需持續 5 秒才通知；最多每分鐘一則）。網頁儀表板會顯示所有 bot 的項目。兩個設定都不需重啟即生效。文字與按鈕沒有變化時不再編輯，「已確認」按鈕仍會更新有效期限。編輯失敗時，只有確認訊息或目的地不存在、或失去權限才會重新發送，同樣最多每分鐘一次；網路、速率限制與內容錯誤會保留原訊息的位置。若曾為避免 Telegram 訊息重複而關掉 `live_message`，更新後可將它設回 `true`。 |
| `web_terminal` | object | — | `/login`（登入與安裝）背後的瀏覽器終端：`enabled`（預設 `true`）、`bind`（預設 `127.0.0.1`）、`ttl_minutes`（1–20，預設 10；`enabled` 與 `ttl_minutes` 也可在 **設定 → 存取與安全** 修改，開啟終端機或增加分鐘數需 fleet admin 確認），以及 `tunnel` —— `/login` 的公開連結，每次登入都會提供，除非設 `allow_public: false`；見下方「人不在機器旁完成 /login」 |
| `updates` | object | — | AgEnD 什麼時候更新自己（M-3770，設計 #4480 §6）。也在**設定 → 更新**中，會讓更新提早進行的變更要等 Fleet 管理員確認，只會延後更新的變更則立即生效。`pause: [{ days: [1, 2, 3, 4, 5], from: "09:00", to: "18:00" }, …]`：閒置時更新或排定的更新不會在這些時段開始，會等時段結束（days 為 0–6，從星期日起算；`HH:MM` 為 24 小時制，以 Fleet 主機的時鐘為準；跨午夜的時段會接到隔天）。「立即更新」、`/update now` 和 `agend update` 仍會立即更新。`pin: "2.4.0"`：固定版本時不提供任何更新（移除此鍵，或在設定中清空，即可解除）。`maxIdleWait`：「閒置時更新」最多等 Agent 閒置幾小時，之後卡片會再詢問（整數 1–168，預設 `24`）。`mode`：`ask`（預設，這一版唯一會作用的模式）或 `auto-when-idle`（會儲存，但目前還不會作用）。 `compatibility` 預設為 `false`。管理員開啟後，遇到 Claude Code 的嚴重相容性問題，AgEnD 會等 Fleet 閒置後（最多等六小時）在目前的管道更新。更新完成後，或 Codex 低於最低支援版本時，Codex 會更新到已驗證的版本。固定版本會暫停這兩種自動更新。更新失敗會停止自動更新，並在「等你處理」中顯示原因。 |

---


### 臨時公開 dashboard 連結

`web.public_link.allow_public` 預設 `true`（僅提供選項，必須由 General 管理員主動點選）、`ttl_minutes` 預設 `120`（1–480，從同意起固定期限；設定固定 `hostname` 時 1–10080，或 `0` = 不到期）、`protocol` 預設 `http2`（也接受 `quic`／`auto`）。Settings 修改時不因無關編輯寫入預設值；停用會關現有入口。Quick tunnel 的公開 Host 不持久化，該入口的 `/view` 需登入。預覽改由連結自己的第二條 quick tunnel 提供，在背景啟動、隨連結關閉（`web.preview_on_public_link`，預設 `true`）。私送、session 隔離與風險見 [web dashboard](../web-dashboard.zh-TW.md#手機使用臨時公開連結)。

選用固定 Cloudflare 網域時，可設定 `web.public_link.hostname`、`tunnel_token_env: AGEND_CLOUDFLARE_TUNNEL_TOKEN` 與 `origin_port`（預設 19282），再從設定 → 存取與安全 設定不可讀回的連接器 token。仍保留原本的開啟、關閉與登入規則，重新開啟後可使用相同網址。固定網域另可設定更長的期限與 `auto_open`（重啟後自動重開，預設 `false`）。完整步驟與驗收見 [named tunnel 教學](../named-tunnel.zh-TW.md)；後台路由不要指向主網頁 port。

### 同一個 Discord guild 裡有多個 fleet

每個 AgEnD bot 都會註冊自己的 `/login`，而且只控制執行該 bot 的 fleet。Discord 會把它們並排列出，所以每個指令說明的結尾都帶著它的 fleet 標籤（`fleet_label`，預設為主機名稱），每個 backend 選單也會顯示 `🖥 Fleet：<標籤>`。請選標籤是你要操作的那個 fleet 的指令。

### 人不在機器旁完成 /login（公開連結）

預設 `/login` 的終端連結只能在 AgEnD 電腦上用（SSH 轉發、tailscale、你自己的反向代理）。手機連不到時，`kiro-cli` 或 `claude-code` 登入可以透過
Cloudflare Quick Tunnel 開一個臨時的**公開 https 連結**。不需要任何設定：`/login kiro`（或 `/login claude`）的確認會有三個按鈕——
**我了解（外網臨時連結）**、**我了解（內網）**、**取消**；按第一個就是同意，每次登入一次，連結不會保留或重用。Discord 與 Telegram 都一樣。

**cloudflared。** fleet 的 `PATH` 上若已有 `cloudflared` 就直接使用。否則第一次選擇公開連結時，AgEnD 會把 Cloudflare 的官方版本下載到它自己的資料夾（`~/.agend/bin/cloudflared`，不需要 sudo，不安裝到系統），並在聊天室說明。版本在 AgEnD 裡固定，下載後會比對一同固定的 SHA256；不符的檔案會被刪除，什麼都不會執行。已安裝的版本每次使用前都會再檢查一次。**下載來源：** Linux 先從 Cloudflare 自己的套件庫（`pkg.cloudflare.com` 的 `.deb`，由 AgEnD 自行解出執行檔）下載；套件不存在、停滯、太慢或不符時，再改用 GitHub release。macOS 沒有套件，只用 GitHub。兩種來源都比對同一個固定的 SHA256。只有連續 60 秒沒有收到資料才算失敗，整體上限 30 分鐘，所以慢但持續在動的連線會下載完成。AgEnD 只會安裝到、也只信任完全屬於你的資料夾：若 `~/.agend`（或其中的 `bin`）可被其他使用者寫入，或 `bin` 是 symlink，它會拒絕並說明原因。支援 Linux（x86-64、arm64、arm、x86）與 macOS（Intel、Apple silicon）；其他系統請自行安裝 cloudflared。如果取得不到（離線、被阻擋；會使用 `HTTPS_PROXY`），這次登入會說明原因且不開啟任何東西——請改選**我了解（內網）**。

要在 AgEnD 電腦關閉公開連結（不顯示按鈕，也絕不下載）：

```yaml
web_terminal:
  tunnel:
    allow_public: false     # 預設：未設定 —— 會提供，且每次登入都會先詢問
    # provider: cloudflared # 目前唯一的 provider
    # protocol: http2       # http2（預設）| quic | auto
```

- tunnel 只代理**那一次登入的終端**（它自己的 listener），不是 dashboard。光有終端頁面不能做任何事：還需要一次性**存取 token**。
- 公開連結與 token 會**分成兩則私訊**傳給你（Discord/Telegram DM），絕不貼在頻道；頻道只有一行狀態。任何一則私訊送不到（例如你從未與 bot
  開過私聊），就直接關閉這次登入，沒有「改貼在頻道」的後路。
- token 要貼到**終端頁面**，不是聊天。若還是被貼進 topic、General 或網頁聊天，AgEnD 會在記錄、建索引或交給 agent 之前把它遮掉、作廢，
  用同樣的方式送你一個新的，並在那裡回覆一次，說明 token 要貼到哪裡（#4145）。若貼進 Hub 聊天室或一對一的 Hub 提問，
  也會對 agent 遮掉並以同樣方式換新，並通知你開始登入的那個聊天。Hub 會保留那則訊息自己的副本（加密），直到保留期限到了才刪除，AgEnD
  無法從 Hub 移除它，但裡面的 token 已經失效。
- **失敗即關閉**：tunnel 起不來、中途死掉，或登入以任何方式結束（完成、取消、逾時、fleet 關閉），都會在下一次登入之前先停掉 tunnel。無法確認已停止的
  tunnel 會在聊天裡連同 pid 公告，並在處理之前封鎖後續 tunnel。
- **流量會經過 Cloudflare。** Quick Tunnel 在 Cloudflare 邊緣終止 TLS，所以 Cloudflare 看得到頁面、存取 token，以及終端裡輸入或顯示的一切。同意文字有寫明；若這對某次登入不可接受，請選**我了解（內網）**。
- tunnel 的公開名稱不會寫進 log 或稽核紀錄。把連結當成 token 的另一半：請勿轉傳或加書籤。
- 只有需要終端才能完成的登入可以用——`kiro-cli` 與 `claude-code`（`src/login-flows.ts` 的 `tunnelOk`）。裝置代碼登入（codex、grok）會把網址和代碼貼在聊天室，不需要它。

`protocol`：cloudflared 預設走 QUIC（UDP 7844），很多公司網路與 VM 會擋，之後要花很久才 failover 或根本連不上。所以 AgEnD 預設傳
`--protocol http2`（連到 Cloudflare 邊緣的 TCP 7844 —— 與 QUIC 的 UDP 同一個埠號，擋 UDP 的網路通常仍放行 TCP，但嚴格的防火牆也可能關掉它），除非你設 `quic` 或 `auto`（交給 cloudflared 決定）。`agend setup --tunnel` 同樣使用這個預設。就緒檢查也會先用
Cloudflare 的公共解析器（1.1.1.1 / 1.0.0.1）解析 tunnel 名稱，再以真正的主機名稱當 SNI 連到該位址，失敗才退回系統解析器：全新的
`trycloudflare.com` 名稱透過公司 DNS 轉發器可能要一分鐘才解析得到。為此離開 AgEnD 電腦的只有一筆對 tunnel 隨機主機名稱的 DNS 查詢。啟動最多給一分鐘。

## channel

| 欄位 | 型別 | 預設 | 說明 |
|------|------|------|------|
| `type` | `"telegram"` \| `"discord"` | **必填** | 通訊平台 |
| `mode` | `"topic"` | `"topic"` | 路由模式（topic = 每個 instance 一個 topic） |
| `bot_token_env` | string | **必填** | 存放 bot token 的環境變數名稱 |
| `id` | string | 由平台型別推算 | 多連線模式中可明確命名的 adapter ID |
| `group_id` | number \| string | — | Telegram 群組 ID（負數）或 Discord guild ID；大型 ID 請加引號，避免數值精度損失 |
| `access` | object | 省略整段時為 open fallback | 存取控制（持久化狀態仍可能覆蓋） |
| `mirror_topic_id` | number \| string | — | 鏡像跨 instance 通訊的 Telegram topic ID。所有 `send_to_instance` 訊息都會出現在此 |
| `options` | object | — | 平台特定選項（Discord：`category_name`、`general_channel_id`；Telegram：`topic_probe`，`on-demand`（預設，只在真實投遞回報 topic 不存在時才確認，不做定期送刪訊息）或 `periodic`（每 5 分鐘對每個 topic 送刪一則空白訊息確認存在）；`sticker_sets`（Telegram：agent 沒指定時 `list_stickers` 列出的貼圖包名稱清單，即 `t.me/addstickers/<name>` 的 `<name>`，最多取 10 個）；兩者皆可設 `status_emojis`，見 instance 的 `status_emojis`） |
| `telegram_api_root` | string | `"https://api.telegram.org"` | 自訂 Telegram Bot API URL |

### channel.access

`access` 可省略。**省略整個區塊時，執行時使用 `open` fallback**，不是 `locked`；既有持久化模式仍可能覆蓋它。若要限制聊天存取，請明確設定 `mode: locked` 與 `allowed_users`。

下表的 fallback 值只適用於整段省略時；明確提供的區塊不會逐欄補上這些值。請填寫 `mode` 與 `allowed_users` 陣列。要新增允許的使用者，請開啟「設定 → 聊天與連線 → 聊天連線 → 該 bot → 允許使用者（主 bot）」。

| 欄位 | 型別 | 整段省略時的 fallback | 說明 |
|------|------|----------------------|------|
| `mode` | `"locked"` \| `"pairing"` \| `"open"` | `"open"` | `locked` 與舊設定的 `pairing` 別名都只允許有效名單中的使用者；不再發放存取碼。`open` 允許所有使用者；bot 另有入口篩選，見[權限表](../permissions.md#bot-and-webhook-messages) |
| `allowed_users` | (number\|string)[] | `[]` | 與持久化名單取聯集；ID 以字串比較 |
| `max_pending_codes` | number | `0` | 舊設定的相容欄位；已不使用 |
| `code_expiry_minutes` | number | `0` | 舊設定的相容欄位；已不使用 |

**持久化狀態與管理權限：**

- 主 adapter 使用 `<dataDir>/access/access.json`；額外 adapter 使用 `access/access-<adapterId>.json`。`dataDir` 預設為 `~/.agend`，可由 `AGEND_HOME` 指定。
- 已儲存的 mode 優先於 YAML。已儲存的使用者與 YAML `allowed_users` 合併、去重；既有持久化授權會保留。舊的待核准存取碼已無作用，不會授予存取權。
- `locked`／`pairing` 下，撤銷使用者必須讓持久化與 YAML 兩份名單都不再授權；只改其中一份可能仍允許存取。`open` 本來就不限制使用者。
- Fleet 管理指令另看**呼叫所經 adapter 的 YAML `access.allowed_users`**。Open 存取或持久化聊天授權本身不授予 fleet admin，YAML 名單空白時沒有人有此權限，這個 bot 的 `/web`、`/update`、`/doctor` 也就關閉（回覆會指出是哪個設定）。沒有 `web.access` 這個設定：`agend validate` 會對它以及 `web` 底下其他不認得的鍵提出警告。這些以及驗證器的其他警告，也會出現在 `agend doctor`，以及 fleet 啟動時的 `daemon.log`。ClassicBot 有獨立的 `defaults.admin_users`；見[權限表](../permissions.md)。

---

## defaults

`instances.<name>` 中可繼承的欄位可以在這裡設預設值。額外欄位：

| 欄位 | 型別 | 預設 | 說明 |
|------|------|------|------|
| `cost_guard` | object | 停用 | 全 fleet 花費守衛 |
| `hang_detector` | object | 啟用，10 分鐘 | 卡住偵測 |
| `daily_summary` | object | 關閉，21:00 | 每日花費摘要（#2804 起預設關閉） |
| `scheduler` | object | — | 排程設定 |
| `webhooks` | object[] | `[]` | Webhook 通知 |
| `startup.concurrency` | number | 自動推算，`2`–`10` | 依空閒 RAM 與 fleet 可用的 CPU（CPU affinity 與 cgroup v1/v2 配額，而不是主機的核心數）推算共用 spawn gate 的併發上限；明確設定時範圍為 `1`–`20`。ClassicBot 房間在 General 之後就進入同一個佇列啟動（#2642） |
| `resume_interrupted_work` | boolean | `true` | 重啟或更新後，對每個工作到一半被中斷的 Agent 送出一次接續提示。以 ACP 執行的 Agent 不會收到。提示會在 Fleet 啟動滿兩分鐘、記憶體正常時送出，並請 Agent 先檢查哪些已經做完。以下情況不會送出：Agent 已經重新開始工作、已暫停或已停止，你自己停止或暫停它之後再啟動，它的 CLI 開了新的對話，已知的背景工作還在執行，或它當時在處理 Hub 的提問、訪客的訊息或受限房間的請求。如果重新啟動或更新讓閒置的 Claude Code Agent 正在等待的背景工作結束，也會通知它一次。個別 instance 可設為 `false`，AgEnD 仍會記錄被中斷的工作。 |
| `startup.stagger_delay_ms` | number | `500` | 啟動、喚醒、恢復、重啟共用的外層生命週期入場與獨立 spawn 最小間隔（毫秒）。壓力正常時，巢狀 CLI spawn 沿用外層名額，可能同時開始；壓力升高時，實體 spawn 仍一次一個且至少相隔五秒，壓力嚴重時暫停新增 spawn；範圍 `0`–`30000` |
| `warm_cap` | number | `0`（無上限） | 執行中 instance 的暖機上限；超過時暫停最近最少活動的 idle instance，General 與持有 work lease 的 instance 不被淘汰。與按時間計算的 `auto_pause_after` 互補 |
| `progress_min_elapsed` | number | `30` | 進度行／取消按鈕開始顯示經過時間之前的秒數 |
| `locale` | `"en"` \| `"zh-TW"` | 依時區推算 | 使用者可見介面與通知的語言。AgEnD 啟動時讀取：變更後需重新啟動 AgEnD。 |
| `max_cross_instance_message_bytes` | number | `12288` | 跨 instance 訊息內容的 UTF-8 byte 上限。超限時會明確拒絕，並提示精簡內容或改傳檔案路徑。 |
| `reply_overdue_minutes` | — | — | 已停用（#2802）：不再通知寄件者逾期。不起作用；仍照舊檢查（非負數），檔案在舊版也能載入 |
| `reply_obligation_ttl_hours` | number | `24` | 開放中的回覆義務距上次詢問多久後到期，必須是有限正數（小時）；提醒不延長期限。到期只記錄 log。到期前，負責的 instance 閒置且未回覆時，每次詢問提醒一次（重啟後也是，已提醒過的不再提醒） |
| `retention_days` | number | `30` | `delivery-outbox.db` 保留已完成投遞（`delivered`/`failed`）及 Task Board 已完成/已取消任務的天數。`uncertain` 與非終態的 row 永遠不會被清除。fleet 啟動時執行一次，之後每天執行，每次最多刪除 500 筆以免卡住 event loop。被清除的 delivery_id 在 `delivery_status` 工具中會回傳「早於保留期限，已清除」而非「找不到」 |
| `tips` | boolean | `true` | `true` 在 General 發每日提示；`false` 關閉。不受 `daily_summary.enabled` 控制。舊的 `"dm"` 值視為 `true` |

貼上大小測量：[Hub room context](../design/hub-room-agent-context.md#52-paste-size-measurements).


重啟去重另外保存 owner／boot 檢查點（只有識別碼與時間），不跟著通知的保留政策清理。刪除舊的已送達通知，不會讓同一個 boot 重新提醒或重新標記請求。

### defaults.cost_guard

| 欄位 | 型別 | 預設 | 說明 |
|------|------|------|------|
| `daily_limit_usd` | number | `0`（停用） | 每日花費上限。`0` = 不限制 |
| `warn_at_percentage` | number | `80` | 達到上限百分比時警告 |
| `timezone` | string | 系統時區 | IANA 時區（例：`Asia/Taipei`） |

### defaults.hang_detector

| 欄位 | 型別 | 預設 | 說明 |
|------|------|------|------|
| `enabled` | boolean | `true` | 啟用卡住偵測 |
| `timeout_minutes` | number | `10` | 無輸出多久後發出警告 |

### defaults.daily_summary

| 欄位 | 型別 | 預設 | 說明 |
|------|------|------|------|
| `enabled` | boolean | `false` | 在 General 發每日花費摘要（#2804 起預設關閉；它的每日時鐘照跑，日誌和收件匣輪替仍會進行；每日小提示有自己的時鐘） |
| `hour` | number | `21` | 發送時間（0-23） |
| `minute` | number | `0` | 分鐘 |

### defaults.scheduler

| 欄位 | 型別 | 預設 | 說明 |
|------|------|------|------|
| `max_schedules` | number | `100` | 排程數量上限 |
| `default_timezone` | string | `Asia/Taipei` | Cron 排程的預設時區 |
| `retry_count` | number | `3` | 首次投遞失敗後的重試次數 |
| `retry_interval_ms` | number | `30000` | 重試間隔（毫秒） |

### defaults.webhooks[]

| 欄位 | 型別 | 說明 |
|------|------|------|
| `url` | string | Webhook endpoint URL |
| `events` | string[] | 已有事件：`hang`、`mcp_died`、`pty_error`、`pty_recovered`、`cost_warning`、`cost_limit`、`schedule_deferred`、`model_failover`、`model_recovered`、`context_lost`（舊對話已不存在，因此開始新對話）、`resume_held`（多次啟動都無法 resume，已停止並保留對話）。`events: ["*"]` 訂閱全部。 |
| `headers` | object | 選用的 HTTP headers |

`instance.started`、`instance.stopped`、`rotation` 與 `crash_loop` 並未送出。範例：

```yaml
defaults:
  webhooks:
    - url: https://example.com/hook
      events: [cost_warning, hang]
      headers:
        Authorization: "Bearer token"
```

### defaults.delivery_worker 與 defaults.warm_overflow（2.1.9）

| 欄位 | 型別 | 預設 | 說明 |
|------|------|------|------|
| `delivery_worker` | `"off"` \| `"wake_only"` \| `"on"` | `"wake_only"` | Phase 2 投遞負責者（#1129 起預設為 `wake_only`）。`wake_only` 會在有跨 instance 工作排隊時喚醒暫停中的目標；`off` 不會：給跨 fleet 重啟仍暫停的 instance 的工作，要等手動 `/wake`；`on`（canary）另外把該目標的投遞 lane 交給專屬 worker。可用 `instances.<name>.delivery_worker` 逐 instance 覆寫 |
| `warm_overflow` | number | `2` | `delivery_worker` 為 `wake_only`（預設）或 `on` 時，為了喚醒有排隊工作的目標，`warm_cap` 最多可以超出的數量。`warm_cap` 為 `0` 時沒有作用 |

---

## teams.\<name\>

具名的 instance 群組，用於精準廣播。可透過 `create_team`、`list_teams`、`update_team`、`delete_team` MCP 工具管理，或直接在 fleet.yaml 中定義。

| 欄位 | 型別 | 預設 | 說明 |
|------|------|------|------|
| `members` | string[] | **必填** | 此 team 的 instance 名稱列表 |
| `description` | string | — | team 用途說明 |

範例：

```yaml
teams:
  backend-squad:
    members: [api-agent, db-agent]
    description: "後端開發團隊"
```

使用 `broadcast(team: "backend-squad", message: "...")` 向所有成員廣播。

> **注意：** 刪除 instance 時，該 instance 會自動從所有 team 中移除。

---

## templates 與 profiles

`templates` 定義可重複部署的 instance 組合；`team: true` 會把部署出的 instance
組成 team。模板 instance 支援 `description`、`backend`、`model`、`model_failover`、
`tool_set`、`systemPrompt`、`skipPermissions`、`lightweight`、`workflow`、`tags`，以及
引用 `profiles` 的 `profile` 欄位。沒有 `instructions` 鍵：Agent 指示就是 `systemPrompt`，範本角色裡的 `instructions` 會被忽略。

```yaml
profiles:
  heavy:
    backend: claude-code
    model: opus
  light:
    backend: kiro-cli
    lightweight: true
templates:
  sprint-team:
    description: "開發與審查"
    team: true
    instances:
      dev:
        profile: heavy
      reviewer:
        profile: light
        tool_set: minimal
```

---

## instances.\<name\>

`tool_set` 對已辨識的 instance 身分執行政策防護，不會隔離同 uid、具有 shell 能力的 agent。另一個 agent 能讀它的 `agent.token` 或使用其 IPC socket；見[共用帳號威脅模型](../SECURITY.zh-TW.md#工具組與共用主機帳號)。

任何已辨識的建立者都可以透過 `create_instance` 或 `deploy_template` 設定新 agent 的 `tool_set`，不需確認卡片。既有 agent 的 `tool_set` 經 `update_instance_config` 仍只有 General 能改，包括 `update_instance_config({ name, config: { tool_set: "worker" } })`。順序由高到低是 `full`、`general`、`coordinator`、`worker`、`standard`、`minimal`。建立者只能設到自己目前的 profile 或更低。不是 General 的建立者不能給 `full` 或 `general`；自己已經是這兩者的，上限是 `coordinator`。General 仍可設定任何可寫入的工具組；`general` 由角色指派，不能手設。超過上限會被拒絕，並寫明上限。省略 `tool_set` 仍是 `worker`，除非 fleet 預設會把更高的 profile 複製到新 instance 上。這些工具對所有人都拒絕 `skipPermissions`，General 也一樣。General 的預設工具組包含 `get_instance_logs`、`get_fleet_config`、`validate_config`、`list_deployments`，不包含 `checkout_repo`、`release_repo`。敏感設定原有的確認流程不變。任何 agent 都不得透過工具修改自己的 `tool_set`，建立操作最後指向自己時也一樣；人員仍可在設定頁或 fleet.yaml 修改。原生 Windows Agent 也一樣：General 用 `create_instance` 建立，或用 `update_instance_config` 修改顯示名稱、說明、模型、`tool_set`，都會立即套用，不需管理員確認。其他 Agent 的 Windows 請求仍須等 Fleet 管理員核准（General 的卡片，或網頁登入已驗證的管理員在「等你處理」核准），而且不能設定 `tool_set`。

| 欄位 | 型別 | 預設 | 說明 |
|------|------|------|------|
| `working_directory` | string | 自動 | 專案目錄路徑。省略時自動建立 `~/.agend/workspaces/<name>` |
| `display_name` | string | — | Agent 顯示名稱（例："Kuro"），用 `set_display_name` 設定。在 Claude Code 2.1.76 以上版本（主機啟動）中，AgEnD 也會透過 `--name` 以顯示名稱（未設定時用 Agent 名稱，最多 60 欄）作為對話標題，顯示在訊息框、`/resume` 清單與終端機標題，你用 `/rename` 取的標題會保留 |
| `status_emojis` | object | — | 此 instance 自己的投遞狀態 emoji，逐鍵覆蓋 channel 的 `options.status_emojis`。鍵：`received`、`queued`、`processing`、`delivered`、`failed`、`progress_prefix`、`photo`、`attachment`（ClassicBot 存下圖片／檔案時的貼圖）。解析順序：instance → channel → 內建。Discord 可用伺服器自訂 emoji（`<:name:id>`、`<a:name:id>`、`name:id`）；Telegram 只接受固定反應集合，無效值只警告一次並退回內建值。Settings 可用選擇器編輯（Discord 會列出伺服器自訂 emoji），預覽與 bot 實際 react 的結果一致。連線層級的 `status_emojis` 修改會在 bot 下一次蓋戳記時生效，不需重啟（各 agent 的「避免使用」清單在它下次啟動時更新）。`progress_prefix` 不是反應，而是進度訊息開頭的 emoji |
| `description` | string | — | 角色描述，加入 backend 原生指令中的 `## Role` |
| `tags` | string[] | — | 用於探索 instance 能力的標籤 |
| `reports_to` | string | — | 直屬上級的 instance 名稱，只供顯示，每個 instance 個別設定。 |
| `topic_id` | number\|string | 自動 | 頻道 topic/thread ID。建立時自動分配 |
| `channel_id` | string | — | 多連線模式中綁定的 adapter ID |
| `general_topic` | boolean | `false` | 標記為 General Topic（接收未路由的訊息） |
| `backend` | string | `"claude-code"` | CLI backend：`claude-code`、`codex`、`opencode`、`opencode2`、`kiro-cli`、`antigravity`、`grok`、`muse` |
| `cli_adapter` | `"tmux"` \| `"acp"` | `"tmux"` | instance 以什麼方式執行 CLI（#3731）。`tmux`（終端機 pane，也就是現在的行為）是預設值，所有 backend 都能用。`acp` 改為執行 CLI 自己的 Agent Client Protocol 伺服器，沒有終端機：只適用 `backend: grok`（grok 1.0.77 以上）和 `backend: antigravity`（agy 1.5.8 以上）。`acp` 的 Agent 沒有「檢視」分頁，不能 `agend attach`，也不能用 `/raw`、`/compact`、`/clear`、`/save`；`/model` 和 `/effort` 照常可用。忙碌時送來的訊息會排隊等它的回合，`/steer` 也一樣。它使用 CLI 自己的登入；`acp` 目前不支援 `credential_profile`。設了 `skipPermissions: false` 時，每個工具請求由 fleet admin 在「等你處理」或聊天卡片回答；CLI 版本不會詢問權限時（agy 1.5.24 以後），這個 Agent 不會啟動，並寫明原因。CLI 無法執行它（版本太舊、沒有安裝、沒有登入）時，那個 Agent 維持停止並寫明原因，不會退回 `tmux`。`acp` 的 Agent 不接收 Hub 提問，也不會在 restricted 的 Classic room 或安裝了 request context 時啟動。`acp` Agent 的子對話也用 `acp`。切換就是重啟，會開始新的對話。`defaults.cli_adapter` 只接受 `tmux`。其他值或 backend 是驗證錯誤，只有那個 instance 維持停止。Windows runtime 的 Agent 透過 `native_adapter` 執行，不接受這個設定。 |
| `kiro_ui` | `"legacy"` \| `"tui"` | `"legacy"`；新建的 instance 會寫入 `"tui"`（#2598） | 僅供 Kiro 使用的啟動模式。所有建立 kiro instance 的方式（`create_instance`、網頁精靈、`agend setup` 或 `agend quickstart` 建立的新 fleet、fleet 自動建立的 General 或 topic）都會寫入 `tui`，除非 fleet 預設已指定。沒有設定的既有項目維持 `legacy`：要搬請用 `migrate_kiro_instance`，不要直接改這個值。`legacy` 跑在 kiro 的 v1 engine，`tui` 跑在 v2 engine；每次啟動都會明確指定，kiro-cli 的預設值或已存的設定都無法把 instance 換到別的 engine（#1109）。在 Kiro v3 介面能無人值守執行之前，`"v3"` 會被設定驗證拒絕（#849）。 |
| `auto_pause_after` | number | `0`（停用） | 新 Fleet 設為閒置 120 分鐘後暫停。既有 Fleet 保留原設定。0 會停用閒置計時。 |
| `model` | string | — | 模型覆寫；有效名稱與格式依 backend 而定 |
| `model_failover` | string[] | — | 被限速時的備用模型（例：`["opus", "sonnet"]`）。5 分鐘冷卻期，防止同一時間窗口內重複 failover |
| `resume_interrupted_work` | boolean | 繼承 | 覆寫此 instance 的接續提示。`false` 會保留中斷工作、繼續等待，觀察日誌不受影響；修改後不需重啟 instance。 |
| `agent_mode` | `"mcp"` \| `"cli"` | `"mcp"` | 所有 backend（含 Antigravity）的預設通訊模式為 MCP；`"cli"` 改用 `agend-agent` HTTP 指令，不啟動 MCP server |
| `tool_set` | string | `"worker"` | 工具組：`worker`（預設 —— 對話、查詢、做事，沒有管理 fleet 的動詞）、`coordinator`（worker 再加上建立／刪除／重啟 instance、deploy、team、schedule 等）、`full`（全部）、`standard`（`worker` 去掉下載附件、委派任務、索取資訊、列出團隊、模型與部署，以及取出與歸還 repo）、`minimal`（訊息、下載附件、讀取決策（不能發布），以及查看 emoji 與貼圖）。`general`（管理／調度專用工具組，包含完整 fleet 編排工具）不可手設：它由 `general_topic` 指派，手寫會驗證失敗。 |
| `tool_progress` | `"off"` \| `"standard"` \| `"verbose"` | `"off"` | 頻道進度泡泡中的工具活動：`standard` 只列語意標籤、不含 shell 參數；`verbose` 加上截短的命令預覽。預設關閉，啟用後會向頻道顯示活動。也決定網頁聊天每則回覆上方的活動區塊（#3648；只給登入的 admin）：`off` 不顯示，`standard` 每一步的摘要（工具、路徑、程式名稱——不含指令參數與輸出），`verbose` 再加上指令、參數與輸出 |
| `effort` | string | — | 預設推理強度（`low`／`medium`／`high`／`xhigh`／`max`，依 backend 限制）。每次啟動（包括接續對話的啟動）都會在 CLI 接受時傳入：`--effort`（claude-code、kiro-cli、antigravity）、`--reasoning-effort`（grok、muse）、`-c model_reasoning_effort`（codex）。在 Google AI Plan 上使用 OpenCode 2 的 Gemini 4 Neon 或 Hydrogen 時，可選 `low`、`medium`、`high` 或 `xhigh`，於重啟後生效（即使請求已採用 AgEnD 設定的推理強度，OpenCode 2 底部可能仍顯示它自己儲存的偏好）。claude-code、grok 和 antigravity 需由已安裝版本的 `--help` 列出這個參數，kiro-cli 依版本判斷，codex 則要求模型目錄列出的等級。各 backend 只接受支援的等級，否則 instance 用 CLI 自己的設定啟動，並在紀錄分頁說明原因。antigravity 的模型清單是每個等級各一個模型，所以推理強度會選那個等級的模型（`gemini-3.8-flash-medium` 加 `high` 會以 `gemini-3.8-flash-high` 啟動），`--effort` 不會和 `--model` 一起傳，模型沒有的等級就用設定的模型啟動、不帶推理強度。執行中可用 `/effort` 覆寫 |
| `backend_options` | object | — | 以 backend 名稱為鍵的選項，如 `{ codex: { provider: "glm" } }`；`credential_profile` 見下方帳號隔離章節，`claude-code.prompt_cache_ttl` 見「Claude 提示快取 TTL」 |
| `terminal.enabled` | boolean | `true` | 啟用邏輯終端大小；`false` 固定為相容用的 80×24 |
| `terminal.columns` | number | `120` | 啟用時的寬度；整數 `80`–`300` |
| `terminal.rows` | number | `36` | 啟用時的高度；整數 `24`–`120` |
| `mcp_auto_restart` | boolean | `true` | MCP 死亡或 CLI 啟動後 90 秒仍未連線時重啟並 resume；通常等 idle，但有 30 分鐘強制重啟上限；未解決的 auth 問題會抑制自動重啟。`false` 只通知 |
| `mcp_proxy_reply` | boolean | `false` | 自願啟用：人類回合結束時若 MCP 已死且未送回覆，daemon 將 pane 最後文字轉貼到頻道並標 ⚠️。原始 pane 文字可能洩漏無法完整遮蔽的內容，預設關閉 |
| `reply_triggers` | boolean | `false` | ClassicBot collab 房間的 fleet 預設；開啟後也接受直接回覆該 bot。不改變 fleet-topic 的訊息接收規則 |
| `reply_completion_guard` | boolean | `true` | 人類回合結束卻未送出回覆時，一次有界的補結論機制；必須有 backend 支援：Claude Code、成功建立的 Kiro legacy/TUI 啟動，以及 Codex 與 Muse（僅限 CLI 自己的紀錄顯示該輪已結束時）；Kiro v3 與其他 backend 不啟用。Classic defaults／個別 channel 也可設定 |
| `systemPrompt` | string | — | Agent 自己的指示（儀表板上 Agent「設定 › 基本資料」裡的「Agent 指示」，以前叫「System prompt」，是同一個欄位），寫成 Markdown：內嵌字串或 `file:path`，透過下方列出的 backend 原生指令路徑載入。相對檔案路徑以 instance 的 `working_directory` 解析；多個部分以逗號連接，見 [features](features.zh-TW.md#systemprompt-檔案路徑-systemprompt-file-paths) |
| `workflow` | string \| false | `"builtin"` | 工作流程：`"builtin"`、`"file:path"`、內嵌內容或 `false`。可放在 instance 或 `defaults`，不可放在 fleet.yaml 頂層 |
| `skipPermissions` | boolean | 未設 `false` 時視為 `true` | 依 backend 使用不同 bypass flag，見[安全邊界](../SECURITY.zh-TW.md)。OpenCode 1.x：其 `--help` 有列 `--auto` 時以 `--auto` 啟動（明確的 `deny` 規則仍然有效）；舊版沒有啟動開關，prompt 由執行期回答「Allow once」。OpenCode 2 預設會直接執行 Shell 指令和存取專案外的檔案。把 `skipPermissions` 設為 `false` 後，這兩種操作都會先要求確認。兩種模式下，AgEnD 都會拒絕偵測到的危險指令。 |
| `cross_instance_visibility` | `"full"` \| `"summary"` \| `"hidden"` | `"full"` | Agent 之間（跨 instance）的訊息在此 instance 主題與 web chat 中顯示多少，不論它是發送方還是接收方：`full` 完整訊息（與以往相同）、`summary` 一行、`hidden` 不顯示。在 `defaults` 設定整個 fleet（也可用 `/visibility`），在這裡為單一 instance 覆寫；Settings 兩者都有。立即生效，不需重啟。訊息送達與 Mirror Topic 一律不受影響 —— 見 [features](features.zh-TW.md#agent-之間的訊息顯示-bot-to-bot-message-visibility)。 |
| `reread_soul_after_compact` | boolean | `false` | 這個 Agent 的對話被壓縮後，AgEnD 會請它先讀 soul.md 再繼續（只在它有 soul.md 時）。AgEnD 看不到某些 CLI 自己壓縮對話，這時只有從 AgEnD 送出 `/compact` 後才會提醒。只能設在個別 instance，放在 `defaults` 會報錯。網頁儀表板上是 Agent「工具與模式」裡的「壓縮對話後讀 soul.md」。 |
| `dashboard` | object | 允許（`appearance` 除外） | 在 `tool_set` 之外，這個 instance 能在 dashboard 上用哪些功能：`appearance`（自己的外觀：主題、圖片、小工具、背景效果、特效、mod 提案；設成 `true` 才開啟，開啟後 Agent 有一個 `web_appearance` 工具）、`task_board`（`task` 工具）、`web_settings`（替人改設定 → 外觀）；Office 改用獨立的 `office_access` 設定。設成 `false` 就關掉：每次呼叫都會被拒絕並說明原因（不用重啟），agent 的工具清單也會立刻拿掉（它的 MCP server 會跟著 fleet.yaml）；沒有任務看板的 agent，啟動說明也不再叫它用看板；重新打開時會通知那個 agent。關閉任務看板的 agent 不能被派卡：不論從 dashboard 還是由其他 agent 指派，看板都不接受它成為卡片（或 `task` 工具任務）的新負責人，dashboard 的負責人選單也會把它反灰；它也收不到任務看板通知。它原本就有的卡片仍保留在它名下。**新的 fleet**（`agend init`、`agend quickstart`、設定頁）不會寫任務看板的設定，所以看板是開的（舊版會寫入 `defaults.dashboard.task_board: false`）。既有的 fleet.yaml 不會被改寫，裡面明寫的 `false` 照舊。某個 instance 的看板關閉時：Tasks 頁會點名並說明去哪裡打開，卡片的留言框會說這則留言叫不醒它，用 `#` 引用卡片送給它時，聊天會說明沒有把卡片交給它。`defaults.dashboard` 套用到所有 instance；instance 自己的設定會逐項合併（例如 `dashboard: { task_board: false }`）。設定頁：agent 對話框 → 進階 → Dashboard 權限，以及 Agent 共用設定。關閉立即生效；打開要先確認。 |
| `office_access` | boolean | `false` | 允許這個 agent 使用 `office_view`、`office_set`。繼承 `defaults.office_access`，只有 `true` 才開啟。設定頁仍放在 Dashboard 權限；開啟須確認，關閉立即拒絕呼叫並移除工具。修改預設值會立即更新繼承該設定的 agent；個別設定仍優先。獨立存放，讓 2.3.1、2.2.6 能驗證此設定檔並忽略 Office。既有 `dashboard.office` 會在啟動或接受重新載入時保留 `.bak` 備份後轉換；設定頁只寫入新欄位。 |
| `office_pack_access` | boolean | `false` | 允許這個 agent 修改辦公室畫面的外觀包（全 fleet 都看得到）：`office_pack_check`、`office_pack_upload`、`office_pack_delete`、`office_pack_restore`、`office_pack_list`、`office_set_style`（#2692；見[讓 agent 管理外觀包](office.zh-TW.md#讓-agent-管理外觀包)）。和 `office_access` 分開的獨立開關；繼承 `defaults.office_pack_access`；沒設成 true 就是關閉。在設定的 Dashboard 權限中顯示（**辦公室外觀包**）。打開需要確認；關閉會立即拒絕呼叫並移除工具。和 `office_access` 一樣存在 `dashboard` 之外，讓 2.3.1 與 2.2.6 接受這份 YAML 並忽略它；過渡用的 `dashboard.office_packs` 會被搬到這裡。agent 外觀包變更的核准模式（直接套用，或先要 fleet 管理員核准——預設）在辦公室頁面選擇，存在外觀包旁邊（`web-office-skins/.agent-changes.json`），不在 fleet.yaml；上限：每個 agent 每小時 20 批、200 MiB，外觀包連同上一版在磁碟上共 1344 MiB。 |
| `board_cards_at_once` | number | `1` | 別人交辦給這個 instance 的看板卡，最多能同時有幾張在進行中；到上限時再認領會被擋下。必須是至少 1 的整數。instance 開給自己的卡不算。需要同時做好幾張交辦卡的角色（例如 reviewer）可以調高。每次認領時讀取，立即生效。見 [features](features.zh-TW.md#在網頁上fleet--tasks)。 |
| `lightweight` | boolean | `false` | 跳過 transcript monitor、context guardian 等非必要子系統 |
| `pre_task_command` | string | — | 每次使用者訊息之前貼入的原始命令 |
| `startup_timeout_ms` | number | `25000` | CLI 啟動預算（毫秒） |
| `cpu_priority` | `"low"` \| `"normal"` | `"low"` | Agent 和它啟動的程式使用處理器的優先順序。`low` 會排在 AgEnD 之後（nice +10），處理器全滿時 AgEnD 仍能順暢回應。處理器有空閒時沒有差別。`normal` 讓 Agent 和 AgEnD 的優先順序相同。可以在 `defaults` 為整個 Fleet 設定，也可以只設定單一 instance。Agent 啟動時生效。執行 `agend reload` 會重新啟動設定有變更的 Agent。如果 AgEnD 不是以服務執行，而是由 Agent 重新啟動或更新，AgEnD 本身也會變成較低的優先順序。從你自己的終端機重新啟動 AgEnD 就能恢復。配對的 Windows 電腦上的 Agent 不受影響。 |
| `log_level` | string | `"info"` | `trace`、`debug`、`info`、`warn`、`error` |
| `restart_policy` | object | 見下方 | 崩潰恢復設定 |
| `context_guardian` | object | 見下方 | Context 監控設定 |
| `cost_guard` | object | — | 每 instance 花費守衛（覆蓋預設值） |
| `worktree_source` | string | — | 原始 repo 路徑（使用 branch 參數時自動設定） |

確認 `migrate_kiro_instance` 後，會先檢查閒置狀態、Kiro 2.34 以上版本與目前模型，再帶入對話、備份並移出凍結的 classic 副本，接著做一般重啟，驗證相同 id／模型及 V2 逐字紀錄與鑑識讀取器。General 的確認提示會提醒 sudo 與互動式密碼的差異。驗證期間佇列工作會等待；失敗時 instance 會停止並留下錯誤暫停狀態，在 General 及該 topic 通知。沒有 classic 歷史時，明確搬移仍須指定 `start_fresh`；帶入失敗絕不自動改開新對話。

### restart_policy

| 欄位 | 型別 | 預設 | 說明 |
|------|------|------|------|
| `max_retries` | number | `10` | 最大重試次數 |
| `backoff` | `"exponential"` \| `"linear"` | `"exponential"` | 重試策略 |
| `reset_after` | number | `300` | 穩定多少秒後重置重試計數 |
| `health_check_interval_ms` | number | `30000` | 健康檢查間隔（毫秒） |

### context_guardian

Context 監控設定。Guardian 輪詢 CLI 的 statusline 以取得 context 使用量指標（用於儀表板和日誌）。Context 限制由各 CLI 內建的 auto-compact 處理 — AgEnD 不會根據 context 使用量或 session 存留時間觸發重啟。

| 欄位 | 型別 | 預設 | 說明 |
|------|------|------|------|
| `grace_period_ms` | number | — | 已棄用的相容欄位；忽略並在驗證時警告，沒有內建預設值 |
| `max_age_hours` | number | — | 已棄用的相容欄位；忽略並在驗證時警告，沒有內建預設值 |

---

### 回報關係

每個 instance 可以用 `reports_to` 填寫直屬上級的 fleet instance 名稱。Dashboard 的組織圖（Canvas 和 List）、使用自訂排序的側欄，以及 Office 都會呈現這項關係。Team 成員、delegate 目標和 broadcast 對象沿用各自的設定。General 一律是根節點。自我引用、未知名稱或循環都會被拒絕。設定裡每個 Agent 的頁面在「進階 › 組織圖」有「上層 Agent」選單，列出不在這個 Agent 底下的其他 Agent。General 的選單無法變更。Windows Agent 請在「設定 › 進階 › 設定編輯器」設定 `reports_to`。透過 Settings 或 `delete_instance` 刪除上級時，同一次儲存會一併清掉直接下級的引用。Agent 用 `create_instance` 或 `deploy_template` 建立的 Agent，預設 `reports_to` 是建立它的 Agent（General 建立的除外）。呼叫時可以指定另一個 Agent，或傳 `null` 表示不設上級。建立 `runtime: "windows"` 的 Agent 時不接受 `reports_to`，請在建立後到「設定 › 進階 › 設定編輯器」設定。

以下範例假設 fleet 已有 `general`。請把欄位加在原有的 instance 項目下。

```yaml
instances:
  ppt-lead:
    reports_to: general
  figure-agent:
    reports_to: ppt-lead
```

編輯 fleet.yaml 後執行 `agend reload`。只改回報關係時，agent 無須重啟。重新開啟組織圖即可讀取新結構。Settings → Advanced 也可編輯既有 instance 的欄位。

## Fleet context 注入機制

MCP server instructions 提供精簡的身分、回覆與跨 instance 通訊契約。完整的 fleet
指引——角色、workflow、選定的 decisions 與 `systemPrompt`——走各 backend 的原生
指令路徑：

| Backend | 完整指令的載入路徑 |
|---------|-------------------|
| Claude Code | Instance 內的 `fleet-instructions.md`，用附加式 `--append-system-prompt-file` 載入 |
| Codex | 工作目錄 `AGENTS.md` 中由 AgEnD 管理的 marker 區塊 |
| Kiro CLI | instance 自己的 agent `.kiro/agents/agend-<instance>-<fleet>.json` 的 `prompt`；kiro-cli 2.21 以前，以及恢復的對話（切換成 instance 自己 agent 的步驟已暫停，#1800），用 steering 檔 `.kiro/steering/agend-<instance>.md`。恢復時 AgEnD 兩個檔都會寫；本來就以 instance 自己 agent 存檔的對話，讀的是 agent 的 `prompt`，不是 steering 檔 |
| OpenCode 1.x | Instance 內的 `fleet-instructions.md`，加入專案 `opencode.json` 的 `instructions` 陣列 |
| OpenCode 2 | 獨立工作階段設定裡的 Agent `fleet-instructions.md` |
| Antigravity | 工作目錄 `.agents/AGENTS.md` 中的 marker 區塊 |
| Grok／Muse | 工作目錄 `AGENTS.md` 中的 marker 區塊 |

完整 marker 區塊的正常更新會保留周圍內容；清理缺少 END marker 的破損區塊時，
可能移除 BEGIN 到檔尾。OpenCode 與 Kiro 的完整 fleet context 不依賴
CLI 是否讀取 MCP `instructions`；Codex 的專案文件大小限制仍可能截短大型 `AGENTS.md`。

Codex agent 的區塊另外多兩小節，其他後端沒有：**Persistence**（某一步失敗時，先在自己的範圍內換個方法試，再回報；要花錢或額度、刪除或更動別人在用的東西、或任何需要人同意的動作（發版、憑證或密鑰、轉交授權等）之前，先停下來問——授權規則照樣完整適用）與 **Output style**（先說做了什麼、結果如何，再說下一步）。這兩節來自一次盲評的 Codex 回覆 A/B 測試（M-3020）。

`workflow` 請放在 `defaults.workflow` 或 `instances.<name>.workflow`，**不是
fleet.yaml 頂層**。預設 `"builtin"`，也可用內嵌內容、`file:path` 或 `false`。
`systemPrompt` 同樣走上述原生路徑：可寫內嵌字串或 `file:path`，並非只透過 MCP 傳入。
`workflow` 與 `systemPrompt` 的相對檔案路徑以 instance 的 `working_directory`
解析（#1314；只在舊的 fleet 目錄位置找得到的檔案目前仍會使用，並發出棄用警告）。

### Antigravity：每個 Agent 自己的資料夾

從 2.5 起，每個以權杖檔登入的 Antigravity Agent 都會在自己的資料夾執行（位於各 Agent 資料夾內的 `agy-home`，路徑為 `~/.agend/instances/<name>/agy-home/`），因此切換帳號時會保留原本的對話，不再開新對話（#5669）。只有登入檔（`antigravity-oauth-token`）仍透過符號連結與目前使用的帳號共用。帳號沒有 `antigravity-oauth-token` 檔（登入只存在系統鑰匙圈）、也還沒有自己資料夾的 Agent，會沿用原本的共用方式啟動，所以不會在未登入的狀態下啟動。

更新後第一次啟動時，對於每個改用自己資料夾的既有 Antigravity Agent，AgEnD 會把它的對話複製到它的 `agy-home` 一次，並寫入 `.agend-migrated-v1` 標記。挑選對話時會優先採用 Agent 自己記錄的對話 ID（`agy-statusline.json`，沒有時用 `session-id`）。接著採用 Antigravity 自己為該工作資料夾記下的對話（`cache/last_conversations.json`，#5722），再不行就找該資料夾最新的對話，並略過子 Agent 對話。「最新」取以下時間中最晚的一個：對話建立時間、最後一個步驟的時間戳記、資料庫的修改時間，以及它的 `-wal` 檔的修改時間。這兩個檔案時間會在開啟任何資料庫之前讀取，空的 `-wal` 檔不算。後面這兩步只在沒有其他 Antigravity Agent 共用這個工作資料夾時才會進行。共用的資料夾中，沒有可用記錄 ID 的 Agent 會從新對話開始，不會拿走另一個 Agent 的對話，原本有無法帶過來的對話時會附上一次交接說明。AgEnD 把來源帳號資料夾當成唯讀：絕不會寫入、執行 WAL 檢查點、重新命名或刪除其中的檔案，不過為了讀取而開啟其中的資料庫時，SQLite 仍可能在旁邊留下 `-wal` 和 `-shm` 檔。

在 #5722 之前、於 `2.5.0-beta.4` 搬移的 Agent，可能被先前的資料夾搜尋分到較舊的對話。只有以下條件都成立時，AgEnD 才會在 Agent 啟動時於它的主題裡發送一次提醒（#5723），不會自動幫你切換：它的對話來自那次資料夾搜尋、它仍使用當初搬移時的帳號、它的工作資料夾沒有和其他 Antigravity Agent 共用，而且 Antigravity 為該資料夾記下的是另一段對話，這段對話存在於那個帳號中、可以讀取、屬於同一個工作資料夾，也不是子 Agent 的對話。如果這次啟動已經帶有其他警告，提醒會等到之後的啟動：

> {0} 更新後可能接回了較舊的 Antigravity 對話：Antigravity 為它的資料夾記下的是另一段對話（{1}）。要切回去：先停止 {0}。在它的 Agent 資料夾（`~/.agend/instances/{2}`）裡，把 agy-home、agy-statusline.json 和 session-id 移到別處。在那裡新建 session-id 檔，內容寫 {1}。再啟動 {0}。啟動時 AgEnD 會把那段對話搬過來。

這與 #5720 的手動處理方式相同：先停止 Agent，把 `~/.agend/instances/<name>` 裡的 `agy-home`、`agy-statusline.json` 和 `session-id` 移到別處，把提醒中寫的對話 ID 寫進新的 `session-id` 檔，再啟動 Agent，搬移就會以 `"source": "recorded"` 重新進行。請使用提醒中的 ID，不要隨便取 `cache/last_conversations.json` 裡的項目：記錄的 `session-id` 不會經過上面那些檢查。

會讀取 Antigravity 對話的外部工具（例如用量統計工具），對於有使用 `agy-home` 的 Agent，請改讀它的 `agy-home/conversations/` 資料夾（`~/.agend/instances/<name>/agy-home/conversations/`），而不是帳號資料夾。仍使用共用方式啟動的 Agent（登入只存在系統鑰匙圈）會把對話留在帳號資料夾。

### Active Decisions

Fleet 啟動時預載最多 20 筆 active decisions，每筆內容截到 200 字元；daemon 再篩選
相關條目，指令最多顯示 15 筆摘要、每筆最多 120 字元，並提示用 `list_decisions`
查看其餘條目。這是啟動時的快照，不是即時推播；要看完整、最新或啟動後新增的 decisions，
請呼叫 `list_decisions`。它回傳標題（id、標題、範圍、日期、tags）；要看某一條的全文就傳 `id`，要看全部就傳 `full: true`（#2152）。

### Session snapshots

崩潰恢復可寫入 `rotation-state.json`；歷史檔名不代表目前仍依 Context 用量輪替。
之後啟動時，daemon 讀取 snapshot，並嘗試以 `[system:session-snapshot]`
前綴送入作為背景脈絡，不嵌入指令檔。讀取後會標記為本次啟動已消費，並嘗試刪除
檔案，正常情況下不會每次重啟再送。

---

## 密鑰

位置：`~/.agend/.env`

```
AGEND_BOT_TOKEN=123456789:AAH...
GROQ_API_KEY=gsk_...          # 選用，語音轉文字
```

`~/.agend/.env` 的值優先於繼承的 shell 環境變數。這確保 `.env` 中設定的密鑰不會被 shell profile 中的變數意外覆蓋。

## classicBot.yaml

ClassicBot 模式使用獨立設定檔 `~/.agend/classicBot.yaml`。首次在 Discord 文字頻道使用 `/start` 時自動建立，也可手動編輯。

```yaml
# ClassicBot 設定
# 可用 backends: claude-code, codex, opencode, kiro-cli, antigravity, grok, muse, opencode2
defaults:
  backend: claude-code          # 所有 classic channel 的預設 backend

channels:
  general-chat:                 # YAML key 可自訂；實際 ID 與名稱由下列欄位指定
    channelId: "1234567890"     # Discord channel ID
    name: "general-chat"       # 推導 instance 名稱時使用
    backend: antigravity        # 可選：覆蓋此 channel 的預設 backend
    createdBy: "123456789012345678"
    createdAt: "2026-04-12T02:00:00Z"
  dev-help:
    channelId: "9876543210"     # 未設定 backend → 使用 defaults.backend
    name: "dev-help"
    createdBy: "123456789012345678"
    createdAt: "2026-04-12T02:10:00Z"
```

### 主要行為

- **Backend 優先順序**：channel `backend` → `defaults.backend` → `fleet.yaml` `defaults.backend` → `claude-code`
- **自動更新**：`/start` 新增 channel，`/stop` 移除 channel
- **重新載入**：每 30 秒偵測變更；backend、model、自動暫停或 profile 等啟動設定改變時，會重啟執行中的 agent；支援的執行期設定則直接套用。
- **Instance 命名**：`classic-<sanitized-channel-name>-<channelId末4碼>`；非主要連線加上經清理的 adapter 後綴。已保存的 `instanceName` 優先，否則由 `name`（未填時為 channel ID）推導，不直接取自任意 YAML key
- **Discord auto-collab**：`/start` 自動開啟 collab；預設只有發送者自己文字中的精確 `<@bot>` 提及才觸發回合。開啟 `reply_triggers` 後，也接受直接回覆該 bot（一跳）；若被回覆的訊息本身是在回覆 bot，仍不觸發。無論此設定開關為何，轉發的 reference 與轉發內容裡的提及都不算對 bot 發話；轉發圖片仍保留作為脈絡。
- **回覆觸發設定**：**設定 → Agent 共用設定** 顯示 fleet 預設（關閉）；**聊天與連線 → ClassicBot 預設值** 與各 ClassicBot 房間編輯視窗顯示繼承的有效值及覆寫。變更立即生效，不重啟 agent。例如 `fleet.yaml` 設 `defaults.reply_triggers: true`，仍可在 `classicBot.yaml` 設 `channels.<key>.reply_triggers: false`，讓該房間只接受提及。
- **Fleet `/collab`**：逐 instance 的記憶體開關，fleet 重啟後重置；讓 bot／webhook 訊息通過 fleet topic 的 bot 篩選，不取代存取控制
- **`agend ls`**：classic instance 會顯示 `(classic)` 標籤

### 額外欄位

| 欄位 | 類型 | 說明 |
|------|------|------|
| `defaults.model` | string | 所有 classic channel 的預設模型 |
| `defaults.auto_pause_after` | number | 閒置幾分鐘後暫停；`0` 停用，未設時繼承 |
| `defaults.tool_progress` | `off` \| `standard` \| `verbose` | 處理中氣泡的詳細程度，未設時繼承 |
| `defaults.context_lines` | number | 每次訊息前注入的聊天記錄行數（預設 5，設 0 停用） |
| `defaults.allowed_guilds` | string[] | 獲准新啟動 ClassicBot 的 Discord 伺服器 ID（空白／省略會申請核准） |
| `defaults.allowed_groups` | string[] | 獲准存取的 Telegram 群組 ID（空白／省略會申請核准） |
| `defaults.allowed_users` | string[] | 獲准新啟動的 Telegram 私訊使用者 ID（空白／省略會申請核准） |
| `defaults.admin_users` | string[] | Classic 管理員 ID；平台間的指令 gate 不同，見[指令介面矩陣](../command-surface.zh-TW.md)。Classic Telegram `/raw` 目前被擋住；Fleet 隱藏 `/raw` 須有 owning bot 的 F |
| `defaults.reply_triggers` | boolean | channel → Classic defaults → `fleet.yaml` defaults → `false`；控制原生回覆是否觸發 collab 房間 |
| `defaults.reply_completion_guard` | boolean | 個別 channel → Classic defaults → fleet defaults → `true`；仍需上述 backend capability |
| `channels.<key>.channelId` | string | 真實 channel／chat ID；未填時使用 YAML key |
| `channels.<key>.name` | string | 顯示名稱；未填時使用 channel ID |
| `channels.<key>.adapterId` | string | 所屬 bot 連線；非主要連線的自動 instance 名稱會加上 adapter 後綴 |
| `channels.<key>.instanceName` | string | 已保存的明確 instance 名稱，優先於自動命名 |
| `channels.<key>.model` | string | 個別 channel 模型覆蓋 |
| `channels.<key>.context_lines` | number | 個別 channel 聊天記錄行數 |
| `channels.<key>.auto_pause_after` | number | 閒置幾分鐘後暫停；`0` 停用，未設時繼承 |
| `channels.<key>.tool_progress` | `off` \| `standard` \| `verbose` | 處理中氣泡的詳細程度，未設時繼承 |
| `channels.<key>.backend_options` | object | 與預設合併的 backend 選項，包括 credential profile |
| `channels.<key>.display_name` / `description` | string | Agent 顯示名稱與說明 |
| `channels.<key>.web_echo` | boolean | 此 ClassicBot 房間的 web chat 同步；未設定時依 `web.echo_to_channel`（預設開啟），`false` 讓這個房間保持關閉 |
| `channels.<key>.reply_completion_guard` | boolean | 個別 channel 的人類回覆 guard 覆寫 |
| `channels.<key>.reply_triggers` | boolean | 個別 collab 房間的回覆觸發覆寫；明確的 `false` 可覆蓋已開啟的預設 |
| `channels.<key>.collab` | boolean | @mention 觸發的協作模式（預設 `false`） |
| `channels.<key>.pre_task_command` | string | 每次訊息前貼入的原始命令 |

新啟動時，ClassicBot 管理員（`admin_users`）可直接啟動；其他使用者須有明確的伺服器／私訊使用者授權，否則透過 General 的「允許／允許＋設為管理員／忽略」按鈕申請。Telegram 私訊核准加入 `allowed_users`。Telegram 群組仍須由 ClassicBot 管理員啟動；「允許」只授權群組，「允許＋設為管理員」另提升申請者。既有已註冊頻道繼續運作，Discord DM 仍不支援。核准不會自動啟動 Agent，請再次 `/start`（群組用 `/start@OurBot`）。

### 手動管理

可手動編輯 `classicBot.yaml`：
- 變更所有 classic channel 的預設 backend
- 覆蓋特定 channel 的 backend
- 移除 channel（等同 `/stop`）
- 新增 channel（下次 reload 時載入，但需重啟 fleet 才會啟動 instance）

### Telegram ClassicBot 指令

群組內請明確指定 bot：`/start@YourBot codex`，或用 `/start@YourBot` 開啟 backend
選單；名稱是 Telegram bot username，不是 AgEnD instance 名稱。群組中的裸指令
（沒有 `@YourBot`）會忽略；私聊可直接用 `/start`。

每個 bot 連線都有自己的 Classic 註冊與訊息 dedup 範圍，首次註冊前也一樣。
同一 fleet 的多個 bot 收到同一則群組訊息時，其他 bot 拒絕 `/start@YourBot`
不會先吃掉目標 bot 的 copy；同一 bot 的重送仍會去重。群組／使用者白名單及群組
`/start` 的管理員要求並未放寬。

這只適用於 AgEnD 已收到的 update。Telegram privacy mode 影響哪些群組訊息會傳給
bot，見[官方 FAQ](https://core.telegram.org/bots/faq#what-messages-will-my-bot-get)。
指定 bot 的指令失敗時，先確認目標 adapter 是否收到 update，再查 polling／webhook
錯誤與路由；僅憑另一個 bot 在線不能判定訊息在哪一層消失。

---

## Claude 提示快取 TTL

`backend_options.claude-code.prompt_cache_ttl` 決定 Claude Code 要求 API 保留提示快取多久：`"1h"` 或 `"5m"`。不設定（預設）時由 CLI 自行決定。

```yaml
instances:
  reviewer:
    backend: claude-code
    backend_options:
      claude-code:
        prompt_cache_ttl: "1h"
```

- **如何傳入：** AgEnD 啟動 instance 時，會把 `CLAUDE_CODE_PROMPT_CACHE_TTL` 和 `CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL` 設成這個值，涵蓋主對話與它的子 Agent。
- **何時生效：** 在 instance 下次啟動或重新啟動時。
- **費用：** 1 小時的快取寫入比 5 分鐘的貴（基本輸入價的 2 倍對 1.25 倍）。只有在 instance 的閒置空檔原本會讓快取過期時才划算。
  - **Fleet → 快取** 會顯示它的空檔有多常超過 TTL，以及因此多花的費用。
  - 對 5 分鐘快取，也會顯示它實際能撐多久（**實際存活**）。當快取在 5–60 分鐘的空檔中確實會過期時，卡片會建議設定 `"1h"`。
- **計費方式：** 明確設定的值會略過 CLI 自己對訂閱與額外用量的檢查，因此不論帳號的計費方式都會套用。但下列限制仍然適用。
- **限制：**
  - 需要 Claude Code 2.1.242 或更新版本。
  - fleet 環境中若有 `FORCE_PROMPT_CACHING_5M=1`，會蓋過這個設定，維持 5 分鐘。
  - 1 小時快取需要支援它的 API gateway 或雲端供應商。請見 Claude Code 的[提示快取說明](https://code.claude.com/docs/en/prompt-caching#choose-the-ttl-yourself)。

## Credential profiles（同一 backend 的多個帳號）

可從「設定 → AI 帳號與金鑰 → 帳號」選擇具名帳號並連接。若該帳號提供終端機流程，也可使用以下指令。

Kiro CLI、Codex、Claude Code 與 Antigravity 支援 `backend_options.<backend>.credential_profile`，選擇與預設
共用登入分開的帳號。其他 backend 尚未實作，設定後會警告此選項被忽略。
名稱必須符合 `[A-Za-z0-9][A-Za-z0-9._-]{0,63}`；可放在 instance 或 defaults：

```yaml
instances:
  work-agent:
    backend: kiro-cli
    backend_options:
      kiro-cli:
        credential_profile: work
  personal-agent:
    backend: kiro-cli
    backend_options:
      kiro-cli:
        credential_profile: personal
```

同一有效 profile 共用登入，不同名稱各自隔離。某個 profile 的登入過期時，警示會寫出該 profile、只列出用它的
instance，並附上為它登入的指令。繼承 defaults 後仍無有效 profile 時，
不新增 profile 目錄，也不修改原本的共用登入啟動方式。Profile 位於
`~/.agend/credential-profiles/<backend>/<profile>`，可由多個 instance 共用。

### Kiro

若要從主機終端機登入：

```bash
XDG_DATA_HOME=~/.agend/credential-profiles/kiro-cli/work kiro-cli login
```

Kiro 的登入／對話資料庫為私有真檔案，不會把資料庫 symlink 回共用登入。
大型 runtime cache（`kas`、`node`、`bun`、`cli-checkouts`）則連回共用副本。
新 profile 除這些 cache 外起初為空；`knowledge_bases`、shell `history` 等資料也屬於
profile，要共用時需自行複製。

用設定更新切換現有 agent：

```
update_instance_config(name: "research-a",
  config: { backend_options: { "kiro-cli": { credential_profile: "personal" } } })
```

啟動選項改變時會重啟 running instance，回覆會說明重啟是否成功；paused／stopped／
crashed instance 不因此啟動，下次啟動才讀取新設定。`credential_profile: null` 清除
instance 覆寫並繼承 fleet 預設；未繼承具名 profile 時才使用共用登入。

`update_instance_config` 將有效 profile 名稱改為另一個具名 profile 時，會檢查是否有
可辨識的已存登入；缺少時拒絕切換並附登入指令。這不驗證 token 是否過期，也不保證
手動編輯 YAML 後的啟動會套用同一檢查。回到共用登入不受具名 profile 的登入檢查限制。

**切換 running Kiro instance 會開新對話。** 它把登入與對話存於同一個 `data.sqlite3`，
換 profile 就換了一整份對話集合。AgEnD 該次啟動會跳過 resume，並用自己的紀錄交接
給新對話（最近 30 則訊息、任務卡，以及到哪裡找更多內容），不搬移 CLI 對話庫。重啟成功後
回傳 `conversation_carried_over: false` 與 `handover_chars`（這份交接的長度）。0 表示 CLI
沒有收下。下次啟動會再給一次，除非 CLI 在那之前已經收下其他訊息。未執行的 instance 會在
下次啟動時收到交接，所以更新時不回傳這些欄位。

### Codex

```bash
CODEX_HOME=~/.agend/credential-profiles/codex/work codex login
```

Codex profile **只換 `auth.json` 的來源**。Instance 仍使用自己的 CODEX_HOME 與
私有 `config.toml`；對話與 thread/state/memory 資料庫仍共用，因此切換不刻意開新對話，
兩個帳號可見相同歷史。這與 Kiro 的檔案布局不同。

尚未用第二個付費帳號驗證跨帳號對話能否重新開啟，以及兩個帳號是否確實分開計費；
不要把共用歷史等同於保證跨帳號 resume 成功。

### Claude Code

在聊天室為 profile 登入（fleet admin）：

```
/login claude-code work
```

它會在 `/login claude-code` 用的同一個瀏覽器終端裡，為該 profile 執行 `claude auth login`，
所以用手機也能完成。Discord 上用 `/login` 並選 `backend: claude-code`、`profile: work`。
也可以在主機上登入：

```bash
CLAUDE_CONFIG_DIR=~/.agend/credential-profiles/claude-code/work claude auth login
```

登入成功後，AgEnD 只喚醒或重啟使用該登入的 instance：profile 登入不會動到使用預設登入的
instance，反之亦然。Kiro 與 Codex 的 profile 也用同樣的方式登入：`/login kiro-cli work` 或 `/login codex work`。
`/login` 不能登入 Antigravity：請到「設定 → AI 帳號與金鑰」，在該帳號按「連接」（需要 Antigravity 1.5.0 以上）。

Claude Code profile 是一個獨立的 `CLAUDE_CONFIG_DIR`。登入、帳號、各專案的信任設定、
`settings.json` 與所有對話（`projects/`、`sessions/`、`history.jsonl`）都屬於該 profile。
你的 `CLAUDE.md`、`agents`、`commands`、`skills`、`output-styles` 與 `plugins` 連回
`~/.claude`（或你自己設定的 `CLAUDE_CONFIG_DIR`），各處相同。新 profile 的 `settings.json`
一開始複製你的設定（permissions、hooks、env、啟用哪些 plugins）；之後就屬於該 profile，
任一邊後來的變更（例如 `/model`）只留在那一邊。

Claude Code 對專案的自動記憶（`projects/<repo>/memory/`）也以同樣方式共用：每次以 profile
啟動時，該 instance 所在 repository（git worktree 以主 checkout 為準）在 profile 裡的記憶
資料夾會連到 `~/.claude` 底下的那一份，所以同一個 repository 的每個 instance 不論用哪個登入，
都共用同一份記憶。只有記憶共用，旁邊的對話仍屬於該 profile。profile 裡已經有筆記的記憶資料夾
絕不會被取代：AgEnD 會保持原樣並記錄警告。

macOS 上 claude 把登入存在鑰匙圈（Keychain），項目名稱依 profile 目錄而定；
兩個 profile 不會共用或覆寫彼此的項目，預設登入也不受影響。

`update_instance_config` 拒絕切換時，請用 `/login claude-code <profile>`，或照回覆中的指令原樣執行：它帶著 AgEnD 啟動時用的完整絕對路徑，
而 macOS 的鑰匙圈項目正是依這個路徑字串命名。

沒有 profile 的 instance 啟動方式與以前完全相同：AgEnD 不設定 `CLAUDE_CONFIG_DIR`
（你自己設的照舊生效），也不建立任何目錄。Fleet 的 `ANTHROPIC_API_KEY` 只傳給「自己的
設定目錄沒有 claude.ai 登入」的 instance——規則與以前相同，只是看的是 profile 的目錄。

**切換 running Claude Code instance 會保留原本的對話**（#1753）。舊 CLI 停下、新 CLI 啟動之間，AgEnD 會把這個
session 的對話紀錄（`projects/<目錄>/<session>.jsonl`）、它的資料夾與檔案歷史複製到新 profile，並把副本設成最新的一份，
讓重啟時的 `--continue` 接上它。
- 舊 profile 保留自己那份，所以切回去會回到同一段對話（含期間新增的部分）。
- 切換本身不會讓提示快取變空。在同一個快取範圍內（組織；供應商隔離工作區時還包括工作區），模型與提示前綴不變時，
  通常會沿用原本的快取。快取範圍、模型或 profile 設定不同，或快取已過期時，下一次回覆可能要重建快取（這一輪會比較慢，並以完整價格計費）。
- 回覆會帶 `conversation_carried_over: true`。AgEnD 把對話複製到另一個 Claude 帳號時，會在 Agent 的 **紀錄** 分頁留下紀錄，不會在聊天裡送出複製通知。
- 設定與登入仍各屬各的 profile，兩邊其他對話紀錄維持原狀。專案自動記憶依上文共用；profile 已有非空記憶目錄時會保留。
- Agent 自己的 MCP 伺服器也會一起帶過去（M-3749）：用 `claude mcp add` 加在 user scope、以及加在這個 instance 資料夾
  local scope 的伺服器，會合併進新 profile 的 `.claude.json`。新 profile 已有同名的伺服器時保留它原本的設定，不會覆蓋。
  不論對話有沒有帶過去都會這樣做。切換前會先記下 Agent 當下有哪些伺服器（包括這次工作中才加的），
  之後啟動時才能看出哪些沒帶過來。

無法複製時，切換會開新對話，交接方式與 Kiro 相同，回覆的 `carry_failed` 會說明原因。可能的原因有：還沒有 session、
新 profile 已有這段對話的另一個版本、空間不足，或複製失敗。

Agent 換到另一個 profile 啟動時，若少了上次啟動時有的 MCP 伺服器（例如在停止狀態下切換，或合併寫不進去），
AgEnD 會告訴它少了哪些，並附上加回來的 `claude mcp add -s local` 指令；「需要你」會列出
**切換 AI 帳號後缺少 MCP 伺服器**，直到伺服器加回來或有人在那裡按確認。沒換 profile 時自己移除的伺服器不算，不會提醒。

### 各自的額度

`/usage`、`get_usage` 與 dashboard 依 running／paused instance 的有效 backend／profile
分別顯示。例如有效的 Kiro `work`／`personal` profile 顯示為 `Kiro (work)`、
`Kiro (personal)`；使用共用登入時顯示預設列。僅供 stopped／crashed instance 使用的
來源會被過濾。

Claude Code profile 也有自己的額度列：`Claude (work)` 只讀 `work` profile 自己的登入
（macOS 上是它的鑰匙圈項目），不會讀預設登入。用量 API 無法回應時，各列只會改用自己
instance 的 statusline 寫下的額度。尚未登入的 profile 會顯示「尚未登入」、
`/login claude-code <profile>` 與在主機上登入用的那行指令，不會顯示其他帳號的數字。沒有 Claude profile 的 fleet 仍只有一列 `Claude`，
與以前完全相同。

AgEnD 電腦上的每個 Claude 登入都有一列，不論有沒有 instance 在用（#2236）：預設登入（有 profile 時顯示為
`Claude (default)`），以及 `credential-profiles/claude-code/` 下的每個 profile。額度用完的訂閱通常正是已經沒有
instance 在用的那個，所以它會留在畫面上，顯示 100% 與重置時間，或顯示用量端點限流。沒有 instance 使用且尚未登入的
profile 不顯示。兩個登入若是同一個帳號，會顯示成兩列（AgEnD 無法從檔案判斷一個登入實際用的是哪個帳號）。Discord bot
的活動狀態列仍只計算它自己執行中的 instance 用到的訂閱。

有效的 Kiro profile 沒有可讀登入資料時仍顯示 signed-out 提示。是否顯示也依 provider
而異：Codex 缺少 OAuth 額度查詢憑證時會省略，包括只有 API key 的 profile。各列不相加；
不同 profile 名稱不保證不同計費帳號。

---

## 資料目錄

AgEnD 會以 `0700` 建立主目錄（預設 `~/.agend`，也可由 `AGEND_HOME` 指定），包含 umask 為 `0002` 的主機。
若既有目錄是目前使用者擁有的真實目錄，卻允許群組或其他人寫入，AgEnD 會將主目錄收緊為 `0700`，並記錄一行訊息；
不會遞迴修改檔案，也不會改動本來就不允許群組或其他人寫入的主目錄。非目前使用者擁有的目錄，或路徑包含符號連結時，
仍會拒絕：請使用執行 AgEnD 的帳號所擁有的真實目錄。本機操作端的目錄和 socket 仍各自檢查私有權限。
網站的 shell／WSL 安裝指令也會先準備這個權限邊界，再執行舊版套件的設定流程。

`~/.agend/`：

| 路徑 | 用途 |
|------|------|
| `fleet.yaml` | Fleet 設定檔 |
| `classicBot.yaml` | ClassicBot room 設定（per-channel backend） |
| `.env` | Bot token + API keys |
| `daemon.log` | Fleet daemon 日誌 |
| `fleet.pid` | Fleet manager PID |
| `scheduler.db` | 排程 + 決策 + 任務（SQLite） |
| `events.db` | 事件日誌 + 活動日誌（SQLite） |
| `access/access.json` | 存取控制狀態 |
| `instances/<name>/` | 每個 instance 的運行時資料 |
| `instances/<name>/channel.sock` | IPC Unix socket |
| `instances/<name>/statusline.json` | 最新 CLI 狀態 |
| `instances/<name>/rotation-state.json` | 崩潰恢復 snapshot（之後啟動時一次性消費，不依 Context 用量輪替） |

### 登入通知與每日提示

登入通知（`web.notify_login`）與每日提示（`defaults.tips`）一律發在頻道，與 2.3.2 之前相同，不會私訊（Telegram bot 無法私訊還沒啟動過它的使用者）。兩者都是 `true`（預設）或 `false`。`web.notify_login: false` 只關閉管理員的本機登入通知；訪客與公開連結安全通知仍會發出。登入碼、重新發送的登入碼、訪客登入碼與公開連結仍以私下方式送出。

在**設定 → 存取與安全 → 網頁登入通知**（頻道／關閉）與 **Agent 共用設定 → 每日提示**（開關）調整，變更立即生效。

2.3.2 beta 曾提供的私訊選項已撤回。舊的 `notify_login: dm`、`tips: dm` 以及任何 `web.notice_delivery` 路由仍可讀取，視為 `true`。啟動或接受重新載入時，AgEnD 會改寫成 boolean 並移除 `web.notice_delivery`，保留註解與 `.bak`；在那之前 `agend validate` 會發出警告。

### Web chat 主題同步（2.2 web 線）

fleet-topic instance 預設會將 web chat 訊息同步至自己綁定的 Telegram 或 Discord 主題。可設定 `web.echo_to_channel: false` 關閉，或在 **Settings → 聊天與連線 → 網頁聊天** 切換。同步文字使用 `🌐 web · <名字>: …`（網頁使用者的名字，沒有時是 `web-user`，#1827），附件只顯示檔名，長文字會附上請看 web chat 的提示。這只是顯示副本：bot 自己的訊息不會觸發 Agent 新回合。純 web fleet 不做同步。ClassicBot 房間（包括群組頻道）也會同步：`classicBot.yaml` 裡沒有設定 `channels.<key>.web_echo` 的房間，依照 `web.echo_to_channel`（因此預設開啟，全 fleet 關閉時也跟著關閉）；設為 `false` 讓該房間保持關閉，設為 `true` 則不論全 fleet 的開關都保持開啟（#2054）。同步失敗只記錄日誌，不會使 web 投遞失敗或延遲。每筆副本的排序等待總共最多五秒，包含排隊與 admission；平台請求結束或期限到達後，Agent 回覆就繼續。逾時會丟棄尚未開始的副本並記 warn；已在飛的副本可能晚於回覆出現，其晚到結果另記日誌。不自動重送副本。

同步本文與附件名稱的 mention／command token 改成可見 ASCII 標籤，例如 `[mention: 200]`、`[at: botname]`、`[command: cmd at bot]`。先做相容正規化與 format-character 移除；URL、email local part 與一般路徑斜線保留。Discord 另設定 `allowedMentions: { parse: [] }`；Telegram 傳送不含 mention entities 的純文字。共用 ingress 在作者是該平台已設定的 fleet bot 帳號、且本文以固定 `🌐 web · ` 開頭時丟棄副本，不依賴 echo 開關或 send ACK。同平台只要還有任一已設定 world 的 bot 身分未知，也會在 trigger 判斷前丟棄帶平台 bot 作者旗標的前綴候選並記 debug。這段暫時隔離不影響人類貼上的前綴；身分全部就緒後，非 fleet bot 維持原 admission／collab 規則。不將未知作者當成 fleet bot，也不使用近期 message-ID cache。

### Canvas Worker 特效：已移除（#2793）

Canvas Worker 特效（上傳後在隔離 Worker 中執行的特效，#2275）已移除，沒有任何方式能開啟：設定頁沒有開關；特效工具（`upload_web_effect`、`list_web_effects`、`preview_web_effect`、`profile_web_effect`、`apply_web_effect`、`remove_web_effect`、`delete_web_effect`）與 `export_web_mod`／`propose_web_mod` 不會提供給 agent，直接呼叫也會拒絕；特效頁面與路由也會拒絕。

已存的 `web.experimental.canvas_worker: true` 或 `false` 照常載入、不起作用，也留在檔案裡，降版後仍找得到。已存的特效、套用位置、特效選擇與 mod 都原封不動留在磁碟上；含特效的 mod 無法安裝。

落花、點擊星星等只含資料的環境效果（`set_web_ambient`），以及主題、小工具和自訂 CSS 都不受影響。

### 首次設定時從瀏覽器登入後端

本機的 `agend setup` 頁面會在 fleet 啟動前提供 Kiro、Claude Code、Codex 的登入控制。Kiro 的登入方式、組織 Start URL 與區域，以及 Claude 回傳的驗證碼，都在瀏覽器輸入；Codex 會顯示供應商連結與裝置碼。不會開放瀏覽器終端機或任意指令輸入。**Web only（不使用 bot）** 與 bot 設定共用此流程。Antigravity 等其他後端仍走明確的主控台備援路徑。

安裝程式可用 `agend setup --backend-signins kiro-cli,claude-code,codex` 指定清單，網頁不能移除這些已選的後端。選擇 **Sign in later** 只會在私有的 `backend-signin-pending.json` 留下標準後端 ID，即使沒有 agent 使用該後端，也會顯示在 **Needs you**。**設定 → AI 帳號與金鑰** 提供相同的瀏覽器控制；檔案不含驗證碼、供應商網址或憑證，也不能當成登入成功的證明。每個已選後端都必須驗證登入或明確略過，且登入程序確認關閉，才可啟動 fleet。

登入控制必須使用 AgEnD 電腦上仍有效的 setup cookie，透過 `--tunnel` 一律拒絕。重新整理會接回同一次嘗試；畫面重繪不會讓已回答的提示再次接受輸入，若 CLI 重問，請取消再重試。若無法確認程序已關閉，setup 會拒絕交接；請在主機關閉該 setup 的登入程序，再重新執行 setup。寫入設定仍需要原有的主機確認。

`agend setup --backend-signin-capabilities` 只輸出安裝程式用的能力 JSON，不開啟 setup，也不清除完成標記。Windows 安裝程式只有在版本 1 的 setup、dashboard、installer 能力旗標都成立時才使用新流程：先安裝 AgEnD，再於 setup 頁面登入後端。舊版套件保留主控台備援。已有設定的安裝會用 `agend web --code --backend-signins kiro-cli,claude-code,codex` 開啟儀表板清單，單純導覽不會啟動登入。安裝進度 ID 維持相容；最後狀態會重新檢查登入，略過的後端不會被說成已登入。Antigravity 仍為明確的主控台備援，尚未啟用被動裝置驗證橋接。

只有目前有效的管理員工作階段可操作登入，直接連線或透過公開連結都可以（M-3278）。agent 的 header token、唯讀工作階段與訪客，都不能讀取提示或送出答案。Kiro、Claude、Codex 的預設帳號使用具名控制，AgEnD 電腦上的 Claude Code 具名帳號（憑證設定檔）也是：在 設定 → AI 帳號與金鑰 按 **登入** 會開啟同一個對話框，標題帶帳號名稱，登入寫進該設定檔自己的資料夾（`CLAUDE_CONFIG_DIR`），不會動到預設帳號。對話框自己開始的登入，在對話框關閉時結束（不會結束其他 session 或分頁開始的登入）；而且只會登入「拼法完全一致、已存在」的帳號，或設定檔指名（agent、聊天室或 fleet 預設）但資料夾還不存在的帳號——伺服器會用「新增」同一套檢查（`exists`、`case_clash`、`unsafe_root`）建立資料夾，並在同一步開始登入。其他名稱會被拒絕（`signin_profile_unknown`），也不會建立任何資料夾。其他後端的憑證設定檔保留原有流程；控制項下方的小字連結 **改用主控台備援** 會為同一個帳號開啟原有流程。遇到不支援的畫面，可明確選擇 **改用主控台備援**。頂端狀態列可重新開啟進行中的嘗試。成功登入後會沿用原有的預設帳號 agent 恢復流程（具名帳號則只恢復該帳號上的 agent）；若只是確認原有憑證仍有效，不會重新啟動正在執行的 agent。登入、安裝、舊版與 profile 流程共用同一個寫入保留名額。

### 用量提醒

「設定 → 通知」可即時編輯 `defaults.quota_notice`，不需重新啟動 Agent：

```yaml
defaults:
  quota_notice:
    enabled: true
    thresholds: [10]       # 剩餘百分比，不是已用百分比
    periods: [weekly]     # session、hourly、daily、weekly、monthly
    target: general       # General 或已設定的 Fleet Agent topic
    backends:
      kiro-cli:
        periods: [monthly]
instances:
  worker:
    quota_notice:
      enabled: false      # 這個 Agent 不提供提醒規則
```

省略時也採用上述內建預設。規則依全隊、後端、Agent 的順序繼承；陣列整組取代。百分比最多 8 個，須為 1–99 的相異有限數值。空的 thresholds 或 periods 表示不提醒。Fleet Agent 與 ClassicBot 房間可覆寫 enabled、thresholds、periods；傳送對象由全隊共用。同一後端與登入設定的啟用 Agent 合併規則；關閉其中一個，不會關掉其他 Agent 的提醒。

只採用已知週期、有未來重設時間的最新實測百分比。session 與 hourly 分開計算。過期、無上限、到期而非重設，或不支援的資料不會產生提醒。CLI 狀態列與轉送資料也須為最新觀測值。Muse 分別檢查各額度週期的觀測時間；方案或其他週期更新不會刷新保留的舊讀值。舊格式的 Muse 讀值須等到新的實測資料才會恢復提醒。供應商回報的超額用量以剩餘 0% 計算。不增加供應商輪詢。帳號依後端與執行主機上的憑證來源／登入設定辨識，不靠電子郵件或顯示名稱合併。遠端主機必須提供自己的用量資料，不能套用 Fleet 主機的讀值。

私有的 `quota-notices.json` 會在送出前保留帳號、週期與門檻的傳送紀錄，跨重啟與改換目的地仍有效。失敗或結果不明的傳送不自動重送；狀態檔損壞或無法寫入時暫停選用提醒。備份 Fleet 時請保留此檔。真正的新週期會重新允許提醒，小幅重設時間漂移則不會。這是「最多提交一次」，不是平台已送達的保證。提醒送往指定的現有 topic，純網頁 Fleet 則使用 Notices；目的地不存在時不會自行改送其他 Agent。

提醒需要可讀取的最新用量資料，以及可用的 General／Notices 或指定 topic。資料或目的地不可用時，不會退回原本的 CLI 用量不足提示。傳送狀態檔損壞或無法讀取時，請還原有效備份後重啟 AgEnD；不要刪檔來重試可能已提交的提醒。系統會記錄警告，修復前持續暫停選用提醒。

只有用量不足提醒可設定。CLI 顯示已耗盡或受阻的訊息、各 Agent 的暫停與自動繼續狀態，以及既有的額度驗證、歷史文字防重播機制，一律保留。

[更新 Fleet、查看用量與管理 AI 帳號](../fleet-operations.zh-TW.md)
