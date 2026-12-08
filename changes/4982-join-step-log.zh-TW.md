---
section: Added
---
- **Fleet 記錄檔會寫下連接 Hub 的每個步驟（#4982）。** 連接 Hub 失敗時，執行 AgEnD 的電腦上的記錄檔會為每個步驟寫一行：Hub 位址和連接埠、花了多久，以及網路錯誤或 Hub 的回應。支援人員只要請對方執行一個指令就能取得：`grep -E 'hub_company_join|settings_confirmation' ~/.agend/daemon.log | tail -n 80`。Hub 也會記錄每個被它拒絕的連接要求。這些記錄只有步驟、位址、時間和代碼。
