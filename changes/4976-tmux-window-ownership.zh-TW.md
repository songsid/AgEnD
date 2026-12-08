---
section: Fixed
---
- **Fleet 重新啟動時，Agent 不再互相關掉視窗（#4976）。** Fleet 在新的 tmux 伺服器上啟動時，Agent 可能關掉別的 Agent 剛開的視窗，導致好幾個 Agent 當掉再重啟。現在 AgEnD 會先丟掉舊的視窗編號，關閉視窗前也會確認是自己的。
