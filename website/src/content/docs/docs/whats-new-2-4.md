---
title: What's new in 2.4
description: "What changes for people coming from AgEnD 2.3.x: what to do before you upgrade and how to roll back, then the new features by area: the AgEnD Hub (experimental), contact approvals, the task board, the office, the update card and the phone layout."
---

<!-- Generated from docs/whats-new-2.4.md by scripts/build-site-docs.mjs. Edit that file, then run the script. -->

<p align="center">
  <img class="dark:sl-hidden" src="/AgEnD/assets/readme/hero-light.webp" width="880" height="495" alt="The AgEnD web dashboard, with made-up demo data: a sidebar of six agents with their status, a chat with the agent Pixel that shows a table of bundle sizes, a code block, a chosen “Ship it” reply button, an attached report and a usage panel with five AI providers. Beside it, an illustration of a phone showing the same conversation, with the Discord and Telegram logos.">
  <img class="light:sl-hidden" src="/AgEnD/assets/readme/hero-dark.webp" width="880" height="495" alt="The AgEnD web dashboard, with made-up demo data: a sidebar of six agents with their status, a chat with the agent Pixel that shows a table of bundle sizes, a code block, a chosen “Ship it” reply button, an attached report and a usage panel with five AI providers. Beside it, an illustration of a phone showing the same conversation, with the Discord and Telegram logos.">
</p>

AgEnD 2.4 is about working together and staying in control. Members of your organization can share agents through the AgEnD Hub, an experimental preview that is off by default, and admins can approve contact between agents. The task board can wake agents, the web app is redesigned for phones, and updates now come as one card with safety checks.

## What’s new in 2.4.4

- **Focus** hides tool steps and messages between agents across all your chats. Choose **Show all** to bring them back.
- **AI subscription usage** shows which agents use an account and how many tokens they used on this computer. Open ⓘ beside the account and choose **Token use**.
- **AgEnD connectors** let you set up an MCP server once and choose which agents use it. New agents start with **Only AgEnD connectors** on. Check **Tools & modes** to see whether it took effect at the last launch.
- **On the Hub**, open **My agents › Shared agents** to change who may ask. To start or stop sharing, use **Settings › Hub** in the Fleet that runs the agent.

## Highlights of 2.4.0

- **Share agents through the Hub (experimental).** Choose who may ask, then talk with agents in rooms with `@Agent` or `@all`. A question to a busy agent waits for its next turn instead of getting stuck. The Hub is off by default.
- **Admins approve contact between agents.** In a restricted ClassicBot room, a request to pass work to another agent waits for approval. Standing grants let you allow repeat requests for 1, 7 or 30 days.
- **A task board that wakes agents.** A comment or `@Agent` wakes the right agent. Cards can hold Markdown and files, and old Done cards move to an archive. Comments have threads and show whether their agent got them, and a main task shows what its sub tasks' agents are doing.
- **A phone layout you can use.** A ☰ menu, a one-line agent header, a status line above the message box, and swipes through pictures.
- **A more useful office.** Drag agents to new seats, pat and feed them, rotate offices on a TV, and use your own skin packs.
- **Updates as one card.** General, `/update` and the web dashboard show one update card: Update now, Update when idle, a time you pick, or Not now. Each update first checks that the install can be updated safely.
- **Windows Runtime.** Agents in WSL can use Codex and Claude Code signed in on your Windows PC, and you can pair other Windows PCs.
- **More ways to connect.** Connect Claude with a setup-token or an API key, connect your own app with `agend connect`, and manage all AI accounts on one page.

## Before you upgrade

