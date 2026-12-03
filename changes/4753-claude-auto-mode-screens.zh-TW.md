---
section: Fixed
---
- **Claude Code 2.1.334 的自動模式畫面：** 開著權限詢問啟動的 Agent，在 Claude 問「Make auto mode your default permission mode?」時不會再誤報已就緒。AgEnD 會選「No, keep manual mode」，Agent 維持啟動時的權限模式。「Auto mode can't check actions in this session」現在會留在「等你處理」給你決定，AgEnD 不會自己回答。
- **長資料夾路徑下的 MCP 工具核准：** Agent 的資料夾路徑太長、Claude 把「Yes, and don't ask again …」選項截斷時，「等你處理」和聊天裡的核准卡仍會提供 Yes 和 No 兩個按鈕。
