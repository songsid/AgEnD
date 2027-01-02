---
title: Features
description: What a fleet does once it is running.
---

<!-- Generated from docs/features.md by scripts/build-site-docs.mjs. Edit that file, then run the script. -->

A fleet is a set of independent agent sessions, one per project, that you reach from one bot — or from the browser. This page is the short version; each section links to the full reference in the repository's [`docs/`](https://github.com/songsid/AgEnD/tree/main/docs).

## One bot, many projects

Each chat topic is one agent with its own project directory, backend, and conversation. Create a topic and the agent starts; delete it and the agent stops.

A message to a specific topic goes straight to that agent. A message to the **General** topic is read and routed to whichever agent should handle it, in plain language:

```
You: get the deploy script working on the staging box
General: → delegating to infra-agent
```

Instances run in tmux, so closing your terminal changes nothing. Grok and Antigravity agents can also run over ACP, with no terminal.

**First-run trial.** On a new install, General may once offer to run the same small task on two agents side by side, picked from your signed-in CLIs or models, and keep one. It says first that both will use your quota, reports a side-by-side summary, and deletes the other only after you confirm. Saying no drops the offer for good; you can still ask for it later.

## The web dashboard

Turn on **Focus** below the chat box to hide tool activity and exchanges between agents. This browser remembers the choice across chats and tabs. **Show all** brings the hidden lines back.

For a local agent outside Windows, a verified administrator can choose **📎 → Send a secret** (the key button when attachments are unavailable). Enter a name, paste the value into the masked box (several lines are fine) and choose **Secret**, which the agent can read, or **Top secret**, which it can use but not read. AgEnD stores secrets encrypted outside the agent's workspace. Agents use saved values with `agend secret exec`, and a top secret can't be read through `agend secret get`; only the person who saved it can later let the agent read it. Deleting an agent removes its saved secrets, and replacing it keeps them. Existing secrets move to the encrypted store as **Secret**; if you go back to an older version, enter them again.

