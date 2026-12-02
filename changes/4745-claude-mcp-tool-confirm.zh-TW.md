---
section: Fixed
---
- **Claude 的 MCP 工具確認會等你回答：** Claude 代理的 MCP 工具問「Do you want to proceed?」時，代理會在「需要你」顯示為等待權限確認，AgEnD 不會替它按任何鍵。這包括工具自己的確認畫面：即使開了略過權限也會問（`❯ No / Yes`，例如連接器的「Permanently delete …?」），以前代理會卡住，「需要你」卻什麼都沒有。也包括窄視窗裡的編號提示：AgEnD 以前把它當成危險指令提示並選 No，工具呼叫就被默默拒絕。請在代理的終端機裡回答。
