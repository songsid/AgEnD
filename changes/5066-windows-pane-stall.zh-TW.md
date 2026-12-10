---
section: Fixed
---
- **AgEnD 這台電腦短暫卡住後，Windows Agent 不會再一直顯示「已當掉」（#5066）。** 它會自己重新連回同一個 Windows 終端。如果 30 秒內都連不到，會出現在「等你處理」，從網頁復原時 AgEnD 會自己關掉它，不用再手動停止 Windows 程序。
