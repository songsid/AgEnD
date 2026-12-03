---
section: Fixed
---
- **Claude Code 2.1.335，會先詢問權限的 Agent：** 設成先詢問權限的 Agent，現在會以 Claude 的手動模式啟動。之前 2.1.335 會讓它以自動模式啟動，由 Claude 自己的檢查決定要執行哪些動作。
- **自動模式的分類器計費通知：** Claude 停在「We're changing auto mode to no longer charge for classifier requests …」時，現在會出現在「等你處理」，並提供 Continue 和 Cancel 兩個按鈕。之前 Agent 會停在那裡，畫面上什麼都沒有。AgEnD 不會替你回答。
