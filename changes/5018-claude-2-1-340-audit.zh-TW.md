---
section: Fixed
---
- **Claude Code 2.1.340：要搬移檔案的 Agent 會出現在「等你處理」（#5018）。** 在 accept-edits 模式下，Claude Code 2.1.340 每次執行 `mv` 前都會先詢問，AgEnD 先前把這些 Agent 當成閒置。現在會等你決定。
