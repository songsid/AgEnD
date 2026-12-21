---
title: 學習路線
description: 循序漸進學習 AgEnD 的指南，從初次安裝與第一個 Agent，一路到團隊 Hub 房間、自動化與參考文件。
---

剛接觸 AgEnD，不知道該從哪裡開始嗎？照著下面六個階段依序進行即可。每個階段都建立在前一階段之上，列出要讀的文件，最後附一個可以在自己 Fleet 上動手試的小步驟。

## 階段 1：安裝與第一個 Agent

完成這個階段後，你可以裝好 AgEnD、接上 AI coding CLI、啟動第一個 Agent（搭配 Telegram 或 Discord bot，或只用網頁），並登入網頁儀表板。

- [快速開始](/AgEnD/zh-tw/docs/getting-started/) — 環境需求、一行安裝指令、AI coding 後端、`agend quickstart` 與啟動 Fleet
- [Windows 安裝指南](/AgEnD/zh-tw/install-windows/) — 在 PowerShell 執行一行指令，自動裝好 WSL 2、Ubuntu、AI 後端與桌面捷徑
- [儀表板的存取與日常操作](/AgEnD/zh-tw/docs/dashboard-access/) — 用一次性裝置登入碼或驗證器登入、從手機開啟，以及訪客角色說明

**動手試試：** 執行 `agend quickstart`，再用 `agend web` 開啟網頁儀表板，送出第一則訊息給你的 Agent（或在 **General** 發話）。

## 階段 2：日常使用

完成這個階段後，你可以順手在電腦或手機上聊天、檢視 Agent 的檔案變更、在 **等你處理** 清理待核准項目與提醒，也能快速找到任何儀表板設定。

