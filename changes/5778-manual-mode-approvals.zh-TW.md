---
section: Security
---
- **設定 `skipPermissions: false` 後，工具權限會等人決定（#5778）。** AgEnD 現在認得 Grok 的權限詢問，會把它的選項交給 fleet 管理員選。OpenCode 1 的權限提示和 Muse 舊版的「Allow this tool」提示也會等人決定。OpenCode 1 的提示要到 agent 的 View 回答。
- **訊息不會再誤按同意（#5778）。** 以前 Grok 正在問能不能執行指令時，`/steer` 或訊息後補按的 Enter 可能會直接同意。現在畫面上有 AgEnD 認得的對話框時，訊息會先等著。
- **AgEnD 不會在這些提示選「一律允許」或「這次工作階段都允許」（#5778）。** 略過提示時，如果 Grok、OpenCode 1 或 Muse 還是問了，AgEnD 只允許那一次。
- **信任家目錄要由人決定（#5778）。** 適用於 Codex 和 Grok。單一專案資料夾或 repository 仍由 AgEnD 自動信任。
