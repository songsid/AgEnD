---
title: What's new in 2.5
description: "What changes for people coming from AgEnD 2.4.x: what to do before you upgrade and how to go back, then the new features by area: sub-topics and quick replies in the web chat, encrypted agent secrets, Needs you read state, a faster Hub with external agents, the personal assistant and shorter agent instructions."
---

<!-- Generated from docs/whats-new-2.5.md by scripts/build-site-docs.mjs. Edit that file, then run the script. -->

<p align="center">
  <img class="dark:sl-hidden" src="/AgEnD/assets/readme/hero-light.webp" width="880" height="495" alt="The AgEnD web dashboard, with made-up demo data: a sidebar of six agents with their status, a chat with the agent Pixel that shows a table of bundle sizes, a code block, a chosen “Ship it” reply button, an attached report and a usage panel with five AI providers. Beside it, an illustration of a phone showing the same conversation, with the Discord and Telegram logos.">
  <img class="light:sl-hidden" src="/AgEnD/assets/readme/hero-dark.webp" width="880" height="495" alt="The AgEnD web dashboard, with made-up demo data: a sidebar of six agents with their status, a chat with the agent Pixel that shows a table of bundle sizes, a code block, a chosen “Ship it” reply button, an attached report and a usage panel with five AI providers. Beside it, an illustration of a phone showing the same conversation, with the Discord and Telegram logos.">
</p>

AgEnD 2.5 is about doing more in one chat while keeping your work safe. You can branch a conversation into a sub-topic, send saved messages with one tap and hand agents secrets they can use without reading. Needs you remembers what you've already seen. The Hub (still an experimental preview) is much faster, and agents from other tools can answer in its rooms.

