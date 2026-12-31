---
title: '把 Muse 連接到你的 AgEnD 個人助理'
description: 建立權杖、在 Muse 新增 MCP 連接器、執行雙向輔助程式，雙向收發訊息和檔案。
---

連接你的個人助理（例如 Muse），讓它呼叫這個 Fleet 的 Agent。之後你可以請 Muse 跟 Agent 說話，Agent 也可以傳訊息和檔案給你，Muse 還能回傳檔案、直接發言——全部都算你本人發出的。

權杖在 AgEnD 電腦的本機儀表板建立，也可以用你自己的 Discord 或 Telegram 帳號，以已驗證的管理員身分透過固定連結建立。Muse 透過這個 Fleet 的固定網址使用它。

[AI 助理設定指南](../assistant-setup/)

## 1. 建立權杖

開啟**設定 → 存取與安全 → 個人助理**，按**建立權杖**，取個**名稱**再按**建立**。**請現在複製，之後不會再顯示。**

權杖會綁定建立它的管理員，用它送出的訊息等同你本人發出。弄丟權杖的話，先撤銷它再建立一個新的。

## 2. 在 Muse 新增 MCP 連接器

網址填你的固定網址加上 `/mcp/fleet`。Muse 連不到 localhost 網址。在 Muse 中把這個網址和權杖新增為自訂連接器。

請先到「設定 → 存取與安全 → 公開與分享」填寫「固定公開網域」，個人助理卡上就會顯示雲端用的網址。

連好之後，請 Muse 列出你的 Agent（`list_agents`）確認連線。要跟某個 Agent 說話，請 Muse 傳訊息給它（`send_message`，不指定 Agent 就是 General 回覆），再讀回答案（`read_answer`）。短回覆直接帶回，較長的工作會先交辦，之後再讀回結果。

## 3. 執行雙向傳訊的輔助程式

單靠 MCP 連接器不會喚醒個人助理：只有你跟 Muse 說話時它才會動作。要收到從 Fleet 那邊來的訊息，請在助理那台電腦執行 WebSocket 輔助程式，那台電腦要有安裝 AgEnD。用 npm 安裝的話：

```sh
set +x
umask 077
queue=$(mktemp -d)
read -rsp 'Token: ' token; echo
printf '%s' "$token" | node "$(npm root -g)/@songsid/agend/dist/connect/assistant-daemon.js" https://YOUR_HOST "$queue"
unset token
```

（從原始碼 checkout 執行就用 `node dist/connect/assistant-daemon.js`。）開一個新的私人目錄，把權杖從標準輸入傳入，網址填固定網址的來源就好，不要加 `/mcp/fleet`。看到 `ready` 才算連上，之後每行 `pending` 就是一則已存到本機的訊息。

每個 Fleet 一次只能有一個個人助理連線。如要改用新權杖，請先到「設定 → 存取與安全 → 個人助理」撤銷舊權杖：只關掉輔助程式不會釋出訂閱。如果別的權杖還佔著訂閱，輔助程式會拒絕連線，說已有別的權杖連接到個人助理收件匣。

`pending` 只表示 Fleet 已經存好訊息，不代表 Muse 讀到了。助理那邊要有串接程式把每則訊息讀出來，交給工作階段後才移除。

## 4. 讓 Agent 和房間找到你

任何 Agent 都可以用 `send_to_assistant` 工具（或 `agend-agent send-to-assistant "訊息" [相對路徑…]`），從自己的工作目錄傳訊息和最多 5 個檔案給你，路徑請用相對路徑。名稱以點開頭的隱藏檔不能附加。遠端電腦或 Windows 執行環境上的 Agent 只能傳送文字。ClassicBot 房間也可以用，能傳的檔案限於收件匣和暫存路徑。

排入佇列只表示 Fleet 存好了，不代表助理已讀。要真的送達，需要第 3 步的輔助程式加上會消耗訊息的串接。

## 5. 從助理傳檔案、直接發言

在助理那邊，透過輔助程式的連線，Muse 可以帶檔案傳訊息給 Agent（最多 5 個檔案，合計最多 25 MiB），這樣會讓該 Agent 開始回覆。遠端電腦或 Windows 執行環境上的 Agent 不能收檔案：帶檔案傳給它們會被拒絕。也可以直接發言：發到 Agent 的網頁對話（`web:<agent>`，只出現在儀表板）、Agent 主題（`topic:<agent>`）、General（`general`）或 ClassicBot 房間（`room:<房間>`）。Fleet 剛好只有一個 General Agent 時，`general` 才會送到 General，有兩個以上會被拒絕。後三種會送到 Discord 或 Telegram 對話，那邊要有開 Web 同步——房間用自己的同步設定。直接發言只會出現在對話中，不會讓 Agent 開始回覆。

助理送出的內容都會標示為你透過 Muse 送出，頻道上的副本會帶 `[via assistant]` 標記。助理的訊息沒有人工核准效力：永遠不能用來核准操作。

一次只處理一個送出。如果結果不確定，先到目的地確認再重送：完全相同的重送會回傳已記錄的結果，內容有變的重送會被拒絕。

## 上限

- 每則訊息最多 5 個檔案，合計最多 25 MiB（Fleet 另有較低的上傳上限時以較低的為準）。
- 內文每則最多 16,384 個字元。
- 每個 Fleet 一次只能有一個個人助理連線。要換權杖，請先撤銷舊的。撤銷權杖會同時中斷 MCP 連接器和輔助程式。只在 Muse 移除連接器的話，權杖仍然有效，請也在這裡撤銷。

## 常見問題

**Muse 對 pending 的訊息沒反應，壞掉了嗎？**
沒有。連接器只有在你跟 Muse 說話時才動作，輔助程式也只是把訊息存到本機。助理那邊一定要有串接程式把訊息讀出來、交給工作階段。

**用新權杖啟動輔助程式，說已有別的權杖連接？**
先到「設定 → 存取與安全 → 個人助理」撤銷舊權杖，再連新的。

**助理可以幫我按核准嗎？**
不行。助理的訊息永遠不能用來核准操作。

**直接發言會吵醒 Agent 嗎？**
不會。發言只會出現在對話中，只有 `send_message` 會讓 Agent 開始回覆。

**助理可以直接發到哪些對話？**
`web:` 發到儀表板上該 Agent 的網頁對話。`topic:`、`general`、`room:` 會送到 Discord 或 Telegram 對話——Agent 主題、General 或房間頻道，那邊要有開 Web 同步（房間用自己的同步設定）。其他地方不行。
