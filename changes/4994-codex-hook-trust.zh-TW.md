---
section: Fixed
---
- **Codex 的 Agent 不會再因為你已經信任過的 hook，每次啟動都停在「Hooks need review」（#4994）。** Codex 是依設定資料夾記錄 hook 的信任，而每個 Agent 都有自己的設定資料夾，所以你在自己 Codex 信任過的 hook，在 Agent 裡會被當成未信任。現在 AgEnD 會把你的信任帶進每個 Agent 的設定，你自己的 `~/.codex` 不會被改動。新的 hook，或在你信任之後改過的 hook，仍然會詢問。這時通知會請你在自己的 Codex 執行 `/hooks`，再重新啟動這個 Agent。
