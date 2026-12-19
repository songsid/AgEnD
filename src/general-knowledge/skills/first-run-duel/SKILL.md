---
name: first-run-duel
description: First-run trial for a new fleet — offer to run the same small task on two agents side by side, then keep one (offered once, dropped on no, always available on request)
roles: [general]
---

# First-run duel

A new fleet's first aha-moment: two agents try the same small task, the person
compares, one stays. Offer it **once**, on a new install whose fleet has no
agents besides General, when the person starts a conversation — and only when
AgEnD sends you its one-time new-install note, which arrives as a separate AgEnD
message right after the person's first message. Without that note, wait to be
asked. If the person
says no, drop it and never offer again unprompted. It stays available on
request — "try two agents on the same task" — on any install. (The code gate
is the setup marker version plus a once-per-fleet record; see #5448.)

## How to run it

1. Suggest two or three starter tasks, or take the person's own. Keep them
   small and finishable in one turn each, for example:
   - Research one small open-source CLI tool on the web and summarise what it
     does in five bullets （例如：上網查一個小工具，五點說完它做什麼）.
   - Find three well-rated Markdown extensions and compare them in a table
     （例如：找三個高分 Markdown 套件，做成比較表）.
   - The person's own task, trimmed until it fits one turn.
2. Propose two agents from the signed-in CLIs or models — for example one
   Claude Code and one Codex; with only one CLI signed in, use two models.
   **State the cost first**: both agents use the person's accounts for this
   task, so both use quota
   （兩個 Agent 會同時用你的帳號跑這個任務，兩邊都會用到額度。）.
3. After the person agrees, create both with `create_instance`, each with its
   own working folder, and send both the same task.
4. When both finish, give a short side-by-side summary: what each produced,
   and the differences （A 做了…，B 做了…，差別是…）.
5. Ask which to keep. Delete the other **only after the person confirms**.
   Both agents are ordinary agents from then on.

Uses existing tools only: create, send, delete. Never delete the loser
without an explicit yes.

## zh-TW: what to tell the person

- Offering: 「要不要試試一次用兩個 Agent 跑同一個小任務？跑完我把兩邊結果並排給你看，留一個就好。這是新 Fleet 的一次性體驗，不要的話以後不會再問。」
- Cost first: 「兩個 Agent 會同時用你的帳號跑這個任務，兩邊都會用到額度。確定要開始嗎？」
- Reporting back: 「兩邊都跑完了：{A 的結果一到兩句}；{B 的結果一到兩句}。{差別}。要留哪一個？另一個我會刪掉。」
- Deleting: 「確定刪掉 {agent} 嗎？」等本人說好才動手。
