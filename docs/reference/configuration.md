# Configuration Reference

Complete reference for all AgEnD configuration files.

## Recovery from broken YAML

AgEnD keeps the five newest successfully loaded valid sources of `fleet.yaml` and `classicBot.yaml` in `AGEND_HOME/config-history.db` (private mode `0600`; it may contain the same secrets as those files). Re-reading unchanged text does not add a version. A YAML parse error, including duplicate keys, creates one **Needs you** item for that file while the fleet keeps its previous settings. Fixing the syntax clears that live-edit warning; `agend reload` still reads the disk file and never silently applies a backup.

At startup only, a YAML parse error selects the newest stored valid source for that same file and path. **Needs you** names the file, parser location and stored-copy time; the other configuration file loads normally. The original file is never repaired or overwritten. Correct it and reload the settings to leave fallback mode. Without a usable stored copy, or if the history DB is unreadable, startup fails clearly (including Classic, rather than silently losing its rooms). Parseable schema errors keep the existing validation policy and do not select a backup; invalid sources are never added to history. `agend validate` always checks the actual files on disk. There is no history page, restore command or configuration switch. Before downgrading to a version without recovery, fix any broken YAML first.

## fleet.yaml

Located at `~/.agend/fleet.yaml`. The primary configuration file for the fleet.

