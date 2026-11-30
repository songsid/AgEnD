# M-3967: /update and the update card in chat — what Telegram and Discord are sent

Source `4a32c64d62d6f1f3f5a5e4b642b6b7cebfb3e615` (src clean: true). Real FleetManager; the real Telegram adapter over a fake transport (its exact API payloads); Discord's buttons from the real `buttonRows()`.

## en
### General's card (the daily check)
**Telegram sendMessage** (chat -1001234567890, topic 7) — "🆕 AgEnD 1.22.1 is ready.\nYour work continues; if the new version won't start, AgEnD tries to roll back to 1.22.0."
  buttons: [Update now] [Update when idle] [Tonight] [Not now]
### A fleet admin types /update in another topic
**Telegram editMessageText** 101 — "The update card was posted again where /update was typed."  buttons: (none)
**Telegram sendMessage** (chat -1001234567890, topic 42) — "🆕 AgEnD 1.22.1 is ready.\nYour work continues; if the new version won't start, AgEnD tries to roll back to 1.22.0."
  buttons: [Update now] [Update when idle] [Tonight] [Not now]
### 立即更新 asks once
_press [Update when idle] by someone who is not a fleet admin_
**private reply (callback answer)** — "⛔ Only a Fleet admin can use this button."
_press [Update now] by a fleet admin_
**Telegram editMessageText** 102 — "🆕 AgEnD 1.22.1 is ready.\nYour work continues; if the new version won't start, AgEnD tries to roll back to 1.22.0.\nUpdate now: asked by Example owner, answer below."  buttons: (none)
**Telegram sendMessage** (chat -1001234567890, topic 42) — "Update AgEnD to 1.22.1 now?\n3 agents are working (Example helper, Sample writer and 1 more). They stop for a few minutes while AgEnD restarts, then pick up where they were."
  buttons: [Update now] [Cancel]
_press [Cancel] by a fleet admin_
**Telegram editMessageText** 103 — "Not updated. The update card stays as it was."  buttons: (none)
**Telegram sendMessage** (chat -1001234567890, topic 42) — "🆕 AgEnD 1.22.1 is ready.\nYour work continues; if the new version won't start, AgEnD tries to roll back to 1.22.0."
  buttons: [Update now] [Update when idle] [Tonight] [Not now]
### 閒置時更新, then 立即更新 from the wait
_press [Update when idle] by a fleet admin_
**Telegram editMessageText** 104 — "Updating to 1.22.1 as soon as your agents are idle.\nWaiting for: Example helper, Sample writer and 1 more · answered by Example owner"  buttons: (none)
**Telegram sendMessage** (chat -1001234567890, topic 42) — "Updating to 1.22.1 as soon as your agents are idle.\nWaiting for: Example helper, Sample writer and 1 more"
  buttons: [Update now] [Cancel]
_press [Update now] by a fleet admin_
**Telegram editMessageText** 105 — "Updating to 1.22.1 as soon as your agents are idle.\nWaiting for: Example helper, Sample writer and 1 more\nUpdate now: asked by Example owner, answer below."  buttons: (none)
**Telegram sendMessage** (chat -1001234567890, topic 42) — "Update AgEnD to 1.22.1 now?\n3 agents are working (Example helper, Sample writer and 1 more). They stop for a few minutes while AgEnD restarts, then pick up where they were."
  buttons: [Update now] [Cancel]
_press [Update now] by a fleet admin_
**Telegram editMessageText** 106 — "Updating to 1.22.1… · answered by Example owner"  buttons: (none)
### Discord: a fleet admin's slash /update (its public reply carries the card)
**Discord reply** — "🆕 AgEnD 1.22.1 is ready.\nYour work continues; if the new version won't start, AgEnD tries to roll back to 1.22.0."
  components: [["Update now","Update when idle","Tonight","Not now"]]

## zh-TW
### General's card (the daily check)
**Telegram sendMessage** (chat -1001234567890, topic 7) — "🆕 AgEnD 1.22.1 可以更新了。\n工作不會中斷；新版起不來時，AgEnD 會嘗試退回 1.22.0。"
  buttons: [立即更新] [閒置時更新] [今晚] [先不要]
### A fleet admin types /update in another topic
**Telegram editMessageText** 101 — "更新卡片已在輸入 /update 的地方重新貼出。"  buttons: (none)
**Telegram sendMessage** (chat -1001234567890, topic 42) — "🆕 AgEnD 1.22.1 可以更新了。\n工作不會中斷；新版起不來時，AgEnD 會嘗試退回 1.22.0。"
  buttons: [立即更新] [閒置時更新] [今晚] [先不要]
### 立即更新 asks once
_press [閒置時更新] by someone who is not a fleet admin_
**private reply (callback answer)** — "⛔ 只有 Fleet 管理員可以使用這個按鈕。"
_press [立即更新] by a fleet admin_
**Telegram editMessageText** 102 — "🆕 AgEnD 1.22.1 可以更新了。\n工作不會中斷；新版起不來時，AgEnD 會嘗試退回 1.22.0。\n立即更新：Example owner 按的，請在下方回答。"  buttons: (none)
**Telegram sendMessage** (chat -1001234567890, topic 42) — "現在就把 AgEnD 更新到 1.22.1？\n有 3 個 Agent 正在工作（Example helper、Sample writer，另有 1 個）。AgEnD 重新啟動時會停下幾分鐘，之後從原處繼續。"
  buttons: [立即更新] [取消]
_press [取消] by a fleet admin_
**Telegram editMessageText** 103 — "沒有更新，更新卡片維持原樣。"  buttons: (none)
**Telegram sendMessage** (chat -1001234567890, topic 42) — "🆕 AgEnD 1.22.1 可以更新了。\n工作不會中斷；新版起不來時，AgEnD 會嘗試退回 1.22.0。"
  buttons: [立即更新] [閒置時更新] [今晚] [先不要]
### 閒置時更新, then 立即更新 from the wait
_press [閒置時更新] by a fleet admin_
**Telegram editMessageText** 104 — "Agent 一閒置就更新到 1.22.1。\n正在等：Example helper、Sample writer，另有 1 個 · 由 Example owner 回覆"  buttons: (none)
**Telegram sendMessage** (chat -1001234567890, topic 42) — "Agent 一閒置就更新到 1.22.1。\n正在等：Example helper、Sample writer，另有 1 個"
  buttons: [立即更新] [取消]
_press [立即更新] by a fleet admin_
**Telegram editMessageText** 105 — "Agent 一閒置就更新到 1.22.1。\n正在等：Example helper、Sample writer，另有 1 個\n立即更新：Example owner 按的，請在下方回答。"  buttons: (none)
**Telegram sendMessage** (chat -1001234567890, topic 42) — "現在就把 AgEnD 更新到 1.22.1？\n有 3 個 Agent 正在工作（Example helper、Sample writer，另有 1 個）。AgEnD 重新啟動時會停下幾分鐘，之後從原處繼續。"
  buttons: [立即更新] [取消]
_press [立即更新] by a fleet admin_
**Telegram editMessageText** 106 — "正在更新到 1.22.1… · 由 Example owner 回覆"  buttons: (none)
### Discord: a fleet admin's slash /update (its public reply carries the card)
**Discord reply** — "🆕 AgEnD 1.22.1 可以更新了。\n工作不會中斷；新版起不來時，AgEnD 會嘗試退回 1.22.0。"
  components: [["立即更新","閒置時更新","今晚","先不要"]]

Checks: 18/18.
