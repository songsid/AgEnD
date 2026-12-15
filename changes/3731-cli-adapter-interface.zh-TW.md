---
section: Changed
---
- **新增選填的 `cli_adapter` 設定，為不在終端機裡執行的 CLI 做準備（#3731）。** 預設值 `tmux` 就是每個 Agent 現在的執行方式，所以沒有設定的 Agent 一切不變。填了這個版本沒有的值的 Agent 不會啟動，Windows runtime 的 Agent 則完全不接受這個設定。可以設在個別 Agent 或 `defaults` 底下。
