# Commands Reference

All slash commands available in Telegram and Discord, organized by platform and mode. Commands marked with 🔒 require admin permission.

For each command's menu visibility, scope, refusal/passthrough and owning-bot F / shared Classic C gate, see the [command surface matrix](command-surface.md) ([繁體中文](command-surface.zh-TW.md)). "All" still requires ingress admission. Telegram General-only commands refuse in worker topics; menu visibility does not grant permission.

## Telegram — Fleet Topic Mode (Forum Group)

Registered via `setMyCommands` with `scope: chat` and `scope: chat_administrators` of the fleet's forum group (`group_id`), whenever that Telegram connection starts or is rebuilt. The 🔒 in the menu is generated from the command table (`src/command-table.ts`), not typed.

| Command | Description | Permission |
|---------|-------------|------------|
| `/sysinfo` | System diagnostics, including each backend CLI's version (also `/sys-info`, `/sys_info` when typed) | All |
| `/ctx` | Show agent context usage | All |
| `/usage` | Show AI subscription usage | All |
| 🔒 `/compact [instructions]` | Compact agent context; the optional text steers the summary (Claude Code only — other backends compact without it and say so) | Admin |
| `/cancel` | Interrupt agent generation (handled, not in menu). The ⏹ button under a working instance does the same, for anyone that instance's bot lets speak in the topic | All |
| 🔒 `/save` | Save agent session (handled, not in menu) | Admin |
| 🔒 `/raw <text>` | Paste text into the CLI exactly as typed, without the `[user:]` envelope (handled, not in menu) | Fleet admin of the topic's bot |
| `/steer <message>` | Interject into the agent's *current* turn instead of queueing for idle. Not admin-gated — anyone who can talk to the agent can steer it. `claude-code`, `codex`, `grok` and `muse` accept a busy-pane interjection, and so does `kiro-cli` running its TUI on a verified version (see [backend support](#steer-btw-and-clear-backend-support)). Other backends reply "not supported". | All |
| `/btw <message>` | Ask a side question without interrupting the agent's current task — delivered as a labelled `[BTW — side question]` inbound message via the same paste path as `/steer`, but framed as a question rather than new direction. Not admin-gated. `claude-code` only; every other backend replies "not supported". | All |
| `/tips` | Draw a random usage tip, posted directly in the topic/channel where you ran it (no longer routed through General). 310 tips exist (110 beginner + 100 intermediate + 100 advanced), but only the **beginner** tier is currently drawn from — intermediate/advanced are staged but not yet enabled fleet-wide. | All |
| 🔒 `/status` | Fleet table: Instance, Backend, Model, Ctx, Effort, State (State merges paused/stopped/crashed with the execution state) | Admin |
| 🔒 `/pause` | Pause an idle instance | Admin |
| 🔒 `/wake` | Wake a paused instance | Admin |
| 🔒 `/restart [full]` | Restart all instances in-process; `full` reloads the entire Fleet process and adapters, independent of version | Admin |
| 🔒 `/profile [seconds]` | Record the running fleet’s CPU profile without restarting (default 60 s, maximum 1,800 s). General only; completion posts the local path and size, not the file. An active recording refuses another request and reports seconds left. | Fleet admin on the General topic’s owner adapter |
| 🔒 `/update` | Update AgEnD to latest | Admin |
| 🔒 `/doctor` | Run health diagnostics | Admin |
| 🔒 `/login [backend\|cancel]` | Remote CLI sign-in — and install — without SSH. Away from the machine, a `kiro-cli` or `claude-code` sign-in can open a one-tap temporary public link (AgEnD fetches a pinned, checksum-verified cloudflared if needed) — see [configuration](reference/configuration.md#finishing-a-login-away-from-the-machine-public-link). One entry point: a CLI that is not installed yet is installed first (the backend's official install script in a temporary tmux window, verified on PATH), then signed in. Typing `/install-cli` or `/install_cli` prints a one-line pointer to `/login` and does not run login. No arg shows a backend picker of every installed or installable backend, each labelled with what a click does; device-code backends (codex, grok) post a URL and code in the chat; the others (claude, kiro) open a browser terminal where you finish the sign-in (and can paste the code back). Sign-in covers `codex`, `grok`, `kiro` and `claude`; `opencode`, `opencode2` and `muse` are install-only (no sign-in flow; `opencode2` installs into `~/.opencode/agend-v2` without changing `PATH` or OpenCode 1.x); an absent `antigravity` can be installed, but sign-in is refused — bare `agy` is the full agent CLI with no isolated login sub-command (user decision v2.1.5, `remoteLogin: "unsupported"` in `src/login-flows.ts`). Opens a temporary tmux window (instance panes untouched), warns if auth is already valid, 10-minute timeout, `/login cancel` anytime. Credentials are per-backend shared — one login applies to instances using that same backend and credential profile, and running instances in that scope restart to pick it up. `claude-code`, `codex` and `kiro-cli` also accept a profile name (Discord: the `profile` option); an Antigravity account is connected from the dashboard (Settings → AI accounts & keys). Also on Discord (`/login backend:… cancel:…`); not on TG Classic. | Admin |
| 🔒 `/collab` | Toggle bot/webhook message reception | Admin |
| 🔒 `/web` (`/dashboard` alias) | General admin menu: local sign-in or opt-in temporary public link; code/link by DM (Discord ephemeral fallback). `/web revoke` / Discord `action: revoke` closes the link and signs browsers out. `/dashboard` stays listed as deprecated (#1569 / #2359): same gate, same replies and `/web revoke`, after a one-line “use /web” notice | Admin |
| 🔒 `/model` | Change backend model (inline keyboard). A typed name applies directly (`/model sonnet`); with no arg the menu opens. On `claude-code`, a two-tier menu: 6 quick-select aliases, plus a "📋 更多模型…" (more models) button that fetches the live model catalog from the API (24h cache, falls back to the alias list on failure). | Admin |
| 🔒 `/backend [backend] [model] [effort]` | Move the instance to another CLI backend: backend (every backend; one the AgEnD computer cannot run (not installed, not signed in, too old) is shown disabled with the reason) → model (`/model`'s list, or the default) → effort (`/effort`'s levels; skipped for a backend without one) → Confirm/Cancel. Nothing is written or restarted before the confirmation; then backend, model and effort are saved in one write and the instance restarts **once**, in a **fresh session** (a conversation does not carry across backends), interrupting a turn in progress. If the new CLI doesn't start and you change back, the agent goes on with its earlier conversation where AgEnD can tell which one it was. A typed form goes straight to the confirmation; a backend the AgEnD computer cannot run is refused with the reason, and a model or effort the new backend does not offer is refused with the choices. The backend it already runs changes nothing (use `/model` or `/effort`). The switch is `update_instance_config`'s: the new backend's `backend_options` (its credential profile, kiro's engine) apply, and a credential profile with no login for it is refused with the command to log it in. A stopped or paused instance is saved and not started. A ClassicBot room has it too (below). | Admin |
| 🔒 `/effort` | Adjust AI reasoning effort (low/medium/high/xhigh/max). A typed level applies directly; with no arg the menu opens | Admin |
| 🔒 `/clear` | Full conversation reset (destructive) — asks for Confirm/Cancel before running. Sends each backend's own reset command (`/clear` for most, `/new` for grok). | Admin |
| 🔒 `/tips on\|off` | Toggle the daily auto-sent tip to the General topic | Admin |
| 🔒 `/tips advanced on` | Fleet-wide manual unlock of the advanced tips tier (independent of the per-user dismiss-count unlock). Currently has no visible effect while the beginner-only rollout stage is active — see the `/tips` row above. | Admin |
| 🔒 `/visibility [full\|summary\|hidden]` | How bot-to-bot (cross-instance) messages appear in instance topics: `full` posts the whole message (the default, as before), `summary` one line per message, `hidden` nothing. With a mode it sets the fleet default and saves it to `fleet.yaml` (`defaults.cross_instance_visibility`); with none it shows the current setting and which instances have their own. Delivery and the Mirror Topic are never affected. General topic only. See [features](reference/features.md#bot-to-bot-message-visibility). | Admin |

## Telegram — ClassicBot (Private Chats + Groups)

**Where the menu shows (#2870).** Only in the chats ClassicBot answers: `setMyCommands` with `scope: chat` for each of this bot's ClassicBot rooms, and for each Telegram id in `classicBot.yaml`'s `allowed_users`, `admin_users` and `allowed_groups` (a private chat's id is its user's). Ids that cannot be Telegram chats, such as Discord snowflakes in the shared lists, are left out, and so is the fleet's forum group, which keeps its own menu.
- **Everyone else sees no menu.** `default`, `all_private_chats` and `all_group_chats` are written empty on every start, because Telegram keeps a list once set.
- **When it's written:** whenever the connection starts, including a connection that runs ClassicBot only and has no `group_id` (#1191). A chat General allows (Allow, or Allow + admin for the new admin's own chat too) gets its menu at once.
- **Removing someone:** a chat taken off the lists keeps its menu until it is removed by hand, because Telegram cannot list the chats that have one. The command checks still refuse it.
- **Stays as before:** the Start button is Telegram's own, and the bot's description (BotFather) is unchanged. Locks are generated from the command table, as above.

| Command | Description | Permission |
|---------|-------------|------------|
| `/start` | Start an agent in this chat | Private: ClassicBot admin or explicit user grant; otherwise General approval. Group: ClassicBot admin; unlisted groups can request approval |
| 🔒 `/stop` | Stop the agent | Admin |
| 🔒 `/compact [instructions]` | Compact agent context; the optional text steers the summary (Claude Code only — other backends compact without it and say so) | Admin |
| 🔒 `/model` | Switch model | Admin |
| 🔒 `/backend [backend] [model] [effort]` | Move this room's agent to another CLI backend: the same menus and confirmation as in a fleet topic | Admin |
| 🔒 `/pause` | Pause the agent | Admin |
| 🔒 `/wake` | Wake the agent | Admin |
| 🔒 `/clear` | Full conversation reset (destructive, Confirm/Cancel required) | Admin |
| `/ctx` | Show context usage | All |
| `/steer <message>` | Interject into the current turn (not admin-gated; `claude-code`/`codex`/`grok`/`muse`, or verified Kiro TUI) | All |
| `/btw <message>` | Side question that doesn't interrupt the current task (not admin-gated; `claude-code` only) | All |

Existing Classic `/compact`, `/save`, `/model`, `/backend`, `/pause`, `/wake` and `/clear` accept the owning bot's F **or** C. `/stop` requires C. In groups, handled slash commands must use `/command@OurBot`; bare slash commands are ignored.

### Telegram ClassicBot — unregistered commands

These are handled but not shown in the bot menu:

| Command | Permission | Notes |
|---------|------------|-------|
| `/raw <text>` | Classic C gate; unavailable | The generic Classic `/chat /raw ...` helper drops it even for C. A mention-shaped variant can become ordinary wrapped input; it is not a raw bypass. See deferred [#1458](https://github.com/songsid/AgEnD/issues/1458) |
| `@bot <message>` | All users | Normal conversation trigger via @mention |
| `/cancel` | All users | Interrupt generation; handled when typed, not in the menu |
| `/save <filename>` | Admin | Save session; handled when typed, not in the menu |

---

## Discord — Slash Commands

Registered globally via `client.application.commands.set()`.

| Command | Description | Permission |
|---------|-------------|------------|
| `/start` | Start an agent in this channel; otherwise request General approval | ClassicBot admin or explicitly allowed guild |
| 🔒 `/stop` | Stop the agent in this channel | ClassicBot admin |
| `/chat <message>` | Send a message to the agent | All |
| 🔒 `/subtopic <title> [brief]` | Start a sub-topic for this agent, in an agent's text channel or a ClassicBot room on the bot's own server (not in General, and not inside another sub-topic) | Fleet admin |
| `/q <message>` | Send one of this agent's quick replies, picked from the list; in General and fleet channels, not in ClassicBot rooms | All |
| `/sysinfo` | System diagnostics, including each backend CLI's version | All |
| `/ctx` | Show agent context usage | All |
| `/usage` | Show AI subscription usage | All |
| `/cancel` | Interrupt agent generation | All |
| `/steer <message>` | Interject into the current turn (not admin-gated; `claude-code`/`codex`/`grok`/`muse`, and `kiro-cli` on its verified TUI; others reply "not supported") | All |
| `/btw <message>` | Side question that doesn't interrupt the current task (not admin-gated; `claude-code` only, others reply "not supported") | All |
| `/tips [mode]` | Draw a random usage tip, posted in the current channel (`mode` empty); `mode: on\|off` toggles the daily auto-send; `mode: advanced on` manually unlocks the advanced tier fleet-wide (no visible effect yet — beginner-only rollout stage) | All / 🔒 for `on`\|`off`\|`advanced on` |
| 🔒 `/web` (`/dashboard`) | General admin menu with private local/public sign-in; public link is opt-in. `/dashboard` is a listed deprecated Discord slash (#1569 / #2359): same gate, same replies and `action: revoke`, after a one-line “use /web” notice. Typed `/dashboard` still goes to the slash menu | Admin |
| 🔒 `/status` | Fleet table: Instance, Backend, Model, Ctx, Effort, State (State merges paused/stopped/crashed with the execution state) | Admin |
| 🔒 `/pause [instance]` | Pause an idle instance | Admin |
| 🔒 `/wake [instance]` | Wake a paused instance | Admin |
| 🔒 `/restart [mode:full]` | Restart all instances in-process; `mode:full` reloads the entire Fleet process and adapters | Admin |
| 🔒 `/profile [seconds]` | Record the running fleet’s CPU profile without restarting (default 60 s, maximum 1,800 s). General only; completion posts the local path and size, not the file. An active recording refuses another request and reports seconds left. | Fleet admin on the General topic’s owner adapter |
| 🔒 `/update` | Update AgEnD to latest version | Admin |
| 🔒 `/doctor` | Run health diagnostics | Admin |
| 🔒 `/visibility [mode]` | Show, or set (`mode: full\|summary\|hidden`), how bot-to-bot messages appear in instance channels; saved to `fleet.yaml` | Admin |
| 🔒 `/login [backend] [cancel]` | Remote CLI sign-in, installing the CLI first when it is missing (sign-in: `claude-code`/`codex`/`kiro-cli`/`grok`; install only: `opencode`, `opencode2`, `muse`; an absent `antigravity` can be installed, but its sign-in is refused — no isolated login sub-command) | Admin |
| 🔒 `/compact [instructions]` | Compact agent context; the optional text steers the summary (Claude Code only — other backends compact without it and say so) | Admin |
| 🔒 `/collab` | Toggle collaboration mode | Admin |
| 🔒 `/model` | Change backend model (select menu) | Admin |
| 🔒 `/backend [backend] [model] [effort]` | Move the instance to another CLI backend (select menus, then Confirm/Cancel buttons; one restart, fresh session) — as on Telegram above | Admin |
| 🔒 `/effort` | Adjust AI reasoning effort (select menu) | Admin |
| 🔒 `/save <filename>` | Save the agent's conversation | Admin |
| 🔒 `/load <filename>` | Send `/chat load <filename>` to every Classic backend. Kiro supports it; on other backends AgEnD does not verify the response or successful import, and the CLI may reject it or treat it as input | ClassicBot admin |
| 🔒 `/clear` | Full conversation reset (destructive, Confirm/Cancel required); sends `/new` on grok | Admin |

## Text Commands by Platform

Typed (non-slash-menu) text behaves differently per platform:

- **Discord fleet topics:** a typed `/xxx` never runs a command — use the `/` slash menu instead. The adapter that owns the topic posts one system note saying so and consumes the message; every other bot stays silent. A `/xxx@otherbot` suffix is ignored silently.
- **Discord ClassicBot rooms:** a typed `/xxx` is ignored silently by every bot — no warning (so multi-bot groups don't all reply), no command, and it is not forwarded as `/chat` either. Slash commands (`/chat`, `/ctx`, …) are unaffected.
- **Telegram fleet topics:** a bare `/cmd` runs, but only through the adapter that owns the topic — other adapters say nothing. `/cmd@otherbot` is ignored; `/cmd@ourbot` runs.
- **Telegram instance topics:** the menu is the forum group's, so it also lists the General-only commands (`/status`, `/sysinfo`, `/dashboard`, `/web`, `/restart`, `/update`, `/profile`, `/doctor`, `/login`, `/usage`, `/visibility`). Typed in an instance topic they answer "works in the General topic — please use it there"; they never reach the agent.
- **Telegram ClassicBot groups:** a bare `/cmd` is ignored; only `/cmd@ourbot` runs.
- **Forwarded messages (#6254):** on Telegram, a forwarded command never runs, and a forwarded @mention never wakes the agent. In Discord and Telegram, the agent gets a forwarded message as a quote: who wrote it, when that is known (Discord doesn't say), and that you forwarded it. The quoted words never count as an approval.
- **Telegram private chats:** a bare `/cmd` runs. **A stranger gets no answer (#2870):** in a private chat, a command from someone who is not on `allowed_users`, not a ClassicBot admin, not a fleet admin of that bot, and has no ClassicBot room there is not answered at all, and General is not told either. The exceptions:
  - **`/start`** still sends "⏳ Access requested" and the Allow / Allow + admin / Ignore buttons to General.
  - **A guest's `/web`** still gets its sign-in code.

On every platform, only the topic/entry owner ever answers, so a `/cmd` typed in a multi-bot group never gets two replies.

---

## Permission Model

### Fleet Admin (`fleet.yaml` → `channel.access.allowed_users`)

**Who counts as a fleet admin, everywhere:**
- **The owning bot's list:** an explicit entry in the `allowed_users` of the bot that owns what the command acts on (the instance's, or the General's).
- **Not the bot the command arrived on:** in a fleet channel owned by another bot of the same fleet, a slash command is refused ("This channel belongs to another bot…"), just as typed commands there are left to the owning bot.
- **An empty list means nobody:** admin commands are off for that bot.
- **A bot id that matches no configured channel means nobody:** it never falls back to the first channel's list.
- **Paired or open-mode users are not fleet admins.**

**One table for both platforms:** Telegram typed commands and Discord slash commands are decided by the same command table (`src/command-table.ts`), so a command needs the same level on both. On Telegram the table judges only the forms a command actually runs in (for example `/status` or `/status@yourbot`, `/restart` in any case, `/pause <instance>`); any other text that starts with a slash, such as `/status report` or `/STATUS`, is a message to the agent, as before.

Fleet-level commands — requires fleet admin:
- `/status`, `/restart`, `/update`, `/doctor`, `/visibility`, `/pause`, `/wake`, `/model`, `/backend`, `/effort`, `/clear`, `/login`
- In fleet topics and channels also `/collab`, `/compact`, `/save` (both platforms), and Telegram `/raw`
- `/pause` and `/wake` from a General reach only that bot's own instances: an admin of one bot is not an admin of another bot's instances
- A fleet-admin slash command runs only in the fleet's own Discord server, also when it is typed in a ClassicBot room of another server

### ClassicBot Admin (`classicBot.yaml` → `defaults.admin_users`)

ClassicBot management commands, ClassicBot admin only:
- TG: `/start` (groups), `/stop`; Classic `/raw` has a C gate but no successful native raw route
- DC: `/stop`, `/load`

In a ClassicBot chat or channel, `/pause`, `/wake`, `/compact`, `/save`, `/model`, `/backend` and `/clear` accept a ClassicBot admin **or** a fleet admin of that chat's bot, on both platforms.

`defaults.admin_users` is **one list for every bot**: there is one `classicBot.yaml`, and a ClassicBot admin is an admin in the ClassicBot rooms of every bot (Telegram and Discord), whichever bot the channel belongs to. It is not per bot. Keep that in mind when several bots share a fleet: give ClassicBot admin only to someone you would trust on all of them.

### Context-dependent

Permission varies by platform/mode:
- `/compact` — Fleet topic/channel: fleet admin. ClassicBot chat/channel: fleet admin or ClassicBot admin (both platforms).
- `/pause`, `/wake` — Fleet topics: fleet admin. ClassicBot chat/channel: fleet admin or ClassicBot admin (both platforms).
- `/ctx` — all users (both platforms)
- `/collab` — DC: fleet admin in a fleet channel; fleet admin or ClassicBot admin in a ClassicBot room. TG: fleet admin in a fleet topic; in a ClassicBot chat it is not a command (the text goes to the agent).
- `/tips` — drawing a tip is all-users, posted wherever it was invoked; `/tips on`/`off`/`advanced on` require fleet admin. Not registered on TG Classic at all.

### Buttons

A button click is checked again when it is clicked, not only when the button was posted:
- confirmation and picker buttons (login, `/clear`, `/web`, restart prompts, the advanced-tips unlock): a fleet admin of the bot that posted them (`/clear` in a ClassicBot room: a ClassicBot admin too);
- the `/model`, `/backend` and `/effort` menus: the admin who opened the menu, still an admin when they click, through the same bot;
- the ⏹ cancel button: anyone that instance's bot lets speak in the topic, through that bot, on that instance's own button.

### All Users

No permission check:
- `/sysinfo`, `/ctx`
- `/steer`, `/btw` — deliberately not admin-gated on any platform/mode; both only change *when* (and, for `/btw`, how a reply is framed) a message a user could already send lands, so neither carries extra privilege
- TG @mention conversation
- DC `/start` (ClassicBot admin or explicit guild grant), `/chat`

### /steer, /btw, and /clear backend support

All three commands route through a backend-name lookup rather than being universally available. `kiro-cli` is the exception for `/steer`: whether it can be steered depends on how the instance was launched, so the instance's own launch answers.

| Backend | `/steer` (busy-pane interject) | `/btw` (side question) | `/clear` (full reset) |
|---------|------|------|-------|
| `claude-code` | ✅ | ✅ | `/clear` |
| `codex` | ✅ | ❌ "not supported" | `/clear` |
| `grok` | ✅ | ❌ "not supported" | `/new` |
| `kiro-cli` | ✅ on a version run live: 2.27.1 or 2.28.0 (`kiro_ui: tui`; `v3` is not an accepted user configuration); ❌ on the legacy UI (it swallows the paste) and on other versions | ❌ "not supported" | `/clear` |
| `opencode` | ❌ unverified | ❌ "not supported" | `/clear` |
| `opencode2` | ❌ unverified | ❌ "not supported" | `/clear` |
| `antigravity` | ❌ unverified | ❌ "not supported" | `/clear` |
| `muse` | ✅ (verified live on muse 1.3.0) | ❌ "not supported" | `/clear` |

kiro's TUI has its own interrupt mode, which the user switches with Ctrl+S: typed input either steers the running turn or waits for the turn to end. It cannot be set at launch without editing `~/.kiro`, so AgEnD reads it from kiro's input row before each steer, and never switches it.
- AgEnD pastes only while the input row says `Type to steer`, presses Enter only once the box shows this delivery's own message, and counts the steer as delivered once the box is empty again. kiro takes it in at the next tool boundary of the same turn; until then it shows as `◇ 1 message queued`.
- If the row says `Type to queue`, the steer is delivered as an ordinary message (below), and kiro sends it as the next turn.
- **Ordinary messages, not only steers (#2676).** On the same launches, a message to a busy kiro is typed into the box right away instead of waiting for the turn to end, as claude-code and codex take one into their queues. That covers both modes: in `Type to steer` mode kiro folds it into the running turn, and in `Type to queue` mode it sends it as the next turn. The checks are the steer's: the box must be empty before the paste and show this message before the one Enter. A long message shows as `42 lines ▸`, and the count must be its own. The message counts as delivered once the box is empty again. One single line over 500 characters still waits for the idle prompt, because kiro shows it only by a character count. The legacy UI also keeps waiting, because it drops an Enter typed during a turn.

A `/steer` or `/btw` on an unsupported backend gets an honest error instead of silently falling back to a normal queued message (which would look the same to the user but behave differently). `/btw` rides the same paste path as `/steer` but is Claude Code-only — it exists because Claude Code's *native* `/btw` opens a side-fork that never reaches the channel, so AgEnD substitutes a labelled inbound message instead.

---

## CLI Commands

| Command | Description |
|---------|-------------|
| `agend start` | Start the fleet daemon |
| `agend stop` | Stop the fleet daemon |
| `agend ls` | List instances with status (Idle/Busy/Crashed/Stopped/Paused) |
| `agend update [--alpha\|--beta\|--stable]` | Update AgEnD on the installed channel (an alpha stays on alpha, a beta on beta); `--stable` switches to the stable release |
| `agend doctor` | Host/setup diagnostics (backends, tmux, service, D-Bus, fleet, IPC, network) |
| `agend doctor mcp` | Fleet-wide MCP health check (IPC, config paths, duplicates, binary PATH) |
| `agend health` | Live health of a running fleet (HTTP, tmux, IPC); not a substitute for doctor |
| `agend web` | Print a one-time sign-in code and open the sign-in page (`--code`: print only, don't open a browser) |
| `agend web-token rotate` | Sign every browser out and rotate the CLI token |
| `agend export` | Export the fleet's config: `fleet.yaml`, `classicBot.yaml`, `.env` and `scheduler.db` (those that exist). The file contains secrets such as bot tokens and API keys and is not encrypted: keep it private |
| `agend logs` | View fleet logs (`daemon.log`, or `fleet.log` if the daemon log is not there yet) |
| `agend settings reject <id>` | Reject a pending Settings change on the AgEnD computer |

---

## Command Flow

```
User sends /command
  → Telegram/Discord adapter emits event
  → Fleet Manager routes to handler:
     - Forum group → topic-commands.ts (handleGeneralCommand)
     - Discord slash → fleet-manager.ts (slash_command handler)
     - TG classic → fleet-manager.ts (isTelegramClassic block)
  → Handler executes + responds
```

### CPU profiling operator boundary

Discord `/profile` uses the registered native slash command; typing the same text does not start a recording. Telegram accepts typed `/profile [seconds]` in General. An explicit fleet admin (`allowed_users`) on General’s owning adapter is required; an empty list disables it. ClassicBot and agent topics cannot start it. No MCP or web control is provided.

The local operator can also run `agend profile [seconds]` against the running fleet and receive the saved path on stdout. Agent environments (`AGEND_INSTANCE_NAME`) are refused. See [diagnostics](diagnostics.md#on-demand-cpu-profiles) for the Unix socket boundary, artifact limits and costs.
