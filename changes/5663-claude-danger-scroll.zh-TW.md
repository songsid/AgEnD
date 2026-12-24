---
section: Fixed
---
- **Claude Code 卡片放不下的危險指令不再讓 Agent 卡住（#5663）。** 指令在卡片裡需要捲動時，AgEnD 看不到 Claude Code 的確認問題，Agent 就一直停在那裡。現在 AgEnD 會像處理其他危險指令一樣回答「No」，認不出卡片時則留給你決定。
