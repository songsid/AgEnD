---
section: Fixed
---
- **關閉 Claude Code 自動模式時，Bash 權限詢問會出現在「等你處理」（#5031）。** 關閉自動模式後，Claude Code 執行 Bash 指令前可能會先詢問。AgEnD 現在會把這個詢問列在「等你處理」，訊息也會等你回答後再送達，不再把 Agent 當成閒置。
