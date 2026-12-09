---
section: Fixed
---
- **回答 Hub 問題的分享 Agent 不能改動你的 Fleet（#5014）。** 回答期間，它不能建立或修改 Agent、團隊、排程、共用規則、任務卡或設定，不能讀取 Fleet 的私人資料或在你的聊天裡發訊息，也不能轉交核准或發訊息給所有 Agent。以前有些 Fleet 只會擋下它傳給其他 Agent 的訊息。`teardown_deployment` 現在只有 General 或部署它的 Agent 能用，這次更新前的部署只有 General 能拆除。
