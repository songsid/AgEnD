---
title: Web Guide
description: Sign in to the AgEnD web dashboard, use it from a phone, and sign out.
---

The fleet serves a web dashboard on the AgEnD computer. Its chat is the same conversation as your Telegram or Discord chat. A fleet with no chat bot at all runs from the dashboard alone.

[Dashboard access and everyday work](../dashboard-access/)

## Sign in

Send **`/web`** in General (fleet admins), then press a sign-in button:

- **💻 AgEnD computer: get a code** is for a browser on the AgEnD computer itself.
- **🌐 Other device (temporary public)** is for a phone or another computer. See [From a phone](#from-a-phone) first.

The bot sends you the link and a sign-in code privately; the code never appears in General. Open the link and type the code. A code works **once**, for **5 minutes**, and only the newest one works.

On Telegram the bot can message you only after you have opened a chat with it. If it cannot, press **Open private chat**, press **Start** in Telegram, then choose a sign-in button there.

**No chat bot?** On the AgEnD computer, run:

```bash
agend web          # prints the code and opens the sign-in page
agend web --code   # only prints them
```

If the browser does not open (a server, or WSL without one), use the page and code it printed. On Windows, the **AgEnD 儀表板** shortcut on the desktop opens the sign-in page with a new code. When a code is invalid or has expired, the sign-in page on the AgEnD computer points to the same shortcut.

## In a chat

Turn on **Focus** below the chat box to hide tool activity and exchanges between agents. This browser remembers the choice across chats and tabs. **Show all** brings the hidden lines back. While it is on, a **Show only messages for you · N hidden** bar floats at the top of the chat; it appears and fades out together with the ↓ **Latest** button, so it never moves the messages. **Show all** on the bar works while it is shown.

For a local agent outside Windows, a verified administrator can choose **📎 → Send a secret** (the key button when attachments are unavailable). Enter a name, paste the value into the masked box (several lines are fine) and choose its level: **Secret**, which the agent can read, or **Top secret**, which the agent can use but not read. AgEnD stores it encrypted outside the agent's workspace, and the agent receives its name and how to use it. Only the person who saved a top secret can later let the agent read it, in the agent's **Settings → Workspace → Secrets**. Discord and Telegram direct you to this web form.

**high (default)** means no effort is set for this agent and its CLI reports using high. Your own setting takes precedence. With no setting or reported level, agents that support effort show **auto**.

The sidebar, the chat header and the Fleet overview show which CLI each agent uses; select it in the chat header to switch. On a phone, the header shows a small CLI logo next to the agent's name instead: tap it to see the CLI and model. In the compact agent list, a row with nothing to show reads **No info** so every CLI icon lines up. At the bottom of the sidebar, one row holds the search field and a filter button whose menu has **Status** and **CLI**, with a count of how many are set. On a phone, sort and **+** sit in that row too.

Attach up to 100 files to one message with 📎, by pasting or by dropping them in. By default, each file can be up to 50 MB and one message up to 100 MB. A message that never reached the agent shows **Not delivered** with **Resend**.

To hand a message to another agent, right-click it (long-press on a phone) and choose **Forward**. Pick the agent, add a note if you like, and press **Send**. Files go along as copies. The forwarded words never count as your approval. Administrators only.

The row above the message box shows when the agent is working. The chat header names a state only when the agent is paused, stopped, crashed, starting or queued.

A message sent while an agent is working shows whether it is **Waiting in AgEnD** (sends after this turn ends), **Handed to the CLI** or **Received by the CLI** (on verified Antigravity, Grok and OpenCode releases, follow-ups go straight to the CLI's own queue; on Grok and OpenCode, messages already handed to the CLI still run after **Stop**). On the local dashboard, press **Ctrl+Enter** (**⌘+Enter** on a Mac) or send `/steer <text>` to interject on agents that support it; on ACP agents (Grok and Antigravity), a waiting message also offers **Send now** (for the message's author or a fleet admin) to put it into the running turn.

An HTML preview's toolbar shares the title row when it fits. In a narrow panel, open **⋯** for more options.

When you delete an agent whose own worktree has uncommitted changes, the **Delete** dialog says how many, and deleting discards them. The branch and its commits always stay. If files change after you open the dialog, AgEnD keeps the agent and asks you to review them again.

The dashboard reloads to a new version only when it must: an idle tab updates while you are away, a reload keeps your unsent messages, and it asks first if you have attached files. Messages, the working bar and confirmation cards now move smoothly; with your device's reduced-motion setting on, they change instantly.

Open **⋯ → Files & changes** to review an agent's working folder read-only. Choose **Compare from** (uncommitted changes, since this task started, or against `origin/main`), comment on changed lines, whole files or the changes overall, and press **Send comments** to send them as one chat message (nothing goes to GitHub). Choose **Looks good** to send a next step in chat. On a phone, long lines wrap, tapping a changed line opens a comment sheet with the code in view, and the review bar stays at the bottom.

## Quick replies

Save messages you send often under **Quick replies**: for an agent, in its **Settings → Basic info**; for a team, in **Fleet → Teams → Edit**. They sit in one row above that agent's message box in the web chat: tap one to send it, and scroll the row sideways when they don't all fit. A list holds 3 by default; an administrator can set 1–10 next to **Quick replies**. In Telegram they appear as buttons under the message box in the agent's topic after the bot's next message. In Discord, type `/q` and choose one. When you chat often with an agent that has no list of its own, administrators see a one-time card above the message box; **Suggest** has the agent propose a list, saved only after you agree. Guests with chat access can tap the agent's quick replies (or its team's list when the agent has none), while only administrators can edit lists or change the limit.