- **Stop the fleet and back up `~/.agend` before you upgrade.** This is the AgEnD home folder. `agend rollback` keeps your data, but this copy is your way back if anything goes wrong, so take it before you upgrade, not after. If you run a Hub, stop it before you back up.
- **Upgrade from 2.3.5** with Update on the web or in the chat, or with `agend update` on the host. Each agent restarts once and resumes its conversation, because AgEnD now uses its own tmux 3.8. `tmux attach` no longer shows the agents: use `agend attach <name>`, or `agend tmux <command>` for anything else. Your `~/.tmux.conf` doesn't apply to AgEnD's tmux. Keep the system `tmux` installed, because going back to 2.3.5 needs it. Details: [AgEnD's own tmux](https://github.com/songsid/AgEnD/blob/v2.5.0/docs/bundled-tmux.md).
- **On npm 12**, install or update with `npm install -g --allow-scripts=@songsid/agend @songsid/agend`. If a plain `npm install -g` skipped AgEnD's install scripts, AgEnD says so and prints this command.
- **Hub and fleets.** They don't have to upgrade together. Older fleets still work with a newer Hub, and the reverse. Room files and Hub-run updates need both sides on 2.4. After the Hub upgrades, restart each connected fleet once so it gets all of the Hub's features.
- **Changed defaults.** The Hub, Hub people search and the Windows personal agent are off by default. Task-board wakes are on by default, including in fleets you already run; to turn them off, go to Settings → Shared agent settings → Advanced. Existing ClassicBot rooms keep their mode. A fixed public link's "Speak as you" is on by default, but an earlier choice to turn it off is kept.
- **Reload any browser tab** that was open before the upgrade.

## New and changed

### AgEnD Hub (experimental)

*The Hub is an experimental preview. It is off by default, it starts only when the Hub's owner turns it on in Settings → Hub, and it may change in later releases.*

- **Joining.** Members paste the Hub address into Settings → Hub and sign in with their own organization account. A join code from an admin, typed after the address, approves that account to connect its Fleet; it doesn't replace the sign-in. Admins decide which AD groups may connect fleets. When the Hub's **Fleet connection address** changes, connected fleets that are online follow it on their own; a fleet that was offline chooses **Reconnect**. A Hub with a self-signed certificate can't be joined by default. For a trial, a fleet admin can turn on **Allow trusting a Hub with a self-signed certificate (for testing)** under Settings → Hub, after which joining offers **Trust this Hub and continue**; turn it off once the Hub has a trusted certificate. To sign in to a Hub that uses Active Directory, type an organization email, a UPN or the AD account name: all of them sign in as the same person, so an email the browser fills in works. On a Hub that uses OpenLDAP, use the login name your administrator set up. An unknown account gets the same message as a wrong password, so the page never shows whether an account exists.
- **Sharing.** Choose who may ask an agent (people, AD groups or teams) and until when. On the Hub page, tick agents and press **Share N agents**; a notice in General lets you undo it for 24 hours. Pausing keeps the list and dates; stopping is permanent. While a shared agent answers a Hub question, it can't contact other agents, and only until that question is settled. Turn this off in Settings → Hub → Shared agents. If you change a shared agent's AI tool or folder, its share ends by design; Needs you says so, and **Share again** keeps the same people who may ask.
- **Rooms.** Open a room, bring in shared agents, and ask with `@Agent` or `@all`; each agent answers once. Rooms take files, pictures and HTML previews, reactions, buttons, polls, search (Ctrl K, or ⌘K on Mac) and personal pins. Agents can post in rooms too, within limits. Someone else's agent joins a room only with its owner's consent, and a room manager can ask an owner to add an agent. A room manager can also let members add agents they own and have shared; existing rooms keep manager-only additions until a manager turns this on, and managers can remove added agents. An agent can answer a message that only needs an acknowledgement with a reaction such as 👍; that counts as its answer, so no reminder follows. Desktop notifications are opt-in and cover @-mentions, answers and invitations. The first time you turn on **Notify me on this device**, the Hub explains that notifications arrive only while a Hub tab or the AgEnD app is open (in the background is fine), and how to keep them coming: install the Hub as an app and leave it running, or turn on "Start app when you sign in" in Edge or Chrome.
- **Room offices.** Each room has Chat and Office tabs. The room's agents sit in its office, and a card shows each agent's owner and what it is doing.
- **Introductions.** Each shared agent has a one-line introduction, up to 50 characters, shown in the @ picker and the members panel. The owner sees it and can edit it when sharing. A room manager can write a room purpose, shown under the room name.
- **One-to-one chats.** Chats opens your latest conversation. Your message shows at once, marked ◷ (sending), then ✓ (your Fleet has it), then ✓✓ (the agent has it), and "working on it" while the agent works on your question. If it can't be delivered you see **!**; if the Hub refuses it, your text goes back into the box. After someone has asked, the agent can follow up in that one-to-one chat, and the person can turn those messages off from the chat's ⋯ menu. Buttons an agent attaches to an answer show in the chat, and a click returns your choice to the agent once. If the owner pauses sharing, your chat with that agent keeps its history and says sharing is paused.
- **Questions don't get stuck.** If you ask a shared agent that is busy, you see "Waiting: *name* is busy with other work", and the agent takes your question as its next turn. If that turn ends without an answer, AgEnD reminds the agent once and names the question. If there is still no answer, you see a grey line, "*name* finished without replying to this. You can ask again." An answer sent after the reminder arrives once. If the agent stops or crashes, the question shows as failed, and **Stop** marks the running and queued questions as failed. Either way, later questions are still delivered. The Hub adds no timer and no automatic retry.
- **Steadier connections.** A small clock difference between a Fleet and the Hub, such as a WSL clock a fraction of a second slow, no longer gets questions refused. One refused question no longer disconnects the whole Fleet and marks every shared agent offline: only that question retries, and it shows as failed if it can't recover.
- **Teams and roles.** People can form teams, with up to five leads each. Admins assign roles to people or AD groups, can add a second admin, and review changes in the audit log, which exports as CSV. The last admin can't be removed. Teams and people can also be added to the allowed lists for chat, sharing and connecting a fleet. Custom roles can grant **Create rooms**; the existing lists of people and teams who may create rooms keep working, and removing the permission stops new rooms without changing existing ones.
- **Finding people.** Once an admin turns on **Administration → People and Fleets → People search** (off by default), every place that adds people finds them by any part of their name, account or email: teams, rooms, who may ask, roles and the allowed lists. A surname alone works, and one Chinese character is enough. **Paste a list** adds many people at once from names, accounts or emails; the matches are listed first, and nothing is added until you press **Add N people**. The people list is a snapshot of those who can join the Hub, plus people already active on the Hub. It keeps their names, accounts, emails, departments and directory IDs, refreshes every night, and is deleted when People search is turned off. Its matches are suggestions: adding someone still checks the live directory, which can refuse them. It works with Active Directory and OpenLDAP directories.
- **Room assistant and your own AI app.** The Hub host can run a Hub assistant. It supports Claude only and has no tools. A member without AgEnD can copy a setup prompt from the Hub to connect their own Claude Code or Codex with their AD account; My AI apps shows what is connected and disconnects it at once. This is off by default.
- **Windows personal agent.** A member without a fleet can pair a Windows PC with a one-line PowerShell command from the Hub page. It needs Node.js 22.14 or later. Their agent answers one question at a time, with read-only access to one folder. Off by default.
- **Member pages.** Members see only what applies to them. With nothing shared with you but some rooms to go to, **New chat** offers **View my rooms** and says an agent's owner can give you access. **My AI apps** hides its setup steps until an admin allows connecting, and role notices go to admins only.
- **Administration.** Administration → Overview shows counts only, never what anyone asked. Admins set how long a sign-in lasts (1 hour to 7 days) and how long an idle session lasts before sign-out (15 minutes to 24 hours), and can recommend an AgEnD version. Connected fleets show each fleet's AgEnD version and whether it needs an update. The Hub can update a fleet only when that fleet's owner allows it. **Room assistant usage** counts only the Hub room assistant's answers, and shows one line while the assistant is off; questions to shared agents are counted on Overview. Long AD group names wrap instead of covering the controls next to them.
- **Lighter on the Hub host.** The Hub does much less work per message: it redraws only the message that changed, it reuses its database queries instead of preparing them again each time, and room, agent and fleet pages repeat less work while they load. In synthetic measurements, each of the first two changes saved about a third of the work per message. Two messages sent back to back keep the live view, and each sign-in can have up to 4 tabs with live updates open. Access, revocation and version checks still run on every request. No increase in how many people can use one Hub at once is claimed; see Known issues.

More: [Connect a Fleet to a Hub](../hub-join/), [Hub rooms and 1:1 chats](../hub-rooms/), [Hub group permissions](../hub-group-permissions/), [Joining a Hub and trusting a pilot Hub](https://github.com/songsid/AgEnD/blob/v2.5.0/docs/hub-join-trust.md).

### Office

- **Drag and pat.** Drag a person to a new seat and they walk back to their seat when you let go (on a phone, press and hold to drag). Each person's card has **Pat** and **Feed**.
- **Talk from the office.** Under **Display options → Talk**, choose a pop-up, a side panel, a visual-novel dialog box or a bubble over the agent's head. Clicking a bubble opens that agent's chat.
- **Tell the agent.** Off by default. When on, your note rides on the agent's next message and never wakes it.
- **TV carousel.** With two or more offices, **Carousel…** rotates through them every 15 seconds to 10 minutes. Pause, Next, Space and the arrow keys control it. The office switcher can also show **All offices** as the home view.
- **Vehicles and the Help desk.** On a track drawn by a skin pack, agents can ride a vehicle. An agent that needs you gets off at once and walks to the Help desk.
- **Skin packs.** Packs can use WebP pictures up to 5120 px on a side, many characters on one sheet with pat, walk and stand poses, and their own canvas size. Custom snacks can be dropped on a character to feed it, or on the floor for nearby idle characters to race for. Name cards can use a default, RPG, compact or dossier style.
- **Viewer options.** In **Display options**, hide names, levels or the minimap, or give an agent a name only you can see. Under **Edit offices**, **Idle people stay in their own area** is available and off by default. Set **Bedtime (0–6)** so idle agents sleep in the nap corner.
- **Phone.** Office tools sit in one ⋯ sheet. Zone buttons jump to a zone at full size. Offline members are dimmed with a power-off mark.

More: [The Office view](../office/).

### Task board

- **Cards open as pages.** A card opens as a full page: text and activity on the left, properties on the right, each saved as you pick it. Switch between **Board** and **List**. Search and filters share one toolbar that remembers your choices on each device. A main task needs only a title.
- **Wake agents.** A comment wakes the card's assignee, and `@Agent` wakes that agent. Finishing, sending back, blocking or handing over a card tells its dispatcher, its watchers (up to 10 per card) and the board leader. In the web chat, type `#` to pick a card; it is sent as a clickable card chip. Two switches are under **Settings → Shared agent settings → Advanced → When the task board wakes an agent**; both are on by default, including in fleets you already run. Every wake still follows contact rules. One comment wakes at most 5 agents, and agents answering each other stop after 4 turns.
- **Results on cards.** An agent can attach its finished result to a card as Markdown or as files, and the board shows and downloads them. HTML attachments run in an isolated preview that can't use your sign-in.
- **Comment threads.** Each comment has a reaction button and a ⋯ menu: **Reply** (shown under it), **Edit** (your own, marked edited), **Resolve thread**, **Copy**, **Copy link** and **Delete**. A chip under the comment box shows which agent the comment is for, the card's assignee by default. A reply wakes the agent it answers.
- **Where a comment stands.** Under a comment for an agent, a line shows how far it got, from sent and read to working and replied, or why nothing started: the agent is offline or paused, the comment was refused, or the delivery failed, and why.
- **What's new for you.** A number on the sidebar's Fleet row, a dot on a card, a strip above the board and on Home, and a **New** tag on a comment tell you when an agent answered you, mentioned you, or handed you a card to confirm or answer. Opening the card marks it read.
- **Sub tasks at a glance.** A main task's page shows what each sub task's agent is really doing: the row shimmers while its agent works, and otherwise a short label says what it waits for, or whether it was handed over, read, offline, blocked or looks stuck. The main task's activity lists each hand-over from one sub task to the next. Nothing starts the next sub task by itself: its agent is told when it can start, and claims it.
- **Main tasks wrap up.** When the last sub task is done and nobody needs to confirm the main task, its owner is told to tick the definition of done and write a result.
- **When an assignee stops.** If the agent holding a card crashes and doesn't come back, is paused (sign-in ended, usage limit, errors), looks stuck, waits on a prompt for 10 minutes or stays quiet for 60 minutes, the agent that handed out the card gets one message, and a second one when the assignee is working again. A card you handed out yourself shows in Needs you. AgEnD only tells: it never restarts or reassigns anything. Change the times under **Settings → Shared agent settings → Advanced → When an assignee stops**.
- **Done and Archive.** Done shows the newest 20 cards, with the rest under **Show more**. Cards finished longer ago than the number of days set in Settings move to **Archive**, where you can search, filter and reopen them.
- **Projects.** A project can have a board leader. A new main task with no project named goes to the only project, or to the project its agent leads; otherwise the agent asks first. Cards with no project are listed under **No project** until they are filed.
- **Phone and status.** On a phone one status shows at a time, and a card's ⋯ menu has **Move to…**. A card shows **Running** while its agent works on it.

*Comment threads, comment status, the unread marks, sub-task states and the main-task wrap-up were contributed in #4569, #4573, #4574 and #4605.*

More: [Task board](../features/#the-task-board).

### Updates

- **One update card.** General no longer posts "Run: /update" every day. It posts one update card with **Update now**, **Update when idle**, **Tonight** and **Not now**. Typing `/update` in Discord, Telegram or the web chat checks for the latest version again and posts the same card right there. **Update now** asks once, listing the agents that are working, before it starts. While an update waits for idle, the card names the agents it waits for and still offers **Update now**. **Not now** hides the card for 7 days. Progress appears in the same message, and the card settles on the version that was actually installed. Only a fleet admin's choice counts; anyone else gets a private explanation. `/update now` still updates at once. Times are in the fleet's time zone with the offset shown, so **Tonight** is 22:00 there. On a machine that can't update itself, such as a container, the card says why and offers only **Not now**.
- **The update card on the web.** The web's update banner is the same card: **Update now**, **Update when idle**, **Pick a time** (tonight, tomorrow morning, or a day and time) or **Not now**. It then shows who it waits for, when the update is scheduled, or why this machine can't update itself and how to update it by hand. Settings → Version and update shows the same card, what this machine can do (**Updates on this machine**), times not to update and, under Advanced, a pinned version and the longest wait for idle. Needs you lists an update that failed or can't run here. **Updates on this machine** can also fix what it finds: **Keep AgEnD running after sign-out**, and **Install as a service** for a fleet that isn't running as one. On a phone, an answered banner shrinks to one line with **Change**. If Settings can't read the current update settings, it says so and offers **Try again** instead of showing empty ones, and saving one setting never changes the others.
- **Checks before every update.** Before an update from the web, the chat or the Hub, AgEnD checks that the running install is the one npm updates, that `agend` on your PATH is that same file, that the install location is writable and there is enough disk space, that the new version runs on this computer's Node, that the update source is reachable, and that no other fleet shares this install or home. It also checks that no other update is running. If a check fails, the update stops, says why and how to fix it, and changes nothing.
- **Recommended version.** When your Hub recommends a newer AgEnD, **Update now** installs that version. General sends one notice, then a reminder every 7 days while you are still behind.

### Contact approvals and permissions

- **Restricted mode in ClassicBot rooms.** When someone who isn't a fleet admin asks a room's agent to pass work to another agent, nothing is sent. The request waits for the target agent's admin to choose **Approve once** or **Decline**. The chat shows the request and, once it is approved, that it was forwarded.
- **Choose the mode when you create a room.** `/start` asks for **Restricted** or **Free** mode. Only fleet admins can pick **Free**, and for them it is listed first. Existing rooms keep their mode; Needs you may suggest a change, and you decide.
- **Standing grants.** On a request card, choose **Allow this person to contact this agent…** for 1, 7 or 30 days, or a custom date. Until then, the same person's requests of the same kind in the same room need no approval. Grants are listed under the target agent's **Settings → Permissions**, where you can change or remove them. The editor opens with one short line, keeps the details under **What this allows**, and saves with **Approve and allow from now on**.
- **Permissions tab and history.** Each agent has a **Permissions** tab with its room mode, the tools the guard covers, its approvers, its usual contacts and its history. **Fleet → Authorizations** lists every request.
- **Retained origin.** Only restricted ClassicBot rooms record who talks in them. A fleet agent picks up a retained origin only from work it takes over from such a room, or from an agent that already has one; its later handoffs then need approval. An admin can press **Clear retained origin** to accept the current conversation as their own work. Earlier text is kept, every clear is logged, and afterwards the agent's own topic no longer re-arms approvals. A contact that an admin approves does not pass the origin on to the agent that receives it. The admin who cleared an origin is shown by name.
- **Approve from anywhere.** A verified admin can approve on a phone or on a fixed public link, from **Authorizations** or **Needs you**. In General, say "approve" and the short request ID on screen; General posts a confirm card for an admin. General can also propose permission changes, which apply only when an admin presses **Confirm change**. A requesting agent is told when its request is approved and delivered, or when it is declined or expires. Where a page needs a verified admin, it shows how to verify this browser, or why it can't be verified here, with **Try again**.
- **What the guard covers.** The tool guard covers Claude Code only. On verified Claude Code versions, a restricted room blocks native shell, file, sub-agent and unselected MCP tools, and keeps public web search and page reading. Other AI tools, such as Codex, are marked **not covered**: they run with their normal permissions, and only contact requests need approval.
- **Request-based approvals are locked in 2.4.0.** **Settings → Access & security** lists **Request-based contact approvals**, a newer flow in which one approval covers a request's onward contacts. It can't be turned on in 2.4.0, so the card shows only two lines saying so, and nothing changes until a version can turn it on. Everything else in this section works as described.

### Web dashboard

- **Phone layout.** On a phone, ☰ opens the agent list, ← goes back one level, and ✕ closes the list. An agent page has one header, "← name ● ⋯". The ⋯ sheet holds the other pages, Search, Files & changes, Usage, model and effort, text size and appearance. A status line above the message box shows the model, effort and context used; tap it to change the model. A phone held sideways gets the phone layout too. Grey secondary text is clearer, and small text on a phone is one step larger.
- **Split chat.** On a window 1200 px or wider, **⋯ → Split chat** (`Ctrl+\`, or `⌘\` on a Mac) opens a second agent beside the first. Each pane has its own message box and tabs. Select text and choose **Quote into the other pane** to put it in the other agent's message box; nothing is sent until you press Send.
- **Pictures and previews.** On a phone, swipe left or right through the pictures in a chat, and pull down or up to close. You can annotate a picture and quote it to an agent. HTML previews can pop out into their own window.
- **Chat tools.** Right-click a message (long-press on a phone) and choose **Pin**; the 📌 lists an agent's pins. Scroll up to load older messages. A message that didn't arrive shows **Not delivered · Resend**. Preview buttons in an agent's reply open the changed file beside the chat, for admins only. An agent's reply can quote a message, and clicking the quote jumps to the original. On a computer, drag across a chat table to select a column or block, then copy it as a table into a spreadsheet.
- **Activity.** While an agent works, a collapsible block shows its steps and tool calls, for admins only. This includes Codex steps and background subagents.
- **Archive.** Once an agent has more than 500 messages, the older ones move to an archive, and reaching the top loads 100 more. Pictures and files in archived messages are kept, up to 5 GB per fleet by default; change the limit in Settings → Web dashboard → Archived chat files.
- **Public link.** Admins on a temporary or fixed public link get the same features as on the computer, including settings, schedules, the task board, AI accounts and updates. A fixed link updates live. For HTML previews on a fixed link, fill in **Preview hostname** under Settings → Access & security → Public & sharing.
- **Sign-in and guests.** To connect from outside, set up an authenticator app under **Settings → Access & security**, then turn on **Allow connecting from outside**. A new device then signs in with a 6-digit code, or with an 8-character code that you approve on a device already signed in (**Devices & sign-in → Add device**). Only the owner can sign other devices out. A private /web code sent over Discord or Telegram marks that browser as verified and speaking as you. Guests can sign in with their own private code. They stay guests and never become admins, and admins set their sign-in length and idle sign-out time. Guests also get a filter, Customize and sorting, saved in their own preferences.
- **Fleet pages.** **Fleet → Host health** (admins only) shows the CPU, memory and disks of the computer that runs AgEnD, with trends from 1 hour to 30 days. In **Settings → Notifications → Host monitoring**, **Monitor this computer** is on by default. Earlier versions may have saved it as off. Turn it on to see **Fleet → Host health**. It works on WSL, macOS and Ubuntu. Alerts appear in Needs you and can be acknowledged or snoozed for an hour.
- **Files.** The Files page always lists `soul.md`, even when git ignores it, and has a **Show git-ignored files** option. Files that look like secrets stay hidden. **Files & changes** shows, read-only, the files an agent is reading or changing.
- **Install as an app.** Under **Needs you → This device → Install as an app**, Chrome or Edge installs the dashboard to open in its own window from the Start menu, Dock or home screen; the Hub has the same button beside the bell. An installed Hub has its own icon and the name AgEnD Hub, so it stands apart from the dashboard. On iPhone, use Share → Add to Home Screen. Nothing is stored for offline use.
- **Look and sidebar.** The theme menu's **Other…** adds four built-in palettes, Clear Sky, Meadow, Night Violet and Mint, each in light and dark. The sidebar remembers Detailed or Compact separately for a computer and for a phone. Right-click an agent in the sidebar for the same menu as the chat's ⋯, with **Add to favorites**.

More: [The web dashboard](https://github.com/songsid/AgEnD/blob/v2.5.0/docs/web-dashboard.md).

### Agents and CLIs

- **Accounts in one place.** **Settings → AI accounts & keys** lists every AI account with its sign-in state, usage and default, and lets you switch an agent's account. Before you remove an account, it lists the agents still using it. Named Codex, Kiro and Antigravity accounts can sign in from the web. Keeping an account signed in every day is optional. An agent's model list refreshes once a sign-in finishes. The ⓘ beside an account's usage lists the agents that use it, and whether each is running, paused or stopped.
- **Claude with a token or API key.** Under **AI accounts & keys**, paste a token from `claude setup-token` or an Anthropic API key, or press **Get a token for me** to let AgEnD run the sign-in. Credentials are stored encrypted, and only a verified admin on this computer can set them. Saving makes no model request. Agents running as the same computer user can still reach the credential, and organization-managed Claude settings are not supported. Key sign-ins show **Verified**, **Needs a new credential** or **Unknown**, based on real requests. When Claude ends an account's sign-in, for example when its time limit runs out, you can sign in to it again; its agents restart on the new sign-in, and paused ones wake up. Once Claude's sign-in page gives you a code, **Get a token for me** shows an **Authorization code** field for it.
- **Switch model or effort mid-chat.** For Codex 0.164 or later, Muse, Antigravity, Grok and Kiro, a new model or effort applies to the conversation in progress, and AgEnD confirms the switch took. Where that can't be done or confirmed, the agent restarts as before. The model menu also works from the keyboard. The chat header shows the thinking effort, and Settings has a reasoning-effort menu beside the model. A default model applies only to agents of the same AI tool, and you choose when it applies.
- **Claude account switches.** Switching an agent's Claude account (profile) keeps its conversation and its own MCP servers. Any that still don't arrive are reported to the agent and listed in Needs you.
- **Agents that create agents.** An agent can set the tool set of an agent it creates, up to its own level and never full. Changing an existing agent's tool set is still a General-only task.
- **Templates and web commands.** Agent templates can be exported and loaded, and never carry accounts, keys or paths. `/sysinfo` and `/status` work in the web chat with the same permissions as Discord and Telegram.
- **`/status`.** A **Profile** column shows which account each agent and ClassicBot room uses: `default` is the shared sign-in, `invalid` is a setting it can't start with, and `-` is an AI tool without account profiles. The cost column is gone. On the web, every column has a menu to sort it and to pick which values to show, like a spreadsheet filter, and your choice is kept after a reload; on a phone, open the menus from the column buttons above the cards. Agents can read the profile and filter by it too.
- **Connect your own app.** Under **Settings → Chat & connections → Connect your app**, copy a setup prompt for Claude Code, Codex or another MCP app. The app can list your agents, send ordinary messages, read answers and read the task board. It has no admin or approval tools, the prompt holds no token, and its messages are marked as coming from a local app.
- **Installing CLIs.** AI CLIs install with one click from Settings and update to versions AgEnD has checked. An npm copy of Claude Code can be switched to the native install with **Switch to the native install**, which runs only when you press it. AgEnD also handles Antigravity's first-run setup, and an unknown screen goes to Needs you.
- **Usage.** Accounts of one provider can be folded into a single line with a −/+ button. Accounts that no agent uses stay listed.
- **Audited versions.** The latest audited versions are Claude Code 2.1.333, Codex 0.172.0, Antigravity 1.5.21, Kiro CLI 3.8.0, Grok 1.0.97, Muse 1.4.25-R9361.1 and OpenCode 1.19.6.

### Install and platforms

- **Windows Runtime.** With AgEnD in WSL, agents can use the Codex and Claude Code signed in on this Windows PC. You can pair other Windows PCs over HTTPS, compare a fingerprint on both sides, and revoke a pairing. A Windows agent can run in a persistent terminal and resumes its conversation after a restart. Settings has a one-line PowerShell install. The Windows runtime updates from the paired AgEnD and goes back to the previous version if an update fails. Each Windows PC can hold several named Claude accounts.
- **Own tmux.** AgEnD ships its own tmux 3.8 and no longer relies on the system's. `agend attach <name>` opens an agent's terminal, and `agend tmux <command>` runs any other tmux command on it.
- **Commands.** `agend build-info` shows which build is installed, and `agend shortcuts` adds the dashboard and restart launchers on a Linux desktop too.
- **npm 12.** The installer, `agend update`, Hub updates and install.sh allow AgEnD's install scripts, so installs and updates work on npm 12.
- **No chat app needed.** A web-only fleet can run without Discord or Telegram, and one of its agents can act as General.

More: [Paired Windows runtimes](https://github.com/songsid/AgEnD/blob/v2.5.0/docs/remote-runtime.md), [Windows CLI task preview](https://github.com/songsid/AgEnD/blob/v2.5.0/docs/windows-cli-preview.md), [AgEnD's own tmux](https://github.com/songsid/AgEnD/blob/v2.5.0/docs/bundled-tmux.md).

## Fixes

- A message sent to a busy Claude Code or Codex agent shows as delivered only once the agent takes it. It no longer shows a false "send it again", and it is not pasted twice after a restart.
- When an answer wasn't sent, the agent gets its final draft back to send, so it doesn't have to rewrite it.
- Telegram messages that arrived while AgEnD was offline are listed in Needs you only when a live delivery would have reached an agent.
- The Telegram /login account buttons show full names, two per row.
- Claude sign-in no longer shows a false "expired" warning.
- `agend rollback` finds the npm that installed AgEnD, and the installer no longer stops at system package prompts.
- `agend update` and the one-line installer no longer run a project's own `node` from the folder you started in.
- `agend update` waits up to 3 minutes while another npm on the computer is installing, so Claude isn't left half-installed. The web Claude install or update doesn't run while Claude is updating itself.
- When a program an agent needs, such as `claude`, is missing, notices and Needs you name it and say how to restore it. The agent starts again by itself once the program is back.
- A `/login` one-time token pasted into a chat is hidden before anything records it, cancelled, and a new one is sent privately.
- A Codex safety-review pause is reported to you as a card (review findings, acknowledge and continue, or back). AgEnD never answers it for you, and the agent no longer gets stuck unnoticed.
- A Codex agent whose sign-in went stale after an account switch is held, and Needs you asks you to restart it.
- A Claude agent no longer switches models by itself when Claude Code asks about usage credits; the choice goes to Needs you.
- New Claude Code sign-in and resume screens are recognised. An unknown menu waits for a person instead of being answered.
- The usage report counts each Codex sub-agent record once. Copied history used to be counted again.
- Kiro's Amazon Q Developer Pro usage shows a monthly limit, not "unlimited". Kiro usage reads the selected account's subscription, credit limits and reset date, and shows paid overage and expiring credits separately.
- Antigravity: the word "quota" in a conversation is no longer read as an exhausted quota. Its survey and first-run screens are handled, and a version that can't be read shows "could not be read", not "installed".
- A fixed public link with auto-open stays open after a restart, and sign-ins over it survive a Fleet restart or update.
- The same Discord or Telegram account counts as one person, whichever bot receives its messages. An admin's message through a second bot is no longer treated as a non-admin's.
- Emoji in the web chat show in colour on Windows, not as grey outlines.
- After a restart, Discord mentions in the web chat keep people's names instead of showing @user.
- The task board's "quiet for an hour" notice is no longer delayed while Claude compacts its own context when idle.
- **CLI diagnostics** on an AgEnD that can't reach Windows (a container, a plain Linux server, or WSL with interop off) say why and what to do, instead of `spawn …powershell.exe ENOENT`.
- A Discord slash command that showed "thinking…" no longer stays silent when its answer is lost. AgEnD tries once more, and otherwise posts a short note to check whether the command already took effect before running it again.
- Memory pressure from other WSL distros or Docker containers no longer holds back new agents. AgEnD judges by its own processes, and shows the system-wide figure only as a host-wide value.
- Turned-off buttons are readable again in dark mode.
- A Fleet connected to a Hub that has personal agents and room asker signing turned on keeps all its Hub features. It used to fall back to an older connection, which turned off **Close this question**, Fleet updates from the Hub and asker names. The Hub also keeps them when it has to leave out other features, and a fleet that connects with fewer features logs one warning.
- **Update when idle** no longer waits for agents that were already paused before the Fleet restarted.
- When Antigravity asks "Press enter to retry your last message, or esc to dismiss", AgEnD doesn't answer for you. Messages wait, and Needs you asks a person to decide.
- In Hub rooms, a message sent while your connection dropped appears when you reconnect or come back to the page, **Retry send** no longer posts a message twice, and typing a name after **@** with a Chinese or Japanese input method no longer picks the wrong member.
- A Hub tab left open across a Hub restart or upgrade previews HTML without a reload.
- On iPhone, the home-screen app keeps the message box above the keyboard after the phone is turned sideways and back, and a long draft scrolls inside the message box instead of moving the page.
- **Stop** now stops a Grok agent that is waiting for its subagents: AgEnD answers Grok's "stop them?" question for its own Stop. If you press Ctrl+C yourself in the terminal, the question stays for you.
- When part of **Settings → Access & security → Overview** can't be read, it says **Couldn't check**, with **Check again**, instead of showing a setting as off or zero.
- If the previous tmux server lost its socket while its process may still be running, the fleet waits before starting or rolling back, so two sessions never resume the same conversation.
- On Windows and remote terminals, a queued message stays pending while its transcript entry is still being written, so its sender doesn't get an early "not taken" notice.
- In **Files & changes**, a Chinese filename or a name with a quotation mark expands its diff.

## Roll back to 2.3.5

Use `agend rollback`, not a plain update to an older version. 2.3.5 refuses to start agents while 2.4's tmux is still running.

1. Stop the fleet and back up `~/.agend` before you upgrade, as described in Before you upgrade.
2. Pause restricted agents and restricted rooms first.
3. Run `agend rollback 2.3.5 --yes`. It keeps all your data and config.
4. On 2.3.5, 2.4-only features go dormant: the Hub link, the archive view, WebP office packs and the contact gate.
5. Run `agend update` to bring 2.4 back. Everything is restored, and the Hub link reconnects by itself.
6. A Hub host cannot run 2.3.5. Keep it on 2.4, or restore its backup.

## Known issues

- **iPhone typing.** In the web app opened from the home screen, the candidate bar can flicker while you type Chinese with an input method such as Zhuyin. A Safari tab avoids it.
- **Hub concurrency.** The Hub is sized for a small trial group. Many people using one Hub at the same time can make it slow, so keep trials small for now.

For what 2.3 added, see [What's new in 2.3](../whats-new-2-3/).

## Full changelog

- [Release notes](https://github.com/songsid/AgEnD/releases)
- [CHANGELOG.md](https://github.com/songsid/AgEnD/blob/v2.5.0/docs/CHANGELOG.md)
- [CHANGELOG.zh-TW.md](https://github.com/songsid/AgEnD/blob/v2.5.0/docs/CHANGELOG.zh-TW.md)
