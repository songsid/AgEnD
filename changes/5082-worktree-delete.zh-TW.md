---
section: Changed
---
- **刪除 Agent 時，未提交的變更會保留，除非你選擇捨棄（#5082）。** Agent 自己的 worktree 有未提交的變更時，聊天和設定裡的刪除對話框會說有幾項，刪除就會捨棄這些變更。Agent 呼叫 `delete_instance` 會被拒絕，直到它提交變更，或加上 `discard_changes: true`。worktree 裡 AgEnD 自己的檔案不算在內，分支和已提交的內容一律保留。git 忽略的檔案（例如 `node_modules`）不算在內，會隨 worktree 一起移除。
