---
section: Added
---
- **Agent 可以刪除自己建立的 Agent（#5104）。** `delete_instance` 現在可以由 Agent 自己、General，或用 `create_instance`、`deploy_template` 建立它的 Agent 執行。這份紀錄由 AgEnD 自己寫在 fleet.yaml 裡，無法從設定修改。
