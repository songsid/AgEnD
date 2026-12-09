---
section: Fixed
---
- **無法安全啟動的 Windows Agent，現在會先拒絕並說明原因（#5029）。** 如果存放 Windows Agent 檔案的資料夾其他 Windows 帳號也能修改，AgEnD 會在建立話題和資料夾之前拒絕，並請你找 Windows 管理員檢查資料夾權限。以前會先建好，幾秒後又移除，只顯示「變更無法套用」。