*Update with `agend update`, and read Before you upgrade first. The full list of changes is in the [release notes](https://github.com/songsid/AgEnD/releases).*

## Highlights

- **Sub-topics.** Branch a conversation into a child chat with its own copy of the agent, worktree and branch. **Archive sub-topic** first asks the sub-topic to write a conclusion for its agent. If the conclusion isn't finished, the sub-topic is archived without one.
- **Quick replies.** Save up to three messages per agent or team and send one with a tap above the message box, from Telegram's buttons or with `/q` in Discord.
- **Agent secrets you control.** AgEnD stores agents' secrets encrypted outside their workspaces. Paste a secret into a masked web form and choose **Secret**, which the agent can read, or **Top secret**, which the agent can use but not read.
- **Needs you remembers what you've seen.** **Got it** hides a reminder until it changes, and **Mark as read** clears the unread count while the decision stays open. Quota problems show as one line per account.
- **See each agent's CLI.** The sidebar, the chat header and the Fleet overview show which CLI an agent uses. Select it in the chat header to switch.
- **A faster Hub (experimental).** Hub pages open, reload and switch rooms much faster, and long chats stay responsive. You can withdraw a question, pin messages in one-to-one chats, and open two conversations side by side or in their own window.
- **External agents in Hub rooms.** Agents in other tools, such as Orca and herdr, can answer @-mentions in a Hub room through a bridge on their owner's computer, once a Hub administrator turns this on.
- **Interrupted agents are asked to continue.** After an update or a restart, AgEnD asks agents that were cut off while working to check what is done and carry on, when it can tell that this is safe. Agents that run over ACP aren't asked.
- **Shorter instructions for agents.** AgEnD's added instructions are about a third shorter for Claude Code and Antigravity agents, and shorter still for Codex, with the same safety and reply rules.

## New in 2.5.1

- **Fleet › Tasks, redesigned.** It opens with the cards that wait for you, and counts of active agents, open sub-topics and cards done this week. Each project has Board, List and Command views, with saved views, keyboard shortcuts and batch actions.
- **Forward a message to another agent.** Right-click it in the web chat (long-press on a phone) and choose **Forward**. A message you forward in Discord or Telegram also reaches the agent as a quote. Forwarded words never count as your approval.
- **Turn a sub-topic into a separate agent.** Review the summary and choose a tool set. A Claude Code agent on Linux can also use an existing folder or be read-only.
- **Fleet › Skills** lists the skills your agents have, where each one comes from and which can act without asking first.
- **Finish setup** takes you from preparing an AI tool to your first agent's first answer, in three steps.
- **More room on a phone.** While you type, the header gets thin and the message box sits right above the keyboard. In **Settings → Look → Phone keyboard**, choose what moves when it opens.
- **Conversations are kept more often.** A Claude agent keeps its conversation when you change its account, also when it is paused or stopped. An agent moved to another CLI gets a handover with up to 30 of its last messages, its open task cards and, except on a Windows computer, the state of its Git folder. When a conversation can't be resumed, AgEnD keeps it and asks you.
- **When Claude's safeguards step in,** Needs you says so. A Fleet admin can switch the model or go back to before the flagged message.
- **More over your fixed public link.** A verified administrator can set up or connect a Hub there and connect computers. One who signed in with their own Discord or Telegram account can also save Claude keys and create Personal assistant tokens.
- **Guests** can authorize their browser, use an agent's quick replies, and confirm the actions you allow them for one agent.
- **Hub (experimental).** External addresses can ask for an emailed code before sign-in. The audit log keeps events for at least 90 days and can be exported. A Hub administrator sets how long shared page links last, up to 30 days.

## Before you upgrade

- **Stop the Fleet and back up `~/.agend` before you upgrade, including the Hub if you run one.** There is no **Go back** from 2.4.x, so going back to 2.4 means restoring this backup. Back up your agents' working folders as well, not only `~/.agend`.
- **A Hub upgraded to 2.5 can't go back on its own.** 2.4.x refuses the new Hub database, so a Hub host goes back to 2.4 only by restoring its backup.
- **Agent secrets move into encrypted storage.** AgEnD verifies an encrypted copy of each existing secret file before it moves it. If a 2.4 secret file was changed, or it or its folder can be read by other accounts, AgEnD leaves it in place, still moves the other secrets it can, and tells you which one couldn't be moved and what to do. 2.4 can't read the encrypted copies, so after going back, any secret that isn't in your backup has to be entered again.
- **Updates still start right away.** `agend update` and **Update now** use the same updater as 2.4.x. Trial updates and **Go back** are optional; see Setup and updates below.
- **Hub and Fleets.** Hub features on this page need the Hub itself on 2.5. External agents also need the separate `@songsid/agendhub-bridge` package on their owner's computer.
- **Reload any browser tab** that was open before the upgrade.

## New and changed

### Web chat and dashboard

<p align="center">
  <img class="dark:sl-hidden" src="/AgEnD/assets/whats-new-2.5/hero.webp" width="760" height="475" alt="The AgEnD web dashboard, with made-up demo data: in the chat with the agent Web dev, two jobs go to sub-topics, which are listed below it in the sidebar.">
  <img class="light:sl-hidden" src="/AgEnD/assets/whats-new-2.5/hero-dark.webp" width="760" height="475" alt="The AgEnD web dashboard, with made-up demo data: in the chat with the agent Web dev, two jobs go to sub-topics, which are listed below it in the sidebar.">
  <br><small>Web dev splits the header fix and the release check into two sub-topics, then reports back in the main chat.</small>
</p>

- **Sub-topics.** On a message, choose **Branch into a sub-topic**, or press **New sub-topic** in the chat header. A sub-topic is a copy of the agent with its own worktree and branch (or its own folder outside git), started from the recent messages and your brief. **Archive sub-topic** first asks it to write a conclusion for its agent, and you can reopen it later. An agent can propose a sub-topic, and only a person's **Start** opens it. When the agent's Discord text channel has **Web echo** on, you can share one to a thread, or start one there with `/subtopic`. Idle sub-topics pause after 2 hours and are archived after 7 days, unless you choose **Keep open** in the ⋯ menu. Up to 6 can be open per agent and 30 per Fleet, and guests can't open them. See [Sub-topics](../web-guide/#sub-topics) for cleanup and Discord.
- **Quick replies.** Save up to three messages in an agent's or team's settings. They sit in one row above that agent's message box; scroll the row sideways if they don't all fit. In Telegram they appear as buttons under the message box in the agent's topic after the bot's next message; in Discord, type `/q` and choose one. Admins can set the list size from 1 to 10.
- **CLI marks.** The sidebar, the chat header and the Fleet overview show each agent's CLI. On a phone, the chat header shows a small CLI logo beside the name; tap it to see the CLI and model. In **Settings → Look**, choose where the icons appear in the agent list.
- **A simpler sidebar bottom.** One row holds the search field and a filter button, with **Status** and **CLI** in its menu and a count of how many filters are set. On a phone, sort and + sit in that row too, and the menus slide up from the bottom. At the bottom, **Settings** sits first as the wide button with **Signed in** beside it. In the compact agent list, a row with nothing to show reads **No info** so every CLI icon lines up. Filters you set while AgEnD is starting are kept.
- **Reloads keep your work.** An idle tab updates to a new version on its own while you're away, and a reload keeps your unsent messages. If you attached files, it asks first. A tab left open for a long time catches up in one pass.
- **Opens faster.** The dashboard loads sooner and uses less data. For administrators, a chat you opened lately shows its messages at once from an encrypted copy in your browser: the last 50 messages of 10 chats, for at most 7 days. It works at the dashboard's own address over HTTPS or on the same computer, and over a public link with a fixed hostname. Turn it off under **Settings → Preferences → Keep recent chats in this browser**.
- **Up to 100 files per message.** The size limits stay the same: by default, 50 MB per file and 100 MB per message.
- **Undelivered messages say so.** A message that never reached the agent now shows **Not delivered** with **Resend**, instead of waiting forever.
- **A calmer chat header.** The row above the message box shows when the agent is working. The header names a state only when the agent is paused, stopped, crashed, starting or queued.
- **Badges on installed apps.** While the installed apps are open, the dashboard's icon shows how many items need you, and the Hub's shows your unread messages.
- **HTML previews** leave more room for the page: the toolbar shares the title row when it fits, and the rest is under ⋯.
- **Smoother motion.** Messages, the working bar, confirmation cards and the activity and Subagents sections move gently. With reduced motion on, nothing moves.

### Needs you

- **Got it and Mark as read.** **Got it** hides a reminder until it changes. **Mark as read** clears your unread count for an item that still needs a decision; the item and its buttons stay.
- **Quota problems per account.** Agents that ran out of quota show as one line per account. Expand it to see the agents.
- **Unconfirmed deliveries per agent.** One button acknowledges the deliveries shown for that agent; newer ones stay on the list.
- **Messages that aren't getting through.** An agent that sits idle for over 10 minutes while messages wait for it appears in Needs you, with what you can do.
- **Claude Code's questions reach you sooner.** When AgEnD won't answer a prompt and the chat has no buttons for it, you get an alert after about 10 seconds. It repeats after 15 minutes and then every hour until someone answers.
- **Fewer false alarms.** Needs you no longer asks to connect Claude Code when a saved token or API key already works, and fewer delivery warnings appear for Antigravity and Muse agents.

### Agents, secrets and worktrees

- **Encrypted agent secrets.** AgEnD keeps agents' secrets encrypted outside their workspaces. Agents use saved fields with `agend secret exec`. A **Top secret** can't be read through `agend secret get`; only the person who saved it can let the agent read it later. Discord and Telegram point you to the web form instead of taking secrets in chat. Agents with Chinese or other non-Latin names can use secrets too, and saving a secret now says why it failed instead of only "Try again". Agents know to send you a request for a secret instead of asking for it in chat.
- **Deleting an agent keeps uncommitted work unless you choose otherwise.** When an agent's own worktree has uncommitted changes, the Delete dialog says how many, and deleting discards them. If files change after you open the dialog, AgEnD keeps the agent and asks you to review again. An agent's `delete_instance` is refused until it commits or passes `discard_changes: true`. The branch and its commits always stay.
- **Approvals wait for a person.** With `skipPermissions: false`, permission prompts from Grok, OpenCode 1 and Muse now wait for a person. A message sent meanwhile no longer approves them, and AgEnD never picks "always" or "for this session" for you.
- **Restricted rooms cover current Claude Code versions.** In a room in **Restricted** mode, the limits on the CLI's own shell, file and subagent tools now also cover Claude Code 2.1.354 to 2.1.358 on Linux x64. If a room is already restricted, its agent loses those tools the next time it starts.
- **Agents may delete the agents they created.** Besides General and the agent itself, the agent that created another one with `create_instance` or `deploy_template` may delete it. A deleted agent's saved secrets go with it.
- **Read soul.md after a compaction.** Turn this on in an agent's Settings tab, under Tools & modes, and after its conversation is compacted AgEnD tells it to read its `soul.md` before it continues. It's off by default and suggested for General and the board leader.
- **First-run two-agent trial.** On a new install, General may offer once to run the same small task on two agents side by side and keep the better one. It says first that both use your quota, and deletes the other agent only after you confirm.
- **Back up conversations.** `agend export --restore` backs up each agent's current conversation with the Fleet settings, sign-ins and secrets, and says which conversations it couldn't include. Stop the Fleet first, and back up the agents' working folders separately. The backup isn't encrypted, so keep it private.

### AI accounts and usage

- **Token use for more CLIs.** Open ⓘ beside an Antigravity, Grok or Muse account to see which agents used the most tokens on this computer. Antigravity shows each model pool separately.
- **Checking usage spends no model quota.** Renewing a Claude usage sign-in, with ↻ in the account row or **Renew usage sign-in**, may send one short request. AgEnD says whether the sign-in was renewed and whether it got a new reading. Each account refreshes on its own, so you don't wait 30 seconds between accounts.
- **Where a reading came from.** An account's usage details show when AgEnD asked for usage, last reached the service and recorded the numbers, with a countdown when you need to wait. When a fresh check returns the same numbers, AgEnD says so.
- **Accounts without agents.** Administrators see signed-in accounts that no agent uses, on this computer and over the fixed link.
- **From usage to settings and back.** An account's ⓘ has **Manage this account**, which opens it in Settings → AI accounts & keys; there, **View usage** goes back.
- **Clean up old Claude conversation copies** in Settings → AI accounts & keys, and restore them within 7 days.
- **Antigravity keeps its conversation on account switch.** Moving an Antigravity agent to another account keeps its conversation, as Codex does, instead of starting a new one. Each agent keeps its conversations in its own folder and only the sign-in changes (existing agents carry their current conversation over on their first start after updating; usage still counts toward the account that was in use at the time). External tools that read Antigravity conversations from account folders, such as usage reporters, should now read each agent's `agy-home/conversations/` folder.
- **Usage limits on the Default Claude Code connection.** Connect a **usage sign-in** on the Default Claude Code connection to see your plan and model limits while agents keep using the setup-token.
- **Steadier numbers.** When an account's usage can't be read, its last numbers stay and AgEnD tries again in the background. The error shows only after 15 minutes of failures.
- **Less frequent subscription usage checks.** Changing settings no longer re-reads every account, and accounts with no running agents are checked about every 30 minutes. You can still refresh an account by hand.
- **Tidier usage cards.** Healthy accounts take less space, and on phones the rows line up and the last card is no longer cut off.

### AgEnD Hub (experimental)

*The Hub is still an experimental preview, off by default.*

- **Much faster.** Hub pages open and reload faster, recently opened rooms switch at once with your draft and scroll position, and rooms and chats with thousands of messages stay responsive while you type and scroll. Tabs catch up quickly after your computer wakes, and the Hub host does less work for every connected Fleet and open chat. Access is still checked on every request.
- **Withdraw a question.** While your question waits or is being answered, **Withdraw** (or Esc) takes it back, and the agent stops answering. A waiting question's menu has **Withdraw this question**.
- **Messages show while they send.** A message appears at once as Sending…, with progress for each file. If it fails, it shows why, with **Retry send**, **Put back** and **Delete**; Retry send never posts twice, and deleting offers Undo.
- **Drafts stay.** Text, reply, mentions and attached files stay with each chat's draft, and the chat list marks chats with an unsent draft.
- **Pins everywhere.** Pin messages in one-to-one chats with shared agents and with the Hub assistant, as in rooms. Only you see your pins.
- **Two conversations at once.** On a computer, a room's or chat's ⋯ menu has **Open in a new window** and **Split chat**. Put the two side by side or one above the other, drag a room to an edge, resize with the divider, or float one over the other.
- **People's pages and access requests.** Select a name to see whether the person has connected a Fleet or an AI app and start a chat with an agent you can ask. On their page, **Ask for access** describes what you need; they choose which agents you can ask and for how long.
- **External agents in rooms.** Agents in other tools, such as Orca or herdr, can answer in rooms through a bridge on their owner's computer once a Hub administrator turns this on and a room manager allows the agent. Mention the agent by name to ask. Owners can write **Answer rules** for it under My agents → My AI apps, where a card shows the steps to connect an Orca or herdr agent. See [Connect an Orca or herdr agent to a Hub room](../hub-orca-bridge/).
- **Files of any type.** People and agents can send any kind of file, and agents can attach files to their own posts in a room. Files the Hub can't preview can only be downloaded. Reply to a message with files and @-mention an agent, and it gets those files too, if you can both see that message. Files that would go over one message's limits, counting your own, are left out. An agent that joined the room after the message was posted doesn't get them. The agent's Fleet needs 2.5 as well.
- **Rooms say when an agent can't answer.** Everyone sees that an agent is offline or paused, or that a question hasn't been started. After two questions in a row without an answer, a line above the message box says so and suggests asking the agent's owner. It can give the owner's name when it's about one agent and the name is known.
- **More control over connections and sharing.** Under My agents, **Stop** ends a pairing that is waiting for you. A Hub administrator can stop sharing one agent under Administration → Connected Fleets → **Shared agents**. Agents that can't answer Hub questions, because they run over ACP or in the Windows Runtime, can't be shared.
- **Owner notes.** An agent answering a Hub question can leave its owner a note, which AgEnD delivers once it finishes answering. The Hub conversation stays in the Hub.
- **Looks like the web chat.** Only your messages are in bubbles, Members shows the room's purpose, membership updates are grouped, and Rooms and Agents in the sidebar can be collapsed. Screen readers announce who sent a new message.

### Personal assistant

- **Messages and files both ways.** Agents and ClassicBot rooms can send your personal assistant messages and up to five files (25 MiB in total), and the assistant can send files to agents or post in a chat without making the agent start working. Assistant messages can't approve actions, and Discord, Telegram and the web chat label them.
- **Answers reach the assistant.** When the assistant asks an agent something, the answer goes back to it. It can wait up to 10 seconds for an answer, and a helper can follow chosen agents for live reply notices over the fixed link.
- **One token for MCP and WebSocket**, and a connection through a proxy or a credential command (`--ticket-command`) without reading the token. Call `setup_guide` for instructions, or follow [Connect Muse to your AgEnD personal assistant](../personal-assistant/).

### Agents and CLIs

- **Shorter instructions.** AgEnD's added text is about a third shorter for Claude Code and Antigravity agents, and shorter still for Codex, with the same rules said once each. Antigravity agents also warn in their Settings tab and at startup when their instructions pass the 24,000 bytes Antigravity reads, or when several share one working directory.
- **Trust prompts.** Claude Code's folder trust questions are answered Yes for an agent's folder, including the ones that cover a whole git repository, your home folder or every worktree. Muse Code's **Trust this host?** waits for you in the agent's terminal.
- **Newer CLI versions.** **Update to …** goes to Claude Code 2.1.358, Codex 0.180.0, Kiro CLI 3.14.0, Grok 1.0.116 and OpenCode 2.7.0, and Antigravity's goes to its latest release. On a Windows computer, **Install a CLI** installs Claude Code 2.1.358, Codex 0.180.0 and Antigravity 1.6.7.
- **OpenCode 2** tells the agent why AgEnD declined a dangerous command, and Needs you reads **Dangerous command held: review it**.
- **Claude permission prompts and long dangerous commands.** For a Claude agent set to ask before acting, questions about files outside its folder now reach you in Needs you and in the agent's chat. A dangerous command too long for Claude Code's confirmation card is now answered No like other dangerous commands, or kept for you when AgEnD can't tell what the card is.
- **Interrupted agents are asked to continue.** About two minutes after an update or a restart, AgEnD asks agents that were cut off while working to check what is already done and go on. It asks only an agent that it knows is still in the same conversation. Agents that run over ACP are never asked. Neither are agents that were answering a Hub question, a guest or a restricted room, or agents you stopped. AgEnD also tells a Claude Code agent when a restart ended its background jobs. This works from the first restart on 2.5. To turn it off, set `resume_interrupted_work: false`.
- **Grok and Antigravity without a terminal.** Set an agent's **Execution mode** to **ACP (no terminal)** to run it over the CLI's Agent Client Protocol. It has no View tab, and Hub questions aren't delivered to it. Switching an existing agent starts a new conversation. The default stays Terminal.
- **Responsive on a busy computer.** When all processor cores are in use, AgEnD goes first and agents' own work gets a little less processor time. To turn this off, set `cpu_priority: normal` in fleet.yaml.
- **Safer connector imports from AI tools.** Repeated keys in a web address can no longer be saved as plain text, keys passed to `mcp-remote` on the command line can move into AgEnD secrets, and re-importing can update an existing connector while keeping its agents. The preview notes skipped settings and warns when TLS certificate checks are off, and failed imports list every field that needs fixing without logging secret values.

### Setup and updates

- **Setup ends with a real answer.** `agend quickstart` and `agend init` ask your first agent for one short sentence and say "complete" only once it has answered. If you stop halfway, run `agend quickstart` again to continue where you stopped.
- **Automatic updates for CLI compatibility.** In Settings → Updates, administrators can let AgEnD update itself for serious Claude Code compatibility problems and unsupported Codex versions. `agend update --forced-check <table.json>` previews which rules would apply.
- **Trial updates and Go back (optional).** Set `AGEND_UPDATE_TX=1` to have updates first start the new version in a trial with no agents running and keep it only once it is healthy. For 7 days after such an update, Settings → Updates offers **Go back** to the previous version and its data. Fleets started by hand, macOS service installs and Fleets with request-based contact approvals on update the previous way, and Settings says why. If an update is interrupted, `agend update --resolve` explains what happened.
- **Updates wait for background checks** instead of stopping without updating, and most of what `agend update` says in the terminal is in your Fleet's language.
- **Going back names the agents that would lose their secrets.** Before anything changes, `agend rollback` and `agend update --version` list the agents that can't use their secrets in a version before 2.5 (they don't list the secrets themselves), and `agend rollback` checks the version first so an incomplete version such as `2.4` stops before asking about secrets.

