---
section: Fixed
---
- **無法安全啟動的 Windows Agent，現在會先拒絕並說明原因（#5029）。** 如果其他 Windows 帳號（例如 Codex 的 Windows 沙盒）也能修改 AgEnD 存放持續執行 Windows Agent 檔案的資料夾，AgEnD 會在建立話題和資料夾之前拒絕，並建議改用「每則訊息各自執行」或 WSL。以前會先建好，幾秒後又移除，只顯示「變更無法套用」。
