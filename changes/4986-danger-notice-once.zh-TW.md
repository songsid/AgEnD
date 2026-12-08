---
section: Fixed
---
- **AgEnD 自動拒絕 Agent 的危險指令時，現在一定會告訴 Agent（#4986）。** 先前如果你在指令等待時傳了訊息，Agent 只會收到 Claude Code 的「user doesn't want to proceed」，可能會誤以為是你中止了指令。現在 AgEnD 的通知每次都會送達 Agent 一次，並建議改為移到資源回收筒，或請你自己執行。
