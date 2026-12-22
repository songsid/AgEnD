---
section: Fixed
---
- **Kiro 3.13.0 的 Agent 不再每次啟動都出現 session-id 警告（#5716）。** Kiro CLI 3.13.0 把 `/session-id` 的回答印成一行，AgEnD 沒讀到，每次啟動 Kiro Agent 都會警告沒有印出 id。現在 AgEnD 讀得到了。
