# 資料降版檢查：2.2 開發版 → 2.1.12

這是 #1441 Part C 的報告。**實測資料 store 可由 2.1.12 開啟、寫入，再由新版重新開啟；這不等於可安全 live 降版。** 舊版不執行多項新的安全政策，也不保留所有新功能。

> **以下是先前執行的結果。** CI 現在只用已發布的 **2.3.3** 執行這些檢查，腳本也拒絕其他基準版本，所以下面 2.1.12、2.2.6 與 2.3.1 的結果無法用目前的腳本重跑。要執行現在的檢查，請在 prefix 安裝 `@songsid/agend@2.3.3`，並傳入 Node 22 執行檔與 `2.3.3`。

## 證據與重跑

來源：新版 `34828033a007f8ef3cb22f07a96d12eb6d314069`；基準 `v2.1.12` commit `7a8160a12ac4024bffc5165b5b6e03af851cacf2`。舊版使用已發布的 `@songsid/agend@2.1.12`，沒有用新版依賴重建舊來源。

Linux x64 三階段成功：Node 22.22.2 / better-sqlite3 13.0.3 → Node 20.19.0 / better-sqlite3 12.11.1 → Node 22.22.2 / better-sqlite3 13.0.3。舊版依賴的實際 patch 版本有記錄；不宣稱 macOS、vendor CLI、session resume 或運行中 fleet 驗證。

本機 23 個 labelled group、build、test typecheck 通過；既有 focused 五檔 71/71。六個 compiled-JS counterfactual（schema version、ack metadata、舊 recovery、schedule deletion、normalized config loss、Kiro ownership）先 syntax check 通過，再直接 AssertionError 紅。這是 scratch build／installed-package probe，沒有宣稱六個 TypeScript mutation 或本機全套；所有變異 artifact 精確還原後往返再次通過。

```sh
# 當時 2.1.12 的執行方式（目前的腳本只接受 2.3.3）。
npm ci
npm run build
# 先用 Node 20 把 @songsid/agend@2.1.12 安裝到可丟棄的明確 prefix。
node scripts/check-data-downgrade.mjs /scratch/prefix/lib/node_modules/@songsid/agend /scratch/node20/bin/node 2.1.12
```

Runner 自建唯一 scratch AGEND_HOME，依序執行三階段；每階段關閉所有 store，輸出版本與斷言，最後只刪自己建立的目錄。子程序環境採 allowlist，不繼承 bot token、NODE_OPTIONS 或 live IPC 路徑。每階段在 import production leaf module 前攔截 child_process。Kiro 只呼叫檔案操作的 prototype method，不建 constructor。不啟 fleet、tmux、adapter、inspector、service 或 backend。CI 在 `data-downgrade.yml` 用 2.3.3 執行並上傳 JSON。

## 2.2.6（自 2.3.1 起）

同樣的三個階段當時也用已發布的 **2.2.6** 當舊版跑了一次，執行時用它自己附的 Node 22（`node_modules/@songsid/agend-node-<platform>`）。#2483 的 Mac 復原建議（`npm i -g @songsid/agend@2.2.6`，再 `agend restart`）和 #2481 的 Mac 自動還原，退回的就是這個版本。runner 會從套件讀出基準版本，並檢查各自用哪個 Node 執行。

2.2.6 通過和 2.1.12 相同的舊版檢查，差別如下，都在預期內：
- 它已經認得 `needs_you`，正規化重寫時也會保留；
- 它已經寫 outbox schema 5；
- 它的 Kiro 寫入走自己的 launch plan，所以 2.1.12 的共用寫入檢查不適用。

和 2.1.12 一樣，它的 task prune 不認得專案（見下），正規化重寫設定時會丟掉它不認得的欄位。

## 辦公室畫面（2.3.1 與 2.2.6）

