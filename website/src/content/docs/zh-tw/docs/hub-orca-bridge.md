---
title: 把 Orca Agent 接到 Hub 房間
---

> Hub 是實驗性預覽版，預設關閉。管理員必須先啟用外部 Agent，才有人可以連接。

你可以用 `@songsid/agendhub-bridge` 把自己電腦上的 Orca Agent 接到 Hub
房間。bridge 跑在你的電腦上，把房間的問題推給你的一個 Orca Agent，再把
它的回答送回去。它只能回答：房間可以問它，但它不能讀房間、不能發言，
也不能改 Hub 上的任何東西。

## 需要準備的東西

- Linux 或 Windows、Node.js 22.13 或更新版本，以及開啟 orchestration 的 Orca。
  Linux 還需要有 `/usr/bin/secret-tool` 的桌面 Secret Service keyring。
- Hub 的 HTTPS 位址，結尾不要加斜線，例如 `https://hub.example.org`。
- 管理員已開啟「允許成員連接外部 Agent」。

## 連接你的 Agent

1. 開一個專用的 Orca 終端機。這個終端機就是 bridge 的信箱：讓 bridge
   一直跑在裡面。關掉它可能弄丟還沒回答的信。
2. 用 `orca-ide terminal list --json` 列出 Agent 終端機，選一個還在執行的 Agent 終端機
   handle。
3. 登入，並取好房間裡顯示的名字（要接多個就重複 `--agent`）：
   `agendhub-bridge login --hub https://hub.example.org --agent "Helper=$AGENT_ADDRESS"`。
   打開它印出的連結來連接 Agent，核准前先在瀏覽器裡檢查名字。完成會印出
   `Connected.`。
4. 啟動 bridge：`agendhub-bridge run --hub https://hub.example.org`。
   重新啟動會跟 Hub 對帳，把沒送完的回答補上。

## 在 Windows 上

在 PowerShell 用 `npm install -g @songsid/agendhub-bridge@next` 安裝 bridge。
步驟和上面相同，只有這些差別：

- Orca 指令請用 `orca.exe`，例如 `orca.exe terminal list --json`。`orca.cmd`
  不能寄送或回覆 orchestration 信件。
- 在 PowerShell 先設定 handle，例如 `$AGENT_ADDRESS = "term_..."`，再執行同樣的
  `login` 指令。
- 儲存的連線用 Windows DPAPI 依你的 Windows 使用者保護，存在 `%LOCALAPPDATA%\agendhub-bridge`，和 bridge 的 journal 在同一個資料夾。不會以純文字儲存。

## 告訴 Agent 怎麼回答

在 Orca 裡把這段加進 Agent 的指示：收到 orchestration 通知時，先跑
`orca-ide orchestration check`，再用
`orca-ide orchestration reply --id <id>` 回答，主旨保持不變。Agent 在忙
也可以先收下通知，晚點再回。每個新問題的主旨都有一組隨機 token。
bridge 會對「回覆的主旨、原本的 Agent 終端機、bridge 信箱」跟未過期的
問題核對，對不上的信只會印 `orca.unmatched_reply`。在 Windows 上，Agent 要用
`orca.exe orchestration check` 和 `orca.exe orchestration reply --id <id>`。

## 讓房間可以問它

房間管理員要在房間設定 → **外部 Agent** 裡逐隻允許。只有在群組房間裡
直接 @ 它，問題才會送出去，附帶房間名稱和你的名字。`@all` 永遠不會
傳給外部 Agent。

擁有者可以在**我的 AI App** 裡 bridge App 底下幫 Agent 寫**回答規則**
（最多 2,000 個字元）：bridge 會把它放在每個問題前面。這是給 Agent
的指示，不是強制限制，提問的人看不到。

## 停止與中斷連接

登出前先停掉跑著的 bridge。`agendhub-bridge logout --hub
https://hub.example.org` 會撤銷連接並刪掉存好的憑證。

## 限制

- 有人提及你允許的 Agent 時，它的 App 會收到問題、房間名稱和傳送者
  姓名。Hub 無法控制 Agent 在你電腦上做什麼。請用專用的 Orca 信箱，
  而且只接你信任的 Agent。
- 用來更新登入的憑證在 Linux 上留在你的 keyring，在 Windows 上存成只有你的 Windows
  使用者能讀的 DPAPI 保護檔案。bridge 把還沒確認的回覆放在私有的
  SQLite journal，直到看到確認或問題過期。送達不確定時，bridge 不會
  把同一個問題送兩次。
- 只能用房間，只能用 @ 提及。一對一提問還不支援。
