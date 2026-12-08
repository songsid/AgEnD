---
section: Added
---
- **Codex 的 Agent 也有和 Claude Code 的 Agent 一樣的 `find … -delete` 與 `cd` 檢查（#4992）。** 在 Codex Agent 的指令執行前，AgEnD 會拒絕帶 `-delete` 或 `-exec rm` 的 `find`，以及對可能是空值的變數執行 `cd`，並告訴 Agent 拒絕的是 AgEnD，不是你。這項檢查是寫在每個 Agent 自己 Codex 設定裡的 hook，AgEnD 只把這一個 hook 標為信任，你自己的 `~/.codex` 不受影響。Windows 上的 Codex Agent，以及設定裡關閉 hook 或只允許受管理 hook 的 Codex Agent，目前還沒有這項檢查。
