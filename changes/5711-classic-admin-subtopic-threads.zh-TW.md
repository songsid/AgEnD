---
section: Fixed
---
- **Fleet 管理員可以在 ClassicBot 房間使用 `/subtopic`，子主題的討論串也能使用 Agent 指令（#5711）。** 列在 Fleet 任一個同平台連線上的 Fleet 管理員，現在都能在 ClassicBot 房間使用 `/subtopic`，即使這個房間的 Bot 是另一個連線，例如在另一個伺服器的 ClassicBot。在子主題的討論串中，`/ctx`、`/model`、`/pause`、`/wake` 與 `/collab` 會作用在該子主題上。沒有任何 Fleet 管理員的 Bot 會直接說明，並指出要設定的 `access.allowed_users`。
