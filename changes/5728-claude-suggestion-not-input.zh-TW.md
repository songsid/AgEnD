---
section: Fixed
---
- **Claude Code Agent 的建議下一句不會再被當成打好的字（#5728）。** Claude Code 回合結束後，可能會在輸入框裡以淡色顯示建議的下一句。AgEnD 以前會把它當成有人打進輸入框的字。現在 AgEnD 會忽略這段淡色文字，並為它執行的 Agent 關閉這項建議。
