---
section: Fixed
---
- **直接寫在 `-p` 後面的 MySQL／MariaDB 密碼（`mysql -u root -pS3cret shop`）在常見的指令寫法下，現在會在 Log、聊天的活動步驟和權限卡片裡遮掉（#3731）。** 其他 `-p` 參數（`mkdir -p`、`ssh -p 8080`）照常顯示。