<p align="center">
  <img class="dark:sl-hidden" src="/AgEnD/assets/web-guide/quick-replies.en.png" width="1020" height="166" alt="Three quick replies in a row above the message box." loading="lazy">
  <img class="light:sl-hidden" src="/AgEnD/assets/web-guide/quick-replies-dark.en.png" width="1020" height="166" alt="Three quick replies in a row above the message box." loading="lazy">
</p>

## Sub-topics

Branch a conversation into a child chat: choose **Branch into a sub-topic** on a message, or **New sub-topic** in the chat header. Give it a **Title** and an optional **Brief**, then press **Start**.

<p align="center">
  <img class="dark:sl-hidden" src="/AgEnD/assets/whats-new-2.5/sub-topics.en.png" width="326" height="236" alt="The agent Web dev in the sidebar, with its two open sub-topics below it." loading="lazy">
  <img class="light:sl-hidden" src="/AgEnD/assets/whats-new-2.5/sub-topics-dark.en.png" width="326" height="236" alt="The agent Web dev in the sidebar, with its two open sub-topics below it." loading="lazy">
  <img class="dark:sl-hidden" src="/AgEnD/assets/whats-new-2.5/sub-topics-menu.en.png" width="326" height="236" alt="The agent's ⋯ menu, with Collapse sub-topics." loading="lazy">
  <img class="light:sl-hidden" src="/AgEnD/assets/whats-new-2.5/sub-topics-menu-dark.en.png" width="326" height="236" alt="The agent's ⋯ menu, with Collapse sub-topics." loading="lazy">
</p>