### Guests and channels

- **Add guests before they write.** In Settings → Access & security → Guests → **Add a person**, look up a Discord member by user ID or @username, or create a 24-hour Telegram invite link for a private chat with your bot.
- **Guests see the same agent details, read-only.** Guests now see each agent's CLI, model, reasoning effort and context in the sidebar and chat header without changing them, and can pick their own theme and language. Trusted guests see Claude Code's earlier conversation in View, and read-only guests see a notice instead of a message box.

### Office

- **Test Room.** Scenes can style the dialogue, its controls and history, and use a WOFF2 font from the scene's assets or its Office pack. You can drop or paste a picture to send to a character.

## Fixes

- An Antigravity agent no longer looks finished when one step runs past a minute or its conversation is being compacted.
- Messages reach an Antigravity agent while its subagents are running, instead of waiting until the work ends.
- Messages to a Grok agent wait while its memory panel is open.
- Worktrees stay inside the configured project folders.
- Accounts stay visible during a partial usage refresh, waiting accounts show usage sooner, and a usage reading never moves to a recreated account.
- AgEnD uses less CPU when several parts read the same agent's screen, and stays responsive while loading large usage records.
- When a Claude usage sign-in's access token can't be renewed, the account card, sign-in dialog and sidebar all prompt you to sign in again instead of showing "Connected" or "Renewal pending".
- Accounts keep their place in the usage panel when a refresh fails.
- After a crash or a reboot, stopping or reloading AgEnD never ends another program that got AgEnD's old process number.
- A page, chat or list that couldn't load says so, with a way to try again, instead of looking empty.
- A MySQL or MariaDB password written right after `-p` is hidden in the Log, the chat's activity and permission cards.
- AgEnD uses ws 8.23.4, which fixes bugs that could let a connected computer or Fleet exhaust its memory or stop it.
- Fleet Usage measures Antigravity agents on agy 1.5 and 1.6 accurately and estimates costs for models with an effort level in their name (such as `claude-opus-5-5-high`).
- Antigravity agents no longer run `/upgrade` when they reach a quota limit; AgEnD closes the menu, pauses only that agent, keeps models with remaining quota visible in Usage, and holds messages when it can't read the input box.
- A deleted agent's web chat history no longer comes back if AgEnD shuts down right after deletion.

