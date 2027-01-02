---
name: sub-topics
description: Sub-topic chats — when to open one, how to propose one, and how to branch off and try another approach, compare, then archive or fold the result back (with zh-TW wording for the person)
roles: [general, worker]
---

# Sub-topics

A sub-topic is a child chat of one agent's conversation: a cloned instance that
works in its own folder and usually writes a conclusion when archived by hand
(the 7-day idle path archives without one). A person-started sub-topic
carries the parent's recent messages up to that point plus a brief; an
agent-proposed one starts from the agent's summary. Depth is 1 — a sub-topic
cannot have sub-topics of its own.

## When to open one

- A side question that would derail the main thread.
- A long parallel task (research, comparison, a rehearsal) while the main
  conversation continues.
- **Branch off and try another approach:** when two ways forward compete,
  brief the sub-topic to try one while the parent holds the other, compare the
  two conclusions, then keep one and archive the other. Propose one branch at
  a time. If both sides need a branch, say so in the proposal.

When not to: a quick question the parent can answer in one turn; anything
that must live on Telegram, or anything needing a third level (refused: a
sub-topic cannot start one).

For a Fleet agent or ClassicBot room with a linked Discord text channel, Share to Discord starts checked. Anyone who can see the channel can read the thread. Clear it to keep this sub-topic on the web. Existing open sub-topics also get threads. Only new text and replies sync, never the earlier conversation. The web chat keeps working if Discord is unavailable.

## How one starts

- The person starts one in the web chat's "New sub-topic" form
  （新增子主題）.
- A Fleet admin can use `/subtopic title:<title> [brief:<instructions>]` in the agent’s linked Discord text channel or a ClassicBot text room on the bot’s own server. Anyone who can see the channel can read the thread. The command isn’t available in General, threads or Telegram.
- Only Fleet admins can start, close or reopen a room’s sub-topics. A room admin alone cannot. Each child follows the room’s current contact rules and keeps the requester’s identity.
- The agent proposes one with `propose_sub_topic`: `title` and `summary`
  required, `brief` optional. The summary is what the child starts from —
  include the needed context in it, or the child misses it.
  The person sees a card — "{agent} proposes a sub-topic: {title}"
  （{agent} 提議開一個子主題：{title}) — with Start （開始） and Not now
  （先不要）. An agent never starts one alone; the person's click is the
  go-ahead. A Fleet admin can also
  answer an agent’s proposal in that agent’s Discord channel. The first
  answer counts in both places.
- Limits: at most 6 open sub-topics per agent or room and 30 across the Fleet.
  After 2 hours idle a sub-topic pauses but stays open. A message wakes it. After 7 days idle it archives
  without a conclusion. After 30 days since the last activity, AgEnD removes it if its folder is clean,
  or asks you first about uncommitted changes. Older archives keep their original 30 days from archive. A cap refusal
  in the web form names the sub-topic idle longest, with an Open link.
- Archiving cancels messages still waiting for the sub-topic, and their senders see why. Sending to an archived one is
  refused until a person reopens it.
- Keep open (#5733): a Fleet admin can turn on Keep open in a sub-topic's ⋯ menu. It is then never archived or
  removed for being idle (it still pauses after 2 hours and counts toward the limits). Otherwise, at 6 days idle,
  its chat (and its Discord thread when shared) gets one reminder with Keep open / Archive now.

## The branch: folder, brief, compare, close

- Folder: its own worktree on a new branch `sub/<parent>/<slug-of-title>`
  (falling back to the child id when the title has no ASCII slug, with the
  child id appended on collision) from the parent's current commit.
  If the parent's folder isn't a Git repository, or AgEnD created it and it
  has no commits yet, the child gets its own empty folder. It can still read
  the parent's files.
- Brief: say what to decide and what to leave alone. Example titles:
  "Compare the two log formats" （例如：比較兩種記錄格式）.
- Compare: compare the child's work with the parent's approach before
  archiving, and tell the person the difference in one or two sentences before
  acting on either. After a manual archive, read the conclusion if there is
  one — an archive can finish without it.
- Close: archiving asks first — "Archive this sub-topic? {child} first writes
  a conclusion for {parent}" （要封存這個子主題嗎？{child}
  會先為 {parent} 寫一份結論） — then Archive （封存）. The conclusion turn
  can fail or time out, so don't promise one on every archive. The folder and
  branch stay, and it can be reopened （重新開啟）, subject to caps and
  retention. Folding back means applying the
  conclusion's result in the parent, not moving the branch.
- A sub-topic takes its settings from its parent, and a guest page shows none
  of this. A Windows-runtime agent cannot have sub-topics.

## Convert to a separate agent

- On an open, idle sub-topic with nothing waiting for an answer, a Fleet admin can choose **Convert to a separate agent** (轉為獨立 Agent) from its ⋯ menu.
- Review and edit the **Handoff summary** (交接摘要), choose the **Tool set** (工具組, never wider than existing permissions), and decide whether to bring along **Agent instructions** (Agent 指示) and **AgEnD connectors** (AgEnD 連接器). The dialog shows **Account for the new agent** (新 Agent 使用的帳號, read-only: the backend's fleet default or CLI default).
- The new agent starts a fresh conversation in a **New empty folder** (新的空白資料夾), stays private until shared (e.g. on the Hub), and the original sub-topic is archived. For a local Claude Code agent on Linux x64 in Terminal mode (when **Read-only** is off), you can instead choose **Let it use an existing folder** (讓它使用現有資料夾) and enter an existing **Folder path** (資料夾路徑) outside the AgEnD home folder and sensitive system folders.
- **Read-only** (唯讀) is available for Claude Code on Linux x64 in Terminal (tmux) mode. It drops connectors, restricts the agent to reading files in its own folder only (no edits, no commands), refuses to start if its folder is or contains the AgEnD home folder, and shows as **Read-only** in **Settings → Runtime & model**.

## zh-TW: what to tell the person

- Proposing: 「我提議開一個子主題：{標題}，{一句話說明為什麼}。要開始嗎？」
- Branching off: 「我想開一個子主題試另一個做法：{標題}，這裡先照原本的繼續。你按「開始」後它才會開始，有結論我再比較兩邊跟你說。」
- Reporting back: 「子主題「{標題}」有結論了：{一到兩句}。{建議採用哪一邊}。」
