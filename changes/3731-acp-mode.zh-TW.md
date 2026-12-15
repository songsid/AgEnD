---
section: Added
---
- **grok 和 agy 的 Agent 可以改用 ACP 執行，不用終端機（#3731）。** 在 `fleet.yaml` 裡替 `backend: grok`（grok 1.0.77 以上）或 `backend: antigravity`（agy 1.5.8 以上）的 Agent 設 `cli_adapter: acp`，再重啟它。Agent 透過 CLI 自己的 Agent Client Protocol 溝通，所以沒有終端機：沒有「檢視」分頁，不能 `agend attach`，`/raw`、`/compact`、`/clear`、`/save` 會回覆無法使用。Agent 忙碌時送來的訊息會排隊等它的回合，你送的每則訊息最後都會看得到結果：送達、失敗，或標成無法確認並通知你。重啟後會接著原本的對話。設了 `skipPermissions: false` 時，每個工具請求由 fleet admin 在「等你處理」或聊天卡片回答。agy 1.5.24 以後在 ACP 下不會詢問權限，所以設成要詢問的 agy Agent 不會啟動，並寫明原因。這些 Agent 不接收 Hub 提問。不設 `cli_adapter` 就維持終端機，和以前完全一樣。