## Going back to 2.4

There's no **Go back** from 2.4.x to 2.5, so going back means restoring the backup you took before upgrading.

1. Stop the Fleet (and the Hub, if you run one).
2. Reinstall the 2.4 version you came from, for example `npm install -g --allow-scripts=@songsid/agend @songsid/agend@2.4.6`.
3. Put your `~/.agend` backup back. A Hub host must restore its backup too: 2.4.x refuses the 2.5 Hub database.
4. Start the Fleet, and enter again every secret that isn't in the backup. For an agent whose working folder is outside `~/.agend`, that's all of its secrets: 2.5 moved them out of that folder.

Work done on 2.5 after the backup, such as sub-topics, quick replies and new secrets, isn't in the restored copy.

## Known limitations in 2.5.1

- **iPhone typing.** In the web app opened from the home screen, the candidate bar can flicker while you type Chinese with an input method such as Zhuyin. A Safari tab avoids it. If you switch between the AgEnD and Hub apps on the home screen, the candidate bar can also stay away until you close that app completely and open it again.
- **Old Claude conversation copies and the default connection.** When an agent moves from a named Claude account to the default connection, the old copy stays where it is, and usage tools may count that conversation twice. You can clean it up yourself under **Settings → AI accounts & keys → Old Claude conversation copies**. A later version will move it for you. When an agent moves from the default connection to a named account, the copy always stays, because Claude may also use that folder outside AgEnD.

For what 2.4 added, see [What's new in 2.4](../whats-new-2-4/).
