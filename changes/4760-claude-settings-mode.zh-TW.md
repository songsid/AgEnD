---
section: Fixed
---
- **Claude Code，會先詢問權限的 Agent：** 如果你自己的 Claude 設定把 `permissions.defaultMode` 設為 `acceptEdits` 或 `plan`，Agent 現在會以那個模式啟動，不再一律用手動模式。沒有設定模式，或設為 `auto` 時，仍以手動模式啟動。
- **Claude 的「Make auto mode your default permission mode?」問題：** 你的 Claude 使用者設定選了 plan 或 accept edits 模式時，AgEnD 現在會替你回答「No, keep plan mode」或「No, keep accept edits」，就像原本回答「No, keep manual mode」一樣。之前 Agent 會停在這個問題上，直到有人回答。
