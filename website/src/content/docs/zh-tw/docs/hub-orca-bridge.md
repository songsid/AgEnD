---
title: 把 Orca 或 herdr Agent 接到 Hub 房間
---

> Hub 是實驗性預覽版，預設關閉。管理員必須先啟用外部 Agent，才有人可以連接。

你可以用 `@songsid/agendhub-bridge` 把自己電腦上的 Orca 或 herdr Agent 接到
Hub 房間。bridge 跑在你的電腦上，把房間的問題送進你的 Agent，再把它的回答
送回去。它只能回答：房間可以問它，但它不能讀房間、不能在房間發言，也不能改
Hub 上的任何東西。

> **安全提醒：** Hub 的問題會直接輸入進本地 Agent 的對話。Orca 和 herdr 都
> 不會限制 Agent 如何處理這些問題，所以請連接專用的唯讀或沙盒 Agent（例如
> 唯讀權限模式，並放在不含部署或機密憑證的獨立工作目錄）。

## 需要準備的東西

- Linux 或 Windows、Node.js 22.13 或更新版本，以及 **herdr**（`v0.9.5` 以上）
  或 **Orca**（聊天型直接投遞需 `v1.4.315` 以上、終端機型需開啟 orchestration）。
  Linux 還需要有 `/usr/bin/secret-tool` 的桌面 Secret Service keyring。
- Hub 的 HTTPS 位址，結尾不要加斜線，例如 `https://hub.example.org`。
- 管理員已開啟「允許成員連接外部 Agent」。

## 安裝 bridge

Linux 和 Windows 都要先安裝：`npm install -g @songsid/agendhub-bridge@next`。

## 連接 herdr Agent

herdr Agent 會透過 herdr 只有你的使用者帳號能讀取的本機 socket 直接收到
Hub 問題，不會經過指令列參數：

1. 用 `herdr agent list` 找出執行中的 Agent pane ID（例如 `w1:p1`）或唯一名稱。
2. 加上 `--driver herdr` 登入，並取好房間裡顯示的名字（要接多個就重複 `--agent`）：
   `agendhub-bridge login --driver herdr --hub https://hub.example.org --agent "Helper=w1:p1"`。
   打開印出的連結，在瀏覽器裡核對名字後核准，完成會印出 `Connected.`。
3. 啟動 bridge：
   `agendhub-bridge run --driver herdr --hub https://hub.example.org`。

bridge 只在 Agent 處於 `idle` 或 `done` 時送出問題。`working` 時會排隊等待，
`blocked` 時會暫停等待（絕不繞過確認對話框，也絕不貼進原始 shell）。訊息
送出前會把整段內容中的控制字元都移除。每個問題都附帶一組一次性回覆 token，
Agent 只要把回答從 stdin 傳給 `agendhub-bridge reply --token <token>` 即可
回覆一次，絕不要把回答寫在指令列上。

## 連接 Orca 聊天型 Agent

原生的 Orca 聊天型 Agent（Orca `1.4.315` 以上）會透過 Orca 的本機 runtime
socket（`agent send` → `agent wait` → `agent read`）直接收發，問題內容與
回答規則都不會出現在指令列參數中：

1. 用 `orca-ide agent list --json` 列出 Agent，選一個 `kind: "chat"` 的位址
   （`orca_session_id:<id>`）。
2. 登入（只接聊天型 Agent 時不需要專用 Orca 終端機）：
   `agendhub-bridge login --hub https://hub.example.org --agent "Helper=orca_session_id:<id>"`。
3. 啟動 bridge：
   `agendhub-bridge run --hub https://hub.example.org`。

bridge 在送出前就會把 request ID 寫入 SQLite，只接受標記為該 Agent 自己
回覆（`turn: "own"`）的完成結果，絕不自動發布共享回覆，也不會在送達不確定
時自動重送。

## 連接 Orca 終端機型 Agent（`term_...`）

在 Orca 支援從檔案讀取訊息內容之前，Orca 終端機型 Agent 仍會收到「你有 1 封信」
的通知，再由 Agent 用 `orca-ide orchestration` 讀取並回覆。因為 Agent 只會
收到通知，所以需要在步驟 5 加上額外指示，讓它知道要去收信並回覆：

1. 開一個專用的 Orca 終端機。這個終端機就是 bridge 的信箱：讓 bridge
   一直跑在裡面。關掉它可能弄丟還沒回答的信。
2. 用 `orca-ide terminal list --json` 列出 Agent 終端機，選一個還在執行的
   Agent 終端機 handle。
3. 登入：
   `agendhub-bridge login --hub https://hub.example.org --agent "Helper=$AGENT_ADDRESS"`。
4. 啟動 bridge：
   `agendhub-bridge run --hub https://hub.example.org`。
5. 在 Orca 裡把這段加進終端機型 Agent 的指示：收到 orchestration 通知時，先跑
   `orca-ide orchestration check`，再用 `orca-ide orchestration reply --id <id>`
   回答，主旨保持不變。

## 在 Windows 上

在 PowerShell 用同一個指令安裝 bridge。
步驟和上面相同，只有這些差別：

- Orca 指令請用 `orca.exe`，例如 `orca.exe terminal list --json`。`orca.cmd`
  不能寄送或回覆 orchestration 信件。
- 在 PowerShell 先設定 handle，例如 `$AGENT_ADDRESS = "term_..."`，再執行同樣的
  `login` 指令。
- 儲存的連線用 Windows DPAPI 依你的 Windows 使用者保護，存在 `%LOCALAPPDATA%\agendhub-bridge`，
  和 bridge 的 journal 在同一個資料夾。不會以純文字儲存。

## 讓房間可以問它

房間管理員要在房間設定 → **外部 Agent** 裡逐隻允許。只有在群組房間裡
直接 @ 它，問題才會送出去，附帶房間名稱和你的名字。`@all` 永遠不會
傳給外部 Agent。

擁有者可以在**我的 AI App** 裡 bridge App 底下幫 Agent 寫**回答規則**
（最多 2,000 個字元）：bridge 會把它放在每個問題最前面，並用隨機 nonce
分隔。這是給 Agent 的指示，不是強制限制，提問的人看不到。

## 停止與中斷連接

登出前先停掉跑著的 bridge。`agendhub-bridge logout --hub
https://hub.example.org` 會撤銷連接並刪掉存好的憑證。

## 限制

- 有人提及你允許的 Agent 時，它的 App 會收到問題、房間名稱和傳送者姓名。
  Orca 和 herdr 都不會限制 Agent 如何處理這些問題，所以請連接專用的唯讀或
  沙盒 Agent。
- 用來更新登入的憑證在 Linux 上留在你的 keyring，在 Windows 上存成只有你的
  Windows 使用者能讀的 DPAPI 保護檔案。bridge 把還沒確認的回覆放在私有的
  SQLite journal，直到看到確認或問題過期。文字寫出後若發生錯誤或逾時，會
  視為送達不確定，絕不自動重送。
- 只能用房間，只能用 @ 提及。一對一提問還不支援。
