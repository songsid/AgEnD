---
section: Fixed
---
- **可以建立 Windows Agent 時，General 會先問新的 Agent 要在哪裡執行（#5042）。** 如果設定 →「Runtime」允許在 Windows 上執行 Agent，而你沒說要用 WSL 還是 Windows，General 會先問。建立前，它會說明 Agent 在哪裡執行、每則訊息各自執行還是持續執行的終端工作階段、能不能修改它的資料夾，以及用哪個帳號。
