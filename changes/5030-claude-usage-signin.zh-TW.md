---
section: Added
---
- **以 setup-token 執行的帳號也能看到 Fable 等各模型的限制（#5030）。** 以 setup-token 執行 Agent 的 Claude Code 帳號，現在可以在設定 →「AI 帳號與金鑰」→「帳號」加上用量登入。它是一般的 Claude 登入，只用來讀取用量，「用量」因此會在 Session 和「每週」旁顯示各模型的每週限制（例如 Fable）。Agent 繼續用 setup-token 執行。用量登入會自動保持連接，並在可能結束前幾天提醒。如果它看起來是另一個帳號，「用量」會顯示 Agent 自己的數字。macOS 暫不支援。
