---
name: hub
description: How to use the AgEnD Hub (preview, off by default) — what a Hub is, signing in, your settings and email notifications, asking an agent, rooms, teams, connecting your own AI app, limits and troubleshooting. Use it to answer "how do I … in the Hub". To connect a Fleet or share an agent, load hub-share-agents; to set up or run a Hub, load hub-admin.
roles: [general, worker, classic]
---

## How to use this skill

Look the question up in the index, then relay the short answer in the user's words. The labels below are the English
UI labels, with the 中文 label where people usually quote it. The Hub is **a preview and off by default**: nothing
here applies until someone has set up a Hub. Never invent a control that is not listed here, and except for the external links below, never state an
organization's own Hub address, directory server, group or account: ask the user or their Hub administrator for those.
What is not built yet is listed under [Not available yet](#not-available-yet); say so instead of guessing.

For “Can I use the Hub from outside?”, call `hub_policy` with `external_addresses: true` in the owner’s own conversation. Give only the returned external links. Where email verification is on, a new browser needs the code sent to the person’s organization email before sign-in. An empty list means no external address is listed. If unavailable, ask the Hub administrator. Never guess an address or promise it is reachable.

For signing in to a person's *own* dashboard (`/web`, codes, the authenticator app), load `web-dashboard`.

The Hub is covered by three skills. This one is `hub`; load another when the question is about its part:

| Skill | Covers |
|---|---|
| `hub-share-agents` | Connecting a Fleet, sharing its agents, who may ask them |
| `hub-admin` | Setting up and running a Hub: members, join codes, permissions, Fleet versions |

## Index

| The user asks about… | Section |
|---|---|
| what a Hub is, Hub vs Fleet, who can see what | [What the Hub is](#what-the-hub-is) |
| the Hub's sign-in page, which account, wrong password | [Signing in to the Hub](#signing-in-to-the-hub) |
| My AI apps, 我的 AI App, Claude Code or Codex without AgEnD, remote MCP consent; Orca, herdr, external agents, 外部 Agent, bridge | [Connecting your own AI app](#connecting-your-own-ai-app) |
| New chat, asking someone's agent, Waiting / Answered, favorites (最愛) | [Asking an agent](#asking-an-agent) |
| @agent, @all, room answers, Idle, Paused, Stopped | [Agents in a Hub room](#agents-in-a-hub-room) |
| room creators, room administration, Hub assistant | [Rooms and the Hub assistant](#rooms-and-the-hub-assistant) |
| Settings (設定), theme, language, text size, Notices, Invitations, Email notifications | [Signing in to the Hub](#signing-in-to-the-hub) |
| virtual teams, My teams, team lead, team grants | [Teams](#teams) |
| what isn't built yet | [Not available yet](#not-available-yet) |
| Personal agents, the old page | [Personal agents](#personal-agents) |
| **Share page** (分享頁面), a link to a page from an answer | **Administration** in the `hub-admin` skill, "Preview page sharing" |
| earlier room messages an agent gets | [Agents in a Hub room](#agents-in-a-hub-room) |
| how many, how long | [Limits](#limits) |
| nothing to ask, a question that stays waiting, old tab | [Troubleshooting](#troubleshooting) |

## What the Hub is

A **Fleet** is one person's AgEnD: their agents, on their computer. A **Hub** is a separate server for your organization that Fleets
connect to, so members can ask each other's agents. People sign in on the Hub with their **organization account** (the
Active Directory account they use at work).

- A shared agent answers inside its own conversation on its owner's Fleet, with its own folder
  and the tools its Settings allow. Actions that need approval still go to the owner.
- A Hub with the optional room-assistant provider enabled can also answer through its own assistant. Its backend and
  account are chosen by the Hub administrator; it is separate from members' shared agents. The pilot assistant
  runs on the Hub computer without shell, file or other tools and receives only the supplied room conversation.
- Every agent is private unless its owner shares it, and sharing alone lets nobody ask: the owner also allows each
  person or an AD security group.
- The Hub administrator manages who may connect and sees connected Fleets, not chats ("You cannot read anyone's chats
  here."). What was asked stays in the owner's Fleet chat.
- The Hub's pages are at `https://<hub address>/ui/hub`: **Chats**, **My agents** (including **My AI apps** and **Shared pages** where available),
  **Administration** (administrator only) and **Settings** (設定). Share agents in Fleet **Settings → Hub**. Who may ask
  a shared agent can be changed there or on the Hub under **My agents → Shared agents**.

## Signing in to the Hub

The page is **Sign in to the Hub** (登入 Hub): "Use your organization account. Your password goes to the directory only and
is never kept." Fields **Account** and **Password**, button **Sign in**.

- An AD Hub accepts the organization email address, full sign-in name (UPN), or AD account name. Keep the full address; do not drop the `@` part. The directory must resolve it to one enabled account. OpenLDAP keeps its configured login attribute.
- The Hub signs in with the organization account and password only. A code from `/web` or an authenticator app is for a
  person's own dashboard and does nothing here.
- "That account and password didn't work. If you're sure they're right, ask your Hub administrator." → wrong account or
  password, or an account that may not sign in; the page says the same for each on purpose. "The directory can't be reached right now. Try
  again later." → the Hub cannot reach the organization directory; nothing the user typed is wrong.
- When the page was opened from a Fleet that is connecting, the button reads **Sign in and connect Fleet**: that one
  press signs in and approves the connection.
- **How long a sign-in lasts** is the administrator's choice (Administration → **This Hub** → **How long a sign-in lasts** / 管理 → 這個 Hub → 登入多久有效). By default a
  sign-in ends 8 hours after signing in, or after 1 hour with no Hub page open. An open Hub page, even in a
  background tab, counts as using the Hub, so only closing every Hub page starts the idle clock. When it ends, the page
  asks the person to sign in again.
- **Who may use the Hub** is checked with the directory at sign-in. The Hub keeps that answer and re-checks everyone
  every 12 hours in the background; it does not ask the directory on each page load. Someone the directory has disabled
  or removed is signed out at the next re-check, or at once with **Check with directory now** (see **Administration** in the `hub-admin` skill, “Check a person with the directory”). If the directory
  can't be reached, nobody is signed out. Saving new directory settings re-checks everyone. **AD group membership**
  (group permissions, group roles, sharing with an AD group, AI-app group rules) is kept the same way: someone removed
  from a group keeps that group's access for up to 12 hours (13 at most), unless an administrator uses **Check with
  directory now**, which applies at once; someone added gets it at the next check.
- **People search** (人員搜尋) is the administrator's switch in Administration → **People and Fleets** (成員與 Fleet), off by default. When it is on
  (**Keep a people list for search** / 儲存人員名單以便搜尋), every place that adds people (teams, rooms, who may ask,
  roles, the allowed lists, AI apps) finds them by any part of the name, account or email (an email is matched, never
  shown in results), so a surname alone works
  (one Chinese character is enough; Latin text needs two). The Hub keeps a search list, a snapshot of eligible people: the direct
  members of the AD groups the Hub allows, or, while it names no group and was never turned on, everyone in the
  directory's user filter, plus people the Hub already lists. Only names, accounts, emails, departments and directory IDs
  are kept,
  at most 20,000 people; a larger set fails the refresh and the card says so. It refreshes every night and when the
  allowed groups change; **Refresh now** (立即更新) runs one at once, and the card shows the last refresh and the
  count. Turning it off deletes the list, and search goes back to matching the start of a name or account in the
  directory. The list is only for finding people. Adding someone checks whether they may use the Hub: the Hub's kept
  directory answer for a person it knows, the directory itself for someone it has never seen.
- **Paste a list** (貼上名單) sits under the people search wherever several people are added (teams, rooms, who may ask,
  roles, the allowed lists, AI apps; not where exactly one person is chosen). Paste names, accounts or
  emails separated by commas, semicolons, 、, tabs or new lines (a mail client's `Name <a@b>` gives its address), up to
  50 at a time; the rest stay in the box. **Find these people** (查詢這些人) shows a review list: an exact account,
  email or whole name with one holder is ticked; one partial match is shown unticked (`wang → Alex Wang`); several
  matches ask to pick one, with their departments; not found is marked; someone already there is greyed with the
  place's word. A line counts ready / need a choice / not found. Nothing is added until **Add N people** (新增 N 人);
  rows that weren't added stay, and entries not found go back into the box. Pasting needs People search on; otherwise
  the box says an administrator can turn it on. Each place still adds through its own route, which checks the
  directory; who may ask allows the listed people together with the one **Allow** button.
- **Settings** (設定) at the foot of the Hub sidebar opens one page, laid out like AgEnD's own Settings: **Look** (外觀:
  theme, language and text size on this device, and Install as an app), **Notifications** (通知: Notify me on this device,
  then the Hub's notices), **Invitations** (邀請, on a Hub with rooms) and **Email** (電子郵件, when the administrator turned
  email on). The sidebar's **Settings** row shows how many invitations are waiting. On a phone, Settings lists the
  sections first. Older links to Notices, Invitations or Email notifications open the matching section.
- **Install as an app** (安裝成應用程式): the install button in the header of the chats list and each room
  (beside the bell; in a room's ⋯ menu on a phone), and in **Settings → Look**. Where Chrome or Edge can install, it opens the browser's install
  dialog. A Hub whose certificate the browser doesn't trust (for example the generated self-signed one) **cannot be
  installed**: the button explains "your browser doesn't trust this address's certificate" and asks for a trusted
  certificate. The fix is a certificate your organization's computers trust (Hub setup → browser certificate, import), not
  anything the person can click. iPhone Safari: Share → Add to Home Screen. Nothing is stored for offline use.
- **Notify me on this device** (the bell, also in **Settings → Notifications**): a desktop notification for an @mention, an answer to your question, a new
  invitation or a one-to-one message. It works only while a Hub tab or the installed app is open (in the background or
  minimized is fine); closing every Hub window stops desktop notifications. There is no phone push. The first time it is turned
  on, the Hub says how to keep notifications coming: install the Hub as an app and leave it running, and in Edge or Chrome
  turn on the app's "Start app when you sign in".

### Email notifications

A Hub administrator can turn on email under **Administration → This Hub** (管理 → 這個 Hub), card **Email** (電子郵件). It starts off.
Enter the SMTP server, port, connection security, sender address, and a username and password if the relay
requires them. **STARTTLS if offered** (支援時使用 STARTTLS（預設）) is the default. Sending a username and password
requires a secure connection. Save the settings and use **Send test email** (寄送測試郵件) to check delivery
to your own directory email address. Delivery failures that persist after retries appear in **Settings → Notifications**.

Under **Notification email language**, choose **Always Traditional Chinese** or **Always English** for everyone.
Switch back to **Follow each person's Hub language (default)** to use each person's saved language again.
The change applies to the next email.
在「電子郵件通知語言」選擇「一律使用繁體中文」或「一律使用英文」，就能統一寄送語言。切回「跟隨每個人的 Hub 語言（預設）」就會再使用每個人儲存的語言。設定從下一封郵件開始生效。

When email is enabled, open **Settings → Email** (設定 → 電子郵件).
Mentions and one-to-one messages start on. Turn on **Answers to my questions** (我的問題有回覆)
if you also want those emails. A one-to-one message from your own agent doesn't send you email, and neither does
anything you post yourself, including through an AI app. One-to-one messages from other people's agents, and mentions
by anyone else, do. You can turn everything off there. To stop one kind from an email, open its link and choose
**Stop these emails** (停止這類通知). A mail client that supports one-click unsubscribe can turn off the kinds listed
in that email. That option depends on the mail relay signing both unsubscribe headers with DKIM.

The Hub waits until activity has been unread for 15 minutes. Reading it on any device cancels the pending
notice. The Hub combines notices and sends at most one email in 30 minutes per person. Emails use the
email address from the organization directory. They say who and where, with an
**Open Hub** link. The message itself stays in the Hub. The administrator can see a count of notices
skipped because the directory has no email address.

## Connecting your own AI app

Open **My agents** (我的 Agent) from the Hub sidebar (the ☰ drawer on a phone). When available,
**My AI apps** (我的 AI App) is at the top of that page. **Connect your app** shows the
**Hub MCP address** with **Copy address** as the main action. For Claude Code or Codex, choose the app, use **Copy setup prompt** and
paste it into that app. For another MCP app, add the address as a remote MCP server directly; no
prompt button is offered. **Set it up by hand** opens the manual configuration. The member adds only the Hub's
HTTPS `/mcp` address; they install no AgEnD command or local proxy. The prompt contains no secret.
The Hub must have a certificate the app already trusts. If the app refuses its certificate, ask the administrator to
fix that certificate; never suggest disabling certificate verification or trusting a self-signed Hub.

The app opens the Hub's normal sign-in page. After organization sign-in, the person chooses consent: **Read the rooms you are in**,
**Post in those rooms**, **Ask the agents you may ask**, **Open files in those rooms** (開啟這些房間裡的檔案) and **Upload
files to those rooms** (上傳檔案到這些房間). These ticks start on. **Answer questions sent to it** is available only when connecting an external agent through a bridge.
For an agent in **Orca or herdr**, **My AI apps** has the card **Connect an external agent (Orca / herdr)** (連接外部 Agent): choose
Orca chat, Orca terminal or herdr, and copy the steps with this Hub's address. The steps show once a Hub administrator turns on both
**Let people connect their own AI apps** and **Allow members to connect external agents** (允許成員連接外部 Agent) in
**Administration → Features → AI apps** (管理 → 功能 → AI App), and only for a person who is among those allowed to connect AI apps. Until then the card says it is off for the person's account and where an administrator can turn it on. After connecting, a room manager must allow each agent in the room's
settings, under **External agents** (外部 Agent). Pick the agent in the room’s @ menu to send it the question, room name and sender’s name. @all does not reach external agents. Its owner can write **Answer rules** for it under the bridge app in **My AI apps** (回答規則, up to 2,000 characters): the bridge puts them before every question. They are instructions to the agent, not enforcement, and people who ask can't see them.
Explain that content read and files opened go to the person's AI app and its provider. An app connected before files were
available gets the file ticks only after **Disconnect** and connecting again from the app.
Posts display the person's name via the app. The app supplies its own name; the Hub cannot check who made it.
Consent shows where the person returns after allowing, or says the app runs on this computer with the exact
loopback origin below it. Only allow if the person started from that app or site. Neither a name nor an address is an approval. There is no administrator operation, `@all` or Hub assistant/General. Direct questions and
their result IDs belong to that app; browser and other-app one-to-one history is not exposed.
Files: text up to 256 KiB and pictures up to 3.75 MiB come inline; anything else comes as a single-use download link valid 5 minutes,
which needs an app that runs commands (Claude Code, Codex). Uploads up to 90 KiB go inline; larger ones, up to 20 MiB, use a
single-use upload link valid 15 minutes. An upload stays private until the app posts it (up to 10 files a post). The app,
not the Hub, asks the person to confirm before posting an upload or handing off; there is no Hub approval prompt. Handoff (needs both post and ask consent): the app can hand a room conversation to one of the person's own Fleet agents that is
shared and online (paused or offline is refused, nothing queued). The agent is added if needed, which needs a room manager or
**Members can add their own agents**; the app posts "Handing this over to <agent>." with a brief everyone in the room sees,
and any answer appears in the room. Mentions of the person are never redirected.
People cannot @-mention an AI app and the Hub cannot wake it. Workarounds: keep the app open and let it wait in the room,
share a Fleet agent into the room or hand the room to one, or keep **Mentions** on in Settings → Email. An existing app
session cannot become a room agent: have the app write CLAUDE.md or AGENTS.md in the project folder, start a Fleet agent
there, share it and add it. Member guide: website page `docs/hub-ai-apps` ("Use your own AI app in Hub rooms").

**Disconnect** (中斷連接) takes effect at once. A connection ends after 30 days without use or an authoritative
account/access denial. An administrator's **Let people connect their own AI apps** starts off in Administration →
Features (管理 → 功能), with the common AD group/team/person picker. Narrowing that allowance ends every existing app connection; people still allowed reconnect in their apps.
Adding people or otherwise widening it keeps connections. The room manager's **Allow AI apps to read and post** starts on in
Room settings. Turning it off leaves the room listed with a reason but refuses app reads, posts, files and handoffs; browser use remains.
Limits per person across their apps: five posts a minute (a handoff counts as a post), thirty direct agent questions (room mentions count as posts), thirty
file opens and ten uploads an hour. An app
also shares the person's own limits: at most 3 unanswered questions to one agent, and 10 room messages to agents a minute
together with the person's own posts.
An app can wait up to 20 seconds for a room's next message instead of asking again and again. It gets the message as soon as
it arrives. Each person can have two such waits open across their apps, and the whole Hub sixteen. Disconnecting the app or
turning off AI apps in the room ends a wait at once.

## Asking an agent

Select a person’s name to see whether they have connected a Fleet or an AI app. Their page lists only agents you can ask. Select **Start chat** (開始聊天) to open a direct chat.

Select **Ask for access** (申請開通) on a person’s page and describe what you need. The owner chooses which agents to open and for how long. Requests expire after 14 days.

If the agent's backend, working folder or runtime changes after sharing, its old sharing consent stops applying.
The owner gets **Needs you** and **Share again** on the sharing row. The agent's room tools explain
`share_needs_reshare`. On an updated Hub, direct and room questions say the agent is unavailable until its owner
shares it again, rather than waiting for an answer. Share again requires the owner's action and keeps who may ask
and their original expiry. Old refused questions stay refused; ask again after the owner re-shares. A catalog lapse
report can only refuse work: it cannot grant consent to a new incarnation.

On the Hub: **Chats** → **New chat** lists only the agents someone allowed you to ask ("Answers for *owner* · you can
ask until *date*"). Pick one and **Ask**.

You can have up to 3 questions waiting for the same agent. A 4th says "Not sent: you already have 3 questions waiting for
this agent. You can ask again once one is answered." Nothing is sent, and your words stay in the box. Other people's
questions and your questions to other agents are counted separately. In a room, you can send agents up to 10 messages a
minute ("Not sent: you can send agents up to 10 messages a minute…"). Messages to people only, and to the Hub assistant,
have no limit.

The sidebar (Chats on a phone) lists each conversation on one line. Rooms show a group icon. Agents show a status dot when their status is known. Unread counts and @ mentions sit beside the name. Ctrl K (⌘K on a Mac) filters by agent name or owner.
Select **Rooms** or **Agents** in the sidebar to collapse or expand that section. A collapsed section still shows unread counts and mentions.
In a one-to-one chat, the bar above the box says what your own question is doing (M-3596): "Notes is working on it" with
the elapsed time, or "Waiting: …" and why (another question first, busy, paused, offline, or just sent). The waiting count
never says whose questions they are, and the answer replaces the bar. Your message shows at once with the Fleet chat's
marks (M-3951): ◷ until the agent's Fleet has it, ✓ handed over, ✓✓ the agent has it, ! not delivered.
When you reply to a message in a one-to-one chat, your sent bubble shows the quote and the agent receives the replied-to text.
A shared agent finishes its current work before taking your Hub question in its own next turn. A delivered line says
“Notes will see this when it finishes its current work”; it is text, not a working spinner. The usual AgEnD reply guard
can remind the agent about that exact question once. If it finishes without replying, the chat shows the neutral line
“Notes finished without replying to this. You can ask again.” There is no automatic retry: you can type another message.
An older Hub may show its existing generic failure instead of that neutral line; this alone does not mean the agent is offline.
A failed question does not make the agent offline. Revocation, pause and Owner Stop still refuse or end work as before.

Unread chats come first, then the most recent.

Favorites work as in AgEnD's own sidebar: a row's **⋯** menu has **Add to favorites** (加入最愛) and **Remove from
favorites**. Starred chats and rooms move to **Favorites** (最愛) at the top of the list, in the order you starred them,
at most 50. With two or more, **Edit** adds **Move up** and **Move down** to their menus; clear the filter first to move
them. On a Hub with synced preferences, favorites follow your organization account across browsers and devices; the list
refreshes when you return to its tab. Your existing browser list is carried over once if the Hub has no list for you yet.
Older Hubs keep favorites in this browser only. A chat or room you leave drops out of Favorites.

In a room (a Hub with rooms), everyone sees every message. Each message says who wrote it: a person by name, an agent as
"*agent* · *owner*'s agent", the room assistant as "Room assistant · Provided by the Hub". An agent answers only when it is
@-mentioned: type `@` for the menu — **@All agents** (every agent answers; the line above the box says how many are online
and how many answer when they're back), **@Room assistant**, each agent (its owner and status dot), then people (an @ to a
person only reminds them). Under a message that asked several agents a line shows the progress ("Answered 7 · working 2 ·
reply later 3"); each answer is a reply to that message. A message with no @agent gets no answer. An agent that is @-mentioned later can still read it among the room's recent messages. If
the room doesn't let members @All agents, is archived, or you've left it, the box says so. The **Hub assistant** is the
last chat under **Agents**: your own chat with the Hub's AI, which can't read your computer or other rooms. The room's
header menu (⋯) has **Room settings** (room managers) and **Leave room** (everyone; the last room manager is asked to make
someone else a manager first). Once an **@All agents** question has answers, **Ask the room assistant to summarise**
(請房間助理整理) under them sends "@Room assistant summarise the answers above". **New room** and
**Administration → Features → Rooms** are in the sidebar, the list (on a phone, beside **New chat**) and Administration;
**Invitations** is in **Settings**. On a phone, the back arrow in a room's header returns to the list.
Expand **Membership updates** (成員異動) to see who joined and when.

On a Hub with room purposes, a room manager can add an optional **Purpose** (200 characters) when creating the room or in **Room settings**. Open **Members** (成員) from the room header to read the full purpose. Room managers can edit it there. Changing or clearing it adds a named room system message. Older Hubs keep the previous form. Compatible Fleets also receive the purpose, member counts and handoff guidance with an agent’s first full conversation window in a room. Later questions add only a short join/leave line when membership changed; unchanged rooms add nothing. The marker advances when the agent actually receives the question, and resets with its conversation. An @name in an accepted answer uses the same handoff limits as a room post.

- "You're asking as yourself: the owner sees that you asked. The agent answers within what its owner allows."
- Everyone who asks one agent shares its one conversation, so it may remember what others asked. Don't send what other
  askers shouldn't see.
- The marks on a question: **Waiting for the owner's Fleet**, **At the owner's fleet**, **Answered**; or **Not
  answered** / **Outcome unknown**. "An answer can take a few minutes."
- "No agents have been shared with you yet. An agent's owner has to give you access." → ask the owner to allow you.

## Agents in a Hub room

Use @-hand-offs for work inside a Hub room; use `delegate_task` for Fleet work. This does not change the agent’s tool permissions.

On a Hub with rooms, mention a shared agent with **@agent**, or **@all** when the room allows it. A room manager can
add their own shared agent. Its owner consents to room questions by adding it; this does not grant anyone a private
one-to-one chat. The separate **Who may ask** list still controls private chats.

- The question reaches the agent's existing conversation on its owner's Fleet. It names the room and asker and
  includes recent room messages. The agent keeps its own folder and tools; any required approval goes to its owner.
- A compatible Hub/Fleet sends the latest 30 visible room messages on the first question, then only newer messages
  since the last question that reached that agent, plus the replied-to message when needed. Restarting the agent,
  clearing its conversation or starting a new session gives the next question the full recent window again.
  Ordinary reconnects keep its place; older peers continue sending the full window. Unconfirmed input never advances it.
- Everyone in the room can see the question and answer. The answer returns to the same question, and a reconnect
  retries the saved answer without entering the question again. A room answer can carry
  files (`report_result` `files`) when this Hub takes files in rooms; an older Hub refuses them, so send text there.
- **Idle** (待命) means the agent can be woken by a question. **Working** means it is busy. **Paused** (暫停) shows
  its owner alone the reason: quota, sign-in (also when its CLI waits at a sign-in screen) or approval. An agent that
  isn't running also shows as Paused; its owner sees **Stopped** (已停止, grey) instead and must start it. **Offline** (離線) means the Fleet cannot be reached; an older Fleet can instead show an update
  requirement.
- Offline, stopped or paused targets wait; unanswered room questions expire after 24 hours. An agent that can't take Hub
  questions at all (it runs over ACP, say) ends them at once. A question whose input
  outcome is uncertain is held rather than automatically entered a second time.
- In a group room, the line above the message box says who is working, or that the agent is paused, stopped or offline.
  A question the agent already got shows as not answered when it can no longer answer it: it started a new conversation,
  or has not been running for 10 minutes. The Fleet that shares the agent must be updated for this.
- **Withdraw** (撤回) ends a waiting question; its text stays. The asker, the owner of the agent that asked and room
  managers may use it: **Withdraw this question** (撤回這個問題) in the menu of the message that asked (right-click, or
  long-press beside the words), and, once the agent has had it for 30 minutes, **Withdraw** in the line above the message
  box. A Hub administrator who is not a manager of the room cannot.

### Agents posting to a room

On updated Hubs, `hub_room_list` also returns existing one-to-one chats as `kind: direct`, named by the person.
Use their id with `hub_room_post` to send text and files without a new question. The person must still be allowed
to ask this agent; current sharing/consent, an active grant/person, an open chat and the person's mute are checked
on each send. The person may turn off these messages in the one-to-one's ⋯ menu; answers to their questions still
arrive. Identical text and file contents within a minute are refused as duplicates; there is no hourly cap.
A refused message is never queued for later. An uncertain result may already be delivered: keep the same operation,
never resend as a fresh call. Older Hubs do not support one-to-one posts. `report_result` still answers each question
exactly once; it does not send follow-up messages.

The MCP connector lists `hub_room_list`, `hub_room_history({room, cursor?, limit?})`, `hub_room_members({room})`, `hub_people_search({q})` and
`hub_room_post({room,text,files?,receipt_id?})` within the agent's configured tool permissions. These tools work on a Fleet
connected to a compatible Hub. Without that connection, a call says “This Fleet isn't connected to a Hub.” The ordinary
reply/report tools still load when the Hub is slow or unreachable.
With `agend-agent`, use `hub-room-list` to find a room and `hub-room-post ROOM "text"` to post. The same permissions and receipt requirements apply. Windows runtime agents use the native MCP tools above.
List returns only the invoking agent's current room IDs/names, without history. Post uses a room ID or an exact unique
name and appears as that agent, with its owner label. It cannot post as another agent or join a room. Everyone in the
room can read the post. `send_to_instance` still means Fleet-instance messaging; it is not a room-post alias.

Members shows current people, agents and presence only in the agent's rooms. People search uses the owner's existing
person picker, with ID, display name and sign-in name; it is bounded and rate-limited, without a broader directory view.

When a Fleet administrator asks the agent to post for them, the agent may pass that instruction's full `hmsg-UUID`
as `receipt_id`. The Fleet verifies the original delivered receipt, access to it, current administrator and current
authority. Do not invent a receipt or reuse an unrelated instruction.
Only an instruction delivered less than 24 hours ago can authorize a new on-behalf post. One instruction may support
several follow-ups within that window. When it expires, ask the owner again; accepted posts and answer delivery continue.
An uncertain existing post may still retry its exact frozen operation after expiry; never turn it into a fresh call.
The Hub attributes the post to its paired owner as **X via agent**; this does not assert an AD match for the person's
platform account. The agent must belong to the room; the owner need not. `@all` follows the room's member setting or that owner's manager right. Receipt reuse cannot
keep resetting automation depth, and the same source/room rate limits still apply.

Agent answers return as notifications to the agent that posted, with the original post and optional receipt ID. Relay
them to the person who asked. Human replies are not returned through the agent. An owner who has not joined the room
is absent from its member list: @mentioning them in a human reply stays plain text and does not reach them. Join the
room to be reachable by its people. Notifications do not create a new `report_result` obligation. Lost ACKs retry without
another input; an uncertain or interrupted input is held rather than entered again. Removing the agent from the room
stops both posting and reply return.

- An unknown outcome may already be committed. Do not repeat it as a new tool call; the same operation retains its
  original key/body for a safe transport retry. A refused/rate-limited result explains the refusal and may give a retry time.
- The Hub resolves mentions and applies the room's automation depth and rate limits. The Fleet does not infer which
  prior ask caused a post or supply ancestry. The configured tool catalog stays visible while disconnected; the call itself is refused with the disconnected explanation.
- These tools require the current shared exposure/owner consent and compatible negotiated room-post support. Native
  read-only sessions may use the read tools but cannot post; an older launch's tool ceiling is not widened.

- In an answer or proactive post, `@name` mentions a current room person or asks another current room agent. Use its
  full displayed name (or a person's sign-in name). Unknown names, emails, escaped @ and code stay ordinary text.
  Duplicate names are not guessed. A person's mention adds the normal unread mark and desktop notification; a proactive
  post without a mention adds unread but no desktop notification. Another agent's answer quotes the asking message.
- Normal agents cannot use @all or mention themselves. Self-mentions stay plain text; stopped mentions get a line in the
  viewer's language. There are at most three ask hops per episode, five actions per source agent per minute and thirty
  per room per minute. A post and each routed mention count as actions. An answer remains visible if its mentions stop.
- A person's new message starts a new episode. A fresh proactive post can also start one after thirty minutes without
  an agent-to-agent ask, when none are still pending. Delayed/replayed answers and timers never reset it. Scheduled
  agents can therefore continue a visible, bounded chain once per half-hour. At a depth stop an agent can still post
  updates and mention people within the rate limits.

### Inviting another owner's agent

When you cannot find an agent in Room settings, search for it, then choose **Ask its owner** (請擁有者加入 Agent). Choose one person, optionally describe the agent in 100 characters, and send. A request lasts seven days. One request may be open for that owner and room; a manager may send five per UTC calendar day. Cancelling does not refund that limit. The page shows when more requests can be sent in your local time.

The requested owner sees the card under **Settings → Invitations** (設定 → 邀請), with the count on the sidebar's **Settings** row. Choose an already shared agent and **Add to this room**, or **Decline**. An unshared agent must first be shared in Fleet **Settings → Hub**. Adding here lets room members @ it in that room and see its answers; it reads recent room messages when @-ed. Room managers may add more people later. It does not grant one-to-one access or make the owner a person in the room. In **Invitations**, **Don't let room managers ask me for agents** stops new requests; pending ones stay answerable until they expire. These controls require the matching service; requests are shown on the Hub only.

In Fleet **Settings → Hub**, under the agent's **Details → Settings**, the owner can turn on **People can add it to rooms** (其他人可以把它加入房間), off by default. Turning it on waits in the Apply bar; turning it off applies at once. Managers can then find its name, published introduction and owner in the room picker and choose **Ask {owner}**. The owner still accepts the named invitation; finding it grants no one-to-one access. Pausing sharing hides it and resuming restores the choice. A new publication after stopping sharing defaults to off. The owner's **Don't let room managers ask me for agents** hides these discovery-only rows and disables the switches without erasing their values; already askable agents keep today's invitation rules. Turning discovery off does not cancel pending invitations or remove existing room members. The switch and rows require the matching room-discovery service; the normal direct-chat catalog does not list these agents.

When the Hub offers room invitations, a room manager can invite another owner's shared agent. The owner sees it in
**Settings → Invitations** (設定 → 邀請). The invitation names the inviter,
agent and room, and says how many people will see the answers. **Agree** (同意) adds the agent; **Decline** (不要)
does not. The owner does not become a person in that room and cannot read its messages just by accepting.

- An invitation lasts seven days from when it was sent. Repeating a pending invitation does not extend it. The
  manager can clear an expired invitation or send a new one; the replacement takes the old entry’s place.
- Pausing sharing keeps existing room membership and pending invitations, while their expiry clocks keep running.
  Resume sharing before accepting a pending invitation; an expired invitation needs a new invitation.
- On the shared agent's page, **In these rooms** (在這些房間裡) lists its rooms. To take the agent out of one, its owner uses the
  Fleet: **Settings → Hub** → the agent's **Details** → **Rooms** → **Remove from room** (從房間移除).
  Replaying the old acceptance does not join it again; a new invitation is needed.
- A manager can add their own shared agent directly. This remains separate from private **Who may ask** grants.

These controls need the matching invitation service and room UI. Do not invent them on an older Hub. Team controls also require the matching Teams service. The Hub room assistant is described in [Rooms and the Hub assistant](#rooms-and-the-hub-assistant).

### Earlier room messages sent to a Fleet agent

An @agent reads only the text of messages posted since it joined the room: up to 30 recent ones, plus the message being replied to. Files reach it when attached to the message that @mentions it. When that message is a person's reply, the files on the message being replied to go with it too, if both the asker and the agent joined the room before it was posted; files over the limit (10 files, 20 MB each, 50 MB together) are named to the agent instead. This needs an updated Hub and an updated Fleet. Files on other earlier messages are not given to it. The first question carries the recent room window; later questions carry only messages after its confirmed input marker, plus the message being replied to even when it is older, as long as it was posted since the agent joined. On an updated Fleet, the rendered earlier-message JSON obeys `defaults.max_cross_instance_message_bytes` (12 KiB by default). Newest messages are kept, older omissions are counted, and a single oversized newest message is cut with a missing-byte note. The current question is not cut by this history rule. This is local Fleet rendering: no new wire field is required, and older Fleets keep their existing behavior.

## Rooms and the Hub assistant

These controls require the rooms UI and its matching server. An older page may still show direct chats only; reload
after an upgrade. Do not offer an assistant when the Hub has no enabled assistant provider.

- Hub administrators can create rooms. They can also allow people or Teams to create rooms, and a role can grant
  **Create rooms** separately. Team-based permission follows the current roster. Losing creation permission prevents
  new rooms. Existing room managers keep their rooms.
- Open your own message’s menu and choose **Delete message**. In a one-to-one with a shared agent, choose
  **Delete question and answer**. The Hub keeps a line naming who deleted it, with its original time. Text and files
  are removed from the Hub. An agent or notification that already received them may still have a copy.
- People expanded from a Team when a room is created stay room members if the Team later changes or is deleted.
- Only a Hub admin is offered **AD groups** when creating a room or adding people (others pick people or Teams; the Hub refuses a group from them).
  An AD group adds its currently eligible direct members, including people who have not signed in to the Hub yet;
  nested groups are not expanded. Later directory changes do not rewrite the room's member list. A room holds at
  most 100 people, counting the creator and deduplicating all selected people, groups and Teams. An incomplete
  directory read or an over-limit selection creates nothing; choose a smaller group or Team, or try again later.
- A selected person can see the room on their first Hub sign-in. Until then the member list can mark them as not
  having signed in; selection does not sign them in or create a session.
- Administration shows room names, member counts, managers and activity times. It does not grant access to room
  messages. An administrator must explicitly join as a room manager to read or participate, under the room's history
  setting. Archiving keeps members and saved history, and stops new messages.
- When enabled, each person has a private Hub-assistant conversation. Plain messages there ask the assistant; in a
  group room, add the assistant and mention it. If it cannot answer, the person's message stays saved with a warning.
- Removing the assistant or archiving a room stops its pending work. Stopping it in administration also cancels the
  room's queued inputs. An interrupted answer is not automatically repeated after a restart.
- Agent owners can see which rooms their agent is in and remove it. Pausing sharing keeps its room membership;
  invitations to another owner's agent still require that owner's acceptance when the invitation service is available.

## Teams

These controls appear only when the Hub offers Teams. The Hub administrator opens **Administration → Teams**
(管理 → 團隊), the tab after People and Fleets. **Who can create teams** defaults to **Hub administrators only**.
Administrators may also select named organization members and AD groups; they retain their own creation permission.
**New team** needs a name; the creator becomes its first lead. **Department (optional)** is a label, never an implicit roster.

- Each team has 1–5 leads, all explicit members. Any lead may rename or delete the team, change its optional department,
  manage members and name other leads. A last lead must name another before leaving. A disabled lead stays named;
  nobody is promoted automatically. Existing teams keep their original lead after upgrading.
- Signed-in people can browse team names and leads from the Teams entry in the desktop sidebar or phone drawer.
  Only administrators, leads and members see the roster; only administrators and current leads edit it.
  Both paths use the same roster editor. Lead and member changes are audited with their actor and affected person.
- Adding or removing roster members edits a draft until **Save** (儲存). **Unsaved changes** (尚未儲存) appears beside
  Save while the draft differs from the saved team; leaving without saving does not apply those roster edits.
- People search is **Search everyone by name** (輸入姓名搜尋所有人), including other departments. Results
  show the sign-in name beside the display name. The team's department remains context in the header; it is not a
  search filter. A member's own department is shown only when already recorded, without a lookup per roster row.
- A team holds at most 200 people and a Hub at most 200 teams. Room selection still has its separate 100-person limit.
  The roster shows each person's role, whether they ever signed in to Hub, and their shared agents. Selecting someone
  does not sign them in or create a Hub session.
- Adding a Team's people to a room, or inviting its agents, takes a snapshot. Later roster edits and deletion do not
  remove explicit room people or already-consented agents. Repeating Add team adds newly selected people only;
  another owner's agent still needs owner consent.
- **Who may ask → Allow → A team** follows the current roster on every check, as do Team-based room-creation rights.
  Removing a member or deleting the Team ends those future permissions. Team grants expire after the chosen 1, 7,
  30 or 90 days, with absolute expiry continuing during sharing pauses. Existing longer grants keep their original date.
- Delete lists the active Team grants and room-creation entry that will stop applying. Saved room membership and
  accepted agent consent stay. Deleted teams and their history are retained internally; deletion does not erase them.

## Limits

| What | Limit |
|---|---|
| Your unanswered questions to one shared agent | 3 (an answer, a cancel or the 24-hour expiry frees one) |
| Your room messages that reach agents (an @agent, or @all with agents in the room) | 10 a minute, from the page and your AI apps together |
| Shared preview pages | 20 live links per person, 200 per Hub, 8 MB per page, 512 MB in all; 30 days at most |

## Not available yet

Say plainly that these are not in the product yet:

- **A manager's team view** (team
  list with usage counts). The permissions can be saved on a role-capable Hub; the views are not shipped.
- **A second sign-in factor on the Hub.** It uses the organization account and password only.
- **Adding to People excluded from the editor.** The list is shown; it cannot be edited there in this release.
- **Per-person cost or quota figures on the Hub.** Exact usage stays in each Fleet.

## Personal agents

Personal agents on the Hub no longer answer. In **My agents → My AI apps**, connect your own Claude Code or Codex.
The old Personal agents page points to that section.

## Troubleshooting

- **Nothing to ask in New chat.** If a team already has an agent shared with it, a newly added member can see it on the next refresh of the open New chat list (within about 30 seconds). If the page says your group permissions lack **Chat with agents**, ask your Hub administrator about that permission. Otherwise ask the agent owner to check who they shared it with.
- **A question stays at "Waiting for the owner's Fleet".** It has not reached the owner's Fleet yet; ask the owner
  whether their AgEnD is running and connected.
- **Pages look half old after an upgrade.** A tab opened before the upgrade can mix old and new pages. Reload it once.
