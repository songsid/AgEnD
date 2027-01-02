---
name: web-dashboard-settings
description: Every Settings tab and control on the AgEnD web dashboard, with its config key — AI accounts (connect, keep alive, install or update a CLI), Runtime and Windows computers, Access & security, the setup wizard. Use it to answer "where is X in Settings / what does this setting do".
roles: [general, worker, classic]
---

## Settings

**Settings → Web dashboard → Dashboard previews** (`web.dashboard_preview`) is off by default. Enabling it requires confirmation. While the local development helper runs, an admin can open `/preview` on the same dashboard link to try the sidebar with live agent status. List and theme changes stay in the preview on this browser. It cannot send messages or operate agents.

On the AgEnD computer's dashboard, or as a verified administrator over the fixed public link, open **Settings → AgEnD connectors**. Add or import an MCP server, test it, review its tools and choose the agents that can use it. Restart those agents to apply changes. Review any changes to the tool list.

Under **Settings → Access & security → Personal assistant**, create a token and copy it when shown. Over the fixed public link this takes a verified administrator signed in with their own Discord or Telegram account, and AgEnD tells that account. The assistant connects through the local address or the fixed link, and cloud Muse needs the fixed link. Revoke the token here when you disconnect. A token made over the link is also revoked by **Not me** for that browser and by `/web revoke`.

Use one token for both connections. The MCP connector calls Fleet tools. The WebSocket (WSS) helper also sends and receives messages and files through your fixed link. Revoking the token disconnects both.

For two-way messaging, run `node dist/connect/assistant-daemon.js https://YOUR_HOST PRIVATE_DIRECTORY` with the token on standard input. Only one assistant can subscribe at a time. Revoke the old token before switching. A `pending` event means a message is stored locally. Your assistant needs an integration to read it. The MCP connector alone does not wake the assistant.

For live reply notifications, give the helper its own token and choose the agents to follow. The helper connects through the fixed link. It shows which agent replied, without the message text. Reading replies is a separate step and may include other conversations with that agent. Check the helper for a ready event. In Settings › Access & security › Personal assistant, the token's last use shows recent activity. Revoke that token to disconnect the helper.

**high (default)** means no effort is set for this agent and its CLI reports using high. Your own setting takes precedence. With no setting or reported level, agents that support effort show **auto**.

**Chat & connections → Connect your app** copies a setup prompt for the person's Claude Code, Codex or another MCP app.
`agend connect` is a local stdio server with only list agents, send ordinary messages, read answers and read the task board.
It has no administrative or approval tools. Messages have the separate `@app` origin with an inline warning. Same-OS-user
processes, including Fleet agents, can send them; they supply no signed-in person, peer identity or approval and cannot
authorize bypassing sender/profile restrictions. Keep the Fleet running. For a Windows app with a WSL Fleet, the prompt uses
`wsl.exe -d <distribution> -- agend connect`; if the service cannot read the distribution name, the card asks for it explicitly.
The prompt contains command metadata only, no token. After sending, use the returned cursor to read answers; an uncertain
send is never retried automatically, and an operation ID no longer retained after a Fleet restart cannot resend old input.

**Chat & connections → Retry now** retries a disconnected connection without a fleet restart; a running login is reused. Startup retries continue with a five-minute cap. An admin's, over the public link too (M-3278). It changes no token or binding; refresh to read the later result.

Sections (`/settings/<section>`, #2347), in two groups. **You**: **Preferences**, **Look**. **Fleet**: **Agents**,
**Runtime** (Windows computers), **AI accounts & keys**, **AgEnD connectors**, **Shared agent settings**, **Notifications**, **Chat & connections**, **Web dashboard**,
**Access & security**, **Hub**, **Updates**, **Advanced**. Old addresses (`device`, `appearance`, `general`, `bots`, `classic`,
`web`, `windows-cli`, `update`) lead to the new sections. **Hub** is AgEnD Hub's own section: load the `hub-share-agents` skill, or `hub-admin` for **Run this Hub** and setting one up. **Search settings** (top of the sections, **/**;
also Ctrl K → Settings) finds a setting by name, `fleet.yaml` key or synonym in either language and goes to the field.
Header: version, **Setup wizard**, **Help**.