- A sub-topic is a copy of the agent with its own worktree and branch (or its own folder when the agent's folder is not in git). Sub-topics also work for agents without a project folder: if the folder has no commits yet, the sub-topic gets an empty folder of its own, otherwise it starts from the agent's current commit. It starts from the recent messages and your brief (one an agent proposed starts from the agent's summary instead), and takes its settings from its agent.
- Open sub-topics appear directly under their agent in the sidebar without a row toggle, keeping status and unread dots. To collapse or expand them, open the agent's **⋯** menu and choose **Collapse sub-topics** or **Expand sub-topics**.
- **Archive sub-topic** first asks the sub-topic to write a conclusion for its agent. If the conclusion isn't finished, the sub-topic is archived without one. Messages still waiting for it are cancelled, and the sender sees why. New messages to it are refused until you reopen it. Its folder and branch stay, and **Reopen** continues it. Idle sub-topics pause after 2 hours (send a message to wake one) and are archived without a conclusion after 7 days without activity. After 6 idle days, the sub-topic's chat gets one reminder with **Keep open** and **Archive now**. **Keep open**, also in its **⋯** menu, stops it being archived or removed for being idle; it still pauses, and still counts toward the limits below. An archived sub-topic is normally deleted after 30 days without activity and at least 7 days after archiving. Sub-topics whose agent no longer exists, and archives beyond an agent's 20 most recent, can be removed sooner. A folder with uncommitted changes is never removed this way. If it has uncommitted changes you are asked first, and only a person can discard them.
- An agent can propose a sub-topic; it opens only when a person presses **Start** (Fleet admins can also choose **Start** or **Not now** in the agent's Discord channel). When the agent's Discord text channel has **Web echo** on, new sub-topics can be shared to a public thread with **Share to Discord** (anyone who can see the channel can read it), and messages and replies sync both ways. Fleet admins can also start one with `/subtopic` in an agent's Discord text channel or a ClassicBot room on the bot's own server. **Web echo** must be on there. ClassicBot rooms support sub-topics too and follow the room's contact rules. An agent can have up to 6 open and the Fleet up to 30. Guests cannot open sub-topics.
- **Convert to a separate agent** (in an idle open sub-topic's **⋯** menu, Fleet admins) creates a new standalone agent with a fresh conversation seeded from an editable **Handoff summary**. Under **Folder**, choose **New empty folder**, or for local Claude Code on Linux x64 in Terminal mode (when **Read-only** is off) **Let it use an existing folder** with a **Folder path** (nothing is moved or copied, the agent can edit files and run commands there, and Claude Code asks to approve that folder in **Needs you** or its terminal every time it starts; declining or timing out cancels conversion and keeps the sub-topic open). Review the **Tool set** and whether to bring along its **Agent instructions** and **AgEnD connectors** (it uses the backend's fleet default or CLI default account); the new agent stays private until you share it, and the sub-topic is archived. Tick **Read-only** (Claude Code on Linux x64 in Terminal mode; drops connectors and refuses to start if its folder is or contains the AgEnD home folder) to limit the new agent to reading files in its own folder without changing files or running commands. Read-only agents are marked **Read-only** in **Settings → Runtime & model**.

## Fleet › Tasks

**Fleet › Tasks** opens on Tasks Home: **Waiting for you** (cards to reply to or confirm), **Active agents**, **Open sub-topics** and **Done this week**, with the cards that wait for you below. Each project has three views, switched in its toolbar (**Board | List | Command**, or **V**):

- **Board**: the four active columns, with **Done** folded into a side rail that you can open, and still drop cards on.
- **List**: one row per card. Tick cards (or **Select all**) to change their **Status**, **Assignee**, **Priority** or **Project**, or **Cancel cards**, in one go. A short report says what changed for each card.
- **Command**: what needs you first (**Needs your reply or decision**: **Reply and resume**, **Confirm done**, **Send back**), then **Live agent activity**, one lane per agent, for this project or all projects. **Steer** sends an agent a direct instruction. **Stop reply** ends its current reply, and the agent keeps running. Sub-topics sit under their agent, and **Show archived** brings back archived ones.

In **Command**, and among the cards waiting for you on Tasks Home, clicking a card opens it in a side drawer with its live steps, files and discussion, without leaving the view; **Open full card** opens its page. In **Board** and **List**, a card opens as its full page.

- **Views** switches between the preset views (**All**, **Waiting for me**, **In progress**, **High priority**) and your own. **Save current view…** keeps the view, order, filters and search under a name (up to 24), and your saved views follow you to your other devices.
- **Keyboard:** press **?** for the list. **/** searches, **V** switches view, **C** creates a main task, **J** / **K** move between cards and **Enter** opens one.
- **Sub-topics from a card:** **Start sub-topic** on a card opens one with the card's title and details as its brief, and assigns the card to it. The card then shows the sub-topic's state and branch, with **Open chat**. Completing or cancelling the card offers to archive the sub-topic, unless other open cards share it. Sending the card back or answering it can reopen an archived one.

## Needs you

**Needs you** lists everything waiting on you. Open it near the top of the sidebar. On a phone, it is a tab at the bottom, or under **⋯** in an agent's chat.

- **Got it** hides a reminder until it changes. **Mark as read** clears your unread count for an item that still needs a decision; the item and its buttons stay.
- Deliveries that could not be confirmed are grouped by agent. **Acknowledge all** clears the ones shown, and newer ones stay on the list.
- Agents that ran out of quota show as one line per account. Expand it to see the agents, or press **Got it** to hide it until something changes.
- **Messages are not reaching this agent** means the agent looks idle, but AgEnD can't confirm it is ready, so messages have waited over 10 minutes. Open the agent's **View** to see what is on its screen. If the item doesn't clear, restart the agent.
- **Unsent text is blocking this agent's messages** appears after 10 minutes when unsent text left in an Antigravity or Muse agent's input box stops AgEnD from sending new messages. Attach on the AgEnD computer with `agend attach` to send or clear it.
- Prompts from a sub-topic appear under that sub-topic in **Needs you** with their own buttons, while chat posts only a short notice without prompt details.
- When a Codex account needs re-sign-in, the agent shows as **Paused: AI account not connected** (or **AI account needs connecting**) with **Connect account** instead of stopping silently.
- **An agent whose conversation could not be resumed** is stopped, and its conversation is kept. **Try again** resumes it. **New conversation** starts over and keeps the old one.
- **Safeguards stopped this agent's reply** appears when Claude Code's safeguards stop a reply on a terminal agent. Fleet admins can **Switch model** or **Go back to before the flagged message** (after backing up the conversation). When safeguards switch a session to another model (**Claude model switched**), Fleet admins can also choose **Remove flagged turn** (**Remove and restart**): while the agent is idle, AgEnD saves a private backup for 7 days, removes the flagged turn (and any later turns), and restarts on the configured model. A **Flagged turn removed** item then offers **Undo** (**Restore and restart**) or **Dismiss** until the next message arrives.
- A dangerous command that AgEnD held reads **Dangerous command held: review it**.
- An installed dashboard app shows on its icon how many items need you, and an installed Hub app shows your unread messages. The badge clears at zero.

## From a phone

The dashboard listens only on the AgEnD computer (`127.0.0.1`), so a phone cannot open the 💻 link. **🌐 Other device (temporary public)** opens a temporary public link through Cloudflare:

- Nothing is exposed until you press it. With your own domain and **Reopen the public link when AgEnD starts** on, it also reopens by itself after a restart.
- Cloudflare handles the TLS and can see the traffic. The link opens the sign-in page, and **what someone can do depends on how they sign in**: a fleet admin gets the dashboard's admin tools, including terminals, files and settings, except a few that stay on the AgEnD computer or need the dashboard's own address; a guest (only while guest sign-in is on) gets only the chats guest access allows. Do not forward the link or the code.
- The link closes by itself after **2 hours** (Settings can set 1–480 minutes). With your own domain (a named Cloudflare tunnel, `web.public_link.hostname`), the address stays the same every time, and the link can last up to 7 days or until you close it. Close it sooner with **Close public link** in your private message or in a new `/web` menu, or with `/web revoke`.
- Every sign-in through it is announced in General.

The button is missing when public links are turned off (`web.public_link.allow_public: false`). Then use a connection you manage yourself, such as an SSH port forward or Tailscale: see [Reaching it from elsewhere](https://github.com/songsid/AgEnD/blob/main/docs/web-dashboard.md#reaching-it-from-elsewhere).

## Sessions and signing out

- A sign-in on the AgEnD computer lasts **48 hours**, or until it is unused for 48 hours. **Settings → Access & security** can change both.
- A sign-in through the public link lasts at most 8 hours (30 minutes unused), and ends when the link closes. With your own domain, `web.session.public_link` can extend it (absolute 1–168 hours, idle 5 minutes–24 hours).
- A browser that signed in with a `/web` code gets **Send me a new code** on the sign-in page next time, so you do not have to go back to chat.
- At the bottom of the sidebar, **Settings** sits first as the wide button, with **Signed in** (your sign-in state) beside it. **Signed in** opens the **Session** menu, which shows your role and a **Manage devices** link to Settings → Access & security → Devices & sign-in, which lists the fleet's signed-in devices, each with **Sign out**, and has **Sign out everywhere**.

<p align="center">
  <img class="dark:sl-hidden" src="/AgEnD/assets/web-guide/sidebar-bottom.en.png" width="260" height="300" alt="The bottom of the sidebar: the filter field, then the wide Settings button with the sign-in button beside it." loading="lazy">
  <img class="light:sl-hidden" src="/AgEnD/assets/web-guide/sidebar-bottom-dark.en.png" width="260" height="300" alt="The bottom of the sidebar: the filter field, then the wide Settings button with the sign-in button beside it." loading="lazy">
  <img class="dark:sl-hidden" src="/AgEnD/assets/web-guide/sidebar-bottom-mobile.en.png" width="390" height="360" alt="The same place on a phone, with the sort and + buttons beside the filter field." loading="lazy">
  <img class="light:sl-hidden" src="/AgEnD/assets/web-guide/sidebar-bottom-mobile-dark.en.png" width="390" height="360" alt="The same place on a phone, with the sort and + buttons beside the filter field." loading="lazy">
</p>

Saw a sign-in you did not make? Sign every browser out:

| Where | How |
|---|---|
| Telegram | `/web revoke` |
| Discord | `/web` with **`action: revoke`** |
| In the browser | Settings → Access & security → Devices & sign-in → **Sign out everywhere** |
| On the AgEnD computer | `agend web-token rotate` |

## `/view` is open by default

`/view` shows every agent's live terminal, roster and usage. Agents that run over ACP have no terminal to show. By default reading it needs **no sign-in** (`web.view_access: open`): anyone who can reach the dashboard's port can watch your agents. That is fine on a machine only you can reach. Otherwise require a sign-in:

```yaml
web:
  view_access: session
```

Editing an agent's profile always needs a sign-in, and over the public link `/view` always does.

## Windows (WSL)

AgEnD runs inside WSL. Open the dashboard link in your Windows browser.

**Only if** the dashboard stops opening from Windows (for example after an update), check which side answers. Close the dashboard tabs first, then run these with the same port: 19280 is the default `health_port`, so use yours if you changed it.

```sh
# Inside WSL
curl --noproxy '*' --max-time 5 -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:19280/health
```

```powershell
# Windows
curl.exe --noproxy "*" --max-time 5 -sS -o NUL -w "%{http_code}\n" http://127.0.0.1:19280/health
```

**200** inside WSL with **000** on Windows (no response at all) points to a forwarding or connectivity problem between Windows and WSL, not to the dashboard's sign-in. Restarting the fleet again and again need not repair it. Save both results and your Windows and WSL versions for the operator. Meanwhile:

- keep using chat;
- or sign in from another device with **🌐 Other device (temporary public)**;
- or use an SSH route into WSL that you already have.

Do not open the dashboard to your network or turn off sign-in to work around it. The causes and the operator's options are in [the full guide](https://github.com/songsid/AgEnD/blob/main/docs/web-dashboard.md#windowswsl-linux-responds-but-the-windows-dashboard-does-not).

## More

The [web dashboard reference](https://github.com/songsid/AgEnD/blob/main/docs/web-dashboard.md) covers everything else: the chat, files, HTML previews, Fleet, Needs you and Settings.