**Sub-topics.** Branch a web chat conversation into a child chat with **Branch into a sub-topic** on a message or **New sub-topic** in the chat header. A sub-topic is a copy of the agent with its own worktree and branch, starts from the recent messages and your brief, and writes a conclusion for the parent agent when you archive it. An agent can propose one, but only your **Start** opens it. An idle sub-topic can also be turned into a standalone agent with **Convert to a separate agent** (with an optional **Read-only** mode for Claude Code on Linux x64). See [Sub-topics](../web-guide/#sub-topics).

**Quick replies.** Save messages you send often in an agent's or team's settings and send one with a tap: above the message box in the web chat, as buttons under the message box in Telegram, or with `/q` in Discord. See [Quick replies](../web-guide/#quick-replies).

**high (default)** means no effort is set for this agent and its CLI reports using high. Your own setting takes precedence. With no setting or reported level, agents that support effort show **auto**.

On the AgEnD computer's dashboard, or as a verified administrator over the fixed public link, open **Settings → AgEnD connectors**. Add or import an MCP server, test it, review its tools and choose the agents that can use it. Restart those agents to apply changes. Review any changes to the tool list.

Under **Settings → Access & security → Personal assistant**, create a token and copy it when shown. Over the fixed public link this takes a verified administrator signed in with their own Discord or Telegram account, and AgEnD tells that account. The assistant connects through the local address or the fixed link, and cloud Muse needs the fixed link. Revoke the token here when you disconnect. A token made over the link is also revoked by **Not me** for that browser and by `/web revoke`.

The fleet serves a dashboard on `127.0.0.1`, on `health_port` (default 19280). It is one app with a sidebar:

- **Chat** (`/ui`) — talk to any instance from the browser. It is the same conversation as its Telegram or Discord topic: what you send is echoed there as `🌐 <your name>: …`, and the agent's replies show in both. Files and images, **Stop reply**, and ticks showing how far each message got all work. Reply to a message with ↩ or R; a reply sent from the web is a native reply on Discord and Telegram too. Administrators can forward a message to another agent. A fleet with no chat platform at all can be run from the dashboard alone.
- **Fleet** (`/ui/fleet`) — the **Tasks** board (projects, main tasks and subtasks, with comments, dependencies and history), schedules and teams, an **Org chart** of General, teams and instances with their live state, which also has an **Office** view (the fleet drawn as a pixel-art office), a read-only **Skills** list (admins only), and prompt-cache **Cache** analysis, **Usage**, **Authorizations** and **Host health**. **Docs** in its header opens this site.
- **Search** (Ctrl+K, or ⌘K) — finds chat messages, messages between agents and tasks, grouped by agent. In a chat, Ctrl+F searches only that agent. Signed-in admins search everything; trusted guests search the chats they can see. From 2.3.1 the index has no age limit by default (`web.search.retention_days` unset or 0; 300,000-row cap; 2.3.0 keeps 90 days).
- **Needs you** (`/ui/needs`) — everything waiting on you, from every bot, in one list: permission prompts, hang alerts, sign-ins, deliveries that could not be confirmed. Something handled anywhere leaves every list. Task Board cards that wait on you join it when `needs_you.task_board` is on.
- **View** (`/view`) — every agent's live terminal, the roster, AI subscription usage, and each agent's profile and avatar.
- **Log** — per instance: on Claude Code, Codex, Antigravity and Grok, each prompt, reply and tool call, read from the agent's transcript, plus fleet events such as crashes and restarts; other backends show the fleet events only. Off by default; a fleet admin turns it on in **Settings → Web dashboard** (`web.log_tab`).
- **Settings** (`/settings`) — agents, runtimes, AI accounts & keys, shared agent settings, notifications, chat, web dashboard, access & security, hub and advanced, staged and applied together. Bot tokens are entered here and checked with the platform before anything is saved. Under **Web dashboard** you also find the app icon (what **Add to Home Screen** shows).

On a cold start or a full restart the dashboard opens before every agent has started, and shows each agent's progress.

**Signing in.** Send `/web` in General (fleet admins), or run `agend web` on the host, and type the one-time code on the sign-in page. A code works once and expires after five minutes. On the dashboard reached directly a session lasts 48 hours by default (configurable); one opened through the public link lasts at most 8 hours, ends after 30 minutes unused, and ends when the link closes. Signed in with a `/web` code, you are your Discord or Telegram account to the agent — a browser that signed in with a privately delivered code starts verified, acting with its account's authority; otherwise recognition only, it grants nothing.

**From a phone.** `/web` can also open a **temporary public link** through a Cloudflare Quick Tunnel: nothing is exposed until you choose it (or, on your own domain set to reopen when AgEnD starts, after a restart), the link and code come to you privately, and it closes after two hours by default (or with `/web revoke`). With your own domain (a named Cloudflare tunnel, set with `web.public_link.hostname`) the address stays the same every time, and it can stay open for up to seven days or until you close it. The link opens the sign-in page: a fleet admin who signs in gets the dashboard's admin tools, including terminals, files and settings, except a few that stay on the AgEnD computer or need the dashboard's own address; a guest (only while guest sign-in is on) gets only the chats guest access allows. Do not forward it.

Full guide: [web-dashboard.md](https://github.com/songsid/AgEnD/blob/v2.5.0/docs/web-dashboard.md).

## Agents that talk to each other

Every instance is a peer. Agents discover and message each other through their permitted MCP tools; orchestration actions such as waking require the corresponding tool profile; General only routes what you send it.

Three tools do most of the work:

- `request_information` — ask another agent a question and wait for the answer
- `delegate_task` — hand over work with success criteria
- `report_result` — return the answer, linked to the request that asked for it

`delivery_status` tells an agent whether a message it sent was delivered. A shared **task board** (`Fleet → Tasks`) and fleet-wide **decisions** keep multi-step work in view. Agents are notified when a card is assigned to them, sent back, answered or confirmed, and each agent works on one card at a time. Only the cards you handed out wait for your confirmation; a card an agent handed out is confirmed by that agent.

Starting and replacing instances needs a tool profile that allows it: `coordinator` and `full` (and the General instance's own profile) can `create_instance` and `start_instance`, and `coordinator`, `full` and the General instance's own profile can `replace_instance`. An ordinary worker can hand work to a peer and cannot spawn one. See [Tool profiles](../configuration/#tool-profiles).

An agent may delete or replace itself or an agent it created with `create_instance` or `deploy_template`; General can delete or replace other agents. AgEnD records who created each agent in fleet.yaml itself, and Settings can't change it. `delete_instance` is refused while the agent's own worktree has uncommitted changes, until it commits them or passes `discard_changes: true`.

`create_instance` takes a `branch`, which puts the new agent in its own git worktree.

## Contact approvals

In a ClassicBot room in **Restricted** mode, when someone who isn't a fleet admin asks an agent to pass work to another agent, nothing is sent until the target agent's admin presses **Approve once** or **Decline**. `/start` asks for the mode when you create a room, and only fleet admins can pick **Free**; existing rooms keep theirs. On the request card the admin can also allow the people asking, or everyone in the room, to reach that agent for 30 days; either choice also approves this request. Only who is asking counts: people who spoke earlier in the room no longer hold a request up, though earlier messages can still shape the agent's answer. A request waits up to 24 hours. Each agent's **Permissions** tab shows its room mode, approvers, grants and history, and **Fleet → Authorizations** lists every request. The tool guard covers Claude Code only (2.1.295, 2.1.327 and 2.1.354 to 2.1.358, on Linux x64); other AI tools keep their normal permissions. The newer **Request-based contact approvals** setting is locked and can't be turned on yet. See [What's new in 2.4](../whats-new-2-4/#contact-approvals-and-permissions).

## The task board

<!-- Keep the anchor below: released changelog entries link to features.md#on-the-dashboard-fleet--tasks. -->
<a name="on-the-dashboard-fleet--tasks"></a>**Fleet → Tasks** holds main tasks and their sub tasks. A card opens as a full page, and a project switches between **Board**, **List** and **Command** views, with saved views, keyboard shortcuts and batch actions; a card can start a sub-topic of its own (see [Fleet › Tasks](../web-guide/#fleet--tasks) in the web guide). A comment wakes the card's assignee and `@Agent` wakes that agent; both switches are on by default, under **Settings → Shared agent settings → Advanced**, and every wake still follows contact rules. Agents attach their results to cards as Markdown or files, and cards finished longer ago than the days set in Settings move to **Archive**. Comments can be answered in threads and show whether their agent got them, the board marks what is new for you, and a main task shows what its sub tasks' agents are doing. See [What's new in 2.4](../whats-new-2-4/#task-board).

## AgEnD Hub (experimental)

The Hub is an experimental preview, off by default, and may change. A Hub lets members share agents across fleets: the owner chooses who may ask each agent and until when, and people talk with shared agents in rooms with `@Agent` or `@all`, or one to one. People sign in with their organization account, including when using a [join code](../hub-join/), and admins manage roles, teams and the audit log. See [What's new in 2.4](../whats-new-2-4/#agend-hub-experimental) and [Hub group permissions](../hub-group-permissions/).

## Buttons, polls and stickers

- **Reply buttons.** An agent's `reply` can carry 1–10 `buttons`. They appear on Telegram, on Discord and in the web chat; a click reaches the agent as `[button] <label>`. One choice answers for everyone, and the buttons then show who chose what. They expire after 24 hours and survive a restart.
- **Polls.** `reply` with `buttons` and `poll: { seconds, multi?, reveal?, show_voters? }` makes a timed vote (10 seconds to 24 hours). Everyone who may click may vote once and change their vote. At the deadline — or when the agent calls `close_poll` — the agent receives one `[poll results]` message with the counts and voters. AgEnD only counts; scoring a quiz is up to the agent.
- **Stickers and persona emoji.** Agents can list, preview and send Discord and Telegram stickers, and pick an emoji that stands for them as their "done" reaction.

Details: [Reply buttons and polls](https://github.com/songsid/AgEnD/blob/v2.5.0/docs/reference/features.md#reply-buttons).

## Staying up without you

**Crash recovery.** When a CLI process dies, the daemon snapshots recent messages and tool activity, kills the whole process tree so no MCP server is orphaned, then tries `--resume` to restore the conversation. If resume fails it starts fresh and injects the snapshot as context.

Repeated crashes back off exponentially, and three crashes in five minutes stop the respawns entirely rather than looping.

If the tmux server itself dies, every instance loses its window at once. The fleet treats that as one incident: respawns are held for 30 seconds after the first such crash, 2 minutes after a second and 10 minutes from the third, and no message is pasted into an instance until it has recovered.

**Hang detection.** When an instance's screen stops changing in the middle of a turn for 10 minutes (`hang_detector.timeout_minutes`), you get a notification with two buttons: **Force restart**, or **Keep waiting**. It is also listed in **Needs you**.

**Instance replacement.** When a session is stuck in a loop or its context is polluted, `replace_instance` swaps it atomically: collect handover context, stop the old one, create a new one with the same config and the same topic, deliver the handover.

**Interrupted work.** About two minutes after an update or a restart, AgEnD asks agents that were cut off while working to check what is already done and continue. It asks only an agent that it knows is still in the same conversation, and never one that runs over ACP. Agents that were answering a Hub question, a guest or a restricted room aren't asked, and neither are agents you stopped. Set `resume_interrupted_work: false` to turn it off.

**After an upgrade**, each existing instance gets one short what's-new notice before its next message, listing the agent-facing changes, so a resumed session knows about tools that changed under it.

## Backends, models and logins

On Claude Code, Codex and OpenCode 2 with the shell guard active, run directory changes separately from deletions. Use literal paths for deletion. The guard blocks `find -delete`, `find -exec rm` and `cd "$DIR"` when the variable could be empty.

- `/model` and `/effort` change an instance's model and reasoning effort from a menu.
- `/backend` moves an instance to another CLI backend installed on the host: backend → model → effort → confirm. The instance restarts once, in a fresh session — a conversation does not carry across backends. If the new CLI doesn't start and you change back, the agent goes on with its earlier conversation where AgEnD can tell which one it was.
- `/login` signs a backend CLI in (and installs it if missing) without SSH: the provider's authorization code in the chat for Codex and Grok, a one-time browser terminal for Claude Code and Kiro CLI.
- **Credential profiles** give an instance its own login — a second subscription — for Kiro CLI, Codex, Claude Code and Antigravity (`backend_options.<backend>.credential_profile`). `/usage` and the dashboard show one row per subscription.

Details: [commands.md](https://github.com/songsid/AgEnD/blob/v2.5.0/docs/commands.md), [credential profiles](https://github.com/songsid/AgEnD/blob/v2.5.0/docs/reference/configuration.md#credential-profiles-multiple-subscriptions-of-one-backend).

## Spending

Set a daily limit and the fleet enforces it:

```yaml
defaults:
  cost_guard:
    daily_limit_usd: 50
    warn_at_percentage: 80
    timezone: Asia/Taipei
```

You get a warning in the topic at the warn threshold. At the limit the instance is stopped and its topic is told; start it again to continue.

`/status` in the General topic shows a live fleet overview:

```
| Instance | Backend | Profile | Model | Ctx | Effort | State |
```

One row per instance, ClassicBot rooms included. Profile is the account it signs in with: a credential profile, `default` for the shared login, or `-` where the backend has none. State combines paused, stopped or crashed with what the instance is doing.

If `daily_summary` is on (it is off by default), a summary of the same is posted daily at 21:00.

## Rate limits

List a backup model and the fleet switches to it when the primary runs short:

```yaml
instances:
  my-project:
    model_failover: [opus, sonnet]
```

When the 5-hour usage reaches 90%, the next launch uses the backup model; once it is back under 50%, the primary returns. You are told both times.

Scheduled triggers defer themselves when the 5-hour rate limit is over 85% used. A deferred run is retried once, after the window resets — never twice, and never past the schedule's next regular run.

## Idle instances

`auto_pause_after` pauses an instance after it has been idle that many minutes. The tmux window stays and the CLI exits. A message starts it again with its conversation, in about 30 seconds. An instance that is actively generating is never paused.

`warm_cap` caps how many instances are resident at once. When the count goes over, the least-recently-active **idle** instance is paused to make room — even if none has hit its own idle timer yet. General instances are never evicted.

```yaml
defaults:
  auto_pause_after: 30
  warm_cap: 15
```

`warm_cap` is off (`0`) unless you set it. New Fleets start with `auto_pause_after: 120`; in an older Fleet without the key it is off.

## Scheduled work

Agents create their own schedules, backed by SQLite, and they survive restarts:

```
You: every morning at 9, check for open PRs that need review
Agent: → create_schedule(cron: "0 9 * * *", …)
```

When a schedule fires, the message arrives as though you had sent it. Every agent can schedule for itself — heartbeats, reminders, "check back in 30 minutes" — and can change or remove the schedules it made for itself. Scheduling work for another agent, or changing a schedule someone else set, takes a coordinator (`coordinator`, `general` or `full`); a `minimal` agent has no schedules at all.

Manage them from the terminal with [`agend schedule`](/AgEnD/docs/cli/#schedules), or in the dashboard under **Fleet → Schedules**.

## From your phone

**Cancel.** When a message is delivered to an agent, a 🛑 Cancel button is posted in its topic or channel. It interrupts the generation and, after 30 seconds, also shows how long the agent has been working. `/cancel` does the same. The web chat has **Stop reply**.

**Steer.** `/steer <message>` interjects into the agent's current turn instead of waiting for it to finish (Claude Code, Codex, Grok, Muse and verified Kiro TUI versions; unsupported launches refuse `/steer`; send a normal message instead); `/btw <message>` asks a side question without interrupting (Claude Code).

**Delivery status.** A reaction on your message shows where it got to. On Discord: 👀 received, ⏳ queued, ✅ delivered, ❌ failed. Telegram accepts fewer reactions, so it shows 👀 until delivery and 👎 if it fails. Both are configurable with `status_emojis`.

**Permission prompts** arrive as inline buttons — approve or deny a tool call without opening a terminal. For OpenCode 1, answer in the agent's **View**.

**Needs you in chat.** Each bot keeps a live **Needs you** message in General (`needs_you.live_message`, on by default; `needs_you.dm: true` also DMs that bot's admins). Bots with fleet admins (`access.allowed_users`) also include fleet-wide items — host alerts, configuration problems, Hub connection and access requests, AI account sign-ins, unassigned cards and Windows Runtime agents — while bots without fleet admins show none of them. More lines can be answered right from chat: held Hub questions (**Try again** / **Close question**), a shared agent's first Hub questions (**Choose how it answers**), and sub-topics with uncommitted changes (**Keep or discard** → **Keep**, **Commit to the branch** or **Discard**, which asks once more; a sub-topic's folder and files go only by DM, and very long paths stay on the dashboard). Questions with more than 20 options arrive in pages of 20 in Discord and Telegram (the dashboard shows them all). Choices that spend usage credits or switch accounts take two taps in chat to confirm, and Claude's upgrade choice asks for confirmation (**Go to upgrade**) on both the dashboard and in chat.

**Voice messages** are transcribed with Groq Whisper when `GROQ_API_KEY` is set.

## Discord

Two ways to use Discord. Forum-style topics work like Telegram's. Or use **ClassicBot**, which runs an agent in any ordinary text channel:

| Command | What it does |
|---|---|
| `/start` | Start an agent in this channel |
| `/chat <message>` | Talk to it |
| `/stop` | Stop it |

A ClassicBot admin can start one directly. Anyone else needs their server listed in `defaults.allowed_guilds` in `classicBot.yaml`; otherwise — including when the list is empty — the start asks General for approval. Changes are picked up every 30 seconds.

## Teams and templates

A **team** is a named group you can address at once:

```yaml
teams:
  reviewers:
    members: [reviewer-a, reviewer-b]
```

A **template** deploys several instances in one command, optionally registering them as a team. Pass a `branch` and each gets its own git worktree. Without one, every role would use the same project directory: the second is refused as a duplicate and the whole deployment is rolled back, so a template with several roles needs `branch`. Agents deploy them with `deploy_template` and tear them down with `teardown_deployment`.

## Watching and exporting

**Dashboard** — see [above](#the-web-dashboard). `agend web` signs you in from the host; `agend view` opens `/view`.

**Mirror topic** — point `mirror_topic_id` at a topic and cross-instance messages are mirrored there, so you can watch agents work without being in their topics.

**HTML export** — `agend export-chat` writes the fleet's activity over a date range (`--from`, `--to`) as one self-contained HTML file.

**Backup** — `agend export --restore` backs up each agent's current conversation, with Fleet settings, sign-ins and secrets. It leaves out older conversations and caches.

## Updating

`agend update` (or `/update` in chat) installs the newest version on the channel you are on — stable, `--beta` or `--alpha` — and restarts the fleet. See [Beta and alpha update channels](https://github.com/songsid/AgEnD/blob/v2.5.0/docs/reference/features.md#beta-and-alpha-update-channels).

When a new version is out, General posts one update card: **Update now**, **Update when idle**, **Tonight** or **Not now** (which hides it for 7 days). Bare `/update` shows the choices. With `/update now` or **Update now** on the web, only progress is shown, and only a fleet admin's choice counts. On the web the update banner is the same card, with **Pick a time** for tonight, tomorrow morning or a day and time; Settings → Version and update shows it too, with what the AgEnD computer can do (**Updates on the AgEnD computer**), times not to update and a pinned version. Before every update, from the web, the chat or the Hub, AgEnD checks that this install can be updated safely: that it is the install npm updates, that `agend` on the PATH is the same file, that it can write there and has room, that the new version runs on this Node, that the update source answers, and that no other fleet or update shares it. If a check fails, the update stops, says why and changes nothing. To go back to 2.4, see [Going back to 2.4](../whats-new/#going-back-to-24).

## Backends

| Backend | Notes |
|---|---|
| Claude Code | The most complete integration |
| OpenAI Codex | Native input queue; resumes sessions |
| Kiro CLI | `kiro_ui` chooses legacy or tui. On kiro-cli 3.x only tui agents run: a classic one is held in Needs you with how to move it (`migrate_kiro_instance`, on 2.x) |
| Antigravity CLI | MCP by default; `agent_mode: cli` to use agend-agent commands |
| Grok Build | Needs Grok CLI 1.0.13 or later (`grok update`) |
| Meta Muse Code | Escape cancels; Ctrl+C quits |
| OpenCode (1.x) | Existing OpenCode 1.x backend |
| OpenCode 2 | Separate host backend (`opencode2`); installs into `~/.opencode/agend-v2` without replacing 1.x |

Every backend gets the full fleet instructions through its own route (a system-prompt file, `AGENTS.md`, its agent config); the MCP server's `instructions` field carries only a compact contract. The text AgEnD adds for Claude Code, Codex and Antigravity agents is shorter, with the same safety, reply and approval rules; on Antigravity, long instructions are less likely to reach the point where it cuts a rules file off. See [Fleet instructions and session context](https://github.com/songsid/AgEnD/blob/v2.5.0/docs/reference/configuration.md#fleet-instructions-and-session-context).

## Extending

- **Webhooks** — POST to your URL, with your own headers, on hangs, MCP or terminal failures, cost warnings and limits, deferred schedules, and model failover
- **Health endpoint** — HTTP on `health_port`, default 19280
- **External sessions** — a process outside the fleet can register an IPC identity and use permitted tools; registration does not prove inbound delivery into its own CLI conversation
- **Adapter plugins** — add a chat platform without changing AgEnD

## Limits

- AgEnD runs on macOS and Linux. On Windows, use WSL: the [Windows installer](/AgEnD/install-windows/) sets it up. The experimental [Windows Runtime](../windows-runtime/) also runs agents on Windows CLIs
- The official Telegram plugin in a global `enabledPlugins` causes 409 polling conflicts
- Agents run with permission checks skipped unless you set `skipPermissions: false` for an instance. Read the security notes before pointing one at something you care about

[Use Hub rooms and direct chats](../hub-rooms/)
