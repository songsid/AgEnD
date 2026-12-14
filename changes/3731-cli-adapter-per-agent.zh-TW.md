---
section: Changed
---
- **某個 Agent 的 `cli_adapter` 填了這個版本沒有的值時，只有那個 Agent 維持停止（#3731）。** 退回舊版 AgEnD 之後就可能發生。其他 Agent 照常啟動。那個 Agent 不會自動重試，錯誤訊息會寫出設定名稱和它的值。`agend validate` 仍然會回報這個錯誤。
