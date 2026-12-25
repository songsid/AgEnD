---
section: Added
---
- **ACP Agent 支援插話與「馬上發送」，並改善網頁聊天排隊訊息的顯示位置（#3731）。** ACP Agent（`grok` 或 `antigravity`）正在處理工作時，可透過 `Ctrl+Enter`（Mac 為 `⌘+Enter`）或 `/steer <訊息>` 插話，其他 Agent 也可以在 `send_to_instance` 或 `delegate_task` 傳入 `steer: true`。在已驗證的 CLI 版本上，`grok` 與 `antigravity` 會把插話直接加入進行中的這一輪而不中斷工具執行，未驗證版本則安全排隊且不中斷這一輪。當插話必須退回中斷這一輪再重送時，只有發起這一輪的作者或 Fleet 管理員可以中斷，其他人的插話會改為排隊並顯示提示。網頁聊天中等待執行的排隊訊息會統一顯示在進行中活動區塊下方，並在 ACP Agent 上提供「馬上發送」按鈕，讓訊息作者或 Fleet 管理員（主聊天和子主題都適用，僅限本機儀表板）把排隊中的訊息直接送進進行中的這一輪。
