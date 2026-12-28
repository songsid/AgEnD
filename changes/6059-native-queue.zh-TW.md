---
section: Changed
---
- **忙碌中的 Agent 更快收到後續訊息（#6059）。** 使用驗證過的 Antigravity、Grok 和 OpenCode 版本時，Agent 正在做事時送出的訊息會直接交給 CLI 自己排隊，不用等這一輪結束。在 Grok 和 OpenCode 上，已交給 CLI 的訊息按停止後仍會執行。