`scripts/check-office-config-downgrade.mjs` 當時用已發布的 **2.3.1** 與 **2.2.6** 套件檢查了以下幾點：
- **fleet.yaml：** `office_access` 與 `office_pack_access` 存在 `dashboard` 之外。兩個版本的驗證器都接受這個檔案，舊版載入再重寫會保留這兩個欄位，回到新版後目前的權限檢查也看得到它們。
- **已存的辦公室（`web-offices.json`）：** 2.2.6 沒有辦公室畫面，從不讀這個檔案。2.3.1 的辦公室項目只接受 `id`、`name`、`skin`、`members` 與 `layout`；讀檔時，有其他欄位的項目會被丟掉，下一次儲存時會依它讀到的內容重寫整個檔案。所以比它新的東西都依辦公室 id 存在辦公室清單旁邊：編輯配置的 `overrides`（#2706）、夜間位置（`furnitureNight`，#2665）、保留座位（`seatFor`，#2691）、信件落點（`mailDrop`，#2736）與待命只在自己的區域走動（`stayInArea`，#4104；較舊的版本會忽略它，儲存時會把它丟掉，那間辦公室閒著的人就照以前一樣走動）。這項檢查會寫入一間含所有配置的辦公室，再用 2.3.1 的 store 讀取並儲存：每間辦公室都保留下來，只少了配置，因為 2.3.1 儲存時不會保留辦公室清單旁邊的資料。整個 fleet 的風格（`autoSkin`，#2716）也存在清單旁邊：較舊的版本會忽略它，儲存時會把它丟掉，所以整個 fleet 會回到預設風格，或各瀏覽器自己選的風格。Fleet 自己的等級頭銜（`levels`，#3679）也一樣：較舊的版本會忽略它們，儲存時會把它們丟掉，所以每間辦公室會回到儀表板內建的頭銜（外觀包自己的頭銜仍會顯示）。
- **在 2.3.2 之內：** #2706 之前的 beta 只在項目裡找 overrides，所以降回那一版後，辦公室會顯示但沒有配置，在那裡儲存會丟掉配置。#2736 之前的 beta（2.3.2-beta.14 及更早）會保留辦公室的配置，但不會保留存在旁邊的信件落點；在那裡儲存會丟掉信件落點。
- **外觀包**（`web-office-skins/`）是 2.3.2 才有的。2.3.1 會忽略這個資料夾，把用外觀包或溫馨的辦公室畫成辦公桌。在 2.3.2 之內，每個 beta 只讀得懂它認得的 manifest 欄位。用到較新欄位（例如 `mailDrop`，#2736）的外觀包，在較早的 beta 上不會列出，用它的辦公室在那裡畫成辦公桌。有 `bubblesByInstance` 或角色組自己的 `bubbles`（#3681）的外觀包，在它之前的任何版本上也一樣；用到 `idleVisits`（#3685）的外觀包，在它之前的任何版本上也是如此；任何 `bubbles` 裡有 `pat` 或 `feed`（#4119）的外觀包，或用到多圖／逐格長動畫欄位（`src` 陣列、物件清單 `frames`、`durations`、`once` 或 `loopFrom`，#4231）、自訂點心欄位（`snacks` 或 `characters.*.eat`，#4255）或自訂 Agent 名片欄位（`card`，#4256）、被拖曳姿勢（`characters.*.dragged`，#4267）的外觀包也一樣。除非在那裡上傳同 id 的外觀包，它仍會留在磁碟上，回到新版就會恢復。（#4266 的拖曳換座位偏好只存在瀏覽器 `localStorage`，舊版會自動忽略。）

回到新版也無法重建舊版儲存時丟掉的配置。若配置很重要，降版前請先備份 `web-offices.json`。

## 新 Fleet 的任務看板

新建立的 `fleet.yaml`（`agend init`、`agend quickstart`、設定頁）以前會寫入 `defaults.dashboard.task_board: false`，現在完全不寫任務看板的設定，所以看板是開啟的。降版時不需要另外處理：有 `dashboard` 的每個版本讀到沒有這個欄位的檔案，都會當成允許。更早的版本沒有這個設定，看板一律開啟。既有的檔案不會被改寫，所以自己選的 `false` 會保留。這項變更只是讓檔案變小，沒有新增欄位。