**How changes apply (#2347).** Every Fleet section's edits are unsaved until
**Save**: a field edit (Shared agent settings, Chat & connections, Web dashboard, Access & security) is unsaved at once (a straight bar on its left); a dialog's **Done**
adds its changes. The bar **N unsaved change(s)** shows the cost — **Immediately**, **Restart this Agent** or **Restart
AgEnD** — then **Save** or **Discard**; an invalid field keeps Save waiting (**Fix 1 field(s) to save**). Over a public
link an admin can change these too, the dashboard's own web settings, Guests and Web authority included (M-3278); what
stays refused there: web-dashboard skill, **Local vs public link**.
Confirmations (e.g. opening access) are asked at Apply. A change that loosens access is confirmed by a signed-in fleet
admin's own Apply, from any device (AGEND-122): no DM step and no browser authorization ("Confirmed by your account —
applying."; every check runs again at execution). It waits ("Waiting for confirmation", **Withdraw**) only where that
admin turned on **Ask for my authenticator code to confirm changes from other devices** (Owner verification; the card
takes the 6-digit code) or **Only the AgEnD computer can authorize** is on. Guests, read-only sessions and agents never
confirm. After a failure, unapplied changes are staged again
(secrets must be re-entered). **Restart AgEnD** restarts every agent
(never automatic); until then every page shows **N saved change(s) take effect after AgEnD restarts** · **Restart now** ·
**Later**. Preferences and Look save with the same bar (**Your preferences**; device-only switches count on their own; Restore defaults saves at once).

**Preferences** — follows you across devices unless marked:
| Control | What it does | Stored |
|---|---|---|
| Your name (**Save**, **Use web-user** / **Use <account>**) | the name agents see on your web messages | your profile |
| Language: English / 中文 | page language (not the bots' replies — that is Shared agent settings → Language). In 中文 every time on the dashboard is a 24-hour clock (00:19, 19:45; never 上午/下午) and durations say 小時/分鐘/秒; English keeps its own time format. Times keep their zone either way: chat lines in the fleet's zone, other times in the browser's | host prefs `lang` |
| Names: Nickname first / Real name first | sidebar names | host prefs `names.primary` |
| Allow HTML previews | the preview opt-in | host prefs `preview.optIn` |
| Keep recent chats in this browser (在這個瀏覽器保留最近的聊天); **Delete saved chats** (刪除保留的聊天) deletes the copy that is there | a chat shows an encrypted copy (text of its last 50 messages, 10 chats, at most 7 days) until AgEnD answers. Admins only; no switch where no copy is kept (a guest, a temporary link, `web.chat_copy: false`). Can't be read after sign-out | this browser at this address, for your account (a cookie) |
| Chat tour (this device) | replays the chat tour | browser |

**Look** — Theme (System / Light / Dark; host prefs `theme`) is its first card, followed by **Settings content width** (this device, saves immediately: 1000 / **1200** / 1440 px) and **Phone keyboard** (「手機鍵盤」, this device, trial, saves immediately: **The page moves up (default)** / 畫面往上移（預設）, **Only the input box moves** / 只移動輸入框, **The chat moves with the keyboard** / 對話跟著鍵盤移動, or **The phone moves the page** / 由手機移動畫面); for the other cards see the `web-dashboard` skill, "Look".

**Connecting an AI account (#2233; S-117 wording: 連接 AI 帳號 / 已連接 / 撤銷連接, never "sign in with a device
code")** — admin sessions only (never a guest; over the public link too since M-3278): Settings → **AI accounts & keys** → **Accounts** (one card per CLI: its default
connection and every named account, with which account it is, its state — **connected** / **not connected** / **needs
reconnecting** / **not installed** / **too old** —, who uses it and its weekly usage; **Connect** / **Reconnect**, or the
host command where the dashboard cannot), the web
`/backend` picker's **Connect your <backend> account** on a "not connected" choice, and Needs you's **Connect account**
(group **AI accounts**). The dialog: the pre-check's question (still connected? kiro disconnects first; **Use a
temporary public link** where allowed), titled **Connect an AI account: <CLI · account>**, then the provider's link and **authorization code** (授權碼) to finish on the
provider's official website, or **Open the authorization terminal** + its one-time access code (this browser only, no DM). While it runs every admin page shows
"Connecting your X account (started on <device>)" with **Open**; another browser sees no code and may **Cancel connecting**. Ends
when the browser session ends. A missing CLI is not installed here (the dialog says the install command). `opencode` (1.x) and `opencode2` (OpenCode 2):
no dashboard sign-in (OpenCode 2 installs/updates its checked version into `~/.opencode/agend-v2` without changing `PATH` or OpenCode 1.x, and is host-only with no Windows Runtime row; configure providers inside OpenCode 2). Config: `web_terminal.*` (as `/login`). Default Kiro, Claude Code and Codex
accounts sign in with named browser controls instead (#2599): Kiro's account method, Start URL and region and Claude's
code are entered in the browser, Codex shows its link and device code. A **named** Claude Code account signs in the same
way as its default one; named Codex and Kiro accounts keep the dialog above (the terminal stays the fallback). A
backend skipped at first setup shows in Needs you even before an agent uses it.
On an account (Claude Code, Codex, Kiro; #3212): **+ Add account** (a named account, then its sign-in),
**Remove** (deletes its folder; refused while anything uses it), **Disconnect** (the CLI's own logout; conversations stay),
**Switch account**, **Move agents here** (agents and ClassicBot rooms), and the card's **Fleet default**. **Keep
connection alive** (Claude Code, Codex; off unless ticked, #3292): about once a day AgEnD renews an account no agent
uses, with the CLI's own status check, no model request (**Backup renewal** allows one tiny request); Needs you says
when it must be connected again. A CLI that is not installed has **Install** (its official installer on the AgEnD computer);
an installed one older than the version AgEnD has checked has **Update to *version*** where the CLI can be updated
from here (#3521; Antigravity: **Update to latest (not audited by AgEnD)**; Muse updates itself and only shows the
installed and checked versions). A paired Windows computer's Claude Code accounts are listed under **On *computer***.
A Claude Code installed with npm (`npm install -g @anthropic-ai/claude-code`) has **Switch to native install** (M-3307,
#4146): it runs claude.ai/install.sh for the audited version in the install window. npm's own updates can be cut off by an
AgEnD restart and leave `claude` half-installed; the native install avoids that. Afterwards the card says where `claude`
runs now. If the npm copy is still there, **Remove the npm copy** is a separate step: it says which folder it removes and
runs `npm -g uninstall @anthropic-ai/claude-code` in that npm folder; the card offers it whenever Claude Code runs from the native
install and an npm copy is still on the computer (also after a restart). This offer is only on AI accounts, not in Needs you.

**Managed Claude credentials (M-3419).** Accounts → Connect (also Needs you → Connect account) offers the existing
subscription login, a token made with `claude setup-token`, or an Anthropic API key.
- **Who and where:** pasting or removing one needs the local dashboard and a verified administrator. Never put a key or token
  in chat, a tool call or a proposal.
- **State:** saving encrypts the value and sends no model request, so it starts unverified. The next normal request that
  succeeds marks it **Verified** with the time. A 401 or 403 shows **Needs replacement**. A network error shows
  **Unknown · request not confirmed** and doesn't mean that the credential is bad.
- **Usage limits:** a setup-token connection can have its own **Usage sign-in** (Linux and Windows). Agents always use the
  setup-token. Replacing or removing the Default token disconnects it.
- **Changing one that is in use** lists the agents it affects and needs them idle. Busy, paused or unknown ones refuse the
  change, and failed restarts are listed.
- **Removing** leaves the profile disconnected; choose **Subscription login** to go back to its own login. It removes AgEnD's copy only
  and **doesn't revoke the credential at Anthropic**. Remove it before you delete its profile.
- **Get a token for me** opens a private sign-in on the AgEnD computer, with ten minutes to finish. The token goes straight to
  encrypted storage. Cancelling or running out of time changes nothing. If saving is uncertain, read the account's state
  before you try again.
- **Limits:** organization-managed Claude settings aren't supported, and agents under the same OS user can still reach the
  credential.

In Settings → AI accounts & keys, choose Review copies to see unchanged Claude conversation copies AgEnD recorded when switching accounts. Clean up keeps a copy for 7 days before deleting it. Choose Restore during that time to put it back. A copy that AgEnD put away by itself after a switch from a named account to another named account or to the default account shows **Kept until you restore it** (「保留到你還原為止」) and isn't deleted. AgEnD does this only for a named account's copy that it can confirm is unchanged, fully carried over and no longer in use. Copies in the default account stay in place. Fleet Usage keeps the totals already counted.

On the fixed link, administrators who authorized their browser through Discord or Telegram can also use **Get a token for me**. AgEnD sends you a direct message when replacement starts and when the new token is saved. Pasting, replacing or removing a saved credential works there too, and AgEnD messages you before the change and after it.

**Antigravity (agy) in Accounts (#3771; AGEND-224)** — agy **can** be connected from the dashboard now (it could not
before), from Settings → AI accounts & keys → Accounts, admin sessions only (the public link's too, M-3278). What the Antigravity
card offers, and what it means:
- **Connect / Reconnect** on the **Default connection** and on each named account: the dashboard runs `agy acp --login`
  in its own login window (never in an agent's pane; needs agy 1.5.0 or newer, otherwise the card keeps the command to
  run on the host with a note to update). Where agy's version cannot be read (a host that cannot make a network
  namespace: Docker with the default seccomp profile, some WSL, macOS), Connect is offered when agy's own file holds the
  `acp --login` help line, read from the file without starting agy; an agy without it keeps the command to run on the
  host. The window shows Google's link and takes the **authorization code** you paste back. It
  counts as connected only when the command ended with exit 0 **and** `agy models` works; a failed or cancelled run is
  never "connected" because an older login is still there. Only a Google-account (subscription) connection.
- **Default connection vs named account.** The **default connection** is the computer's own agy login (on the AgEnD
  host: the login agy keeps for that user; on a paired Windows computer: **one per Windows user**, kept in the Credential
  Manager, shared by every folder). A **named account** (**+ Add account**) has its own folder and is told to use it
  (`agy --app_data_dir <folder>`, pinned so agy keeps that account's login in that folder's token file and not in the
  shared store). Before connecting a named account AgEnD asks agy about an empty scratch folder and refuses
  (`not_isolated`, nothing starts) unless it says "not connected"; afterwards the folder must hold a token file **written
  by that attempt** (an old file left there proves nothing). An agent can run on a named account (Account field in its
  dialog); an agent that names no account may inherit a named default set for the whole Fleet, so it is not necessarily the computer's own default login.
- **Disconnect** removes a named account's token file (or, on Windows, the default's Credential Manager entry) and then
  asks `agy models`. It reports **signed out only when agy said so** ("Please sign in"); offline, a timeout or any other
  failure is reported as **unverified / refused**, never as signed out. **Remove** deletes a named account's folder.
- **Windows (paired computer).** The same accounts, **Connect** and **Disconnect**, behind the owner's local `accounts`
  switch; account folders live under the Runtime's own `credential-profiles`, and a Runtime must be updated with the server
  (it reports `signin-antigravity` / `accounts-antigravity`). Connecting the default login **replaces** it, so the page
  asks first. The default's **Disconnect** is refused while a task or terminal is using that login and holds it against new
  ones until the check is done. A named account's folder must be on the same drive as the CLI's home. A computer's row
  shows no usage.
- **Keep connection alive** (per account, **off** until a person turns it on): runs `agy models` about once an hour when
  the token is about to lapse, also while agents use it (each agent renews only its own copy, #5741); the setting says so, and it is the user's consent to that
  background activity — never turn it on for someone.
- **Limits today.** `/login agy` in chat is still **not** supported (it is declined; only the dashboard connects agy), and
  chat `/login <backend> <profile>` does not cover agy accounts. The first-install page is unchanged. The first start of
  an agent on a brand-new named account has not been verified with a real account yet. Usage is read from agy's own token
  file (every quota pool with every window); an individual quota cap is shown on the account whose agent hit it. HTTP 403
  `SUBSCRIPTION_REQUIRED` or permission denials explain subscription or permission requirements instead of asking to sign
  in again, keeping last-known usage as a stale error when available.

**Agents** — **New agent** (with an **Account** field); per agent **Settings**, **Pause / Wake**, **Start / Stop** (direct), ⋯ **Delete agent**
(staged; "Delete agent "*name*" and its chat topic (on Discord, its channel and history)?" — on Apply the agent is stopped
and removed with its topic, as `delete_instance` does, no restart). An agent's **Settings** page (#3624) has
categories **Overview**, **Basic info**, **Runtime & model**, **Workspace**, **Channels**, **Advanced**; changes are staged
and written on **Save**. Basic info holds **Agent instructions** (was System prompt) with **Export** (the agent's portable
settings as `<role>.agend-agent.yaml`; never accounts, folders, channel ids, keys or permissions) and **Load template**
(shows what it fills in and skips, then fills the form). **Owner and routine operations** (`operations`, up to 2,000 characters)
says who owns the system the agent works on and what is routine there. It never approves an action that needs a go-ahead. An
export leaves it out unless you tick it, because it names people and systems. Runtime & model has **Account** (a disconnected one can't be
chosen) and **Reasoning effort** under the model (「推理強度」; **Model default** = not set; for OpenCode 2 with Gemini 4 Neon or Hydrogen on Google AI Plan, choose `low`, `medium`, `high` or `xhigh` — applies on restart, and OpenCode 2's footer may still show its saved preference). It writes `instances.<name>.*` (an "Inherit" box removes the key, and the field then says what it inherits:
"Inherited: 30 min · change in Shared agent settings"; a value nobody set anywhere is marked "default"):
| Label | Key | Applies |
|---|---|---|
| Display name, Description | `display_name`, `description` | now |
| Backend, Model, Working directory | `backend`, `model`, `working_directory` | restarts the agent |
| Auto-pause after (minutes, new Fleet: 120, 0 disables the idle timer) | `auto_pause_after` | now |
| Channel binding | `channel_id` | restarts AgEnD |
| Stuck timeout (minutes) | `hang_detector.timeout_minutes` | agent |
| Agent mode, Tool set | `agent_mode`, `tool_set` | agent |
| Tool progress; Bot-to-bot messages in topics (full / summary / hidden); Log level | `tool_progress`, `cross_instance_visibility`, `log_level` | now |
| Require a delivered reply | `reply_completion_guard` | now |
| Lightweight mode, Fallback model | `lightweight`, `model_failover` | agent |
| Read soul.md after a compaction (off by default, per agent only, never a fleet default: after the agent's conversation is compacted, AgEnD tells it to read its soul.md; only when it keeps a soul.md and has no soul.declined; Claude Code and Codex after any compaction, other AI tools only after a /compact sent from AgEnD) | `reread_soul_after_compact` | now |
| Agent instructions (was System prompt) | `systemPrompt` | agent |
| Tags | `tags` | now |
| General topic (fleet dispatcher) | `general_topic` | AgEnD |
| Status emojis (Received, Queued, Processing, Delivered, Failed, …) | `status_emojis` | agent |

If a Codex model or effort change needs a restart, AgEnD waits until the agent is idle.

**Runtime** (Windows computers, #2936/#2953) — **Use the AgEnD computer's Windows CLIs** (`runtimes.windows_cli`) is first on
the page (all the AgEnD computer's own Windows needs; then **AgEnD computer → Detect again**); **Runtime policies** hold **Allow
other Windows PCs to pair** (`runtimes.remote_runtime`) and **Agents at once on each Windows PC** (1–16, default 4);
**Connect a computer** (for another Windows PC; over the fixed link a verified admin has it too and enters an address of the AgEnD computer, not the link's; the temporary link has only a verified admin's approval) shows a one-time PowerShell install command (15 minutes, one use; treat it like a password) and,
under **Manual options**, a pairing code. Each computer: its CLIs (**Install a CLI**, **Update to *version***, only while
that PC's owner allowed it there), its accounts, and its update status. See docs/remote-runtime.md. **AgEnD computer → Detect again** needs AgEnD on Windows or WSL with interop; elsewhere it says why and what to do (pair a computer, turn interop on, mount `/mnt/c`). If detection fails, the card shows the reason and keeps the last list when one is available.
If AgEnD refuses to create a persistent local Windows Agent because another Windows account can modify the folder where it keeps the Agent's files, leave the permissions in place and choose **Run once per message (default)** or use WSL.

**Notifications → Host monitoring** (「主機監測」): **Monitor the AgEnD computer** is on by default. A saved `monitoring.enabled: false` stays off, including values saved automatically by earlier versions. **Include agent footprint** is off by default. If monitoring was saved as off, choose **Turn on** or **Don't show again** to clear the suggestion for the whole Fleet. On a supported computer, **View host health** opens Fleet → Host health. Sampling runs every 30–60 seconds; local history is capped at 64 MiB. It uses a background history worker; memory and write costs vary by computer. Agent footprint is a separate opt-in: one bounded process snapshot per minute. The administrator page shows CPU as a share of total computer capacity, descendant RSS estimates, known output-file sizes, and shared service overhead separately. Workspaces are not scanned. Turning monitoring off asks before deleting its history, then waits for physical close and cleanup; a failed cleanup is not a clean Off state. Off starts no monitoring collector, timer, worker or history file.

**Notifications → The AgEnD computer's clock** (「AgEnD 電腦的時鐘」; Linux and WSL, on the dashboard reached directly or for a verified admin over the fixed link, shown whether or not monitoring is on): Automatic time sync on/off, and how far the clock is from the Hub (while connected) and, on WSL, from Windows. **Sync time now** (「立即校時」) is a confirmed change that runs `hwclock -s` on WSL (on other Linux, restarts systemd-timesyncd when it is the active time service, else `hwclock -s`), offered only when AgEnD runs as root or with CAP_SYS_TIME; otherwise the row shows the `sudo` command to copy. It shows the offsets before and after, and each sync goes to the event log.

Under **Host alert settings → Resource → Memory**, **Alert only at critical** (「只在嚴重時警示」) defaults on for a new macOS memory rule and off on Linux/WSL. An explicitly saved choice wins; an older saved memory rule without this option keeps it off. Turn it on to suppress Elevated warnings; Critical still needs its usual one-minute hold and Normal still needs two minutes to recover. Applying it retires an existing Elevated warning and its queued notice without sending a recovery message; an existing Critical incident stays open until normal recovery. The choice is saved with that memory rule in the separate alert-settings sidecar, not fleet.yaml. It changes alerts, not memory collection or the computer's pressure state. Reading the page does not rewrite saved rules. Saved rules also apply next time monitoring starts.


**Fleet → Host health** (「主機狀態」, administrator only) shows current CPU, memory/pressure and relevant disks, with 1h / 24h / 7d / 30d recorded trends. Refresh reads caches/history; it does not start a new probe or turn monitoring on. Missing data stays unavailable, stale values keep their last-success time, and chart gaps are not zero. New history says **Collecting history…** until enough recorded buckets exist for a trend. WSL CPU/memory are WSL's figures; the Windows drive holding its virtual disk is separate. If that drive is unknown, choose it in Monitoring settings. The drive choice is kept in a private local sidecar, separate from fleet.yaml, so this choice does not prevent an older release from starting; missing or invalid sidecar data uses automatic detection. macOS APFS volumes can share free space: never add those values together; available memory is an estimate and unknown pressure is not Normal. Unsupported computers say so instead of offering a misleading enable link.

Host alerts use per-resource warning/urgent thresholds and recovery holds. Settings → Notifications → Host monitoring controls Needs you and General destinations and thresholds. General starts off to avoid duplicate notices from the existing disk-watch script; arrange that handoff separately. Acknowledgment leaves an issue visible; snooze is bounded to one day, and urgent escalation bypasses a warning snooze. Delivery failures retry with bounded backoff; only successful delivery advances reminder time. Host incidents and their actions are administrator-only. `/sysinfo` includes a cached monitoring summary and never starts monitoring probes. Turning monitoring off also fences queued alerts and removes their bounded local state.

History retains up to 24 hours of raw data and 30 days of five-minute rollups, subject to the shared cap. Below 2 GiB free on state storage or the verified WSL backing drive, history pauses and current samples remain in memory. Recovery needs both above 4 GiB for ten minutes. Agent raw samples retain up to six hours and rollups up to seven days within that same cap, possibly less at capacity. The independent existing disk watcher is unchanged.

**Notifications** — **Quota notices** (「用量提醒」, #3302): one reminder per account at the **Remaining percentages**
and **Periods** you choose, shared by its agents, **Send to** General.

**Chat & connections** — connections (the bots): ClassicBot rooms have an **Account** field in their **Runtime & model** (#3690); **New connection**: type, bot token (**Verify**), Discord server or Telegram group,
your user ID. It starts without a restart when AgEnD already runs another connection and nothing else at fleet level
changed; a fleet's first connection (or a change to an existing one) offers **Restart AgEnD**. Per bot: **Access mode** (locked / open / pairing) and **Allowed users** —
`channels[i].access.*`, staged, restarts AgEnD, asks before opening access; **Guild/Group id** and General channel /
forum topic with **Verify the new binding** (applies directly after a confirmation); **Status emojis**; Advanced →
**Replace** the token (saved to `~/.agend/.env`); **Delete this bot** (the token stays in `.env`). **Provider API keys**:
**Verify & apply**, used by new processes.

ClassicBot (in **Chat & connections**, `/settings/chat#classicbot`) — per room **Settings**, **Pause / Wake**. The room dialog writes `classicBot.yaml`
`channels.<key>.*`: Backend, Model, Auto-pause after, **Collaboration mode** (`collab`), **Web echo** (`web_echo`),
Advanced **Context lines** (these restart the room's agent); Tool progress and Require a delivered reply (now).

**Shared agent settings** (two cards: *Shared agent settings*, which an individual agent can override, each with "N/M in use" and the agents that set their own; and *System & channels*, one value for the whole fleet; a note about what saving costs appears under a field only once it is edited) — **Project folders** (`project_roots`: where New agent may put an agent; empty = anywhere;
changing it waits for a fleet admin's OK) and the fleet defaults (`defaults.*`): **Language (bot replies)** (`locale`: Auto / en / zh-TW), **Daily tips**
(`tips`: on / off, always posted in General, never by DM; the whole fleet's, not per agent), default
backend and model, auto-pause, tool progress, bot-to-bot visibility, reply guard, **Native replies trigger ClassicBot**
(`reply_triggers`: a native reply triggers a ClassicBot bot; off by default, #2576); Advanced: tool set, agent mode, log
level, **Hang detector** (on/off and its minutes) (`hang_detector.*`), **Startup concurrency** (1–20) and
**Stagger delay** (`startup.*`, restart AgEnD). ClassicBot defaults (in Chat & connections; `classicBot.yaml defaults.*`): default backend, tool
progress, reply guard, **Native replies trigger ClassicBot** (`reply_triggers`, also per room), **ClassicBot admins**,
**Allowed guilds**.

A shared **model** belongs only to the backend selected beside it. Its inheritance count includes agents on that backend,
not the whole fleet; agents with their own model keep it. ClassicBot follows room → matching ClassicBot defaults → matching
Fleet defaults → CLI default. Changing the shared backend clears its old model selection so it cannot carry another CLI's id.
Before saving a shared backend/model edit, **When to use the new backend or model** offers **Next restart · no restart now**
(the safe default, no process restart now) or **Restart running agents now** (confirmed before any writes).
The restart confirmation names and counts only the running agents it will restart; consent applies only to that named list and the exact saved write. A concurrent default save or runtime replacement leaves adoption deferred instead of inheriting an earlier restart choice. Stopped and paused agents stay stopped. **Saved · applies on next restart** is a pending adoption, not a successful model switch.
Later unrelated Settings applies/reloads do not restart an agent just for that deferred default; other cold settings keep their
normal rules, and an agent's explicit restart adopts the saved defaults. This shared-settings path does not send a CLI `/model`
command; an individual model switch keeps its existing backend-specific behavior.

**Request-based contact approvals** (依請求核准聯絡; Settings → Access & security). With it on, one approval covers a request's
onward contacts. It can't be turned on in 2.4 or 2.5: the card says only that, and nothing changes until then. A version that
can turn it on lists what the switch waits for:
- **Earlier messages AgEnD couldn't confirm**, one row per pair `A → B` with a count and the newest time. **Acknowledge** or
  **Acknowledge all (N)** records that someone looked. It marks nothing as delivered and sends nothing again.
- **Busy agents** and what each is doing, with the way out: **Wake** or **Stop** for a paused one, **Start** or **Stop** for one
  that stopped unexpectedly, **Restart** for an idle one whose last conversation's end stays unconfirmed for two minutes. A
  restart ends a turn that may still run. Nothing restarts by itself.
With the switch on, each request is decided on its own card, **Clear retained origin** is gone, and the section reads
**Retained origin (history)**.

**Access & security** (sessions, browser terminal, public link and fixed address, guests, web authority; web echo is in Chat & connections, the Log tab and usage over the link in **Web dashboard**) — all apply at once; loosening waits for an admin; an admin has it over a public link too (M-3278); **Personal assistant** is on the fixed link: any admin lists and revokes, a verified admin with their own chat account creates; **Allow connections from outside** can only be turned off there, by the verified owner; **Recent failed sign-ins** and **Revoke other devices' authorization** need a verified admin on the fixed link.

On the dashboard reached directly, or for a verified admin over the fixed link, Settings → Access & security → Overview → Recent failed sign-ins shows the time, address and sign-in method of up to 100 attempts from the last 7 days. It clears when the Fleet restarts; the log keeps a per-minute summary.

| Label | Key |
|---|---|
| Session length, hours (1–720) | `web.session.local.absolute_hours` |
| Sign out after unused for, hours (1–720) | `web.session.local.idle_hours` |
| Allow the browser terminal (the `/login` terminal) | `web_terminal.enabled` |
| Terminal session minutes (1–20) | `web_terminal.ttl_minutes` |
| Web echo | `web.echo_to_channel` |
| Log tab: each agent's steps | `web.log_tab` |
| Web sign-in notices (Topic / Off; never by DM, guest and public-link notices always post) | `web.notify_login` |
| Offer temporary public web links | `web.public_link.allow_public` |
| Public link minutes (1–480; with a fixed hostname 0–10080, 0 = no expiry) | `web.public_link.ttl_minutes` |
| Reopen the public link when AgEnD starts (fixed hostname only) | `web.public_link.auto_open` |
| Tunnel protocol (http2 / quic / auto) | `web.public_link.protocol` |
| Over the public link: Session length, hours (1–168); Sign out after unused for, minutes (5–1440) — longer than 8 h / 30 min only with a fixed hostname (#3711) | `web.session.public_link.absolute_hours`, `.idle_minutes` |
The section opens (#3570) on an **overview** — who is signed in (sign a device out), the ways in from outside
(**Close the public link now**), your **Owner verification**, and links to Hub, Windows computers and AI accounts.
**Shared pages** lists the pages shared from a preview (**Stop sharing**).
Shown read-only ("Set in fleet.yaml"): `web.allowed_hosts`, `view_access`, `preview`, `preview_port`,
`preview_origin`, `preview_on_public_link`, `usage_panel`, `search` (`retention_days`: unset and 0 = no age limit,
300,000-row cap), `provider_secrets`, `upload_max_file_mb`,
`upload_max_total_mb` (changed in Web dashboard → Chat uploads), `web_terminal.bind`, `web_terminal.tunnel`.

**Updates** (`/settings/updates`) — **Version and update** (「版本與更新」): **Current version**, **Update line**, **Latest**,
**Last checked**, **Check for updates**, the update card with its buttons, **Updates on the AgEnD computer**, **Don't update
during** and its own **Advanced** (pin, longest wait for idle) (see [Updating AgEnD](#updating-agend)). The default updater doesn't offer Go back.
For up to seven days after a trial update, **Settings → Updates** offers
**Go back** to the previous version. Settings explains why this option is unavailable on Fleets
started by hand, macOS service installs and Fleets with request-based contact approvals enabled.

**Advanced** — fleet.yaml as **YAML / JSON**, **Edit / View**, **Copy**, **Download fleet.yaml**; **Apply**
(edit mode) adds the edit to the bar, and Save writes it. While it waits, Agents, Shared agent settings and the
connections are off (and the setup wizard); while those have unsaved changes, the editor only reads.

Routine automatic additions to fleet.yaml keep existing source lines, including comments and inline collections, rather
than reprinting the file. Normal setting edits keep flow collections and leave long lines unwrapped. Existing validation
and alias-isolation rules still apply.

**Setup wizard** — agent (backend, directory, name) → platform → token and server/group, your user ID → preview →
**Create and start**. The directory may be left empty: the agent gets its own folder, `~/.agend/workspaces/<name>`
(shown under the field); one that is entered must be absolute. On a Telegram or Discord connection the first agent
is named `general` by default and becomes the fleet's General, in the chat's General topic or channel, when its
directory is left empty; with a directory it is the worker `agent-1` and the fleet adds its General in its own folder.
Once a fleet has a connection or a General, a new agent can't be called `general`.

**First setup, before any fleet** (`agend setup`, the page the Windows installer opens): the same steps on its own
page, in English or 繁體中文 (the browser's language; the button at the top switches). The working directory may be
left empty: the agent then gets its own folder, `~/.agend/workspaces/<name>`, shown under the field and created
when the host confirms; a directory that is entered must be absolute.

## Look

Load `web-dashboard` for the Look cards and what they mean.

## Updating AgEnD

Load `web-dashboard` for the update card and how to update.
