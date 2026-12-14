---
section: Changed
---
- **新增選填的 `cli_adapter` 設定，為不在終端機裡執行的 CLI 做準備（#3731）。** 目前一切不變：它只接受 `tmux`，也是預設值，就是每個 Agent 現在的執行方式。填了其他值的 Agent 不會啟動，Windows runtime 的 Agent 則完全不接受這個設定。可以設在個別 Agent 或 `defaults` 底下。