## 設定頁的預設目錄（2.3.1 與 2.2.6）

從 #2726 起，設定頁可以不填 agent 的工作目錄。這時 agent 會使用自己的工作區，而 fleet.yaml 會寫入完整路徑：`working_directory: <AGEND_HOME>/workspaces/<名稱>`。每個版本建立沒有指定目錄的 agent 時，寫入的都是同樣的形式。`scripts/check-setup-workdir-downgrade.mjs`（在 `data-downgrade.yml` 中）會照設定頁的方式寫出這份設定，「只用網頁」和接 bot 兩種都寫。當時接著檢查已發佈的 **2.3.1** 和 **2.2.6** 的驗證器接受這個檔案，而且它們的載入器讀到的是同一個資料夾。

## 結果

| 範圍 | 實測 | 限制／證據 |
| --- | --- | --- |
| Delivery outbox | `user_version` **5 → 4 → 5**，不重建資料表。新 consumed/acknowledged 欄位保留；舊版新增列的新欄位為 NULL。Admission 去重不變；舊版重啟恢復只重排未 begin 的 claim，已 begin 保留 `reconciliation_pending`。Integrity/FK 通過。 | 四個 TEXT 欄位及 attention index 為 additive（[新版](https://github.com/songsid/AgEnD/blob/34828033a007f8ef3cb22f07a96d12eb6d314069/src/delivery-outbox.ts#L609)); [舊版直接寫 version 4](https://github.com/songsid/AgEnD/blob/7a8160a12ac4024bffc5165b5b6e03af851cacf2/src/delivery-outbox.ts#L561)。舊版不蒐集新的 consumption/ack evidence，也無 Needs you；version 數字本身不是 schema fence。 |
| Scheduler／decision／task | 舊版可讀寫既有列與歷史，task completion 回新版仍可讀。未刪 schedule 的 retry 保留；舊版刪 schedule 會 cascade retry。Integrity/FK 通過。 | [Retry 表](https://github.com/songsid/AgEnD/blob/34828033a007f8ef3cb22f07a96d12eb6d314069/src/scheduler/db.ts#L99) 為 additive、帶 ON DELETE CASCADE。舊版不實作新的 usage-deferred retry；回新版時保留的 retry 可能再被評估。Probe 不跑 timer，不保證相同排程。 |
| 任務板（#2246） | 舊版把任務板卡片當一般 task 讀（標題、狀態、負責人），寫入時只動舊欄位。回到新版後：舊版 claim 的子任務會帶動主任務狀態，留言保留，舊版新建的 task 會補上卡號。**舊版的 prune 不認得專案**：設 30 天會刪掉進行中專案裡已完成且夠舊的卡片（設 36500 天則保留），只留下它的留言與歷史；新版下一次 prune 會清掉這些殘留。`task_watchers` 是只增不改的新表，舊版不會讀它：卡片的關注者在降版與再升版後都會保留；舊版 prune 刪掉卡片時會把它的關注者留下，新版下一次 prune 會清掉。**卡片上的檔案**同樣只增不改：`task_attachments` 資料表與 `task-files/` 資料夾都是新的，舊版不會讀（附檔的留言在舊版只顯示成 `📎 檔名` 那一行），卡片的檔案在降版與再升版後都會保留；舊版 prune 刪掉卡片時會把它的附件資料列與檔案留下，新版下一次 prune 會清掉。**留言討論串**（回覆、反應、編輯、解決、刪除，以及留言寫給誰）同樣只增不改：`task_entries` 新增 `parent_id`、`edited_at`、`deleted_at`、`deleted_by`、`resolved_at`、`resolved_by`、`notify`、`author_key`，資料表 `task_entry_reactions` 是新的。舊版不會讀它們：編輯過的留言在舊版顯示成新的文字，刪除的留言顯示成空白留言（**舊版看到的已刪除留言是空白**，原文確實已經不在），回覆顯示成一般留言，討論串的反應在降版與再升版後都會保留，舊版寫的留言沒有上層也沒有收件對象；舊版 prune 刪掉卡片時會把它的反應留下，新版下一次 prune 會清掉。**留言的處理狀態與未讀**同樣只增不改：`task_entries` 新增 `wakes`，資料表 `task_card_reads`、`task_reads_floor` 與索引 `idx_task_entries_at` 都是新的；舊版不會讀它們（留言就是沒有狀態、也沒有未讀數字），在降版與再升版後都會保留，舊版 prune 刪掉卡片時會把它的已讀標記留下，新版下一次 prune 會清掉。**交接紀錄**（子任務交給下一個負責的 instance，`task_handoffs`）也是同一種形式：只增不改，舊版不讀也不寫，降版與再升版後都會保留；舊版 prune 刪掉卡片時留下的列，新版下一次 prune 會清掉。由 `scripts/data-downgrade-phase.mjs` 實測。 | 任務板的欄位與資料表都是 additive，開檔時補齊（[migrate](../src/scheduler/task-board.ts)、[prune](../src/scheduler/db.ts)）。舊版不執行任務板規則：它的 `task done` 會直接完成等待人確認的卡片（source audit），`review` 狀態也只會顯示成不認得的狀態。由 `scripts/data-downgrade-phase.mjs` 實測。 |
| Event／activity／reaction | 舊版讀新事件、活動、消費 reaction，回新版可讀舊版新增事件。Integrity/FK 通過。 | [Store](https://github.com/songsid/AgEnD/blob/34828033a007f8ef3cb22f07a96d12eb6d314069/src/event-log.ts#L47) API/schema 相容；不測 transcript 或 live delivery。 |
| Needs you | Live-message pointer 逐 byte 保留，回新版可讀；新建 hub 無 acknowledgement capability。 | [Pointer](https://github.com/songsid/AgEnD/blob/34828033a007f8ef3cb22f07a96d12eb6d314069/src/needs-you-hub.ts#L201) 非持久授權；[registry 在記憶體](https://github.com/songsid/AgEnD/blob/34828033a007f8ef3cb22f07a96d12eb6d314069/src/needs-you-hub.ts#L107)。2.1.12 無此 hub；既有聊天訊息／按鈕可能殘留，但舊版不能操作。 |
| #1423 pending | 只在記憶體；close 不執行 effect，新 store 無 pending。 | [Store](https://github.com/songsid/AgEnD/blob/34828033a007f8ef3cb22f07a96d12eb6d314069/src/settings-confirmation.ts#L77)。未核准變更不轉移、不重播；在支援確認的版本重送。已提交設定仍在磁碟；舊 web handler 沒有新的 consent gate。 |
| fleet.yaml | Old raw loader 保留未知欄位及 channel 順序；effective loader 丟 `needs_you`、保留完整 nested `web`。Normalized load/dump 丟新頂層欄位與未知 extension。 | [新版](https://github.com/songsid/AgEnD/blob/34828033a007f8ef3cb22f07a96d12eb6d314069/src/config.ts#L201)、[舊版](https://github.com/songsid/AgEnD/blob/7a8160a12ac4024bffc5165b5b6e03af851cacf2/src/config.ts#L190)；重現舊 [topic bind/unbind](https://github.com/songsid/AgEnD/blob/7a8160a12ac4024bffc5165b5b6e03af851cacf2/src/cli.ts#L1194) 的轉換。**不是所有舊 manager save 都丟資料**：[patch save](https://github.com/songsid/AgEnD/blob/7a8160a12ac4024bffc5165b5b6e03af851cacf2/src/fleet-manager.ts#L7904) 重讀 raw YAML，保留無關 key。 |
| Kiro 檔案 | 新 agent JSON／.bak 經舊 writer/cleanup 後逐 byte 相同，回新版可辨 ownership。舊 shared writer 覆寫 foreign 同名 MCP／steering，cleanup 再刪除。 | [新版 ownership](https://github.com/songsid/AgEnD/blob/34828033a007f8ef3cb22f07a96d12eb6d314069/src/backend/kiro-agent.ts#L80)、[舊 writer](https://github.com/songsid/AgEnD/blob/7a8160a12ac4024bffc5165b5b6e03af851cacf2/src/backend/kiro.ts#L824)、[cleanup](https://github.com/songsid/AgEnD/blob/7a8160a12ac4024bffc5165b5b6e03af851cacf2/src/backend/kiro.ts#L1214)。舊 runtime 不選新 per-instance agent；保留檔案不等於保留隔離。不測真 Kiro conversation。 |

### 政策與 state consistency 退化

- YAML 保留不代表 enforcement。`web.view_access: session` 雖被舊 loader 保留，舊 `/view` read 仍公開（[舊](https://github.com/songsid/AgEnD/blob/7a8160a12ac4024bffc5165b5b6e03af851cacf2/src/view-api.ts#L212)、[新](https://github.com/songsid/AgEnD/blob/34828033a007f8ef3cb22f07a96d12eb6d314069/src/view-api.ts#L224)）。Public link/session 與 sensitive-settings 功能需要新 runtime，能 parse 設定不代表已 backport。
- 新版 Classic admission 與 settings consent 比 2.1.12 新；降版恢復舊政策，包括 empty-list admission。這是安全政策 rollback。
- 舊 channel-array patch 用 index，無新版 connection identity check；並行磁碟 reorder 可能把權限改到另一 connection（[舊](https://github.com/songsid/AgEnD/blob/7a8160a12ac4024bffc5165b5b6e03af851cacf2/src/fleet-manager.ts#L8012)、[新 fence](https://github.com/songsid/AgEnD/blob/34828033a007f8ef3cb22f07a96d12eb6d314069/src/fleet-manager.ts#L9002)）。此項是 source audit，非 leaf runner 實測；rollback 時停用配置 writer。
- Legacy/TUI Kiro 回到 cwd-wide `--resume`，缺新版 per-instance selection（[舊](https://github.com/songsid/AgEnD/blob/7a8160a12ac4024bffc5165b5b6e03af851cacf2/src/backend/kiro.ts#L716)、[新](https://github.com/songsid/AgEnD/blob/34828033a007f8ef3cb22f07a96d12eb6d314069/src/backend/kiro.ts#L928)）。V3 原已有獨立 ownership；不宣稱所有 engine 都失去隔離。

## 建議與 rollback 界限

實測 store 不需要破壞性 DB 降版 migration。不要讓兩版 fleet 同時存取同資料。操作員核准降版前先停 fleet，保留 AGEND_HOME 的一致備份（含 SQLite WAL）、fleet.yaml/.env，以及 workspace shared Kiro MCP/steering、agent JSON／backup。Live 時只 cp 一個 WAL DB 並非一致備份。

有在用任務板的話，啟動舊版前先把 fleet.yaml 的 `defaults.retention_days` 調高（例如 36500），回到新版後再改回來。否則舊版 prune 會把進行中專案裡超過保留天數的已完成卡片刪掉，回新版也救不回來。

保留 preimage：舊版 normalized YAML rewrite 或 shared Kiro write 會丟資訊。回新版可保留已測 DB metadata，但不能重建已丟 config、覆寫 workspace 檔、丟失 pending。整份還原舊 DB 備份亦會丟棄備份後的活動。用 2.1.12 對外開 web/channel 或共用 workspace 前，重新檢查政策。

本 PR 只改 verification script、CI、文件；revert 即可 rollback，無 production migration。Private Node bootstrap 與舊 updater 安全屬 #1446，本檢查不證明它們。
