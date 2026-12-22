# AgEnD 發展藍圖

> 最後更新：2026-12-22（2.5 beta）
> 短小、面向使用者：已上線什麼、接下來是什麼。

## 已上線 (v1.x)

v1.12 之前的一切：多家 coding CLI 後端、Telegram + Discord 頻道、fleet
編排（含排程與成本防護）、ClassicBot 頻道、即時監控的 web 儀表板、
quickstart、Mirror Topic、完整繁體中文文件。細節見 CHANGELOG 各版本段落。

## 已上線 (2.0.x–2.1.x)

- 2.0.x：取消／投遞狀態 UX、Discord adapter 併入核心、`/save`、
  `/dashboard`、`/settings`、Web View 改版、同頻道多 bot ClassicBot、
  quickstart 系統服務安裝。
- 2.1.0–2.1.3：`/model`、自動暫停／喚醒 + warm cap、Grok 後端、單次排程、
  Settings 頁、`/usage`、`/effort`、即時進度、MCP 自動重啟。
- 2.1.4：`/login`、`/install-cli`、`/clear`、`/steer`、`/btw`、`/tips`、
  Codex 自訂 provider、完整繁中介面。
- 2.1.5–2.1.9：fail-closed 強化、工具預設組合、Codex 續接流程、投遞狀態
  emoji 設定、session 鎖定畫面、delivery worker。
- 2.1.10：一鍵公開 `/login` 連結（AgEnD 自己抓 cloudflared）、
  `/install-cli` 併入 `/login`、登入強化、暫停 instance 自動喚醒、kiro
  engine 釘選。
- 2.1.11：Codex capacity 改用 keep-going nudge、更新頻道釘選、cancel 同時
  停止回覆補救、重啟不再重送、capacity／卡住偵測修正、Discord slash 表格
  與授權門。
- 2.1.12：kiro 2.28 Classic 提示處理、bot 對 bot 可見度設定、
  移除 gemini-cli、macOS 記憶體警報關閉、alpha 發布頻道、反應擁有權修正、
  文件大整理。短的唯一 instance 名稱在 2.1.12-beta.4 上線。

## 已上線 (2.2–2.5)

- 2.2：web 儀表板成為主要的工作地方。一次性 code 登入、可撤銷的 session、
  聊天優先的頁面（Markdown、上傳檔案、投遞 tick、Stop）、健康 prompt 在
  Telegram 與 web 雙向鏡像、web 打的字同步到 Agent 的頻道 topic、選用的
  行內 HTML 預覽與留存的聊天紀錄。見 [2.2 說明](release-notes/2.2.0.zh-TW.md)。
- 2.3：任務看板、全域搜尋、辦公室檢視、聊天中的回覆與反應、公開連結使用
  自己的網域，以及新版本啟動失敗時會自動退回的更新。見
  [2.3 新功能](whats-new-2.3.zh-TW.md)。
- 2.4：在房間裡分享 Agent 的 AgEnD Hub（實驗性）、需管理員核准的 Agent
  之間聯絡、會喚醒 Agent 的任務看板、手機版面、整合成一張卡片的更新、
  Windows Runtime 與 AgEnD 連接器。見 [2.4 更新重點](whats-new-2.4.zh-TW.md)。
- 2.5：子主題、常用訊息、加密的 Agent 機密、記得你看過什麼的「等你處理」、
  畫面上看得到每個 Agent 的 CLI、更快的 Hub、Hub 房間裡的外部 Agent
  （Orca、herdr），以及選用的試運行更新與退回。見
  [2.5 更新重點](whats-new-2.5.zh-TW.md)。

## 更遠的事（規劃方向，可能變動）

- Diff 檢視與審閱留言。
- 時間線與匯出。
- PR 流程：從任務直達 pull request。
- Slack 頻道與 plugin 系統。

不排日期。

---

> **AgEnD 不是另一個 coding agent。它是讓 coding agent 團隊協作的營運層。**
