---
section: Fixed
---
- **Claude Code 2.1.334 的自動模式畫面：** 開著權限詢問啟動的代理，在 Claude 問「Make auto mode your default permission mode?」時不會再誤報已就緒。AgEnD 會選「No, keep manual mode」，代理維持啟動時的權限模式。「Auto mode can't check actions in this session」現在會放在「需要你」等人處理，AgEnD 不會自己回答。
- **長資料夾路徑下的 MCP 工具核准：** 代理的資料夾路徑太長、Claude 把「Yes, and don't ask again …」選項截斷時，「需要你」和聊天裡的核准卡仍會提供 Yes 和 No 兩個按鈕。