**YAML anchors and aliases** (`&admins` … `*admins`) work. Each place still has its own value: a change made in the
dashboard's Settings (or by an agent's config tools) changes only the place it names. If that place is an alias, it
gets its own copy. If it is the anchor, the other places keep the value they had. Anchors the change doesn't touch
stay as you wrote them. A save that would still change anything else is refused with the place it would have changed
(#2208).

### Top-level fields

| Field | Type | Required | Default | Description |
|-------|------|----------|---------|-------------|
| `channel` | object | no | — | Single channel config (legacy, use `channels[]` for multi-channel) |
| `channels` | ChannelConfig[] | no | — | Multi-channel config array |
| `project_roots` | string[] | no | — | Where `create_instance` may work: each root itself and anything under it. Unset or empty: no limit |
| `defaults` | object | no | `{}` | Shared defaults applied to all instances |
| `instances` | object | no | `{}` | Per-instance configuration (keyed by instance name) |
| `teams` | object | no | — | Named groups for targeted broadcasting |
| `templates` | object | no | — | Reusable fleet deployment templates |
| `profiles` | object | no | — | Reusable backend/model presets |
| `health_port` | number | no | `19280` | HTTP health endpoint port |
| `fleet_label` | string | no | host name | How this fleet names itself in `/login`: appended to the Discord slash command description and shown under each backend picker (`🖥 Fleet: …`). Every AgEnD bot in a guild registers its own `/login`, and each one controls only the fleet that runs it — the label tells them apart. Default: the machine's host name, plus the AgEnD home's directory name when it is not `~/.agend` |
| `web` | object | no | — | Web UI feature toggles — `web.usage_panel: false` hides AI subscription usage everywhere (the header's **Usage**, the right-hand panel and the dialog) and disables `/api/ai-usage` and the usage report (default `true`); `web.usage_report_on_public_link` serves the usage report (#2122: up to 400 days of each agent's tokens, requests, delivered messages and API-equivalent amounts) to an admin over the public link too (default `true` since M-3278; `false`: the local dashboard only; guests never get it; also in **Settings → Web dashboard** as **Usage report over the public link**, which applies at once); `web.office_levels: false` turns off Office levels (#2661: each instance's level from its lifetime work; default `true`; see [office.md](office.md#levels)); `web.log_tab: true` turns on each instance's **Log** tab (紀錄): its prompts, replies, tool calls and their results, errors and fleet events, read on demand from the agent's own transcript with secret values masked, and also over the public link (default `false`: off, it does no work at all; also in **Settings → Web dashboard**, where turning it on waits for a fleet admin's confirmation; claude-code and codex — kiro shows fleet events only for now, with the reason, until AgEnD can prove which conversation a kiro instance is in); the chat's activity block above each reply (#3648) does not need it — it follows each agent's own `tool_progress` (below) and is for a signed-in admin only, over the public link too; `web.log_thinking: true` (default `false`) adds the agent's thinking to that block (for the same admin only, never a read-only session or a guest), and asks Claude Code to write thinking summaries at its next start (`showThinkingSummaries`, which can change what a turn costs — while it is off AgEnD does not touch Claude's settings); for an `acp` agent (`cli_adapter: acp`) the same switch shows its live thinking in that block (the text is never written to disk and never sent to a channel); `web.search` is the dashboard's global search (#2293) over chat messages, cross-instance messages and Task Board tasks — its own index, `search.db`, in the AgEnD home, built and kept by a worker thread off the fleet's loop, secrets masked, for admin sessions only, over the temporary public link too (never a guest): `enabled` (default `true`; `false` keeps no index and refuses searches at once, read at fleet start for the index), `retention_days` (from 2.3.1, unset and `0` = no age limit; a positive integer 1–3650 still age-prunes; at most 300,000 entries, the oldest go first; 2.3.0 default is 90 days), `public_link` (default `true`; `false` keeps search off the public link — no entry there, and the route answers 404 — while the AgEnD computer keeps it); `web.chat_archive.retention_days` keeps the web chat's archive (M-3272): messages that leave an agent's 500-message chat window are appended to `workspaces/<instance>/web-chat-archive/` (one file per month) so the page can scroll back to them, as text, author, time and their files (M-3281: kept in the archive's `files/` folder, a hard link to the original where possible), with old buttons and polls read-only (default unset or `0`: keep everything; a whole number 1–3650 removes whole months that ended before that many days, their files too; it goes with the agent when the agent is removed; admins only, over the public link too, never a guest); `web.chat_archive.files_max_gb` caps the archived messages' files of all agents together (GB, GiB; default `5`; decimals allowed, 0–100000; `0` keeps no files, only their names): past it the oldest files are removed first (down to 90% of it, so the next ones fit), and their messages show the file as no longer kept. A file the web chat still shows is never removed by the 7-day inbox cleanup, so it is still there when its message is archived; the archive folder has a `.gitignore` of `*`, so an agent's `git add -A` in its workspace never takes it. An admin changes the limit in **Settings → Web dashboard → Archived chat files** (over the public link too): raising it applies at once; lowering it below what is kept first asks, naming about how much of the oldest goes, and removes them only after that confirmation. `retention_days` is listed there read-only (fleet.yaml, then `agend reload`); `web.office_share` is Office share links (#2636): a read-only link to the live Office view for people outside the fleet, with no sign-in, on a quick tunnel of its own that starts with the first link and stops with the last — `enabled` (default `true`; `false` offers no **Share…** and ends every open link within 30 seconds) and `max_hours` (whole hours 1–24, default `24`: the longest a link may live; the default is 1 hour, the shortest 15 minutes); `web.page_share` is page share links (#2911): one agent-made HTML page from the web chat's preview panel, read-only, for a limited time, on the Office share links' own quick tunnel (never the `/web` link or its named hostname) — the page is a snapshot that runs its own scripts in the viewer's browser, sandboxed with no network — except, for a link made while `web.preview_cdn` is on, the same cdnjs / jsDelivr libraries a preview may load (decided when the link is made; a later change of the setting never changes an open link); making and ending one is said in that instance's channel — `enabled` (default `true`; `false` offers no **Share page** and ends every open page link within 30 seconds) and `max_hours` (whole hours 1–24, default `24`; the default is 1 hour, the shortest 15 minutes); `web.allowed_hosts: [name, …]` adds `Host` names the dashboard answers to when reached through a reverse proxy or port forward (default: `localhost`, `127.0.0.1`, `[::1]` and `hostname`; any other `Host` gets 403 — this is what stops DNS rebinding; the `/login` browser terminal's listener uses the same list); `web.view_access: session` closes `/view` to anyone who is not signed in (default `open`: reading is open on the loopback listener; **saving a profile always needs a sign-in**); `web.notify_login: false` stops optional local sign-in notices in General (default `true`; public sign-ins still require their confirmed notice); `web.session.local.absolute_hours` / `web.session.local.idle_hours` set how long a sign-in on the dashboard reached directly (loopback, a LAN, a tailnet) lasts — hours since sign-in, and hours without use (defaults `48` / `48`; `1 ≤ idle_hours ≤ absolute_hours ≤ 720`, decimals allowed; a public-link session lasts as long as the link, at most 8 h, never longer than this limit, and 30 min unused by default — `web.session.public_link.absolute_hours` / `web.session.public_link.idle_minutes` (#3708: 1–168 h and 5–1440 min, idle ≤ absolute; defaults `8` / `30`) change that, but only with a fixed hostname (`web.public_link.hostname`): on a quick tunnel they can only shorten it (a longer value is a warning there), and a session is still never longer than the account's own limit (`web.session.local` for an admin, `web.guests.session` for a guest); a change applies without a restart, and a shorter limit also ends the sessions it now outlives; also in **Settings → Access & security**, where a longer limit waits for a fleet admin's confirmation); `web.preview: false` turns off HTML previews in the web chat — no preview listener, cards show Source and Download only (default `true`; even then a browser runs a preview only after that device opts in); `web.preview_port` is the preview listener's port on `127.0.0.1` (default `health_port + 1`, i.e. 19281 — forward it too when you use the dashboard over SSH); `web.preview_origin: https://preview.example.net` is a separate host name a proxy maps to the preview listener, needed for previews through a tunnel or proxy (a bare origin; not a name the dashboard answers to); `web.themes.agent_edit: false` refuses every agent's changes to its own web theme (default `true`: an agent may change its own, rate-limited; what is stored stays, and people can still reset and lock it); `web.appearance` sets the identity card's upload limits and each agent's picture quota — `portrait` / `banner` each take `max_width`, `max_height` (px) and `max_kib`, `instance_quota` takes `files` and `mib` (defaults: portrait 1024×1536 / 1536 KiB, banner 1600×600 / 768 KiB, quota 8 files / 4 MiB; hard bounds: portrait 64–2048 × 64–3072 px and 32–4096 KiB, banner 64–3200 × 64–1200 px and 32–2048 KiB, quota 2–16 files and 1–16 MiB; a value outside its bound is clamped with a warning and never stops the fleet; a change applies to new uploads only, and nothing stored is deleted); `web.chat_copy: false` stops browsers from keeping an encrypted copy of an admin's recent chats, and makes copies kept before unreadable (default `true`; `agend reload` applies it); `web.upload_max_file_mb` / `web.upload_max_total_mb` set the web chat's upload limits — one file, and all files on one message (whole MB, 1–500; defaults `50` / `100`; a file is never allowed more than a message; over the public link a file stays at 95 MB, the quick tunnel's limit; `agend reload` applies a change to the next upload); `web.guests` is guest web sign-in for people who are not admins (#1920; with it on, someone who isn't a fleet admin sends `/web` where they already chat and gets a guest sign-in code privately, for the dashboard reached directly and, while an admin has it open, the public link (a guest signing in through it is posted in that admin's General); they see only the agents they can already use in chat, and `/web revoke` from them signs out only their own guest sessions): `enabled` (default `false`; turning it off ends every guest session), `chat` (default `true`), `open_instances: { <connection id>: [instance, …] }` (an `open` connection's guests reach only the instances named here, none by default), `narrow: { "<connection id>:<user id>": [instance, …] }` (an admin's narrowing, which only takes away), `grants: { "<connection id>:<user id>": { name?, instances: [instance, …] } }` (#2348: an admin's explicit grants, set in **Settings → Access & security → Guests** — once this key exists it is the whole scope, default deny, and the derived access, `open_instances` and `narrow` give nothing; adding a person or an agent waits for a fleet admin, taking away applies at once) and `session.absolute_hours` / `session.idle_minutes` (defaults `12` / `120`; 1–720 h and 15–43200 min; never longer than the surface's own limits); `web.verified_authority` decides when a signed-in web session's messages carry the account's authority in their delivery receipt (#1939; agents check a `web-verified` receipt like a Discord or Telegram message, and see its messages as `@web:v`): a session qualifies (a fleet admin's own account, the dashboard reached directly or, opt-in, a public link — see `named_link` and `quick_link` below; never a guest) and is then authorized once, either by signing in with a `/web` code AgEnD delivered privately to that account (a DM, Discord's ephemeral answer, Telegram's `/start web` DM: verified at once, with a "signed in" notice and **Not me** in the DM; #1939 §0.4) or by that account confirming the card on Discord or Telegram. Its messages are then `web-verified` until it runs out or is revoked; re-verifying after that takes the card or a new `/web` sign-in. `enabled` (default `true`: the server switch, on because nothing carries authority until the account confirms; while off, every web authority reads as none at once, and turning it back on never brings back authority given before), `loopback_only` (default `false`: a browser on a LAN or tailnet qualifies too; `true`: only a browser on the AgEnD computer; turning it on makes earlier LAN authority read as none, and turning it off again doesn't bring it back) `max_session_hours` (default `48`; 1–48: how long an authorization lasts; later messages still send, without authority), `named_link` (default `true` since #1939 §0.4, `false` before: a browser over the admin's own named-tunnel hostname may be authorized too; `false` turns it off at once, turning it back on is confirmed in a General or on the host) and `quick_link` (default `true` since #2819: likewise over the temporary public link `/web` opens; `false` turns it off at once, turning it back on is confirmed the same way). `/web revoke` also revokes all web authority given so far, and is the way to revoke when the switch was turned off and back on while AgEnD was stopped (that nets out to no change) |
| `needs_you` | object | no | — | **"Needs you"** (#1386): one list of everything waiting on a person — fleet prompts (not responding / exited / waiting at its terminal), an instance at a permission, dangerous-command, sign-in or other dialog, an instance paused for sign-in or crashed, and deliveries the fleet could not confirm or deliver (last 24 h). `needs_you.live_message` (default `true`): each bot keeps one live message in **its own** General, only while something waits there (#2804: it is deleted once the last item is handled, so a normal day shows none), listing the instances it owns, plus what concerns the whole fleet (the AgEnD computer's health, the configuration file, the Hub connection, AI account sign-ins, a card nobody is assigned, an agent that runs through the Windows Runtime) when that bot has fleet admins (`access.allowed_users`) — edited as things are resolved, re-posted (at most once a minute) when something new appears; each line links to the prompt's own buttons or the instance's thread, and what has no message of its own to answer on gets buttons for that bot's admins: **Acknowledge** for an undeliverable or unconfirmed delivery, and the Hub and sub-topic decisions the dashboard offers. `needs_you.task_board` (default `false` since 2.3.0): also list the task board's cards that wait for you — cards waiting for your confirmation, and blocked cards you handed out (#2425); a card an agent handed out, or one an agent keeps for itself, is never listed. `needs_you.dm` (default `false`): also DM that bot's admins when something new appears (a terminal wait only after 5 s; at most one DM a minute). The web dashboard shows every bot's items. Both keys apply without a restart. Unchanged text and buttons stay in place; Acknowledge buttons still renew. Failed edits replace the message only after confirmed message/destination or permission loss, under the same one-post-per-minute limit; network, rate-limit and content errors keep the existing pointer. If you disabled `live_message` to avoid repeated Telegram messages, you can set it back to `true` after updating. |
| `web_terminal` | object | no | — | The browser terminal behind `/login` (sign-in and install): `enabled` (default `true`), `bind` (default `127.0.0.1`), `ttl_minutes` (1–20, default 10; `enabled` and `ttl_minutes` are also in **Settings → Access & security**, where turning the terminal on or giving it more minutes waits for a fleet admin's confirmation), and `tunnel` — a public link for `/login`, offered at each login unless `allow_public: false`, see [Finishing a /login away from the machine](#finishing-a-login-away-from-the-machine-public-link) |
| `updates` | object | no | — | When AgEnD updates itself (M-3770, design #4480 §6). Also in **Settings → Updates**, where a change that lets updates go ahead sooner waits for a fleet admin's confirmation and one that only holds them back applies at once. `pause: [{ days: [1, 2, 3, 4, 5], from: "09:00", to: "18:00" }, …]`: when an idle-waited or scheduled update doesn't start: it waits for the window to end (days 0–6 from Sunday, `HH:MM` 24-hour on the fleet machine's clock; a window past midnight wraps). **Update now**, `/update now` and `agend update` still update at once. `pin: "2.4.0"`: no update is offered while a version is pinned (remove it, or `pin: null` from Settings, to lift it). `maxIdleWait`: hours **Update when idle** waits for the agents to be idle before the card asks again (whole hours 1–168, default `24`). `mode`: `ask` (the default; the only mode that acts in this version) or `auto-when-idle` (accepted and stored, not acted on yet). `compatibility` defaults to `false`. When an administrator enables it, a serious Claude Code compatibility issue can trigger an AgEnD update on the current channel after up to six hours waiting for idle. Codex updates to the audited version after that upgrade or when below the supported minimum. A pin pauses both rules. A failed update stops automatic updates and appears in Needs you. |

---


### Temporary public dashboard link

`web.public_link.allow_public` defaults to `true` (offer only; explicit General admin click required), `ttl_minutes` to `120` (1–480, fixed from consent; with a fixed `hostname` 1–10080 or `0` = no expiry), and `protocol` to `http2` (`quic`/`auto` also accepted). Settings edits these without writing defaults on unrelated changes. Disabling closes an active link. Quick-tunnel hosts are ephemeral and `/view` requires sign-in. Previews come from a second quick tunnel of the link's own, started in the background and closed with it (`web.preview_on_public_link`, default `true`). See [web dashboard](../web-dashboard.md#temporary-public-link-from-a-phone) for private delivery, session scope and risks.

For a fixed optional Cloudflare hostname, set `web.public_link.hostname`, `tunnel_token_env: AGEND_CLOUDFLARE_TUNNEL_TOKEN` and `origin_port` (default 19282), then set the write-only connector token in Settings → Access & security. Opening, Close and sign-in still apply; the same URL works after reopening. A fixed hostname also allows a longer lifetime and `auto_open` (reopen after a restart, default `false`). See the [named tunnel setup and acceptance guide](../named-tunnel.md). Never point the Cloudflare route at the main dashboard port.


### Several fleets in one Discord guild

Each AgEnD bot registers its own `/login`, and each one controls only the fleet
that runs that bot. Discord lists them side by side, so the description of each ends with its fleet's
label (`fleet_label`, default the host name), and every backend picker says `🖥 Fleet: <label>`.
Pick the command whose label names the fleet you want to change.

### Finishing a /login away from the machine (public link)

By default a `/login` terminal link only works on the AgEnD computer (SSH forwarding, tailscale, a proxy you run).
For a phone that cannot reach it, a `kiro-cli` or `claude-code` login can open a temporary **public https link** through a
Cloudflare Quick Tunnel. Nothing needs setting up: the `/login kiro` (or `/login claude`) confirmation shows three buttons —
**I understand (temporary public link)**, **I understand (local network)**, **Cancel** — and pressing the first one is the
consent, once per login; a link is never kept or reused. This works the same on Discord and Telegram.

**cloudflared.** A `cloudflared` on the fleet's `PATH` is used if there is one. Otherwise, the first time the public link is
chosen, AgEnD downloads Cloudflare's official build into its own folder (`~/.agend/bin/cloudflared`, no sudo, nothing
installed system-wide) and says so in the chat. The version is pinned in AgEnD and the download is checked against a
SHA256 pinned with it; a file that does not match is deleted and nothing runs. The installed copy is checked again before
every use. **Where it comes from:** on Linux, Cloudflare's own package repository first (`pkg.cloudflare.com`, the
`.deb`, whose binary is unpacked by AgEnD itself), then the GitHub release when the package is missing, stalls, is too
slow or does not match. On macOS, GitHub only, since there is no package for it. Both are checked against the same
pinned SHA256. A download fails only when no data has arrived for 60 seconds, with an overall limit of 30 minutes, so a
slow connection that keeps moving finishes. AgEnD only installs into, and only trusts, a folder that is yours alone: if `~/.agend` (or its `bin`) is
writable by another user, or `bin` is a symlink, it refuses and says so. Linux (x86-64, arm64, arm, x86) and macOS
(Intel, Apple silicon) are covered; elsewhere, install cloudflared yourself. If it cannot be obtained (offline, blocked, `HTTPS_PROXY` is honoured), the login says why and opens nothing —
choose **I understand (local network)** instead.

To switch public links off for the AgEnD computer (no button, nothing ever downloaded):

```yaml
web_terminal:
  tunnel:
    allow_public: false     # default: unset — offered, and every login asks first
    # provider: cloudflared # the only provider
    # protocol: http2       # http2 (default) | quic | auto — see below
```

What it does and does not do:

- The tunnel fronts **only that login's terminal** (a listener of its own), never the dashboard. The terminal page
  alone grants nothing: you still need the one-time **access token**.
- The public link and the token are sent to **you, as two private messages** (Discord/Telegram DM) — never in the channel,
  which gets one status line. If either private message cannot be delivered (for example you never opened a chat with
  the bot), the login is closed instead; there is no "post it in the channel" fallback.
- The token goes into the **terminal page**, never a chat. If it is pasted into a topic, General or the web chat anyway,
  AgEnD hides it before the message is logged, indexed or handed to the agent, cancels it, sends you a new one the same
  way, and replies once there saying where it goes (#4145). Pasted into a Hub room or a 1:1 Hub question, it is hidden
  from the agent and replaced the same way, and the chat you started the sign-in from is told. The Hub keeps its own
  copy of that post (encrypted) until its retention deletes it, and AgEnD can't remove it there, but the token in it
  no longer works.
- It **fails closed**: if the tunnel cannot start, dies, or the login ends in any way (done, cancelled, timeout, fleet
  shutdown), the tunnel is stopped before the next login can start. A tunnel that cannot be confirmed stopped is
  announced in the chat with its pid and blocks further tunnels until it is dealt with.
- **Cloudflare carries the traffic.** A Quick Tunnel terminates TLS at Cloudflare's edge, so Cloudflare can see the
  page, the access token and everything typed or shown in that terminal. The consent text says so; if that is not
  acceptable for a login, use **I understand (local network)**.
- The tunnel's public name is never written to the log or the audit trail. Treat the link like the token's other half:
  do not forward or bookmark it.
- Only flows that need their terminal to finish may use it — `kiro-cli` and `claude-code` (`tunnelOk` in
  `src/login-flows.ts`). Device-code logins (codex, grok) post their URL and code in the chat and never need it.

`protocol`: cloudflared defaults to QUIC (UDP 7844), which many corporate networks and VMs block; cloudflared then
spends a long time failing over or never connects. AgEnD therefore passes `--protocol http2` (TCP to Cloudflare's edge on port 7844 — the same port number as QUIC's UDP,
which networks that drop the UDP usually still allow, but a strict firewall can close it too) unless you set
`quic` or `auto` (cloudflared decides). The same default applies to `agend setup --tunnel`. The readiness check also
resolves the tunnel's name through Cloudflare's public resolvers (1.1.1.1 / 1.0.0.1) and connects to that address with the
real host name as SNI, falling back to the system resolver: a brand-new `trycloudflare.com` name can take a minute to
resolve through a corporate DNS forwarder. The only thing that leaves the machine for this is one DNS query for the
tunnel's random host name. Startup is allowed up to a minute.

### channels[]

Each entry configures a platform adapter (Telegram or Discord).

| Field | Type | Required | Default | Description |
|-------|------|----------|---------|-------------|
| `id` | string | multi-channel | type value | Unique identifier for this channel (e.g. "telegram", "discord") |
| `type` | string | **yes** | — | Platform type: `"telegram"` or `"discord"` |
| `mode` | string | no | `"topic"` | Must be `"topic"` |
| `bot_token_env` | string | **yes** | — | Environment variable name containing the bot token |
| `group_id` | number \| string | no | — | Telegram forum group ID or Discord guild ID |
| `access` | AccessConfig | no | open fallback when the whole block is omitted | Access control settings; persisted state can override (see below) |
| `options` | object | no | — | Platform-specific options (e.g. `general_channel_id` for Discord) |
| `telegram_api_root` | string | no | `"https://api.telegram.org"` | Override Telegram Bot API URL |
| `mirror_topic_id` | number \| string | no | — | Topic ID for cross-instance message mirroring |

#### channel.access

`access` is optional. **Omitting the entire block uses an `open` runtime fallback**, not `locked`; an existing persisted mode can still override it. To restrict chat access, explicitly set `mode: locked` and `allowed_users`.

The fallback values below apply only when the whole block is omitted; an explicit block is not filled field by field. Set `mode` and an `allowed_users` array explicitly. Manage the bot’s allowed users in **Settings → Chat & connections → Chat connections → the bot → Allowed users (primary bot)**.

| Field | Type | Whole-block fallback | Description |
|-------|------|----------------------|-------------|
| `mode` | `"locked"` \| `"pairing"` \| `"open"` | `"open"` | `locked` and the legacy `pairing` alias admit the effective allowlist; access codes are no longer issued. `open` admits all users; bots have separate ingress filters, see [permissions](../permissions.md#bot-and-webhook-messages) |
| `allowed_users` | (number\|string)[] | `[]` | Unioned with the persisted list; IDs compare as strings |
| `max_pending_codes` | number | `0` | Legacy compatibility field; unused |
| `code_expiry_minutes` | number | `0` | Legacy compatibility field; unused |

**Persisted state and administration:**

- The primary adapter uses `<dataDir>/access/access.json`; additional adapters use `access/access-<adapterId>.json`. `dataDir` defaults to `~/.agend`, or `AGEND_HOME` when set.
- A saved mode takes precedence over YAML. Saved users and YAML `allowed_users` are unioned and deduplicated; existing saved grants are retained. Old pending codes are inert and cannot grant access.
- Under `locked`/`pairing`, revocation must remove the grant from both lists; changing only one can leave access enabled. `open` does not restrict users in the first place.
- Fleet admin commands separately require an entry in the **invoking adapter's YAML `access.allowed_users`**. Open access or a saved chat grant alone does not grant fleet admin; an empty YAML list grants nobody that role, and `/web`, `/update` and `/doctor` are then off for that bot (the reply names the key). There is no `web.access`: `agend validate` warns about it and any other unknown key under `web`. These warnings, and every other one the validator gives, also show in `agend doctor` and in `daemon.log` when the fleet starts. ClassicBot has separate `defaults.admin_users`; see [permissions](../permissions.md).

#### channel.options (Discord)

| Field | Type | Description |
|-------|------|-------------|
| `general_channel_id` | string | Discord channel ID for the General instance |

#### channel.options (Telegram)

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `topic_probe` | `"on-demand"` \| `"periodic"` | `"on-demand"` | `on-demand`: a topic is only checked after a real delivery reports it missing (no scheduled send+delete, no notifications). `periodic`: also probe every bound topic on the 5-minute scan, which posts and deletes a blank message in each topic. |
| `sticker_sets` | string[] | — | The sticker sets `list_stickers` shows when an agent names none (each the `<name>` in `t.me/addstickers/<name>`; up to 10 are used). Telegram only: Discord lists the channel's server's stickers. |

#### channel.options.status_emojis (Discord and Telegram)

The delivery-status emojis this channel's bots stamp on inbound messages. Every key is optional; an unset key keeps the built-in value.

| Key | Built-in (Discord) | Built-in (Telegram) | When |
|-----|--------------------|---------------------|------|
| `received` | 👀 | 👀 | the fleet routed the message to an instance |
| `queued` | ⏳ | 👀 | waiting (instance busy, rate-limited) |
| `processing` | 👀 | 👀 | the agent has the message |
| `delivered` | ✅ | 👀 | the agent started on it |
| `failed` | ❌ | 👎 | delivery failed |
| `progress_prefix` | 👀 / ⏳ | 👀 / ⏳ | leads the "處理中…" progress message |
| `photo` | 📸 | 👌 | a ClassicBot saved an inbound photo |
| `attachment` | 📎 | 👍 | a ClassicBot saved an inbound file |

```yaml
channels:
  - type: discord
    options:
      status_emojis:
        received: "<:inbox:123456789012345678>"   # server custom emoji; <a:name:id> and name:id also work
        delivered: "<:done:123456789012345679>"
```

- **Discord** takes any emoji, including server custom emoji.
- **Telegram** takes only its fixed reaction set and no custom emoji. A value outside the set logs a warning once and falls back to the built-in; the reaction still goes out.
- `instances.<name>.status_emojis` overrides this per instance. Resolution, per key: instance → channel → built-in.
- Reactions an AgEnD bot stamps from its own status set never reach an instance as a user reaction. Once every bot's user id is known, humans' reactions always pass, whatever emoji they use.
- Each instance's instructions list its own status set as the emojis to avoid (the five delivery statuses; `photo`/`attachment` are stamps on a saved file, not part of that ladder).
- **Settings** edits both maps: the connection's (Chat & connections → Settings → Status emojis) and an agent's override (agent → Status emojis). The picker offers unicode emojis, Telegram's reaction set on a Telegram connection, and on Discord the server's own custom emojis, fetched with the bot token. The preview is resolved by AgEnD exactly as the bot will react.
- A change to a connection's `status_emojis` applies at the bot's next stamp, with no restart. Each agent's "avoid these" list follows at its next start. A token replaced in Settings is applied by reconnecting that bot; AgEnD says so if a restart is needed. Binding and access still need an AgEnD restart.
- `progress_prefix` is not a reaction: it is the emoji at the start of the progress message, so Telegram's reaction set does not limit it.

---

### defaults

All inheritable fields from `instances.<name>` can be set here as shared defaults. Additional defaults-only fields:

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `startup.concurrency` | number | derived, `2`–`10` | Shared spawn-gate concurrency, based on free RAM and the CPUs the fleet may use (CPU affinity and the cgroup v1/v2 quota, not the host's core count) when omitted. An explicit value must be `1`–`20`. ClassicBot rooms start right after General in the same queue (#2642). |
| `resume_interrupted_work` | boolean | `true` | After a restart or an update, tell each agent that was cut off while working to continue, once. Agents that run over ACP are never told. The prompt goes out when the Fleet has been up for two minutes and memory is fine, and asks the agent to check what is already done first. Not sent when the agent is working again, paused or stopped, when you stopped or paused it yourself and start it again later, when its CLI started a new conversation, when known background work is still running, or when it was on a Hub question, a guest's message or a restricted room's request. It also tells an idle Claude Code agent, once, that a restart or an update ended background jobs it was waiting for. An instance can override this to `false`; AgEnD still keeps its record of interrupted work. |
| `startup.stagger_delay_ms` | number | `500` | Minimum spacing between outer lifecycle admissions and standalone spawns (ms), shared by startup, wake, recovery and restart. At normal pressure, nested CLI spawns reuse the outer reservation and may coincide. Under elevated pressure, physical spawns remain serialized and at least 5 seconds apart; critical pressure holds new spawns. Valid range: `0`–`30000`. |
| `cost_guard.daily_limit_usd` | number | `0` (disabled) | Fleet-wide daily cost limit |
| `cost_guard.warn_at_percentage` | number | `80` | Warn threshold (% of limit) |
| `cost_guard.timezone` | string | system TZ | IANA timezone for daily reset |
| `hang_detector.enabled` | boolean | `true` | Enable stuck instance detection |
| `hang_detector.timeout_minutes` | number | `10` | Minutes of no output before alert |
| `daily_summary.enabled` | boolean | `false` | Post the daily cost/status report in General (off by default since #2804; its daily clock still runs log and inbox rotation; the daily tip has its own clock) |
| `daily_summary.hour` | number | `21` | Report hour (local time) |
| `daily_summary.minute` | number | `0` | Report minute |
| `scheduler.max_schedules` | number | `100` | Max schedules |
| `scheduler.default_timezone` | string | `"Asia/Taipei"` | Default timezone for schedules |
| `scheduler.retry_count` | number | `3` | Retries after the initial delivery attempt |
| `scheduler.retry_interval_ms` | number | `30000` | Schedule retry interval (ms) |
| `webhooks` | WebhookConfig[] | `[]` | Outbound webhook notifications |
| `warm_cap` | number | `0` (unlimited) | Fleet-wide cap on simultaneously warm (running) instances. When the running count exceeds it, the least-recently-active idle instance is auto-paused; General and instances with work leases are spared. Complementary to `auto_pause_after` (time-based). |
| `warm_overflow` | number | `2` | With `delivery_worker` set to `wake_only` (the default) or `on`, how far `warm_cap` may be exceeded to wake a target that has queued work. No effect when `warm_cap` is `0` |
| `delivery_worker` | `"off"` \| `"wake_only"` \| `"on"` | `"wake_only"` | Phase 2 delivery owner (2.1.9; default `wake_only` since #1129). `wake_only` wakes a paused target when cross-instance work is queued for it. `off` never does: work for an instance paused across a fleet restart waits for a manual `/wake`. `on` (canary) also hands that target's delivery lane to a per-instance worker. Can be overridden per instance (`instances.<name>.delivery_worker`) |
| `progress_min_elapsed` | number | `30` | Seconds before the live-progress line / cancel button starts showing elapsed time. |
| `max_cross_instance_message_bytes` | number | `12288` | Maximum UTF-8 byte size of a cross-instance message body. Oversized messages are rejected with guidance to shorten them or send a file path. |
| `reply_overdue_minutes` | — | — | Obsolete (#2802): the requester's overdue notice is gone. Ignored. Still validated as before (a non-negative number), so the file keeps loading on an older release. |
| `reply_obligation_ttl_hours` | number | `24` | Positive finite hours since the last ask before an open reply obligation expires. Reminders do not extend it. Expiration is logged only. Until then, an owner that is idle with the request unanswered is reminded once per ask (also after a restart, unless it was already reminded). |
| `retention_days` | number | `30` | How many days to keep terminal deliveries (`delivered`/`failed`) in `delivery-outbox.db` and `done`/`cancelled` tasks on the Task Board. `uncertain` and non-terminal rows are never pruned. Pruning runs once at fleet startup and daily after that, in chunks of 500 rows so it never stalls the event loop. A `delivery_status` query for a pruned delivery_id returns "older than the retention window; record pruned" instead of "Delivery not found". |
| `tips` | boolean | `true` | Daily tips: `true` posts in General; `false` disables. Independent of `daily_summary.enabled`. An older `"dm"` value is read as `true`. |
| `locale` | `"en"` \| `"zh-TW"` | auto-detects from timezone | UI/notification language for user-facing text. Read when AgEnD starts: restart AgEnD after changing it. |

Paste measurements: [Hub room context](../design/hub-room-agent-context.md#52-paste-size-measurements).


Restart deduplication keeps a separate owner/boot checkpoint (IDs and timestamp only), independent of notification retention. Cleaning old delivered notices does not allow the same boot to remind or stamp the requests again.

---

### instances.\<name\>

`tool_set` enforces policy for the resolved instance identity, not isolation between shell-capable agents on the same uid. A sibling can read another instance’s `agent.token` or use its IPC socket; see [the shared-account threat model](../SECURITY.md#tool-profiles-and-the-shared-host-account).

Any identified creator may set a new agent's `tool_set` through `create_instance` or `deploy_template`, without a confirmation card. Changing an existing agent's `tool_set` through `update_instance_config` stays General-only, including `update_instance_config({ name, config: { tool_set: "worker" } })`. The order, highest privilege first, is `full`, `general`, `coordinator`, `worker`, `standard`, `minimal`. A creator may set a profile at or below its own resolved profile. `full` and `general` are never grantable by a non-General creator; a creator already on one of those is capped at `coordinator`. General may still set any writable profile; `general` is assigned by role, never written. Above the cap is refused, and the refusal names the cap. Omitting `tool_set` still means `worker`, unless fleet defaults would copy a higher profile onto the new instance. These tools refuse `skipPermissions` for everyone. General’s default profile includes `get_instance_logs`, `get_fleet_config`, `validate_config` and `list_deployments`, but excludes `checkout_repo` and `release_repo`. Sensitive Settings confirmations are unchanged. Nobody can change their own `tool_set` through a tool, including a create operation that resolves to the existing agent; a person may still change it in Settings or fleet.yaml. Native Windows agents are included: General's create_instance and update_instance_config (display name, description, model, `tool_set`) for one apply at once, with no admin confirmation. Another agent's Windows request still waits for a fleet admin (General's card, or Needs you for an admin whose web sign-in is verified), and cannot set `tool_set`.

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `working_directory` | string | auto-created | Absolute path to project directory |
| `display_name` | string | — | Agent display name (set by agent). On Claude Code 2.1.76 and newer (host launches), AgEnD also passes it (or the agent name when unset, up to 60 columns) via `--name` to title the conversation in the message box, `/resume` list and terminal title; a title you set with `/rename` is kept |
| `status_emojis` | object | — | This instance's own delivery-status emojis; overrides `channel.options.status_emojis` per key (see there) |
| `description` | string | — | Human-readable role description |
| `tags` | string[] | — | Capability tags for discovery |
| `reports_to` | string | — | Display-only parent instance name. Set per instance. |
| `topic_id` | number \| string | auto-created | Telegram topic ID or Discord thread ID |
| `channel_id` | string | — | Bound channel adapter ID (for multi-channel) |
| `general_topic` | boolean | `false` | Mark as General dispatcher instance |
| `backend` | string | `"claude-code"` | CLI backend: `claude-code`, `codex`, `opencode`, `opencode2`, `kiro-cli`, `antigravity`, `grok`, `muse` |
| `cli_adapter` | `"tmux"` \| `"acp"` | `"tmux"` | How the instance runs its CLI (#3731). `tmux` (a terminal pane, today's behaviour) is the default and runs every backend. `acp` runs the CLI's own Agent Client Protocol server instead, with no terminal: only for `backend: grok` (grok 1.0.77 or later) and `backend: antigravity` (agy 1.5.8 or later). An `acp` agent has no View tab, no `agend attach`, and no `/raw`, `/compact`, `/clear` or `/save`; `/model` and `/effort` still work. A message sent while it is busy waits for its turn, `/steer` included. It runs on the CLI's own sign-in; a `credential_profile` is not supported with `acp` yet. With `skipPermissions: false`, each tool request is answered by a fleet admin under **Needs you** or in the chat card; on a CLI release that does not ask for permission (agy 1.5.24 and later), such an agent does not start and says why. A CLI that cannot run it (too old, not installed, not signed in) leaves that agent stopped with the reason; it never falls back to `tmux`. Hub questions aren't delivered to an `acp` agent, and it doesn't start in a restricted Classic room or while request context is installed. A sub-topic of an `acp` agent runs over `acp` too. Switching is a restart and starts a new conversation. `defaults.cli_adapter` accepts only `tmux`. Any other value or backend is a validation error, and that instance alone stays stopped. Not accepted for a Windows runtime agent, which runs through `native_adapter`. |
| `kiro_ui` | `"legacy"` \| `"tui"` | `"legacy"`; new instances are written with `"tui"` (#2598) | Kiro-only launch mode. Every way of creating a kiro instance (`create_instance`, the web wizard, a new fleet from `agend setup` or `agend quickstart`, a General or topic the fleet creates) writes `tui` unless the fleet default names one. An existing entry that sets none stays `legacy`: move it with `migrate_kiro_instance`, never by editing this. `legacy` runs on kiro's v1 engine and `tui` on its v2 engine; both are pinned on every launch so a kiro-cli default or saved setting cannot move an instance to another engine (#1109). `"v3"` is refused by validation until Kiro's v3 interface can run unattended (#849). |
| `model` | string | — | Model override (format depends on backend) |
| `model_failover` | string[] | — | Ordered fallback models on rate limit |
| `resume_interrupted_work` | boolean | inherited | Override the continue prompt for this instance. `false` leaves interrupted work deferred and keeps journal observations. Takes effect without restarting the instance. |
| `auto_pause_after` | number | `0` (disabled) | New Fleet setup writes 120 minutes. Existing Fleets keep their setting. Zero disables the idle timer. |
| `agent_mode` | `"mcp"` \| `"cli"` | `"mcp"` | Communication mode. `"mcp"` is the default for every backend, Antigravity included; `"cli"` opts into `agend-agent` HTTP commands |
| `tool_set` | string | `"worker"` | Tool profile: `"worker"` (the default — talk, read, do the work), `"coordinator"` (worker plus the verbs that run the fleet: create/delete/restart instances, teams, schedules), `"full"` (every tool), `"standard"` (worker without downloading attachments, delegating tasks, requesting information, listing teams, models or deployments, or checking out and releasing repos), `"minimal"` (messages, downloading attachments, reading decisions but not posting them, and viewing emoji and stickers). Not user-settable: `"general"` (administrator/dispatcher profile — includes the full orchestration tool set) is assigned internally to General instances only — setting it by hand fails validation. |
| `tool_progress` | `"off"` \| `"standard"` \| `"verbose"` | `"off"` | Tool-activity detail shown in the channel's processing bubble. `standard` shows semantic labels with no shell arguments; `verbose` adds truncated command previews. Opt-in — the bubble broadcasts activity into the channel. It also decides the web chat's activity block above each reply (#3648; a signed-in admin only): `off` none, `standard` each step's summary (the tool, a path, the program — never a command's arguments or output), `verbose` adds the command, arguments and output. |
| `cross_instance_visibility` | `"full"` \| `"summary"` \| `"hidden"` | `"full"` | How much of a bot-to-bot (cross-instance) message is posted in this instance's topic and web chat, on whichever side it is: `full` the whole message (as before), `summary` one line, `hidden` nothing. Set under `defaults` for the fleet (also with `/visibility`), here to override it for one instance; Settings has both. Applies at once, without a restart. Delivery and the Mirror Topic are never affected — see [features](features.md#bot-to-bot-message-visibility). |
| `reread_soul_after_compact` | boolean | `false` | After this agent's conversation is compacted, AgEnD tells it to read its soul.md before it continues (only when it keeps a soul.md). For a CLI whose own compactions AgEnD can't see, the reminder comes only after a `/compact` sent from AgEnD. Per instance only: under `defaults` it is an error. In the web dashboard: **Read soul.md after a compaction**, in the agent's Tools & modes. |
| `dashboard` | object | allowed, except `appearance` | Which dashboard features this instance may use, on top of `tool_set`: `appearance` (its own look — theme, pictures, widgets, ambient, effects, mod proposals; off unless `true`: the agent then has one `web_appearance` tool), `task_board` (the `task` tool), `web_settings` (Settings → Look for the person) (Office is configured separately with `office_access`). `false` switches one off: its tools are refused with the reason at each call (no restart) and leave the agent's tool list at once (its MCP server follows fleet.yaml); without the task board, an agent's instructions no longer tell it to use the board, and switching it back on sends the agent a notice. An agent with the task board off is handed no cards: the board refuses it as a card's (or a `task`-tool task's) new assignee, from the dashboard and from other agents, and the dashboard's assignee pickers grey it out; it gets no task board notices. Cards it already had stay assigned to it. **A new fleet** (`agend init`, `agend quickstart`, the setup page) says nothing about the task board, so it is on (earlier versions wrote `defaults.dashboard.task_board: false`). An existing fleet.yaml is never rewritten, and an explicit `false` in it stays. With the board off for an instance, the Tasks page names it and where to turn it on, a card's comment box says when a comment would not wake it, and a `#` reference sent to it says in the chat that the card was not handed over. `defaults.dashboard` sets it for every instance; an instance's own merges key by key (`dashboard: { task_board: false }`). In Settings: an agent's dialog → Advanced → Dashboard access, and Shared agent settings. Switching off applies at once; switching on is confirmed. |
| `office_access` | boolean | `false` | Allow this agent to use `office_view` / `office_set`. Inherits `defaults.office_access`; off unless true. Shown with Dashboard access in Settings. Turning on requires confirmation; turning off immediately refuses calls and removes tools. Changing the default immediately refreshes inheriting agents; explicit instance overrides remain in force. Stored outside `dashboard` so 2.3.1 and 2.2.6 accept the YAML and ignore Office. Existing `dashboard.office` is migrated on startup/accepted reload with a `.bak` backup; managed saves write only this field. |
| `office_pack_access` | boolean | `false` | Allow this agent to change the Office view's skin packs, which everyone on the fleet sees: `office_pack_check`, `office_pack_upload`, `office_pack_delete`, `office_pack_restore`, `office_pack_list`, `office_set_style` (#2692; see [Let an agent manage skin packs](office.md#let-an-agent-manage-skin-packs)). Its own switch, separate from `office_access`; inherits `defaults.office_pack_access`; off unless true. Shown with Dashboard access in Settings (**Office skin packs**). Turning on requires confirmation; turning off immediately refuses calls and removes tools. Stored outside `dashboard`, as `office_access`, so 2.3.1 and 2.2.6 accept the YAML and ignore it; a transitional `dashboard.office_packs` is moved here. The approval mode for agents' pack changes (at once, or a fleet admin's yes first — the default) is chosen on the Office page and kept beside the packs (`web-office-skins/.agent-changes.json`), not in fleet.yaml; limits: 20 batches and 200 MiB an hour per agent, 1344 MiB of packs on disk with their previous versions. |
| `board_cards_at_once` | number | `1` | How many task board cards handed to this instance it may have in progress at once; claiming another at the limit is refused. A whole number of at least 1. Cards the instance opened for itself never count. Raise it for a role that works on several handed-out cards (a reviewer). Read at each claim, so it applies at once. See [features](features.md#on-the-dashboard-fleet--tasks). |
| `effort` | string | — | Default reasoning effort for this instance (`low`/`medium`/`high`/`xhigh`/`max`, clamped per backend). Passed at every launch, a resumed one included, where the CLI takes it: `--effort` (claude-code, kiro-cli, antigravity), `--reasoning-effort` (grok, muse), `-c model_reasoning_effort` (codex). For OpenCode 2 on Gemini 4 Neon and Hydrogen (Google AI Plan), `low`, `medium`, `high` or `xhigh` applies on restart (OpenCode 2's footer may still show its saved preference even when requests use the effort set in AgEnD). For claude-code, grok and antigravity, only when the installed version's `--help` lists the flag; kiro-cli uses its version check, and codex requires a level advertised by its model catalog. The level must be supported; otherwise the instance launches on the CLI's own setting and the Log tab says why. antigravity's model list has one model per level, so there the effort picks that level's model (`gemini-3.8-flash-medium` + `high` launches `gemini-3.8-flash-high`), and `--effort` never goes out with `--model`; a level the model lacks launches the configured model without it. Runtime override via the `/effort` command — see [commands.md](../commands.md). |
| `backend_options` | object | — | Per-backend options keyed by backend name, e.g. `{ codex: { provider: "glm" } }`. See **Credential profiles** below for `credential_profile`, and **Claude prompt-cache TTL** for `claude-code.prompt_cache_ttl`. |
| `terminal.enabled` | boolean | `true` | Logical terminal size feature toggle. `false` pins the window to tmux's historical 80x24 for compatibility. |
| `terminal.columns` | number | `120` | Terminal width when enabled; integer `80`–`300`. |
| `terminal.rows` | number | `36` | Terminal height when enabled; integer `24`–`120`. |
| `mcp_auto_restart` | boolean | `true` | Restart/resume when MCP dies or never connects within 90 seconds of CLI startup. Normally waits for idle, with a 30-minute forced-restart backstop; unresolved auth trouble suppresses automatic restart. `false` = notify only. |
| `mcp_proxy_reply` | boolean | `false` | Opt-in: when the MCP server is dead at end of turn and no reply was sent, the daemon relays the pane's final text to the channel (marked ⚠️ as proxy reply). Off by default — raw pane text can leak content redaction doesn't catch. |
| `reply_triggers` | boolean | `false` | Fleet-wide default for ClassicBot collab rooms: also accept native replies to this bot when enabled. Does not change fleet-topic admission. |
| `reply_completion_guard` | boolean | `true` | Bounded recovery when a human turn ends without a delivered reply. Requires backend support: Claude Code, successfully built Kiro legacy/TUI launches, Codex and Muse (only when the CLI's own log shows the turn ended); not Kiro v3 or other backends. Also configurable in Classic defaults/per-channel entries. |
| `lightweight` | boolean | `false` | Skip non-essential subsystems |
| `systemPrompt` | string | — | The agent's own instructions (the dashboard's **Agent instructions**, under the agent's Settings › Basic info; earlier called "System prompt" — the same field), written as Markdown, inline or `file:path`, delivered through the native route below. A relative file path resolves under the instance's `working_directory`; several parts are joined with commas — see [features](features.md#systemprompt-file-paths). |
| `workflow` | string \| false | `"builtin"` | Workflow template: `"builtin"`, `"file:path"` (relative to the instance's `working_directory`), inline, or `false` |
| `skipPermissions` | boolean | effectively `true` unless `false` | Permission bypass uses backend-specific flags; see [security boundaries](../SECURITY.md). OpenCode 1.x: launched with `--auto` when its `--help` lists it (explicit `deny` rules still apply); an older OpenCode 1.x gets no launch switch and its prompts are answered "Allow once" at runtime. OpenCode 2 runs shell commands and accesses files outside the project without asking by default. Set `skipPermissions: false` to require approval for both. AgEnD rejects dangerous commands it detects in either mode. |
| `pre_task_command` | string | — | Raw command pasted before each user message |
| `startup_timeout_ms` | number | `25000` | CLI startup timeout (ms) |
| `cpu_priority` | `"low"` \| `"normal"` | `"low"` | CPU priority of the agent and everything it starts. `low` puts it below AgEnD itself (nice +10), so AgEnD stays responsive when all processor cores are busy; with free cores it makes no difference. `normal` gives agents the same priority as AgEnD. Set it in `defaults` for the whole Fleet or on one instance. Takes effect when an agent starts. `agend reload` restarts the agents whose setting changed. If AgEnD runs without a service and an agent restarts or updates it, AgEnD itself also gets the lower priority. Restart it from your own terminal to undo that. Agents on a paired Windows computer are not affected. |
| `log_level` | string | `"info"` | `"trace"`, `"debug"`, `"info"`, `"warn"`, `"error"` |
| `worktree_source` | string | — | Original repo path (when using git worktree) |
| `cost_guard` | CostGuardConfig | — | Per-instance daily cost limit (overrides fleet) |
| `restart_policy.max_retries` | number | `10` | Max crash restarts |
| `restart_policy.backoff` | string | `"exponential"` | `"exponential"` or `"linear"` |
| `restart_policy.reset_after` | number | `300` | Seconds of uptime before retry count resets |
| `restart_policy.health_check_interval_ms` | number | `30000` | Health check polling interval |
| `context_guardian.grace_period_ms` | number | — | Deprecated compatibility field: ignored, with a validation warning. |
| `context_guardian.max_age_hours` | number | — | Deprecated compatibility field: ignored, with a validation warning. |

A confirmed `migrate_kiro_instance` now checks idle state, Kiro 2.34+ and the current model, carries the conversation, archives the frozen classic duplicate, then verifies a plain restart with the same id/model and V2 transcript/forensic readers. Its General prompt warns about sudo and interactive-password use. Queued work waits during verification; a failure leaves the instance stopped and error-paused, with a notice in General and its topic. Explicitly moving an instance without classic history still requires `start_fresh`; a failed carry never falls back to fresh.

The context guardian monitors CLI status for the dashboard and logs. It does not
rotate or restart sessions based on context usage or session age; context limits
are handled by each CLI's own compaction. The legacy fields above have no built-in
defaults and no effect.

#### Reporting lines

An instance may set `reports_to` to the exact name of another fleet instance. The dashboard uses it to show who reports to whom in Org chart (Canvas and List), the Custom sidebar and Office. Team membership, delegate targets and broadcast recipients follow their existing settings. A General is always a root. Self-references, unknown names and cycles are invalid. An agent's page in Settings has a **Reports to** picker under Advanced › Org chart. It offers the agents that aren't already under this one, and it's off for General. For a Windows agent, set `reports_to` in Settings › Advanced › Configuration editor. Removing a parent from Settings or with `delete_instance` clears its direct reports in the same save. An agent other than General that creates instances with `create_instance` or `deploy_template` becomes their `reports_to` by default (General's creations stay top-level); the call can name another instance, or pass `null` for none. A `runtime: "windows"` create takes no `reports_to`: set it in Settings › Advanced › Configuration editor after the agent is created.

Add the fields to your existing instance entries. This example assumes `general` already exists.

```yaml
instances:
  ppt-lead:
    reports_to: general
  figure-agent:
    reports_to: ppt-lead
```

Set the fields in fleet.yaml and run `agend reload`. A reporting-only change applies without restarting agents. Reopen Org chart to refresh its structure. Settings → Advanced can edit an existing instance's field as well.

### teams

```yaml
teams:
  reviewers:
    description: "Code review team"
    members: [reviewer-a, reviewer-b]
```

| Field | Type | Description |
|-------|------|-------------|
| `description` | string | Team purpose |
| `members` | string[] | Instance names |

---

### templates

```yaml
templates:
  sprint-team:
    description: "Sprint development team"
    team: true
    instances:
      dev:
        backend: claude-code
        model: sonnet
      reviewer:
        backend: kiro-cli
        tool_set: minimal
```

| Field | Type | Description |
|-------|------|-------------|
| `description` | string | Template description |
| `team` | boolean | Auto-create team from deployed instances |
| `instances` | object | Template definitions: `description`, `backend`, `model`, `model_failover`, `tool_set`, `systemPrompt`, `skipPermissions`, `lightweight`, `workflow`, `tags`, and optional `profile`. (There is no `instructions` key: the Agent instructions are `systemPrompt`; an `instructions` key in a template role is ignored.) |

---

### profiles

Reusable backend/model presets referenced by template instances via `profile: name`.

```yaml
profiles:
  heavy:
    backend: claude-code
    model: opus
  light:
    backend: kiro-cli
    lightweight: true
```

---

### webhooks

```yaml
defaults:
  webhooks:
    - url: https://example.com/hook
      events: [cost_warning, hang]
      headers:
        Authorization: "Bearer token"
```

Emitted events are `hang`, `mcp_died`, `pty_error`, `pty_recovered`,
`cost_warning`, `cost_limit`, `schedule_deferred`, `model_failover`,
`model_recovered`, `context_lost` (a new conversation began because the old one no
longer exists) and `resume_held` (an instance could not resume its conversation in
repeated starts and stopped, the conversation is kept). Use `events: ["*"]` to subscribe to all emitted events.
`instance.started`, `instance.stopped`, `rotation` and `crash_loop` are not emitted.

---

## Fleet instructions and session context

MCP server instructions provide a compact identity, reply and cross-instance
messaging contract. Full fleet guidance — role, workflow, selected decisions and
`systemPrompt` — uses each backend's native instruction route:

| Backend | Full instruction route |
|---------|------------------------|
| Claude Code | Instance `fleet-instructions.md`, loaded with additive `--append-system-prompt-file` |
| Codex | Managed AgEnD marker block in the workspace's `AGENTS.md` |
| Kiro CLI | The `prompt` of the instance's own agent, `.kiro/agents/agend-<instance>-<fleet>.json`; the steering file `.kiro/steering/agend-<instance>.md` on kiro-cli < 2.21 and for a resumed conversation (its switch to the instance's agent is suspended, #1800). On a resume AgEnD writes both files. A resumed conversation that was already saved as the instance's own agent reads the agent's `prompt`, not the steering file. |
| OpenCode 1.x | Instance `fleet-instructions.md` appended to the project's `opencode.json` `instructions` array |
| OpenCode 2 | The agent’s `fleet-instructions.md` in its standalone session configuration |
| Antigravity | Managed marker block in workspace `.agents/AGENTS.md` |
| Grok / Muse | Managed marker block in workspace `AGENTS.md` |

Normal updates of complete managed marker blocks preserve surrounding content.
Cleanup of a malformed block with no END marker can remove BEGIN through EOF.
OpenCode and Kiro
do not depend on reading MCP's `instructions` field for full fleet context.
Codex's project-document size limit can still truncate a large `AGENTS.md`.

A Codex agent's block also has two short sections the other backends don't: **Persistence** (when a step fails, try another
way within its own scope before reporting; stop and ask before spending money or quota, deleting or changing what others
use, or any go-ahead action such as a release, credentials or forwarding authority — the authority rules still apply in full) and **Output style** (lead
with what was done and its result, then the next step). They come from a blind-graded A/B test of Codex replies (M-3020).

Set `workflow` in `defaults.workflow` or `instances.<name>.workflow`, **not at the
root of `fleet.yaml`**. The default is `"builtin"`; inline content, `file:path`
and `false` are supported. `systemPrompt` uses the same native routes whether
inline or loaded from a file; it is not delivered solely through MCP. Relative
`workflow` and `systemPrompt` file paths resolve under the instance's
`working_directory` (#1314; a file found only at the old fleet-directory location is still used, with a deprecation warning).

### Antigravity: each agent's own folder

In 2.5, each Antigravity agent signed in with a token file runs with its own data folder (`agy-home` inside its agent folder, `~/.agend/instances/<name>/agy-home/`), so switching its account keeps its conversation instead of starting a new one (#5669). Only the sign-in file (`antigravity-oauth-token`) stays shared with the active account, through a symlink. An agent whose account has no `antigravity-oauth-token` file (a sign-in kept only in the system keyring) and no folder of its own yet keeps the previous shared launch, so it never starts signed out.

On the first start after updating, AgEnD copies the conversation of each existing Antigravity agent that moves to its own folder into its `agy-home` once, and writes `.agend-migrated-v1`. It prefers the agent's recorded conversation ID (`agy-statusline.json`, else `session-id`). Next it takes the conversation Antigravity itself recorded for that working folder (`cache/last_conversations.json`, #5722), and otherwise the newest conversation for that folder, skipping subagent conversations. "Newest" is the latest of its creation time, its last step's timestamp, the database's modification time and its `-wal` file's; the two file times are read before any database is opened, and an empty `-wal` file doesn't count. Those last two run only when no other Antigravity agent shares the working folder: in a shared folder, an agent without a usable recorded ID starts fresh rather than take another agent's conversation, with a one-time handover note when it had a conversation that couldn't be carried. AgEnD treats the source account folder as read-only: it never writes, checkpoints, renames or deletes its files, though opening a database there to read it can leave SQLite's `-wal` and `-shm` files beside it.

An agent migrated on `2.5.0-beta.4`, before #5722, may have been given an older conversation by the earlier folder scan. AgEnD posts a one-time notice in the agent's topic when it starts (#5723), and changes nothing itself, only when all of these hold: its conversation came from that folder scan, it still uses the account it was migrated from, its working folder isn't shared with another Antigravity agent, and Antigravity's own record for the folder names a different conversation that exists in that account, can be read, belongs to this same working folder and isn't a subagent's. If the launch already carries another warning, the notice waits for a later start:

> {0} may have resumed an older Antigravity conversation after the update: Antigravity's own record for its folder names another one ({1}). To go back to it: stop {0}; in its agent folder (`~/.agend/instances/{2}`), move agy-home, agy-statusline.json and session-id aside; create a new session-id file there containing {1}; then start {0}. AgEnD moves that conversation over when it starts.

This matches the manual workaround in #5720: stop the agent, move `agy-home`, `agy-statusline.json` and `session-id` out of `~/.agend/instances/<name>`, write the conversation ID the notice names into a new `session-id` file, and start the agent, so the migration runs again with `"source": "recorded"`. Use the ID from the notice, not just any entry in `cache/last_conversations.json`: a recorded `session-id` is taken without the checks above.

External tools that read Antigravity conversations (such as usage reporters) should read the `agy-home/conversations/` folder (`~/.agend/instances/<name>/agy-home/conversations/`) of each agent that uses one, rather than the account folder. An agent still on the shared launch (a keyring-only sign-in) keeps its conversations in the account folder.

### Active Decisions

Fleet startup snapshots up to 20 active decisions, with each content capped at
200 characters. Each daemon selects relevant decisions; its instructions show up
to 15 summaries, each capped at 120 characters, and point to `list_decisions` for
more. This is a startup snapshot, not a live feed: use `list_decisions` for current
decisions, including ones posted after startup. It answers titles (id, title, scope, date, tags); pass `id` for one
decision's full text, or `full: true` for all of it (#2152).

### Session snapshots

Crash recovery can write `rotation-state.json`; the historical filename does not
mean context-based rotation is enabled. On a later launch the daemon consumes
the snapshot and attempts to send it as background context prefixed
`[system:session-snapshot]`. It is not embedded in the instruction files. Reading
marks it consumed for that startup and attempts to delete the file, normally
preventing replay on later restarts.

---

## classicBot.yaml

Located at `~/.agend/classicBot.yaml`. Manages ClassicBot rooms (auto-created on first `/start`).

### defaults

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `backend` | string | `"claude-code"` | Default backend for all classic channels |
| `model` | string | — | Default model for all classic channels |
| `auto_pause_after` | number | inherited | Idle minutes before pause; `0` disables |
| `tool_progress` | `off` \| `standard` \| `verbose` | inherited | Processing-bubble detail |
| `context_lines` | number | `5` | Chat history lines injected before each message (0 = disable) |
| `allowed_guilds` | string[] | `[]` | Discord server IDs granted new ClassicBot starts; empty/unset requests approval |
| `allowed_groups` | string[] | `[]` | Telegram group IDs granted access; empty/unset requests approval |
| `allowed_users` | string[] | `[]` | Telegram private user IDs granted new starts; empty/unset requests approval |
| `admin_users` | string[] | `[]` | Classic admin user IDs. Command gates differ by platform; see the [command surface matrix](../command-surface.md). Classic Telegram `/raw` is currently blocked; hidden Fleet `/raw` requires the owning bot's F. |
| `reply_triggers` | boolean | inherited | ClassicBot default: channel → Classic defaults → `fleet.yaml` defaults → `false`. |
| `reply_completion_guard` | boolean | inherited | Per-channel → Classic defaults → fleet defaults → `true`; requires the backend capability described above. |

New starts: ClassicBot admins (`admin_users`) may start directly. Other callers need an explicit guild/private-user grant; unlisted callers request General approval through **Allow / Allow+admin / Ignore** buttons. Telegram private approvals add the user to `allowed_users`. Telegram group starts still require a ClassicBot admin; Allow grants only the group, while Allow+admin also promotes the requester. Existing registered channels keep working, and Discord DMs remain unsupported. Approval does not start an agent: retry `/start` (groups: `/start@OurBot`).

### channels.\<channelId\>

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `name` | string | — | Channel display name |
| `channelId` | string | entry key | Actual channel/chat ID when different from the YAML key |
| `adapterId` | string | inferred | Owning bot connection; non-primary connections add an adapter suffix to generated instance names |
| `instanceName` | string | generated | Persisted explicit instance name, when present, wins over generated naming |
| `backend` | string | defaults.backend | Backend override |
| `model` | string | defaults.model | Model override |
| `context_lines` | number | defaults.context_lines | Chat history lines override |
| `auto_pause_after` | number | inherited | Idle minutes before pause; `0` disables |
| `tool_progress` | `off` \| `standard` \| `verbose` | inherited | Processing-bubble detail |
| `backend_options` | object | merged defaults | Backend-specific options, including credential profiles |
| `display_name` / `description` | string | — | Agent display label and description |
| `web_echo` | boolean | unset: follows `web.echo_to_channel` (on) | Copy this ClassicBot room’s web chat to its platform chat; `false` keeps the room off |
| `reply_completion_guard` | boolean | inherited | Override the human reply guard for this Classic channel |
| `reply_triggers` | boolean | inherited | Override native-reply triggering for this collab room; explicit `false` overrides an enabled default. |
| `collab` | boolean | `false` | Collaboration mode (@mention trigger) |
| `pre_task_command` | string | — | Raw command pasted before each message |
| `createdBy` | string | — | User ID who created this channel |
| `createdAt` | string | — | ISO timestamp |

### Key behaviors

- **Backend fallback**: channel → `defaults.backend` → `fleet.yaml` defaults → `claude-code`
- **Hot reload**: changes detected every 30 seconds
- **Instance naming**: `classic-<sanitized-channel-name>-<last4-of-channelId>`, plus a sanitized adapter suffix on non-primary connections. A persisted `instanceName` wins; otherwise the display `name` (or channel ID), rather than an arbitrary YAML key, supplies the name.
- **DC auto-collab**: Discord `/start` auto-enables collab mode. By default, only an exact `<@bot>` mention in the sender’s own text triggers a turn. Enable `reply_triggers` to also accept a one-hop native reply to that bot; a reply to its message that itself answered a bot still does not trigger. Forward references and mentions inside forwarded content never count as addressing, regardless of this switch. Forwarded images remain available as context.
- **Reply-trigger Settings**: **Settings → Shared agent settings** shows the fleet default (off); **Chat & connections → ClassicBot defaults** and each ClassicBot room’s edit dialog show inherited effective values and overrides. Changes apply immediately without restarting agents. For example, `fleet.yaml` can set `defaults.reply_triggers: true`, while `classicBot.yaml` sets `channels.<key>.reply_triggers: false` to keep one room mention-only.
- **Fleet /collab**: per-instance in-memory toggle (non-persistent, resets on fleet restart). Lets bot/webhook messages pass the fleet topic's bot prefilter; it does not replace access control.

### Telegram ClassicBot commands

In a Telegram group, address the bot explicitly: `/start@YourBot codex` (or
`/start@YourBot` to choose a backend). Use the bot's Telegram username, not its
AgEnD instance name. Group commands without `@YourBot` are intentionally ignored;
private chats accept `/start` without a suffix.

Each bot connection has its own ClassicBot registration and message dedup scope,
including the first command before registration. When multiple AgEnD bots see
the same group message, a sibling rejecting `/start@YourBot` cannot consume
YourBot's command. Retransmission to the same bot is still ignored. Group/user
allowlists and the admin requirement for starting in a group still apply.

This only applies to updates AgEnD receives. Telegram's privacy mode affects
which group messages reach a bot; see the [Telegram Bots FAQ](https://core.telegram.org/bots/faq#what-messages-will-my-bot-get).
If an explicitly targeted command fails, first check whether its update arrived
at the intended adapter, then check polling errors/webhooks and routing. Another
bot being online alone does not establish which layer lost the command.

## Claude prompt-cache TTL

`backend_options.claude-code.prompt_cache_ttl` picks how long Claude Code asks the API to keep its prompt cache: `"1h"` or `"5m"`. Leave it unset, which is the default, and the CLI chooses for itself.

```yaml
instances:
  reviewer:
    backend: claude-code
    backend_options:
      claude-code:
        prompt_cache_ttl: "1h"
```

- **How it's passed:** AgEnD sets `CLAUDE_CODE_PROMPT_CACHE_TTL` and `CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL` to the value when it launches the instance. That covers the main conversation and its subagents.
- **When it takes effect:** on the instance's next start or restart.
- **What it costs:** a 1-hour cache write costs more than a 5-minute one (2× against 1.25× the base input price). It pays off only when an instance's idle gaps would otherwise expire the cache.
  - **Fleet → cache** shows how often its gaps outlast the TTL and what that costs.
  - For a 5-minute cache, it also shows what the cache really lasts (**Behaves as**). When the cache measurably expires in 5–60 minute gaps, the card recommends `"1h"`.
- **Billing modes:** an explicit value skips the CLI's own subscriber and extra-usage checks, so it applies whatever the account's billing. The limits below still apply.
- **Limits:**
  - It needs Claude Code 2.1.242 or later.
  - `FORCE_PROMPT_CACHING_5M=1` in the fleet's environment overrides it and keeps 5 minutes.
  - A 1-hour cache needs an API gateway or cloud provider that supports it. See Claude Code's [prompt-caching docs](https://code.claude.com/docs/en/prompt-caching#choose-the-ttl-yourself).

## Credential profiles (multiple subscriptions of one backend)

In **Settings → AI accounts & keys → Accounts**, select the named account and choose **Connect**. The host commands below are alternatives where offered.

For Kiro CLI, Codex, Claude Code and Antigravity, `backend_options.<backend>.credential_profile` selects a
named login isolated from the default shared login. Other backends warn that the
option is ignored. Names must match `[A-Za-z0-9][A-Za-z0-9._-]{0,63}`. Set it under
an instance or shared defaults:

```yaml
instances:
  work-agent:
    backend: kiro-cli
    backend_options:
      kiro-cli:
        credential_profile: work
  personal-agent:
    backend: kiro-cli
    backend_options:
      kiro-cli:
        credential_profile: personal
```

Instances naming the same effective profile share a login; different names
isolate their stores. When a profile's sign-in expires, the alert names that
profile and its instances only, and gives the command that signs it in. With no effective profile after defaults inheritance, the
ordinary shared login is unchanged and no profile directory is created. Profiles
live in `~/.agend/credential-profiles/<backend>/<profile>`, shared across instances
that name the same profile.

### Kiro

To sign in from the host terminal:

```bash
XDG_DATA_HOME=~/.agend/credential-profiles/kiro-cli/work kiro-cli login
```

Kiro's login/conversation database remains a private file, never a symlink back
to the shared login. Large runtime caches (`kas`, `node`, `bun`, `cli-checkouts`)
link to the shared copy. A new profile starts empty apart from these caches;
`knowledge_bases`, shell `history` and other private entries belong to it. Copy
those across yourself if needed.

To switch an existing instance:

```
update_instance_config(name: "research-a",
  config: { backend_options: { "kiro-cli": { credential_profile: "personal" } } })
```

A changed launch option restarts a running instance; the reply says whether that
restart succeeded. Paused, stopped or crashed instances remain inactive and read
the new option at their next start. `credential_profile: null` clears the instance
override and inherits the fleet default; this uses the shared login only when no
named profile is inherited.

When `update_instance_config` changes the effective profile name to a different
named profile, it checks for a recognized stored login and refuses the switch
with a login command if absent. This is not a check of token freshness or a
promise about startup from manually edited YAML. Returning to the shared login
bypasses this named-profile check.

**Switching a running Kiro instance starts a fresh conversation.** Login and
conversations share one `data.sqlite3`; a different profile has a different set
of conversations. AgEnD skips resume for that fresh launch and gives the new
session a handover from its own records (the last 30 messages, task cards and
where to find more), rather than copying the CLI store. A successful restart
reports `conversation_carried_over: false` and `handover_chars`, the size of that
handover. 0 means the CLI didn't take it. The next start gives it again, unless
the CLI has taken a message by then. An inactive instance gets the handover when
it next starts, so its update doesn't return those fields.

### Codex

```bash
CODEX_HOME=~/.agend/credential-profiles/codex/work codex login
```

A Codex profile changes **only the source of `auth.json`**. The instance keeps its
own CODEX_HOME and private `config.toml`; conversation and thread/state/memory
stores remain shared. A profile switch does not deliberately force a fresh
conversation, and both accounts can see the same history stores.

Reopening a conversation recorded under another account and separate metering
have not been verified with a second billing account. Shared history is not a
guarantee that cross-account resume will succeed.

### Claude Code

Sign a profile in from chat (fleet admin):

```
/login claude-code work
```

This runs `claude auth login` for that profile in the same browser terminal
`/login claude-code` uses, so it works from a phone. On Discord, use `/login`
with `backend: claude-code` and `profile: work`. Or sign it in on the host:

```bash
CLAUDE_CONFIG_DIR=~/.agend/credential-profiles/claude-code/work claude auth login
```

After a successful sign-in, AgEnD wakes or restarts only the instances on that
login. A profile login leaves default-login instances alone, and the reverse.
Kiro and Codex profiles sign in the same way: `/login kiro-cli work` or `/login codex work`.
`/login` does not sign in Antigravity: use **Connect** on the account in **Settings → AI accounts & keys**
(Antigravity 1.5.0 or later).

A Claude Code profile is its own `CLAUDE_CONFIG_DIR`. The login, the account,
per-project trust, `settings.json` and every conversation (`projects/`, `sessions/`,
`history.jsonl`) belong to the profile. Your `CLAUDE.md`, `agents`, `commands`,
`skills`, `output-styles` and `plugins` are linked back to `~/.claude` (or your own
`CLAUDE_CONFIG_DIR`), so they stay the same everywhere. A new profile's
`settings.json` starts as a copy of yours (permissions, hooks, env, which plugins
are enabled); after that it is the profile's own, so a later change on either
side, such as `/model`, stays on that side.

Claude Code's auto-memory for a project (`projects/<repo>/memory/`) is shared the
same way: at each launch on a profile, the profile's memory folder for the
instance's repository (a git worktree counts as its main checkout) is linked to
the one under `~/.claude`, so every instance of that repository keeps one memory
whatever login it uses. Only the memory is shared; the conversations beside it
stay the profile's own. A profile memory folder that already holds notes is
never replaced: AgEnD leaves it as it is and logs a warning.

On macOS, claude keeps the login in the Keychain, under an item named after the
profile directory. Two profiles never share or overwrite each other's item, and
the default login is left alone.

If `update_instance_config` refused a switch, use `/login claude-code <profile>`
or run the command from its reply as it is: it carries the exact absolute path AgEnD launches with, and on macOS the
Keychain item is named after that path string.

An instance with no profile launches exactly as before: AgEnD sets no
`CLAUDE_CONFIG_DIR` (your own, if you set one, is still honoured) and creates
nothing. A fleet `ANTHROPIC_API_KEY` is passed only to an instance whose own
config directory has no claude.ai login, the same rule as before, applied to the
profile's directory.

**Switching a running Claude Code instance keeps its conversation** (#1753). Between the old CLI's stop and
the new one's start, AgEnD copies the session's transcript (`projects/<dir>/<session>.jsonl`), its folder and its
file history into the new profile, then dates the copy as the newest so the relaunch's `--continue` picks it.
- The old profile keeps its own copy, so switching back returns to the same conversation (with the turns added
  meanwhile).
- The switch does not by itself make the prompt cache cold. Within the same cache scope (the organization, and the
  workspace on providers that isolate workspaces) an unchanged model and prompt prefix are usually reused. The next
  reply may rebuild the cache (one slower, full-price turn) when the scope, the model or the profile's settings differ,
  or the cache has expired.
- The reply says `conversation_carried_over: true`. When AgEnD copies a conversation to another Claude account, it records the copy in the agent's **Log** tab without posting a message in chat.
- Settings and the login stay per profile; other transcripts in either profile are left as they are. Project auto-memory is shared as described above (an existing non-empty profile memory folder is preserved).
- The agent's own MCP servers go along too (M-3749): those added with `claude mcp add` at user scope, and at local
  scope for the instance's folder, are merged into the new profile's `.claude.json`. A server the new profile already
  has under that name is kept as it is, never overwritten. This happens whether or not the conversation is carried.
  First the switch records which servers the agent has at that moment (added during its session included), so a later
  launch can tell what did not come along.

When the copy can't be made, the switch starts fresh with the same handover as Kiro, and the reply gives the reason in
`carry_failed`. That happens when there is no session yet, when the new profile already holds a different version of
that conversation, when there isn't enough free space, or when the copy fails.

If an agent starts on another profile without some MCP servers it had at its previous launch (a switch made while it
was stopped, or a merge that could not be written), it is told which ones, with the `claude mcp add -s local` command to
add one back, and Needs you lists **MCP servers missing after an AI account switch** until they are back or someone
acknowledges it there. A server removed while the agent stays on the same profile is its own choice and is not reported.

### Seeing both quotas

`/usage`, `get_usage` and the dashboard show separate rows for effective
backend/profile bindings of running or paused instances. Active Kiro `work` and
`personal` profiles appear as `Kiro (work)` and `Kiro (personal)`; a shared-login
binding uses the default row. Sources used only by stopped or crashed instances
are filtered out.

Claude Code profiles get rows of their own too: `Claude (work)` reads the `work`
profile's own login (on macOS, its Keychain item), never the default one. When the
usage API cannot answer, a row falls back only to the rate limits that its own
instances' statuslines wrote. A profile that is not logged in shows "Not logged in"
with `/login claude-code <profile>` and the exact line that signs it in on the host,
and never another account's numbers. A fleet
without Claude profiles shows the one `Claude` row exactly as before.

Every Claude login on the AgEnD computer has a row, whether or not an instance runs on it (#2236): the default login
(`Claude (default)` beside profiles) and every profile under `credential-profiles/claude-code/`. A subscription at its
limit is usually the one nothing runs on any more, so it stays on screen, at 100% with its reset time, or saying the
usage endpoint rate-limited the request. A profile no instance uses and that is not logged in has no row. Two logins
signed in to the same account show as two rows (AgEnD cannot tell from the files which account a login really uses).
A Discord bot's activity status line still counts only the subscriptions its own running instances use.

An active Kiro profile without a readable login retains a signed-out hint.
Visibility also depends on the provider: Codex rows without OAuth usage
credentials, including API-key-only profiles, are omitted. Rows are not combined,
and different profile names do not guarantee different billing accounts.

### Sign-in notices and daily tips

Sign-in notices (`web.notify_login`) and daily tips (`defaults.tips`) always post in the topic, as before 2.3.2; they are never sent by DM (a Telegram bot cannot DM someone who has not started it). Each is `true` (default) or `false`. `web.notify_login: false` suppresses only the operator's local sign-in notice; guest and public-link security notices still post. Sign-in codes, a new code, guest codes and public-link delivery stay private.

Change them in **Settings → Access & security → Web sign-in notices** (Topic / Off) and **Shared agent settings → Daily tips** (an on / off switch); both apply immediately.

The DM choice that 2.3.2 betas offered is withdrawn. An old `notify_login: dm` or `tips: dm`, and any `web.notice_delivery` route, is accepted and read as `true`. On startup or an accepted reload AgEnD rewrites it as the boolean and drops `web.notice_delivery`, keeping comments and a `.bak`; `agend validate` warns until then.

### Web chat channel echo (2.2 web line)

Web chat echoes are enabled by default for fleet-topic instances. Set `web.echo_to_channel: false` to disable them, or use **Settings → Chat & connections → Web chat**. The copy goes to the instance's own Telegram or Discord topic as `🌐 web · <name>: …` (the web person's name, `web-user` when they have none — #1827), with attachment names and a note pointing to web chat for long text. It is display only: echoes never become a new agent turn. Web-only fleets are excluded. ClassicBot rooms echo too, group channels included: a room without `classicBot.yaml` → `channels.<key>.web_echo` follows `web.echo_to_channel` (so it is on by default and off when the fleet-wide switch is off); `web_echo: false` keeps one room off and `web_echo: true` keeps it on whatever the fleet-wide switch says (#2054). A failed echo is logged without failing or delaying web message delivery. Each echo has a five-second total ordering budget, including queue and admission waits. Replies proceed when the send settles or the budget expires. On expiry, queued copies are dropped with a warning; an already in-flight copy may land after the reply, and its late outcome is logged. No echo retry is attempted.

Echo text and attachment names replace mention/command tokens with visible ASCII labels such as `[mention: 200]`, `[at: botname]` and `[command: cmd at bot]`. Compatibility normalisation and format-character removal happen first; URLs, email local parts and ordinary path slashes remain intact. Discord also sends with `allowedMentions: { parse: [] }`; Telegram sends plain text without mention entities. The common ingress drops the fixed `🌐 web · ` prefix when its author is one of the configured fleet bot accounts on that platform, independent of echo flags or send acknowledgements. While any configured world on the same platform has an unknown bot identity, bot-flagged prefix candidates are also dropped before trigger evaluation, with a debug log. This temporary quarantine never affects human copies; after all identities are known, non-fleet bots keep the existing admission/collab rules. No unknown author is classified as a fleet bot, and no recent-message cache is used.

### Canvas Worker effects: removed (#2793)

Canvas Worker effects (uploaded effects run in an isolated Worker, #2275) were removed. Nothing turns them on: there is no Settings switch, the effect tools (`upload_web_effect`, `list_web_effects`, `preview_web_effect`, `profile_web_effect`, `apply_web_effect`, `remove_web_effect`, `delete_web_effect`) and `export_web_mod` / `propose_web_mod` are not offered to agents and refuse calls, and the effect pages and routes are refused.

A saved `web.experimental.canvas_worker: true` or `false` still loads, is ignored and is left in the file, so a downgrade finds it. Saved effects, placements, effect choices and mods stay on disk untouched; a mod that contains effects can't be installed.

Ambient effects (falling petals, click stars and other data-only presets, `set_web_ambient`), themes, widgets and custom CSS are not affected.

## Data directory permissions

AgEnD creates its home (`~/.agend`, or `AGEND_HOME`) with mode `0700`, including on hosts with umask `0002`.
If an existing real directory belongs to the current user and permits group/other writes, AgEnD tightens that
root to `0700` and logs one line. Existing files and non-writable roots are left unchanged. A foreign-owned home
or a path containing a symlink is refused; use a real directory owned by the account running AgEnD. The local
operator directory and sockets retain their separate private-permission checks. The live shell/WSL installer
prepares this boundary before running older releases' setup code too.

### Browser backend sign-in during first setup

The local `agend setup` page offers named sign-in controls for Kiro, Claude Code and Codex before the fleet starts. Kiro's account method, organization Start URL and region, and Claude's returned code are entered in the browser. Codex shows its provider link and device code. No browser terminal or arbitrary command input is exposed. This works for both **Web only (no bot)** and bot setup. Other backends, including Antigravity, keep the explicit console fallback.

An installer can require a checklist with `agend setup --backend-signins kiro-cli,claude-code,codex`; the page cannot remove those selected backends. **Sign in later** leaves only their canonical IDs in the private `backend-signin-pending.json` file. They appear in **Needs you** even if no agent uses that backend. **Settings → AI accounts & keys** offers the same browser controls. That file contains no codes, provider URLs or credentials and never proves that authentication succeeded. The fleet can start only after each selected sign-in is verified or explicitly skipped and its login process is confirmed closed.

Sign-in controls require the current setup cookie on the AgEnD computer; they are refused through `--tunnel`. Refresh rejoins the same attempt. An answered prompt cannot be submitted again after a redraw; cancel and retry the attempt if the CLI repeats it. If process cleanup cannot be confirmed, setup refuses handoff: close the setup-owned login process on the host and restart setup before trying again. The ordinary host confirmation for writing configuration still applies.

`agend setup --backend-signin-capabilities` prints installer capability JSON without opening setup or clearing its completion marker. The Windows installer requires version-1 setup, dashboard and installer capability flags before using the new flow. It installs AgEnD first, then opens the backend checklist in the setup page. Older packages keep the console fallback. A resumed, already-configured install opens the same checklist on the dashboard with `agend web --code --backend-signins kiro-cli,claude-code,codex`; this navigation alone never starts a login. Existing installer progress IDs stay compatible. The final status uses fresh authentication checks, so a skipped login is never reported as signed in. Antigravity remains an explicit console fallback; its passive device-auth bridge has not been enabled.

Only a current admin session can use browser sign-in, on the dashboard reached directly or over the public link (M-3278). Agents' header tokens, read sessions and guests cannot read hints or send answers. Default Kiro/Claude/Codex accounts use the named controls, and so does a named Claude Code account (a credential profile) on the AgEnD computer: **Sign in** in Settings → AI accounts & keys opens the same dialog, titled with the account, and the login is written to that profile's own folder (`CLAUDE_CONFIG_DIR`), never the default account's. A sign-in this dialog started ends when the dialog is closed (never one another session or tab started), and it only signs in an account that exists with exactly that spelling, or one the configuration names (an agent, a room or the fleet default) whose folder is not there yet — the server then makes the folder through Add's own checks (`exists`, `case_clash`, `unsafe_root`) and starts the sign-in in the same step. Any other name is refused (`signin_profile_unknown`) and nothing is created. Other backends' credential profiles retain their existing flow, and **Use console fallback** (a small link under the controls) opens it for the same account. **Use console fallback** is an explicit choice for an unsupported screen. The shell banner reopens an active attempt. A successful login invokes the existing recovery for that backend's default-account agents (for a named account, only the agents on that account); merely reusing already-valid credentials does not restart running agents. Login, install and legacy/profile flows share one writer reservation.

### Quota reminders

Settings → Notifications edits `defaults.quota_notice` without restarting agents:

```yaml
defaults:
  quota_notice:
    enabled: true
    thresholds: [10]       # percent remaining, not percent used
    periods: [weekly]     # session, hourly, daily, weekly, monthly
    target: general       # General or a configured fleet instance's topic
    backends:
      kiro-cli:
        periods: [monthly]
instances:
  worker:
    quota_notice:
      enabled: false      # this agent contributes no reminder rules
```

These are the built-in defaults even when omitted. Rules inherit fleet → backend → agent; arrays replace. Thresholds are up to eight distinct finite percentages from 1 to 99. Empty thresholds or periods disable that rule. Fleet agents and ClassicBot rooms can override enabled, thresholds and periods; the destination is fleet-wide. Enabled agents sharing a backend and credential profile contribute the union of their rules. Turning one agent off does not mute the others.

Only fresh measured percentages with a known quota period and future reset qualify. Session and hourly are distinct. Stale, unlimited, expiry-only and unsupported readings produce no reminder. CLI statusline/relay observations must also be fresh. Muse freshness is checked per quota window; plan-only and other-window updates do not refresh retained readings. Legacy Muse windows need a new measured frame before reminders resume. Vendor overage counts as 0% remaining. No additional provider polling is introduced. Account identity is the backend plus the credential source/profile on this execution host; aliases are not merged by email or display name. Remote-machine credentials require remote usage telemetry and cannot use the fleet host's reading.

A private `quota-notices.json` reserves account/window/threshold dispatches before posting. It survives restarts and destination changes; a failed or unknown external delivery is not automatically resent. Invalid or unwritable state holds optional reminders. Keep this file when backing up the fleet. A real new quota window permits new reminders; small reset drift does not. This is at-most-once dispatch, not confirmed delivery. Notices go to the selected existing topic (or Notices on a web-only fleet); a missing target does not silently select another agent.

Reminders need a readable fresh usage row and a ready General/Notices or selected topic target. The old CLI running-low line is not a fallback when those are unavailable. If dispatch state is corrupt or unreadable, restore a valid backup and restart AgEnD; do not delete it to retry a possibly submitted reminder. The warning is logged and reminders remain held until recovery.

Only low-quota reminders are configurable. Hard exhausted/blocked CLI messages, per-agent pause and auto-continue state, and the existing quota verification/history fences remain active.

[Update the Fleet, inspect usage and manage AI accounts](../fleet-operations.md)
