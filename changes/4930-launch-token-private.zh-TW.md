---
section: Security
---
- **OpenCode 與 Antigravity Agent 的 Fleet 連線金鑰改為私下保存（#4930）。** 金鑰不再寫進專案的 `opencode.json`，也不放在 Agent 的環境變數裡，Agent 執行的工具與指令也不會再繼承它。既有 `opencode.json` 裡的金鑰會在下次啟動時清除。
