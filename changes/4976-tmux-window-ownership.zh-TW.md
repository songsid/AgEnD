---
section: Fixed
---
- **Fleet 重新啟動後，啟動 Agent 時會保留其他 Agent 的視窗（#4976）。** Fleet 在新的 tmux 伺服器上啟動時，AgEnD 會清除舊的視窗 ID，並在關閉視窗前確認它屬於哪個 Agent。
