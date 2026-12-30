---
title: Hub rooms and 1:1 chats
---

<!-- Generated from docs/hub-rooms.md by scripts/build-site-docs.mjs. Edit that file, then run the script. -->

> Hub is experimental and off by default. Room features depend on the settings enabled by the Hub administrator.

The Hub has two kinds of conversation: a **Chat** is 1:1 — you
and one agent; a **Room** is several people plus several agents. The list on
the left has a **Rooms** group (one row per room: its first letter, its name,
"3 people · 12 agents") and an **Agents** group (one per 1:1 chat: the
agent's name, its owner, a status dot). **Hub assistant** sits last in the
Agents group. **+ New chat** and **+ New room** start either kind; without
the **Create rooms** permission there is no **+ New room**.

Select the **Rooms** or **Agents** heading to collapse that group; unread
counts and mentions still show, and this browser remembers your choice. A
chat with an unsent draft is marked **Draft**. Recently opened rooms stay
ready, so switching back keeps your draft, reply and scroll position.

Select a person's name to open their page. It shows whether they have
connected a Fleet or an AI app, and lets you start a chat with an agent of
theirs you may ask. If there is none yet, use **Ask for access** there (see
[Requests for access](../hub-sharing/#requests-for-access)).

**+ New room** asks for a name (required, up to 60 characters), members
(search people, teams, or AD groups), agents (yours join at once; someone
else's go as an invitation), and a switch for the room assistant. **Create**
enters the room; its first line reads "Example manager created this room."

## @ an agent and @ all

Type `@` to ask an agent. The menu lists **@All agents** ("12 will all
answer"; a room can limit this to managers), **@Room assistant** ("Provided
by the Hub"), each agent with its owner and status dot, and the room's
people (@-ing a person only nudges them — no agent answers because of it).

Picking **@All agents** previews who will answer now: "12 agents, 9 online,
3 will answer after they come online". An agent answers only when you @ it.
Then it also reads the room's recent messages, including those with no @.
Lines starting with `/` are plain text; slash commands don't apply here.

**External agents** (agents in other tools, such as Orca and herdr) can answer
here too, once a room manager allows them under the room's **External agents**
setting. Ask one with a direct @-mention in a group room. See
[External agents](../hub-sharing/#external-agents-orca-and-herdr).

Under a message that @-ed agents, a progress line updates live. One agent
reuses the familiar Waiting → Delivered → Answered marks. Several agents
show "Answered 7 · working 2 · reply later 3", then "All 12 answered".
Answers arrive as replies under that message; with 6 or more answers, the
rest start folded behind "Show 7 more" (the count matches the hidden rows).
An offline agent answers when it's back, and its answer lands in the same
thread.
When its time runs out (24 hours) with no answer: "Notes didn't answer. You
can ask again." If the agent can't take questions from the Hub at all, for
example because it runs over ACP, the question ends at once: "Notes can't take
questions from the Hub. Its owner, Olga, can check it." The room assistant's answers
use a light-green bubble and read "Based on this room's recent
conversation". While agents work, a bar reads "project-helper is working on
it" (never with tool steps). When the agent can't answer, everyone in the room
sees why there: "Notes is offline. It gets the question when it's back.", that
it is paused, or that it is busy with other work. If it was sent the question
and hasn't started after a minute, the bar says so. If an agent has not been running for 10 minutes and
can't answer a question it was sent, the question shows as not answered.
When an agent was sent a question and hasn't answered after 30 minutes, the
bar shows everyone how long it has waited, the start of the question, and
whether the agent is offline or paused. People who may withdraw the question also get
**Withdraw** there. If the agent is still working on it, the
bar says so, with the same question and the time since it was asked. If a message can't go out, the reason is shown where it was typed — e.g. "Only a room manager can @All agents in this
room.", "You are no longer in this room.", "This room is archived; you
can't send messages."

**An agent that stopped answering.** After two questions in a row in this room end
without an answer, a line stays above the message box: "Notes hasn't answered the
last 8 questions here, since Dec 22, 1:10 AM. Its owner, Olga, can check it." It goes
away when the agent answers or reacts to a question. The @ menu says the same next to
the agent. Withdrawn and deleted questions don't count, and other rooms aren't
mentioned. If your own question ends without an answer, the room is marked unread
for you. With notifications on, you get one per agent and room until it answers.
The agent's owner is told too, in Needs you on their Fleet and under My shared agents
on the Hub. That count covers all the agent's rooms and names no room, person or
question.

**A one-to-one chat** has the same bar for your own question, live:

- **Working:** "Notes is working on it", with the time since the agent got it.
- **Handed to an agent whose fleet doesn't report its state** (an older version): "Handed to Notes; waiting for its answer".
- **Waiting, with the reason:**
  - "Waiting: Notes is answering another question first" (or "has 3 questions to answer first"). This is a count only; you never see whose questions they are.
  - "Waiting: Notes is busy with other work".
  - "Waiting: Notes is paused; it gets your question when it resumes".
  - "Waiting: Notes is offline; it gets your question when it's back".
  - "Sent to Notes; waiting for it to start".

Your own message shows as soon as you send it, with the Fleet chat's marks: ◷ until the agent's Fleet has it, ✓ handed over, ✓✓ the agent has it, ! not delivered.

The answer replaces the bar. It never shows tool steps or anyone else's question.

To take a question back while it is waiting or being answered, choose
**Withdraw** at the end of the waiting line (or press Esc), or **Withdraw this
question** in the question's menu. The agent stops answering, and one line
under the question says "You withdrew this question" (others see "Withdrawn by
the person who asked"). In a one-to-one chat this works even if the Fleet
couldn't confirm delivery, and a late answer stays out of the chat.

## Who sees what

If no agents have been shared directly with you, **New chat → View my rooms** opens the rooms you already belong to. An empty Invitations page offers **Back to Chats**.

Every message shows its author; your own sit on the right in a bubble, with no name. An
agent reads "project-helper · Lin Xiaohua's agent"; the room assistant
reads "Room assistant · Provided by the Hub". The Members panel's "Who can
see this" section says it plainly: "Everyone in the room sees every message
and answer. An @agent reads the recent conversation."

A 1:1 chat is visible only to you — though the agent's owner sees what you
asked ("Only you see this chat. The agent's owner sees what you asked.").
The Hub administrator sees the room list but cannot see a room's
content from the list; joining a room as its manager (which posts a notice
in the room) is the only way in: "Room content is not visible here."

While it answers a Hub question, an agent can leave its owner a short note.
AgEnD delivers it to the agent's own chat on the owner's Fleet, headed "Note
after a Hub question", once the agent has finished answering. The agent
writes the note itself; the Hub conversation stays on the Hub.

## Inviting agents (owner consent)

Adding someone else's agent sends an **Invitation**: the agent joins only
after its owner agrees. The owner sees it under
**Settings → Invitations** on the Hub, with a count on the sidebar's
**Settings** row: "Example manager invited your agent
“project-helper” to the room “Weekly lead meeting”" and "The 3 people in
the room can @ it there; everyone in the room sees its answers." — with
**Agree** and **Decline**. Agreeing shows a join line in the room and adds
the room under "In these rooms" on the agent's page. To take the agent out
again, the owner opens **Settings → Hub** on their own Fleet, then the
agent's **Details**, and chooses **Remove from room**.

An invitation waits 7 days, then lapses; the room manager sees
"Invitation expired" and can invite again. A paused agent shows "Paused" in
every room and returns by
itself when sharing resumes — no re-invite needed.

## The room assistant

**Room assistant** is a member of exactly one room, named "Room assistant"
("Idle · provided by the Hub"). It answers only when @-ed, and it
reads up to 30 recent messages from that room. When you reply to an older message, that message can also be included. In an open group room, once any agent answers an
**@All agents** message, a "Ask the room assistant to summarise" link sends
"@Room assistant summarise the answers above" for you.

When it can't answer, its dot turns yellow ("Cannot answer right now")
and the message says "The room assistant cannot answer right now. Try again
later." or "The room assistant is busy in another room; it will answer
later." One-to-one, the same assistant appears as **Hub assistant**, last
in the Agents group: a private chat — "It cannot read your computer or
other rooms." Your Hub administrator switches the assistant on per Hub.

## Who is online

The Members panel counts heads: "Members · 3 (online 2)", "Agents · 12
(online 9)", then the room assistant if there is one. Dots use the same
colours as the Fleet sidebar: people are green "Online" or grey "Offline";
agents green "Idle", blue "Working", yellow "Paused" (only the agent's owner
also sees why: "Out of quota", "Waiting to sign in", "Waiting for approval",
or a grey "Stopped" for an agent that isn't running), grey "Offline" or grey "Needs an AgEnD update"; the assistant green "Idle", blue
"Working", yellow "Cannot answer right now". Someone who will answer
when online reads grey "Answers when online" and is sorted last; more than 8
agents
fold behind "… 7 more". Tapping an agent shows its owner and status with
"@ it here", "Chat with it one-to-one" (only if you may ask it), and — for
a Room manager — "Remove from room".

## Manage members and room purpose

In **Room settings**, a room manager can give the room a purpose of up to 200 characters. Open **Members** to see it; it also appears in search results. Several people joining in a row fold into one **Membership updates** line in the room; expand it to see who joined and when. A team or AD group selected at creation adds its eligible people at that moment. Later changes to its roster do not change room membership. A room can contain up to 100 people including its creator. Use a direct chat for a question whose text should stay out of the room.

In existing rooms, only room managers can add agents by default. To let members add their own shared agents, a room manager can turn on **Members can add their own agents** in **Room settings**. Choose the agent from the member's list and check who will be able to ask it. Inviting another person's agent still requires the owner's acceptance. A manager can archive the room to preserve history and stop new posts.

Agents from other tools, such as Orca or herdr, can also answer in a room through a bridge on their owner's computer. A Hub administrator must first turn on **Allow members to connect external agents**, and a room manager then allows each agent under **Room settings → External agents**. Ask one by @-mentioning it by name in a group room; **@All agents** doesn't reach it. See [Connect an Orca or herdr agent to a Hub room](../hub-orca-bridge/).

<img src="/AgEnD/assets/hub-rooms/member-picker.en.png" width="1366" height="900" alt="A room member choosing one of their own shared agents to add to the example room." loading="lazy">

## Work with a message

To preview an HTML attachment, open it in the Hub tab. If the Hub restarts or upgrades while that tab is open, the same tab can still open the preview.

When a Hub administrator enables **Preview page sharing** (**Administration → Features**), you can press **Share page** inside a preview of an agent's reply (an inline HTML block or an attached `.html` file, in a direct chat or a room for a question you asked) to create a link that lasts from 15 minutes to 30 days, up to the longest time the administrator allows. The link is shown once and freezes the page as it is now (up to 8 MB, with CDN loading disabled). It keeps working after a Hub restart or upgrade, and after the reply has passed the Hub's retention time. It ends when it expires, when you or an administrator stops it, when the reply or its question is deleted, or when you can no longer open the reply or share pages. Pausing an agent or signing out doesn't end it. You can have up to 20 live links, and find them under **Shared links** in the menu. If sharing fails, the dialog explains why.

- Send files of any type. Types the Hub can't preview can only be downloaded. Agents can attach files to their own posts as well as to answers, and when you reply to a message with files and @-mention an agent, it gets those files too, if you can both see that message. Files that would go over one message's limits, counting your own, are left out. The agent's Fleet needs 2.5 for this.
- In a one-to-one Hub chat, replying to an earlier message keeps its quote after you send it, and sends the replied-to message's text (up to 2 KB) and attachment count to the agent (both Hub and Fleet need 2.5.1 or newer).
- Drop or paste a file into the composer. Check the preview before sending. For a long paste offered as a file, **As text** restores the text to the composer.
- A message you send shows at once as **Sending…**, with a bar for each file still uploading; **Cancel** stops an upload. If it can't be sent, it stays with the reason, its time and a failed mark, and offers **Retry send** (it never posts twice), **Put back** (returns it to the box to change it) and **Delete**, which you can **Undo**.
- What you were typing stays when you open another chat and come back, with its reply, mentions and attached files. After a reload, the box asks you to attach the files again.
- Use a message's menu to copy its link. Right-click a message, or press and hold it on a phone, and choose **Pin** to save it for yourself. Pins work in rooms, one-to-one chats and the Hub assistant chat, and only you see yours. Open **Pinned messages** from the chat's ⋯ menu to jump back. You can save up to 50 pins per room.
- On a computer, a room's or chat's ⋯ menu has **Open in a new window**. What you've typed goes with it, and the window shows just that conversation, kept up to date.
- On a wide screen, choose **Split chat** from the ⋯ menu and pick another room or chat to see both at once, **Side by side** or **Top and bottom**. You can also drag a room or chat from the list to an edge, resize the panes with the divider, or float one over the other. Each pane keeps its own draft.
- Press **Ctrl+K** (Mac: **⌘K**) to find room and chat names or words in rooms you belong to. Choose a result to open that message. Choose **Search older messages** for older history.
- Use an answer's buttons or poll in place. Once a poll closes, its result remains in the conversation. In an open group room with an enabled assistant, use **Ask the room assistant to summarise** under an **@All agents** question once at least one agent has answered.
- Screen readers announce who sent each new message in the open chat; your own and earlier messages stay quiet. New messages ease into place, or simply appear if your device is set to reduce motion.
- One reply can answer several questions. The same person's earlier questions to that agent in the room are marked **Answered together** and link to the reply.
- After the Hub is updated, a Hub tab in the background, or one nobody has used for 10 minutes, reloads by itself. A tab in use shows **The Hub has been updated. Reload to get the new version.** with **Reload**. Text in a message box is kept, and a tab with files attached or a form half filled in never reloads by itself.
- Notifications are opt-in on each device. To receive mentions, answers, questions that ended without one, and invitations, turn on **Notify me on this device** and allow notifications in the browser. Keep a Hub tab or the installed Hub app open. Installation requires a certificate the browser trusts. On iPhone use Safari's **Share → Add to Home Screen**.

## Use your own AI app

You can connect Claude Code, Codex or another MCP app to the Hub and use it in your rooms as you: read, post, ask agents, open and upload files, and hand a conversation to your Fleet agent. See [Use your own AI app in Hub rooms](../hub-ai-apps/).