- [網頁使用說明](/AgEnD/zh-tw/docs/web-guide/) — 登入方式、用手機開啟、登入期限、常用訊息與子主題
- [在對話中](/AgEnD/zh-tw/docs/web-guide/#在對話中) — **專注** 模式、切換 CLI、傳送加密的機密，以及檢視 **⋯ → 檔案與變更**
- [等你處理](/AgEnD/zh-tw/docs/web-guide/#等你處理) — 集中處理待確認事項、送達通知、用量上限提醒與暫停的危險指令
- [設定指南](/AgEnD/zh-tw/docs/settings-guide/) — 各個設定分頁的位置、內建預設值，以及哪些操作需要管理員或擁有者驗證

**動手試試：** 開啟聊天輸入框下方的 **專注**，在進行中的 Agent 打開 **⋯ → 檔案與變更**，並在 **設定** 頁按 `/` 搜尋想找的欄位名稱。

## 階段 3：更多 Agent 與帳號

完成這個階段後，你可以讓多個 Agent 使用不同的 AI 帳號或憑證設定檔、在工作空檔安排 AgEnD 更新，也能直接調整 `fleet.yaml`。

- [更新 Fleet 與管理 AI 帳號](/AgEnD/zh-tw/docs/fleet-operations/) — 決定更新時機（**立即更新**、**閒置時更新**、**選個時間**），以及查看每個 Agent 使用的憑證設定檔
- [連接 Claude Code：訂閱登入、setup-token 或 API key](/AgEnD/zh-tw/docs/claude-credentials/) — 比較訂閱帳號登入、setup-token 與 Anthropic API key 的計費與使用方式，以及替換或撤銷憑證
- [設定](/AgEnD/zh-tw/docs/configuration/) — 完整的 `fleet.yaml`、憑證 profile 與 `classicBot.yaml` 參考

**動手試試：** 打開 **設定 → AI 帳號與金鑰** 看各帳號的狀態，再在儀表板依設定檔篩選 Agent 清單，看哪些 Agent 用了它。Fleet 管理員也可以在 Discord 的 Fleet 主題或 Telegram 的 General 傳送 `/status`。

## 階段 4：團隊協作（預覽版）

AgEnD Hub 目前為預覽版功能，預設關閉。完成這個階段後，你可以把自己的 Fleet 連接到組織的 Hub、將指定的 Agent 分享給同事、在 Hub 房間一起協作，並由管理員依 Active Directory 群組設定成員權限。

- [設定 Hub 並連接 Fleet（預覽版）](/AgEnD/zh-tw/docs/hub-join/) — 在主機建立使用組織目錄登入的 Hub，並配對自己的 Fleet
- [與成員分享 Agent（預覽版）](/AgEnD/zh-tw/docs/hub-sharing/) — 在 **設定 → Hub → 分享的 Agent** 開啟 **分享**、設定有時限的提問權限，以及處理開通申請
- [Hub 房間與一對一聊天（預覽版）](/AgEnD/zh-tw/docs/hub-rooms/) — 開啟一對一 Agent 對話或多人房間、用 `@` 呼叫 Agent，以及邀請他人分享的 Agent
- [Hub 群組權限（預覽版）](/AgEnD/zh-tw/docs/hub-group-permissions/) — 由 Hub 管理員依 Active Directory 群組決定誰能和 Agent 聊天、分享 Agent 或連接 Fleet

**動手試試：** 把 Fleet 連上 Hub 後，到 **設定 → Hub → 分享的 Agent** 分享一個 Agent，先授權一位同事 7 天提問權限，再到 Hub 開啟一對一對話測試。

## 階段 5：自動化與助理

完成這個階段後，你可以把個人助理（例如 Muse）接到自己的 Fleet、把自己的 MCP AI App 或本機的 Orca、herdr Agent 帶進 Hub 房間（預覽版），也能在像素 **辦公室** 一覽整個 Fleet 的狀態。

- [把 Muse 連接到你的 AgEnD 個人助理](/AgEnD/zh-tw/docs/personal-assistant/) — 在 AgEnD 那台電腦本機的儀表板，到 **設定 → 存取與安全 → 個人助理** 建立權杖，在 Muse 加入 `/mcp/fleet` 連接器，並執行雙向輔助程式
- [在 Hub 房間使用你自己的 AI App（預覽版）](/AgEnD/zh-tw/docs/hub-ai-apps/) — 在 **我的 Agent → 我的 AI App** 連接 Claude Code、Codex 或其他 MCP App
- [把 Orca 或 herdr Agent 接到 Hub 房間（預覽版）](/AgEnD/zh-tw/docs/hub-orca-bridge/) — 透過 `@songsid/agendhub-bridge` 把本機專用的 Orca 或 herdr Agent 橋接到 Hub 房間
- [辦公室](/AgEnD/zh-tw/docs/office/) — 在 **Fleet → 組織圖 → 辦公室** 以像素辦公室檢視 Agent 狀態、套用風格或外觀包，以及分享唯讀檢視連結

**動手試試：** 打開 **Fleet → 組織圖 → 辦公室** 看看運作中的 Agent。要連接助理，請在 AgEnD 那台電腦本機的儀表板建立權杖（**設定 → 存取與安全 → 個人助理**），Muse 再透過你的固定公開網域連到 Fleet。

## 階段 6：參考文件

需要查詢特定指令、設定鍵、功能總覽或版本升級事項時，可以隨時翻閱這幾頁。

- [CLI 參考](/AgEnD/zh-tw/docs/cli/) — 所有 `agend` 指令，依服務、Fleet、診斷、排程與機密分組
- [設定](/AgEnD/zh-tw/docs/configuration/) — 完整的 `fleet.yaml` 與 `classicBot.yaml` 參考
- [功能](/AgEnD/zh-tw/docs/features/) — 完整了解跑起來的 Fleet 能做什麼，包含任務板與花費追蹤
- [2.5 更新重點](/AgEnD/zh-tw/docs/whats-new/) — 2.5 版本的新功能重點、升級前注意事項與變更項目

**動手試試：** 在終端機執行 `agend health` 檢查狀態，並把 [CLI 參考](/AgEnD/zh-tw/docs/cli/) 加入書籤方便日常查詢。
